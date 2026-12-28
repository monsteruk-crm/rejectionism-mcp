import "server-only";
import { getPrisma } from "@/lib/prisma";
import { ok, fail, handleServiceError, ServiceResult } from "./results";
import { createActivityTx } from "./activity";
import { acquireLifecycleGuard } from "./lifecycle";
import { SetAssetVectorMasterInputSchema } from "./asset-schemas";
import type { MutationSource } from "./schemas";
import { Prisma } from "@/app/generated/prisma/client";

/**
 * Optional vector-master designation (asset formats addendum section 2).
 *
 * One revision may designate at most one representation as its vector master,
 * entirely independently of `isPrimary`. The designation is a reviewed,
 * additive flag on `AssetRepresentation` with a partial unique index per
 * revision; nothing is inferred from filenames, PDFs, variants, labels or
 * renamed rasters, and no existing SVG is designated automatically.
 *
 * Eligibility for this initial path is a **verified uploaded SVG only**:
 * a private BLOB representation with a server-verified `image/svg+xml` MIME
 * type, an attached upload file, and a verification timestamp. External URL
 * references stay unverified by design, so they cannot hold the role.
 *
 * Concurrency follows the primary pattern: the parent Asset version is the
 * CAS token, a real change increments it exactly once, and a request that
 * matches the current designation is a no-op with no version bump and no
 * Activity entry.
 */

/** Every stored field needed to decide vector-master eligibility. */
export interface VectorMasterCandidate {
  storageType: string;
  mimeType: string | null;
  uploadFileId?: string | null;
  uploadFile?: { status: string; verifiedAt: Date | null } | null;
  byteSize?: bigint | number | null;
}

/**
 * Pure eligibility rule for the vector-master role. Only verified uploaded
 * SVGs qualify; the function never inspects content beyond stored metadata
 * and makes no claim about true vector geometry.
 */
export function isEligibleVectorMasterSource(candidate: VectorMasterCandidate): boolean {
  return (
    candidate.storageType === "BLOB" &&
    candidate.mimeType === "image/svg+xml" &&
    (candidate.uploadFileId ?? null) !== null &&
    candidate.uploadFile?.status === "ATTACHED" &&
    candidate.uploadFile.verifiedAt != null &&
    (candidate.byteSize ?? null) !== null
  );
}

export interface SetAssetVectorMasterResult {
  assetId: string;
  assetVersion: number;
  assetRevisionId: string;
  vectorMasterRepresentationId: string | null;
}

function mapVectorMasterError(error: unknown): ServiceResult<never> {
  const message = error instanceof Error ? error.message : "";

  switch (message) {
    case "NOT_FOUND":
      return fail("NOT_FOUND", "Asset revision not found.");
    case "REPRESENTATION_NOT_FOUND":
      return fail("NOT_FOUND", "Representation not found.");
    case "TARGET_MISMATCH":
      return fail(
        "VALIDATION_ERROR",
        "The representation does not belong to the requested revision.",
        {
          representationId: ["Must belong to assetRevisionId."],
        },
      );
    case "INELIGIBLE_VECTOR_SOURCE":
      return fail(
        "VALIDATION_ERROR",
        "Only a verified uploaded SVG can be designated as the vector master. External links stay unverified.",
        { representationId: ["Requires a verified uploaded image/svg+xml representation."] },
      );
    case "VERSION_CONFLICT":
      return fail("VERSION_CONFLICT", "Version conflict: the asset changed since it was read.");
    case "ARCHIVED_LOCKED":
      return fail("LIFECYCLE_BLOCKED", "This asset is archived. Restore it before changing roles.");
    case "SUPERSEDED_REJECTED":
      return fail(
        "VALIDATION_ERROR",
        "Asset is SUPERSEDED; role changes are rejected until an explicit status update restores it.",
      );
    default:
      if (message.startsWith("Invariant")) {
        return fail(
          "INTERNAL_ERROR",
          "The vector-master designation could not be applied consistently.",
        );
      }
      return handleServiceError(error);
  }
}

export async function setAssetVectorMaster(
  rawInput: unknown,
  source: MutationSource = "admin",
): Promise<ServiceResult<SetAssetVectorMasterResult>> {
  const parsed = SetAssetVectorMasterInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return handleServiceError(parsed.error);
  }

  const input = parsed.data;

  try {
    const prisma = getPrisma();

    const result = await prisma.$transaction(async (tx) => {
      await acquireLifecycleGuard(tx, "share");
      const revision = await tx.assetRevision.findUnique({
        where: { id: input.assetRevisionId },
        select: {
          id: true,
          assetId: true,
          asset: { select: { id: true, status: true, version: true, archivedAt: true } },
        },
      });

      if (!revision) {
        throw new Error("NOT_FOUND");
      }

      const asset = revision.asset;

      if (asset.archivedAt !== null) {
        throw new Error("ARCHIVED_LOCKED");
      }

      if (asset.status === "SUPERSEDED") {
        throw new Error("SUPERSEDED_REJECTED");
      }

      // Stale versions conflict even when the request would be a no-op.
      if (asset.version !== input.expectedVersion) {
        throw new Error("VERSION_CONFLICT");
      }

      let target: { id: string } | null = null;
      if (input.representationId !== null) {
        const candidate = await tx.assetRepresentation.findUnique({
          where: { id: input.representationId },
          select: {
            id: true,
            assetRevisionId: true,
            storageType: true,
            mimeType: true,
            uploadFileId: true,
            uploadFile: { select: { status: true, verifiedAt: true } },
            byteSize: true,
          },
        });

        if (!candidate) {
          throw new Error("REPRESENTATION_NOT_FOUND");
        }
        if (candidate.assetRevisionId !== revision.id) {
          throw new Error("TARGET_MISMATCH");
        }
        if (!isEligibleVectorMasterSource(candidate)) {
          throw new Error("INELIGIBLE_VECTOR_SOURCE");
        }
        target = { id: candidate.id };
      }

      const current = await tx.assetRepresentation.findFirst({
        where: { assetRevisionId: revision.id, isVectorMaster: true },
        select: { id: true },
      });

      if ((current?.id ?? null) === (target?.id ?? null)) {
        // Matching designation: unchanged version and no Activity.
        return {
          assetId: asset.id,
          assetVersion: asset.version,
          assetRevisionId: revision.id,
          vectorMasterRepresentationId: target?.id ?? null,
        };
      }

      const cas = await tx.asset.updateMany({
        where: { id: asset.id, version: input.expectedVersion },
        data: { version: input.expectedVersion + 1 },
      });
      if (cas.count === 0) {
        throw new Error("VERSION_CONFLICT");
      }

      // Clear first so the partial unique index never sees two masters.
      if (current) {
        await tx.assetRepresentation.update({
          where: { id: current.id },
          data: { isVectorMaster: false },
        });
      }
      if (target) {
        await tx.assetRepresentation.update({
          where: { id: target.id },
          data: { isVectorMaster: true },
        });
      } else {
        const remaining = await tx.assetRepresentation.count({
          where: { assetRevisionId: revision.id, isVectorMaster: true },
        });
        if (remaining !== 0) {
          throw new Error("Invariant: vector-master clear left a designation");
        }
      }

      await createActivityTx(tx, {
        entityType: "ASSET",
        entityId: asset.id,
        action: "ASSET_VECTOR_MASTER_CHANGED",
        summary: target ? "Designated revision vector master" : "Cleared revision vector master",
        source,
        metadata: {
          representationId: target?.id ?? null,
          previousRepresentationId: current?.id ?? null,
          revisionId: revision.id,
          oldVersion: input.expectedVersion,
          newVersion: input.expectedVersion + 1,
        },
      });

      return {
        assetId: asset.id,
        assetVersion: input.expectedVersion + 1,
        assetRevisionId: revision.id,
        vectorMasterRepresentationId: target?.id ?? null,
      };
    });

    return ok(result);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      // The per-revision partial unique index rejected a concurrent assignment.
      return fail("VERSION_CONFLICT", "Version conflict: another vector-master change won.");
    }
    return mapVectorMasterError(error);
  }
}

/**
 * Asset IDs whose **latest** revision carries a vector master. Used by the
 * optional list filter; a master on older artwork deliberately does not count.
 * Identifiers come from fixed table and column names in this module, so no
 * caller-supplied SQL fragment is involved.
 */
export async function listAssetIdsWithLatestRevisionVectorMaster(): Promise<string[]> {
  const prisma = getPrisma();
  const rows = await prisma.$queryRaw<Array<{ assetId: string }>>`
    SELECT latest."assetId" AS "assetId"
    FROM (
      SELECT "assetId", MAX("revisionNumber") AS "maxRevisionNumber"
      FROM "AssetRevision"
      GROUP BY "assetId"
    ) AS latest
    JOIN "AssetRevision" AS revision
      ON revision."assetId" = latest."assetId"
     AND revision."revisionNumber" = latest."maxRevisionNumber"
    WHERE EXISTS (
      SELECT 1
      FROM "AssetRepresentation" AS representation
      WHERE representation."assetRevisionId" = revision."id"
        AND representation."isVectorMaster" = true
    )
  `;
  return rows.map((row) => row.assetId);
}
