import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@/app/generated/prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ok, fail, handleServiceError, ServiceResult } from "./results";
import { createActivityTx } from "./activity";
import { acquireLifecycleGuard } from "./lifecycle";
import { entityHref } from "./entity-refs";
import { passwordMatches } from "@/lib/auth/config";
import { getBlobToken } from "@/lib/storage/blob-config";
import {
  DELETION_CONFIRMATION_TTL_MS,
  DeletionBlockerDto,
  DeletionConfirmInputSchema,
  DeletionFilePreviewDto,
  DeletionGetInputSchema,
  DeletionOperationResultDto,
  DeletionPreviewDto,
  DeletionPreviewInputSchema,
  DeletionTarget,
  DeletionTargetPreviewDto,
} from "./deletion-schemas";
import type { MutationSource } from "./schemas";

/**
 * Authoritative permanent-deletion service (ADR 0008).
 *
 * One transaction-aware planner produces both the review and the execution
 * decision. The preview is read-only: no provider call, no campaign mutation.
 * Confirmation binds a random single-use proof to the authenticated session,
 * the operation, the canonical snapshot and a five-minute expiry. Execution
 * happens in one PostgreSQL transaction after re-deriving and comparing the
 * snapshot; only private-object intent is persisted, and cleanup happens after
 * commit through a retryable, lease-based path.
 *
 * This build implements whole-record deletion for the six ordinary registers
 * and standalone archived Memory. Selective removal of one representation
 * inside a retained asset is intentionally not enabled yet: its role/downgrade
 * rules need their own reviewed implementation. The planner reports that as a
 * precise blocker instead of guessing.
 */

type Tx = Prisma.TransactionClient;
type Source = MutationSource;

const SESSION_FAILURE_LIMIT = 5;
const OVERALL_FAILURE_LIMIT = 20;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

export class DeletionError extends Error {
  constructor(
    public readonly code:
      | "NOT_FOUND"
      | "CONFIRMATION_INVALID"
      | "RATE_LIMITED"
      | "BLOCKED"
      | "VERSION_CONFLICT"
      | "STORAGE_UNAVAILABLE"
      | "CONFIGURATION_ERROR",
    message: string,
  ) {
    super(message);
    this.name = "DeletionError";
  }
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function getPrivateStoreIdentity(): string {
  const token = getBlobToken();
  return token && token.trim().length > 0
    ? "vercel-blob-private"
    : "vercel-blob-private-unconfigured";
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const out: Record<string, unknown> = {};
    for (const [key, v] of entries) out[key] = canonicalize(v);
    return out;
  }
  return value;
}

/** Stable digest of the server-derived review; changing a tag or edge changes it. */
export function computeSnapshotDigest(snapshot: unknown): string {
  return sha256Hex(JSON.stringify(canonicalize(snapshot)));
}

export function suppressionKeyFor(entityType: string, identity: string | null): string | null {
  if (identity === null || identity.trim().length === 0) return null;
  if (
    entityType !== "WORK_ITEM" &&
    entityType !== "ASSET" &&
    entityType !== "CANON_ENTRY" &&
    entityType !== "WEBSITE"
  ) {
    return null;
  }
  return sha256Hex(`campaignos:suppression:${entityType}:${identity.trim().toLowerCase()}`);
}

const TYPE_LABEL: Record<string, string> = {
  WORK_ITEM: "work item",
  CANON_ENTRY: "canon entry",
  ASSET: "asset",
  WEBSITE: "website",
  CONTENT_ITEM: "content item",
  CONTACT: "contact",
  CAMPAIGN_MEMORY: "memory",
};

interface ResolvedEntity {
  entityType: DeletionTarget["entityType"];
  id: string;
  label: string;
  version: number;
  archivedAt: Date | null;
  suppressionIdentity: string | null;
  revisionIds: string[];
  revisionNumbers: number[];
}

interface ResolvedFile {
  uploadFileId: string;
  representationId: string;
  revisionId: string;
  assetId: string;
  fileName: string;
  format: string | null;
  role: DeletionFilePreviewDto["role"];
  blobPathname: string;
  byteSize: bigint;
}

interface DeletionPlan {
  environment: { storeIdentity: string };
  entities: ResolvedEntity[];
  files: ResolvedFile[];
  externalFilePreviews: DeletionFilePreviewDto[];
  relationshipRemovals: Array<{
    id: string;
    fromEntityType: string;
    fromEntityId: string;
    toEntityType: string;
    toEntityId: string;
    relationType: string;
  }>;
  tagMemberships: number;
  requestDetachments: Array<{
    id: string;
    targetAssetId: string;
    targetRevisionId: string | null;
    targetAssetVersion: number;
  }>;
  blockers: DeletionBlockerDto[];
  privateBytes: bigint;
}

function entityKey(type: string, id: string): string {
  return `${type}:${id}`;
}

async function resolveEntityTx(
  tx: Tx,
  target: DeletionTarget,
): Promise<{ entity: ResolvedEntity | null; blockers: DeletionBlockerDto[] }> {
  const blockers: DeletionBlockerDto[] = [];
  const push = (message: string, href?: string) =>
    blockers.push({
      code: "BLOCKED",
      message,
      entityType: target.entityType,
      entityId: target.id,
      href,
    });

  switch (target.entityType) {
    case "WORK_ITEM": {
      const row = await tx.workItem.findUnique({
        where: { id: target.id },
        select: { id: true, title: true, version: true, archivedAt: true },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Work item ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null)
        push(
          "Archive this work item first. Permanent deletion requires the archived state.",
          entityHref("WORK_ITEM", row.id),
        );
      if (row.version !== target.expectedVersion)
        push(
          `Work item is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("WORK_ITEM", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.title,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: row.id,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "CANON_ENTRY": {
      const row = await tx.canonEntry.findUnique({
        where: { id: target.id },
        select: { id: true, key: true, version: true, archivedAt: true },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Canon entry ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null)
        push("Archive this canon entry first.", entityHref("CANON_ENTRY", row.id));
      if (row.version !== target.expectedVersion)
        push(
          `Canon entry is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("CANON_ENTRY", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.key,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: row.key,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "WEBSITE": {
      const row = await tx.website.findUnique({
        where: { id: target.id },
        select: { id: true, name: true, domain: true, version: true, archivedAt: true },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Website ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null)
        push("Archive this website first.", entityHref("WEBSITE", row.id));
      if (row.version !== target.expectedVersion)
        push(
          `Website is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("WEBSITE", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.name,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: row.domain,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "CONTENT_ITEM": {
      const row = await tx.contentItem.findUnique({
        where: { id: target.id },
        select: { id: true, title: true, version: true, archivedAt: true },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Content item ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null)
        push("Archive this content item first.", entityHref("CONTENT_ITEM", row.id));
      if (row.version !== target.expectedVersion)
        push(
          `Content item is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("CONTENT_ITEM", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.title,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: null,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "CONTACT": {
      const row = await tx.contact.findUnique({
        where: { id: target.id },
        select: { id: true, name: true, version: true, archivedAt: true },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Contact ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null)
        push("Archive this contact first.", entityHref("CONTACT", row.id));
      if (row.version !== target.expectedVersion)
        push(
          `Contact is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("CONTACT", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.name,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: null,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "CAMPAIGN_MEMORY": {
      const row = await tx.campaignMemory.findUnique({
        where: { id: target.id },
        select: {
          id: true,
          title: true,
          version: true,
          status: true,
          supersedesId: true,
          supersededBy: { select: { id: true } },
        },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Memory ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.status !== "ARCHIVED")
        push(
          "Archive this memory first. Permanent deletion requires ARCHIVED status.",
          entityHref("CAMPAIGN_MEMORY", row.id),
        );
      if (row.version !== target.expectedVersion)
        push(
          `Memory is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("CAMPAIGN_MEMORY", row.id),
        );
      if (row.supersededBy)
        push(
          "This memory has a successor. Protected supersession chains cannot be permanently deleted.",
          entityHref("CAMPAIGN_MEMORY", row.id),
        );
      if (row.supersedesId)
        push(
          "This memory supersedes a predecessor. Only an archived tip with no predecessor can be permanently deleted.",
          entityHref("CAMPAIGN_MEMORY", row.id),
        );
      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.title,
          version: row.version,
          archivedAt: null,
          suppressionIdentity: null,
          revisionIds: [],
          revisionNumbers: [],
        },
        blockers,
      };
    }
    case "ASSET": {
      const row = await tx.asset.findUnique({
        where: { id: target.id },
        select: {
          id: true,
          name: true,
          version: true,
          archivedAt: true,
          revisions: {
            orderBy: { revisionNumber: "asc" },
            select: {
              id: true,
              revisionNumber: true,
              representations: {
                select: {
                  id: true,
                  storageType: true,
                  sourceFilename: true,
                  format: true,
                  isPrimary: true,
                  isVectorMaster: true,
                  byteSize: true,
                  blobPathname: true,
                  uploadFileId: true,
                  externalUrl: true,
                  uploadFile: {
                    select: { id: true, status: true, blobPathname: true, uploadRequestId: true },
                  },
                },
              },
            },
          },
        },
      });
      if (!row) {
        blockers.push({
          code: "NOT_FOUND",
          message: `Asset ${target.id} not found.`,
          entityType: target.entityType,
          entityId: target.id,
        });
        return { entity: null, blockers };
      }
      if (row.archivedAt === null) push("Archive this asset first.", entityHref("ASSET", row.id));
      if (row.version !== target.expectedVersion)
        push(
          `Asset is at version ${row.version}, not ${target.expectedVersion}.`,
          entityHref("ASSET", row.id),
        );

      const legacy = await tx.assetRepresentation.findFirst({
        where: { legacyAssetId: row.id, NOT: { assetRevision: { assetId: row.id } } },
        select: { id: true, assetRevision: { select: { assetId: true } } },
      });
      if (legacy) {
        push(
          `Another asset's representation (${legacy.id} on asset ${legacy.assetRevision.assetId}) references this asset as its legacy source. Resolve that reference first.`,
          entityHref("ASSET", legacy.assetRevision.assetId),
        );
      }

      return {
        entity: {
          entityType: target.entityType,
          id: row.id,
          label: row.name,
          version: row.version,
          archivedAt: row.archivedAt,
          suppressionIdentity: row.id,
          revisionIds: row.revisions.map((r) => r.id),
          revisionNumbers: row.revisions.map((r) => r.revisionNumber),
        },
        blockers,
      };
    }
    default: {
      const exhaustive: never = target.entityType;
      throw new Error(`Unsupported deletion entity type: ${String(exhaustive)}`);
    }
  }
}

async function buildDeletionPlanTx(
  tx: Tx,
  targets: DeletionTarget[],
  now: Date,
): Promise<DeletionPlan> {
  const storeIdentity = getPrivateStoreIdentity();
  const blockers: DeletionBlockerDto[] = [];
  const entities: ResolvedEntity[] = [];
  const files: ResolvedFile[] = [];
  const externalFilePreviews: DeletionFilePreviewDto[] = [];

  for (const target of targets) {
    const resolved = await resolveEntityTx(tx, target);
    blockers.push(...resolved.blockers);
    if (resolved.entity) entities.push(resolved.entity);
  }

  const selectedKeys = new Set(entities.map((e) => entityKey(e.entityType, e.id)));

  // Files owned by selected assets: every revision, every representation.
  for (const entity of entities) {
    if (entity.entityType !== "ASSET") continue;
    const rows = await tx.assetRevision.findMany({
      where: { assetId: entity.id },
      orderBy: { revisionNumber: "asc" },
      select: {
        id: true,
        representations: {
          select: {
            id: true,
            storageType: true,
            sourceFilename: true,
            label: true,
            format: true,
            isPrimary: true,
            isVectorMaster: true,
            byteSize: true,
            blobPathname: true,
            uploadFileId: true,
            externalUrl: true,
            uploadFile: {
              select: {
                id: true,
                status: true,
                blobPathname: true,
                uploadRequestId: true,
                expectedByteSize: true,
              },
            },
          },
        },
      },
    });
    for (const revision of rows) {
      for (const rep of revision.representations) {
        const role: DeletionFilePreviewDto["role"] = rep.isVectorMaster
          ? "vector"
          : rep.isPrimary
            ? "primary"
            : rep.storageType === "EXTERNAL_URL"
              ? "external"
              : "format";
        if (rep.storageType === "EXTERNAL_URL") {
          externalFilePreviews.push({
            representationId: rep.id,
            revisionId: revision.id,
            assetId: entity.id,
            fileName: rep.sourceFilename ?? rep.label ?? rep.externalUrl ?? "External reference",
            format: rep.format,
            role,
            external: true,
            privateObject: false,
            bytes: "0",
          });
          continue;
        }
        const file = rep.uploadFile;
        if (
          !file ||
          !rep.uploadFileId ||
          !rep.blobPathname ||
          file.status !== "ATTACHED" ||
          file.blobPathname !== rep.blobPathname
        ) {
          blockers.push({
            code: "OWNERSHIP_UNPROVABLE",
            message: `Representation ${rep.id} on asset ${entity.id} does not have one ATTACHED verified upload file with a matching recorded path. Permanent deletion is blocked.`,
            entityType: "ASSET",
            entityId: entity.id,
            href: entityHref("ASSET", entity.id),
          });
          continue;
        }
        // A pathname alone cannot identify an immutable object across stores.
        if (storeIdentity.endsWith("unconfigured")) {
          blockers.push({
            code: "STORAGE_UNCONFIGURED",
            message:
              "The private blob store is not configured. Object ownership and cleanup cannot be proven.",
            entityType: "ASSET",
            entityId: entity.id,
          });
        } else {
          blockers.push({
            code: "OWNERSHIP_UNPROVABLE",
            message:
              "Private file deletion is blocked until store and object identity can be verified.",
            entityType: "ASSET",
            entityId: entity.id,
          });
        }
        files.push({
          uploadFileId: file.id,
          representationId: rep.id,
          revisionId: revision.id,
          assetId: entity.id,
          fileName: rep.sourceFilename ?? rep.label ?? "Private file",
          format: rep.format,
          role,
          blobPathname: rep.blobPathname,
          byteSize: rep.byteSize ?? file.expectedByteSize,
        });
      }
    }
  }

  // One claim per private object and per upload file row; a shared object or a
  // double-claimed upload file is never deletable.
  const seenPaths = new Set<string>();
  const seenUploadFileIds = new Set<string>();
  for (const file of files) {
    if (seenUploadFileIds.has(file.uploadFileId)) {
      blockers.push({
        code: "SHARED_UPLOAD_FILE",
        message: `Upload file ${file.uploadFileId} is claimed by more than one representation of this selection. Resolve the duplicate attachment first.`,
      });
    }
    seenUploadFileIds.add(file.uploadFileId);

    const key = `${storeIdentity}:${file.blobPathname}`;
    if (seenPaths.has(key)) {
      blockers.push({
        code: "SHARED_OBJECT",
        message:
          "Two representations claim the same private object. Shared ownership is not deletable.",
      });
    }
    seenPaths.add(key);
    const claim = await tx.deletionObject.findUnique({
      where: { storeIdentity_blobPathname: { storeIdentity, blobPathname: file.blobPathname } },
      select: { id: true, state: true },
    });
    if (claim && claim.state !== "VERIFIED") {
      blockers.push({
        code: "CLEANUP_CLAIMED",
        message:
          "This private object already has a pending cleanup claim. Resolve it before deleting again.",
      });
    }
  }

  // Relations: internal edges are removed; any outside edge blocks.
  const relationRows = await tx.entityRelation.findMany({
    where: {
      OR: entities.flatMap((e) => [
        { fromEntityType: e.entityType as never, fromEntityId: e.id },
        { toEntityType: e.entityType as never, toEntityId: e.id },
      ]),
    },
  });
  const relationshipRemovals: DeletionPlan["relationshipRemovals"] = [];
  for (const relation of relationRows) {
    const fromSelected = selectedKeys.has(
      entityKey(relation.fromEntityType, relation.fromEntityId),
    );
    const toSelected = selectedKeys.has(entityKey(relation.toEntityType, relation.toEntityId));
    if (fromSelected && toSelected) {
      relationshipRemovals.push({
        id: relation.id,
        fromEntityType: relation.fromEntityType,
        fromEntityId: relation.fromEntityId,
        toEntityType: relation.toEntityType,
        toEntityId: relation.toEntityId,
        relationType: relation.relationType,
      });
    } else {
      const outside = fromSelected
        ? { type: relation.toEntityType, id: relation.toEntityId }
        : { type: relation.fromEntityType, id: relation.fromEntityId };
      blockers.push({
        code: "OUTSIDE_RELATIONSHIP",
        message: `A ${relation.relationType} relationship links the selection to ${outside.type} ${outside.id}. Unlink it first; deletion never cascades into another record.`,
        entityType: outside.type,
        entityId: outside.id,
        href: (
          ["WORK_ITEM", "CANON_ENTRY", "ASSET", "WEBSITE", "CONTENT_ITEM", "CONTACT"] as string[]
        ).includes(outside.type)
          ? entityHref(outside.type as never, outside.id)
          : undefined,
      });
    }
  }

  // Tag memberships on selected records are removed; Tag rows are preserved.
  const tagMemberships = await tx.entityTag.count({
    where: {
      OR: entities.map((e) => ({ entityType: e.entityType as never, entityId: e.id })),
    },
  });

  // Upload requests targeting a selected asset/revision: open requests block;
  // terminal requests retain a detached historical triple.
  const requestDetachments: DeletionPlan["requestDetachments"] = [];
  for (const entity of entities) {
    if (entity.entityType !== "ASSET") continue;
    const requests = await tx.uploadRequest.findMany({
      where: {
        OR: [
          { targetAssetId: entity.id },
          ...(entity.revisionIds.length > 0
            ? [{ targetRevisionId: { in: entity.revisionIds } }]
            : []),
        ],
      },
      select: {
        id: true,
        status: true,
        expiresAt: true,
        targetAssetId: true,
        targetRevisionId: true,
        targetAssetVersion: true,
      },
    });
    for (const request of requests) {
      if (request.status === "OPEN" && request.expiresAt.getTime() > now.getTime()) {
        blockers.push({
          code: "OPEN_UPLOAD_REQUEST",
          message: `Upload request ${request.id} still targets this asset and is open until ${request.expiresAt.toISOString()}. Revoke the link or cancel the session first.`,
          entityType: "ASSET",
          entityId: entity.id,
        });
        continue;
      }
      if (request.targetAssetId) {
        requestDetachments.push({
          id: request.id,
          targetAssetId: request.targetAssetId,
          targetRevisionId: request.targetRevisionId,
          targetAssetVersion: request.targetAssetVersion ?? entity.version,
        });
      }
    }
  }

  // Logical references in surviving records that point at a deleted file.
  // Only exact representation IDs are matched: a live published URL or a
  // deployed website that serves one of these files must be resolved first.
  for (const entity of entities) {
    if (entity.entityType !== "ASSET") continue;
    const repIds = [...files, ...externalFilePreviews]
      .filter((f) => f.assetId === entity.id)
      .map((f) => f.representationId);
    for (const representationId of repIds) {
      const contentRef = await tx.contentItem.findFirst({
        where: { publishedUrl: { contains: representationId } },
        select: { id: true },
      });
      if (contentRef) {
        blockers.push({
          code: "PUBLISHED_REFERENCE",
          message: `Content item ${contentRef.id} publishes a URL that points at representation ${representationId}. Resolve the live use first.`,
          entityType: "CONTENT_ITEM",
          entityId: contentRef.id,
          href: entityHref("CONTENT_ITEM", contentRef.id),
        });
      }

      const websiteRef = await tx.website.findFirst({
        where: {
          OR: [
            { deploymentUrl: { contains: representationId } },
            { repositoryUrl: { contains: representationId } },
          ],
        },
        select: { id: true },
      });
      if (websiteRef) {
        blockers.push({
          code: "LIVE_REFERENCE",
          message: `Website ${websiteRef.id} still references a URL that points at representation ${representationId}. Resolve the live use first.`,
          entityType: "WEBSITE",
          entityId: websiteRef.id,
          href: entityHref("WEBSITE", websiteRef.id),
        });
      }
    }
  }

  const privateBytes = files.reduce((sum, f) => sum + f.byteSize, BigInt(0));

  return {
    environment: { storeIdentity },
    entities,
    files,
    externalFilePreviews,
    relationshipRemovals,
    tagMemberships,
    requestDetachments,
    blockers,
    privateBytes,
  };
}

function planSnapshot(plan: DeletionPlan, targets: DeletionTarget[]) {
  return {
    environment: plan.environment,
    targets: [...targets]
      .map((t) => ({
        kind: t.kind,
        entityType: t.entityType,
        id: t.id,
        expectedVersion: t.expectedVersion,
      }))
      .sort((a, b) => entityKey(a.entityType, a.id).localeCompare(entityKey(b.entityType, b.id))),
    entities: [...plan.entities]
      .map((e) => ({
        entityType: e.entityType,
        id: e.id,
        version: e.version,
        archivedAt: e.archivedAt?.toISOString() ?? null,
        revisionNumbers: [...e.revisionNumbers].sort((a, b) => a - b),
      }))
      .sort((a, b) => entityKey(a.entityType, a.id).localeCompare(entityKey(b.entityType, b.id))),
    external: [...plan.externalFilePreviews].sort((a, b) =>
      a.representationId.localeCompare(b.representationId),
    ),
    files: [...plan.files]
      .map((f) => ({
        uploadFileId: f.uploadFileId,
        representationId: f.representationId,
        revisionId: f.revisionId,
        assetId: f.assetId,
        role: f.role,
        byteSize: f.byteSize.toString(),
      }))
      .sort((a, b) => a.uploadFileId.localeCompare(b.uploadFileId)),
    relationships: [...plan.relationshipRemovals]
      .map((r) => ({
        id: r.id,
        from: `${r.fromEntityType}:${r.fromEntityId}`,
        to: `${r.toEntityType}:${r.toEntityId}`,
        type: r.relationType,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    tagMemberships: plan.tagMemberships,
    detachments: [...plan.requestDetachments].map((r) => r.id).sort(),
    blockers: plan.blockers.map((b) => b.code).sort(),
  };
}

function toPreviewTarget(entity: ResolvedEntity, plan: DeletionPlan): DeletionTargetPreviewDto {
  const files = plan.files.filter((f) => f.assetId === entity.id && entity.entityType === "ASSET");
  const external = plan.externalFilePreviews.filter((f) => f.assetId === entity.id);
  const bytes = files.reduce((sum, f) => sum + f.byteSize, BigInt(0));
  return {
    entityType: entity.entityType,
    id: entity.id,
    label: entity.label,
    version: entity.version,
    archivedAt: entity.archivedAt?.toISOString() ?? null,
    revisionNumbers: entity.revisionNumbers,
    fileCount: files.length + external.length,
    privateObjectCount: files.length,
    privateBytes: bytes.toString(),
  };
}

function toPreviewDto(
  plan: DeletionPlan,
  targets: DeletionTarget[],
  identity: { operationId: string; proof: string; expiresAt: Date; snapshotDigest: string },
): DeletionPreviewDto {
  const filePreviews: DeletionFilePreviewDto[] = plan.files.map((f) => ({
    representationId: f.representationId,
    revisionId: f.revisionId,
    assetId: f.assetId,
    fileName: f.fileName,
    format: f.format,
    role: f.role,
    external: false,
    privateObject: true,
    bytes: f.byteSize.toString(),
  }));
  return {
    operationId: identity.operationId,
    proof: identity.proof,
    expiresAt: identity.expiresAt.toISOString(),
    snapshotDigest: identity.snapshotDigest,
    environment: plan.environment,
    canConfirm: plan.blockers.length === 0,
    targets: plan.entities.map((e) => toPreviewTarget(e, plan)),
    files: [...filePreviews, ...plan.externalFilePreviews].sort((a, b) =>
      a.representationId.localeCompare(b.representationId),
    ),
    removals: {
      internalRelationships: plan.relationshipRemovals,
      tagMemberships: plan.tagMemberships,
      detachedUploadRequests: plan.requestDetachments.map((r) => ({
        id: r.id,
        status: "TERMINAL",
        historicalTargetAssetId: r.targetAssetId,
        historicalTargetRevisionId: r.targetRevisionId,
        historicalTargetVersion: r.targetAssetVersion,
      })),
    },
    totals: {
      targets: plan.entities.length,
      files: plan.files.length + plan.externalFilePreviews.length,
      privateObjects: plan.files.length,
      privateBytes: plan.privateBytes.toString(),
    },
    blockers: plan.blockers,
    retained:
      "Activity, uploaded receipts, token history, shared tags and one minimal deletion marker are retained. Database backups may contain the deleted rows until the backup retention window ends.",
  };
}

function computedConfirmationDigest(params: {
  sessionDigest: string;
  operationId: string;
  snapshotDigest: string;
  expiresAtIso: string;
  proof: string;
}): string {
  return sha256Hex(
    `campaignos:deletion:${params.sessionDigest}:${params.operationId}:${params.snapshotDigest}:${params.expiresAtIso}:${params.proof}`,
  );
}

// ------------------------------------------------------------
// Durable password-attempt limiter (independent of deletion rollback)
// ------------------------------------------------------------

async function lockAttemptCounterTx(tx: Tx): Promise<{
  sessionDigest: string | null;
  windowStartedAt: Date;
  sessionFailureCount: number;
  overallFailureCount: number;
  lockedUntil: Date | null;
}> {
  const rows = await tx.$queryRaw<
    Array<{
      sessionDigest: string | null;
      windowStartedAt: Date;
      sessionFailureCount: number;
      overallFailureCount: number;
      lockedUntil: Date | null;
    }>
  >`SELECT "sessionDigest", "windowStartedAt", "sessionFailureCount", "overallFailureCount", "lockedUntil"
    FROM "PasswordAttemptCounter" WHERE "id" = 'global' FOR UPDATE`;
  if (rows.length === 0) {
    throw new DeletionError(
      "CONFIGURATION_ERROR",
      "PasswordAttemptCounter is missing; apply migration 20261227130000_lifecycle_archive_and_deletion.",
    );
  }
  return rows[0];
}

async function assertNotRateLimited(sessionDigest: string, now: Date): Promise<void> {
  const prisma = getPrisma();
  const row = await prisma.passwordAttemptCounter.findUnique({ where: { id: "global" } });
  if (!row) return;
  if (row.lockedUntil && row.lockedUntil.getTime() > now.getTime()) {
    throw new DeletionError(
      "RATE_LIMITED",
      `Too many failed attempts. Wait until ${row.lockedUntil.toISOString()} and review the selection again.`,
    );
  }
  const windowActive = now.getTime() - row.windowStartedAt.getTime() <= ATTEMPT_WINDOW_MS;
  if (windowActive) {
    if (row.sessionDigest === sessionDigest && row.sessionFailureCount >= SESSION_FAILURE_LIMIT) {
      throw new DeletionError(
        "RATE_LIMITED",
        "Too many failed attempts for this session. Wait until the window expires.",
      );
    }
    if (row.overallFailureCount >= OVERALL_FAILURE_LIMIT) {
      throw new DeletionError(
        "RATE_LIMITED",
        "Too many failed attempts overall. Wait until the window expires.",
      );
    }
  }
}

async function recordFailedAttempt(sessionDigest: string, now: Date): Promise<void> {
  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    const row = await lockAttemptCounterTx(tx);
    const windowActive = now.getTime() - row.windowStartedAt.getTime() <= ATTEMPT_WINDOW_MS;
    const sameSession = row.sessionDigest === sessionDigest;
    const windowStartedAt = windowActive ? row.windowStartedAt : now;
    const sessionFailureCount = (windowActive && sameSession ? row.sessionFailureCount : 0) + 1;
    const overallFailureCount = (windowActive ? row.overallFailureCount : 0) + 1;
    const lockedUntil =
      sessionFailureCount >= SESSION_FAILURE_LIMIT || overallFailureCount >= OVERALL_FAILURE_LIMIT
        ? new Date(windowStartedAt.getTime() + ATTEMPT_WINDOW_MS)
        : row.lockedUntil;
    await tx.passwordAttemptCounter.update({
      where: { id: "global" },
      data: {
        sessionDigest,
        windowStartedAt,
        sessionFailureCount,
        overallFailureCount,
        lockedUntil,
      },
    });
  });
}

async function resetSessionAttempts(sessionDigest: string): Promise<void> {
  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    const row = await lockAttemptCounterTx(tx);
    if (row.sessionDigest !== sessionDigest) {
      await tx.passwordAttemptCounter.update({
        where: { id: "global" },
        data: { sessionDigest, sessionFailureCount: 0 },
      });
      return;
    }
    await tx.passwordAttemptCounter.update({
      where: { id: "global" },
      data: { sessionFailureCount: 0 },
    });
  });
}

// ------------------------------------------------------------
// Public API
// ------------------------------------------------------------

export async function createDeletionPreview(
  rawInput: unknown,
  sessionDigest: string,
): Promise<ServiceResult<DeletionPreviewDto>> {
  const parsed = DeletionPreviewInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  const targets = parsed.data.targets;
  const now = new Date();

  try {
    const prisma = getPrisma();
    const plan = await prisma.$transaction((tx) => buildDeletionPlanTx(tx, targets, now), {
      isolationLevel: "RepeatableRead",
      maxWait: 15000,
      timeout: 30000,
    });

    const snapshotDigest = computeSnapshotDigest(planSnapshot(plan, targets));
    const operationId = `dop_${randomBytes(16).toString("hex")}`;
    const proof = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + DELETION_CONFIRMATION_TTL_MS);

    if (plan.blockers.length > 0) {
      // Do not persist confirmation state for a blocked review.
      return ok(
        toPreviewDto(plan, targets, { operationId: "", proof: "", expiresAt, snapshotDigest }),
      );
    }

    const confirmationDigest = computedConfirmationDigest({
      sessionDigest,
      operationId,
      snapshotDigest,
      expiresAtIso: expiresAt.toISOString(),
      proof,
    });

    await prisma.$transaction(async (tx) => {
      await acquireLifecycleGuard(tx, "update");
      await tx.deletionOperation.create({
        data: {
          id: operationId,
          sessionDigest,
          confirmationDigest,
          expiresAt,
          request: { targets } as Prisma.InputJsonValue,
          snapshotDigest,
          state: "REVIEWED",
        },
      });
    });

    return ok(toPreviewDto(plan, targets, { operationId, proof, expiresAt, snapshotDigest }));
  } catch (error) {
    if (error instanceof DeletionError)
      return fail(
        error.code === "RATE_LIMITED" ? "RATE_LIMITED" : "CONFIGURATION_ERROR",
        error.message,
      );
    return handleServiceError(error);
  }
}

function expectedPhrase(targetCount: number): string {
  return targetCount === 1 ? "DELETE" : `DELETE ${targetCount}`;
}

export async function confirmDeletion(
  rawInput: unknown,
  sessionDigest: string,
): Promise<ServiceResult<DeletionOperationResultDto>> {
  const parsed = DeletionConfirmInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  const input = parsed.data;
  const now = new Date();

  try {
    const prisma = getPrisma();
    const operation = await prisma.deletionOperation.findUnique({
      where: { id: input.operationId },
    });
    if (!operation) return fail("NOT_FOUND", "Deletion operation not found.");

    // Idempotent replay of a committed operation for the same session/proof.
    if (operation.state === "COMMITTED") {
      const expected = computedConfirmationDigest({
        sessionDigest,
        operationId: operation.id,
        snapshotDigest: operation.snapshotDigest,
        expiresAtIso: operation.expiresAt.toISOString(),
        proof: input.proof,
      });
      if (operation.sessionDigest === sessionDigest && expected === operation.confirmationDigest) {
        const result = operation.result as unknown as DeletionOperationResultDto | null;
        if (result) return ok({ ...result, duplicate: true });
      }
      return fail(
        "CONFIRMATION_INVALID",
        "This operation already has a different recorded outcome.",
      );
    }

    if (operation.state !== "REVIEWED") {
      return fail(
        "CONFIRMATION_INVALID",
        "This review is no longer confirmable. Start a fresh review.",
      );
    }
    if (operation.sessionDigest !== sessionDigest) {
      return fail("CONFIRMATION_INVALID", "This review belongs to a different session.");
    }
    if (operation.expiresAt.getTime() <= now.getTime()) {
      await prisma.deletionOperation.updateMany({
        where: { id: operation.id, state: "REVIEWED" },
        data: { state: "INVALIDATED", cancelledAt: now },
      });
      return fail("CONFIRMATION_INVALID", "This review expired. Start a fresh review.");
    }

    const request = operation.request as { targets?: DeletionTarget[] };
    const targets = request.targets ?? [];
    const phrase = expectedPhrase(targets.length);
    if (input.phrase.trim() !== phrase) {
      return fail("CONFIRMATION_INVALID", `Type exactly ${phrase} to confirm.`);
    }
    if (!input.agreeToAllEffects) {
      return fail("CONFIRMATION_INVALID", "Explicit agreement to every listed effect is required.");
    }

    const expectedDigest = computedConfirmationDigest({
      sessionDigest,
      operationId: operation.id,
      snapshotDigest: operation.snapshotDigest,
      expiresAtIso: operation.expiresAt.toISOString(),
      proof: input.proof,
    });
    if (expectedDigest !== operation.confirmationDigest) {
      return fail("CONFIRMATION_INVALID", "The confirmation proof is invalid.");
    }

    await assertNotRateLimited(sessionDigest, now);
    if (!passwordMatches(input.password)) {
      await recordFailedAttempt(sessionDigest, now);
      return fail(
        "CONFIRMATION_INVALID",
        "Password verification failed. The attempt was recorded.",
      );
    }
    await resetSessionAttempts(sessionDigest);

    const result = await prisma.$transaction(
      async (tx) => {
        await acquireLifecycleGuard(tx, "update");

        const locked = await tx.deletionOperation.findUnique({ where: { id: operation.id } });
        if (!locked || locked.state !== "REVIEWED") {
          throw new DeletionError(
            "CONFIRMATION_INVALID",
            "The review changed before confirmation.",
          );
        }
        if (locked.expiresAt.getTime() <= new Date().getTime()) {
          throw new DeletionError(
            "CONFIRMATION_INVALID",
            "The review expired while waiting for the lock.",
          );
        }

        const plan = await buildDeletionPlanTx(tx, targets, new Date());
        const freshDigest = computeSnapshotDigest(planSnapshot(plan, targets));
        if (freshDigest !== locked.snapshotDigest || plan.blockers.length > 0) {
          await tx.deletionOperation.update({
            where: { id: locked.id },
            data: { state: "INVALIDATED", cancelledAt: new Date() },
          });
          return null; // Commit INVALIDATED before reporting the rejected confirmation.
        }

        // 1. Remove only reviewed internal edges between selected records.
        if (plan.relationshipRemovals.length > 0) {
          await tx.entityRelation.deleteMany({
            where: { id: { in: plan.relationshipRemovals.map((r) => r.id) } },
          });
        }

        // 2. Remove selected tag memberships; shared Tag rows survive.
        if (plan.entities.length > 0) {
          await tx.entityTag.deleteMany({
            where: {
              OR: plan.entities.map((e) => ({ entityType: e.entityType as never, entityId: e.id })),
            },
          });
        }

        // 3. Detach terminal upload requests as one consistent triple.
        for (const detach of plan.requestDetachments) {
          await tx.uploadRequest.update({
            where: { id: detach.id },
            data: {
              targetAssetId: null,
              targetRevisionId: null,
              targetAssetVersion: null,
              detachedTargetAssetId: detach.targetAssetId,
              detachedTargetRevisionId: detach.targetRevisionId,
              detachedTargetAssetVersion: detach.targetAssetVersion,
              detachedAt: new Date(),
            },
          });
        }

        // 4. Minimal markers + seed-identity suppression digests.
        for (const entity of plan.entities) {
          const suppressionKey = suppressionKeyFor(entity.entityType, entity.suppressionIdentity);
          let keyToUse: string | null = suppressionKey;
          if (suppressionKey) {
            const existing = await tx.deletionMarker.findUnique({
              where: { suppressionKey },
              select: { id: true },
            });
            if (existing) keyToUse = null;
          }
          await tx.deletionMarker.create({
            data: {
              entityType: entity.entityType as never,
              entityId: entity.id,
              suppressionKey: keyToUse,
              operationId: locked.id,
            },
          });
        }

        // 5. Delete files before their parents, guarding on observed versions.
        const assetEntities = plan.entities.filter((e) => e.entityType === "ASSET");
        for (const entity of assetEntities) {
          const repIds = [...plan.files, ...plan.externalFilePreviews]
            .filter((f) => f.assetId === entity.id)
            .map((f) => f.representationId);
          if (repIds.length > 0) {
            await tx.assetRepresentation.deleteMany({ where: { id: { in: repIds } } });
          }
          await tx.assetRevision.deleteMany({ where: { assetId: entity.id } });
          const deleted = await tx.asset.deleteMany({
            where: { id: entity.id, version: entity.version, archivedAt: { not: null } },
          });
          if (deleted.count !== 1) {
            throw new DeletionError(
              "VERSION_CONFLICT",
              `Asset ${entity.id} changed before deletion.`,
            );
          }
        }

        for (const entity of plan.entities) {
          if (entity.entityType === "ASSET") continue;
          const count =
            entity.entityType === "CAMPAIGN_MEMORY"
              ? (
                  await tx.campaignMemory.deleteMany({
                    where: { id: entity.id, version: entity.version, status: "ARCHIVED" },
                  })
                ).count
              : entity.entityType === "WORK_ITEM"
                ? (
                    await tx.workItem.deleteMany({
                      where: { id: entity.id, version: entity.version, archivedAt: { not: null } },
                    })
                  ).count
                : entity.entityType === "CANON_ENTRY"
                  ? (
                      await tx.canonEntry.deleteMany({
                        where: {
                          id: entity.id,
                          version: entity.version,
                          archivedAt: { not: null },
                        },
                      })
                    ).count
                  : entity.entityType === "WEBSITE"
                    ? (
                        await tx.website.deleteMany({
                          where: {
                            id: entity.id,
                            version: entity.version,
                            archivedAt: { not: null },
                          },
                        })
                      ).count
                    : entity.entityType === "CONTENT_ITEM"
                      ? (
                          await tx.contentItem.deleteMany({
                            where: {
                              id: entity.id,
                              version: entity.version,
                              archivedAt: { not: null },
                            },
                          })
                        ).count
                      : (
                          await tx.contact.deleteMany({
                            where: {
                              id: entity.id,
                              version: entity.version,
                              archivedAt: { not: null },
                            },
                          })
                        ).count;
          if (count !== 1) {
            throw new DeletionError(
              "VERSION_CONFLICT",
              `${TYPE_LABEL[entity.entityType]} ${entity.id} changed before deletion.`,
            );
          }
        }

        // 6. Retain request rows and non-owned files; discard owned attachments.
        if (plan.files.length > 0) {
          await tx.uploadFile.updateMany({
            where: { id: { in: plan.files.map((f) => f.uploadFileId) }, status: "ATTACHED" },
            data: { status: "DISCARDED", deletedAt: null },
          });
        }

        // 7. Persist exact pending private-object work before any provider call.
        if (plan.files.length > 0) {
          await tx.deletionObject.createMany({
            data: plan.files.map((file) => ({
              operationId: locked.id,
              uploadFileId: file.uploadFileId,
              representationId: file.representationId,
              assetId: file.assetId,
              storeIdentity: plan.environment.storeIdentity,
              blobPathname: file.blobPathname,
              expectedByteSize: file.byteSize,
              identityEvidence: {
                source: "ATTACHED_VERIFIED_UPLOAD_FILE",
                representationId: file.representationId,
                assetRevisionId: file.revisionId,
              } as Prisma.InputJsonValue,
              state: "PENDING",
            })),
          });
        }

        // 8. Minimal immutable audit per removed record.
        for (const entity of plan.entities) {
          await createActivityTx(tx, {
            entityType: entity.entityType as never,
            entityId: entity.id,
            action: "PERMANENTLY_DELETED",
            summary: `Permanently deleted ${TYPE_LABEL[entity.entityType]} after human confirmation.`,
            source: "admin" as Source,
            metadata: {
              operationId: locked.id,
              previousVersion: entity.version,
              fileCount: plan.files.filter((f) => f.assetId === entity.id).length,
              privateBytes: plan.files
                .filter((f) => f.assetId === entity.id)
                .reduce((sum, f) => sum + f.byteSize, BigInt(0))
                .toString(),
            },
          });
        }

        const result: DeletionOperationResultDto = {
          operationId: locked.id,
          state: "COMMITTED",
          committedAt: new Date().toISOString(),
          removedTargets: plan.entities.length,
          removedFiles: plan.files.length,
          pendingCleanup: plan.files.length,
          bytesRemoved: "0",
          bytesPending: plan.privateBytes.toString(),
          duplicate: false,
        };

        await tx.deletionOperation.update({
          where: { id: locked.id },
          data: {
            state: "COMMITTED",
            committedAt: new Date(),
            result: result as unknown as Prisma.InputJsonValue,
          },
        });

        return result;
      },
      { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 60000 },
    );

    if (result === null)
      return fail(
        "CONFIRMATION_INVALID",
        "The reviewed selection changed or a new blocker appeared. Nothing was deleted. Start a fresh review.",
      );
    return ok(result);
  } catch (error) {
    if (error instanceof DeletionError) {
      if (error.code === "CONFIRMATION_INVALID") return fail("CONFIRMATION_INVALID", error.message);
      if (error.code === "VERSION_CONFLICT") return fail("VERSION_CONFLICT", error.message);
      if (error.code === "RATE_LIMITED") return fail("RATE_LIMITED", error.message);
      return fail("INTERNAL_ERROR", error.message);
    }
    return handleServiceError(error);
  }
}

export async function cancelDeletion(
  rawInput: unknown,
  sessionDigest: string,
): Promise<ServiceResult<{ operationId: string; state: "CANCELLED" | "COMMITTED" }>> {
  const parsed = DeletionGetInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  try {
    const prisma = getPrisma();
    const result = await prisma.$transaction(async (tx) => {
      await acquireLifecycleGuard(tx, "update");
      const op = await tx.deletionOperation.findUnique({ where: { id: parsed.data.operationId } });
      if (!op || op.sessionDigest !== sessionDigest) {
        throw new DeletionError("NOT_FOUND", "Deletion operation not found for this session.");
      }
      if (op.state !== "REVIEWED") {
        return {
          operationId: op.id,
          state: op.state === "COMMITTED" ? "COMMITTED" : "CANCELLED",
        } as const;
      }
      await tx.deletionOperation.update({
        where: { id: op.id },
        data: { state: "CANCELLED", cancelledAt: new Date() },
      });
      return { operationId: op.id, state: "CANCELLED" } as const;
    });
    return ok(result);
  } catch (error) {
    if (error instanceof DeletionError) return fail("NOT_FOUND", error.message);
    return handleServiceError(error);
  }
}

export async function getDeletionOperation(
  rawInput: unknown,
  sessionDigest: string,
): Promise<ServiceResult<DeletionOperationResultDto>> {
  const parsed = DeletionGetInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  try {
    const prisma = getPrisma();
    const op = await prisma.deletionOperation.findUnique({
      where: { id: parsed.data.operationId },
    });
    if (!op || op.sessionDigest !== sessionDigest) {
      return fail("NOT_FOUND", "Deletion operation not found for this session.");
    }
    const result = (op.result as unknown as DeletionOperationResultDto | null) ?? {
      operationId: op.id,
      state: op.state,
      committedAt: op.committedAt?.toISOString() ?? null,
      removedTargets: 0,
      removedFiles: 0,
      pendingCleanup: 0,
      bytesRemoved: "0",
      bytesPending: "0",
      duplicate: false,
    };
    return ok({ ...result, state: op.state });
  } catch (error) {
    return handleServiceError(error);
  }
}

/** Legacy claims lack immutable object identity. Never delete by pathname alone. */
export async function retryDeletionCleanup(
  rawInput: unknown,
): Promise<ServiceResult<{ operationId: string; processed: number; remaining: number }>> {
  const parsed = DeletionGetInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  const { operationId } = parsed.data;
  try {
    const operation = await getPrisma().deletionOperation.findUnique({
      where: { id: operationId },
      select: {
        state: true,
        objects: { where: { state: { not: "VERIFIED" } }, take: 1, select: { id: true } },
      },
    });
    if (!operation) return fail("NOT_FOUND", "Deletion operation not found.");
    if (operation.state !== "COMMITTED") {
      return fail("CONFIRMATION_INVALID", "Only a committed deletion has file cleanup to retry.");
    }
    if (operation.objects.length) {
      return fail(
        "STORAGE_UNAVAILABLE",
        "Cleanup blocked. Store and object identity cannot be verified.",
      );
    }
    return ok({ operationId, processed: 0, remaining: 0 });
  } catch (error) {
    return handleServiceError(error);
  }
}

/** Returns a filter fragment excluding operation-owned pending/discarded files. */
export async function operationOwnedUploadFileIds(): Promise<string[]> {
  const prisma = getPrisma();
  const rows = await prisma.deletionObject.findMany({
    where: { state: { not: "VERIFIED" } },
    select: { uploadFileId: true },
  });
  return rows.map((r) => r.uploadFileId);
}
