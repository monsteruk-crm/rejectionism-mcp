import "server-only";
import { Prisma } from "@/app/generated/prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ok, fail, handleServiceError, ServiceResult } from "./results";
import { createActivityTx } from "./activity";
import type { MutationSource } from "./schemas";
import type { CampaignEntityType } from "./tag-schemas";
import {
  BulkLifecycleInputSchema,
  BulkLifecycleResult,
  LifecycleActionInputSchema,
  LifecycleEntityType,
  LifecycleResult,
  LifecycleTarget,
} from "./lifecycle-schemas";

/**
 * Shared archive/restore services (ADR 0008). Both Admin Server Actions and MCP
 * tools call these functions; there is no second implementation.
 *
 * Concurrency contract
 * --------------------
 * Every lifecycle transaction takes a transaction-scoped lock on the singleton
 * `LifecycleGuard` row as its first statement. Ordinary writers take `FOR
 * SHARE`; archive, restore and permanent deletion take `FOR UPDATE`. A
 * round-trip is never upgraded mid-transaction, and protected state is re-read
 * after the lock. This small-app trade-off serialises lifecycle transitions
 * against ordinary edits without introducing a queue service.
 *
 * Exactly one Activity row is written per real transition. A matching repeat
 * returns `changed: false` and writes nothing. A stale expected version is
 * `VERSION_CONFLICT`. Failed writes throw through the transaction so nothing
 * partially applies.
 */

type Tx = Prisma.TransactionClient;
export type GuardMode = "share" | "update";

export type LifecycleErrorCode =
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "RETIRED_ID"
  | "ARCHIVED_LOCKED"
  | "ASSET_UPLOAD_OPEN"
  | "GUARD_MISSING";

export class LifecycleError extends Error {
  constructor(
    public readonly code: LifecycleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "LifecycleError";
  }
}

interface LifecycleRow {
  id: string;
  archivedAt: Date | null;
  version: number;
  label: string;
}

const LIFECYCLE_TYPES: readonly LifecycleEntityType[] = [
  "WORK_ITEM",
  "CANON_ENTRY",
  "ASSET",
  "WEBSITE",
  "CONTENT_ITEM",
  "CONTACT",
];

export function isLifecycleEntityType(value: string): value is LifecycleEntityType {
  return (LIFECYCLE_TYPES as readonly string[]).includes(value);
}

/**
 * Acquires the singleton guard row lock as the first statement of a
 * transaction. With `share`, ordinary writers can proceed concurrently but
 * block while a lifecycle/deletion transaction holds `update`.
 */
export async function acquireLifecycleGuard(tx: Tx, mode: GuardMode): Promise<void> {
  const rows =
    mode === "update"
      ? await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "LifecycleGuard" WHERE "id" = 'global' FOR UPDATE
        `
      : await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "LifecycleGuard" WHERE "id" = 'global' FOR SHARE
        `;
  if (rows.length === 0) {
    throw new LifecycleError(
      "GUARD_MISSING",
      "LifecycleGuard row is missing; apply migration 20261227130000_lifecycle_archive_and_deletion.",
    );
  }
}

async function loadLifecycleRowTx(
  tx: Tx,
  entityType: LifecycleEntityType,
  id: string,
): Promise<LifecycleRow | null> {
  switch (entityType) {
    case "WORK_ITEM": {
      const row = await tx.workItem.findUnique({
        where: { id },
        select: { id: true, title: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.title, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    case "CANON_ENTRY": {
      const row = await tx.canonEntry.findUnique({
        where: { id },
        select: { id: true, key: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.key, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    case "ASSET": {
      const row = await tx.asset.findUnique({
        where: { id },
        select: { id: true, name: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.name, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    case "WEBSITE": {
      const row = await tx.website.findUnique({
        where: { id },
        select: { id: true, name: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.name, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    case "CONTENT_ITEM": {
      const row = await tx.contentItem.findUnique({
        where: { id },
        select: { id: true, title: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.title, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    case "CONTACT": {
      const row = await tx.contact.findUnique({
        where: { id },
        select: { id: true, name: true, archivedAt: true, version: true },
      });
      return row
        ? { id: row.id, label: row.name, archivedAt: row.archivedAt, version: row.version }
        : null;
    }
    default: {
      const exhaustive: never = entityType;
      throw new Error(`Unsupported lifecycle entity type: ${String(exhaustive)}`);
    }
  }
}

/**
 * Compare-and-set archive/restore. The predicate pins ID, expected version and
 * the prior lifecycle value, so a concurrent write cannot be silently
 * overwritten. Returns the persisted version.
 */
async function setArchivedTx(
  tx: Tx,
  entityType: LifecycleEntityType,
  id: string,
  expectedVersion: number,
  nextArchivedAt: Date | null,
): Promise<number> {
  const predicate = { id, version: expectedVersion };
  const data = { archivedAt: nextArchivedAt, version: expectedVersion + 1 };
  const where =
    nextArchivedAt === null
      ? { ...predicate, archivedAt: { not: null } }
      : { ...predicate, archivedAt: null };

  let count = 0;
  switch (entityType) {
    case "WORK_ITEM":
      count = (await tx.workItem.updateMany({ where, data })).count;
      break;
    case "CANON_ENTRY":
      count = (await tx.canonEntry.updateMany({ where, data })).count;
      break;
    case "ASSET":
      count = (await tx.asset.updateMany({ where, data })).count;
      break;
    case "WEBSITE":
      count = (await tx.website.updateMany({ where, data })).count;
      break;
    case "CONTENT_ITEM":
      count = (await tx.contentItem.updateMany({ where, data })).count;
      break;
    case "CONTACT":
      count = (await tx.contact.updateMany({ where, data })).count;
      break;
    default: {
      const exhaustive: never = entityType;
      throw new Error(`Unsupported lifecycle entity type: ${String(exhaustive)}`);
    }
  }
  if (count === 0) {
    throw new LifecycleError("VERSION_CONFLICT", "The record changed before it could be updated.");
  }
  return expectedVersion + 1;
}

const TYPE_LABEL: Record<LifecycleEntityType, string> = {
  WORK_ITEM: "work item",
  CANON_ENTRY: "canon entry",
  ASSET: "asset",
  WEBSITE: "website",
  CONTENT_ITEM: "content item",
  CONTACT: "contact",
};

/**
 * An asset cannot be archived while a contributor link or internal upload
 * session targets it (or any of its revisions) and is still OPEN and
 * unexpired. The caller must revoke/cancel first; restore never reopens them.
 */
export async function assertAssetArchiveAllowedTx(
  tx: Tx,
  assetId: string,
  now: Date,
): Promise<void> {
  const open = await tx.uploadRequest.findFirst({
    where: {
      status: "OPEN",
      expiresAt: { gt: now },
      OR: [{ targetAssetId: assetId }, { targetRevision: { assetId } }],
    },
    select: { id: true, purpose: true },
  });
  if (open) {
    const kind =
      open.purpose === "ADMIN_INTERNAL" ? "internal upload session" : "contributor upload link";
    throw new LifecycleError(
      "ASSET_UPLOAD_OPEN",
      `Asset ${assetId} has an open ${kind} (${open.id}). Revoke the link or cancel the session, then archive again.`,
    );
  }
}

/**
 * Throws when the six-register entity is archived. Call this after acquiring
 * the guard and re-reading the row, before any ordinary edit, attachment,
 * version change or decision-driven Canon mutation.
 */
export async function assertEntityEditableTx(
  tx: Tx,
  entityType: LifecycleEntityType,
  id: string,
): Promise<void> {
  const row = await loadLifecycleRowTx(tx, entityType, id);
  if (!row) {
    throw new LifecycleError("NOT_FOUND", `${TYPE_LABEL[entityType]} ${id} not found.`);
  }
  if (row.archivedAt !== null) {
    throw new LifecycleError(
      "ARCHIVED_LOCKED",
      `${TYPE_LABEL[entityType]} ${id} is archived. Restore it before editing or linking to it.`,
    );
  }
}

export async function assertIdAvailableTx(
  tx: Tx,
  entityType: "ASSET" | "WORK_ITEM",
  entityId: string,
) {
  await acquireLifecycleGuard(tx, "share");
  const retired = await tx.deletionMarker.findUnique({
    where: { entityType_entityId: { entityType, entityId } },
    select: { id: true },
  });
  if (retired)
    throw new LifecycleError(
      "RETIRED_ID",
      "This ID was permanently retired. Choose a different ID.",
    );
}

/**
 * Lifecycle-aware variant for polymorphic endpoints. Memories and Decisions do
 * not use archivedAt and are unaffected.
 */
export async function assertRefEditableTx(
  tx: Tx,
  entityType: CampaignEntityType,
  id: string,
): Promise<void> {
  if (!isLifecycleEntityType(entityType)) return;
  await assertEntityEditableTx(tx, entityType, id);
}

export interface ApplyLifecycleOptions {
  archive: boolean;
  source: MutationSource;
  now: Date;
}

/**
 * Applies one transition inside the caller's already-locked transaction.
 * Callers must have acquired the guard FOR UPDATE and re-read the row set.
 */
export async function applyLifecycleChangeTx(
  tx: Tx,
  target: LifecycleTarget,
  options: ApplyLifecycleOptions,
): Promise<LifecycleResult> {
  const { archive, source, now } = options;
  const row = await loadLifecycleRowTx(tx, target.entityType, target.id);
  if (!row) {
    throw new LifecycleError(
      "NOT_FOUND",
      `${TYPE_LABEL[target.entityType]} ${target.id} not found.`,
    );
  }

  const alreadyInState = archive ? row.archivedAt !== null : row.archivedAt === null;
  if (alreadyInState) {
    if (row.version !== target.expectedVersion) {
      throw new LifecycleError(
        "VERSION_CONFLICT",
        `${TYPE_LABEL[target.entityType]} ${target.id} is already ${archive ? "archived" : "current"} at version ${row.version}, not ${target.expectedVersion}.`,
      );
    }
    return {
      entityType: target.entityType,
      id: row.id,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      version: row.version,
      changed: false,
    };
  }

  if (row.version !== target.expectedVersion) {
    throw new LifecycleError(
      "VERSION_CONFLICT",
      `${TYPE_LABEL[target.entityType]} ${target.id} is at version ${row.version}, not ${target.expectedVersion}.`,
    );
  }

  if (archive && target.entityType === "ASSET") {
    await assertAssetArchiveAllowedTx(tx, target.id, now);
  }

  const nextVersion = await setArchivedTx(
    tx,
    target.entityType,
    target.id,
    target.expectedVersion,
    archive ? now : null,
  );

  await createActivityTx(tx, {
    entityType: target.entityType,
    entityId: target.id,
    action: archive ? "ARCHIVED" : "RESTORED",
    summary: `${archive ? "Archived" : "Restored"} ${TYPE_LABEL[target.entityType]}: ${row.label}`,
    source,
    metadata: {
      entityType: target.entityType,
      previousVersion: target.expectedVersion,
      newVersion: nextVersion,
      previousArchivedAt: row.archivedAt?.toISOString() ?? null,
      archivedAt: archive ? now.toISOString() : null,
    },
  });

  return {
    entityType: target.entityType,
    id: target.id,
    archivedAt: archive ? now.toISOString() : null,
    version: nextVersion,
    changed: true,
  };
}

export function mapLifecycleError(error: unknown): ServiceResult<never> | null {
  if (error instanceof LifecycleError) {
    if (error.code === "NOT_FOUND") return fail("NOT_FOUND", error.message);
    if (error.code === "VERSION_CONFLICT") return fail("VERSION_CONFLICT", error.message);
    if (error.code === "RETIRED_ID") return fail("ALREADY_EXISTS", error.message);
    if (error.code === "ARCHIVED_LOCKED") return fail("LIFECYCLE_BLOCKED", error.message);
    if (error.code === "ASSET_UPLOAD_OPEN") return fail("LIFECYCLE_BLOCKED", error.message);
    return fail("CONFIGURATION_ERROR", error.message);
  }
  return null;
}

const LIFECYCLE_TRANSACTION_OPTIONS = {
  isolationLevel: "ReadCommitted" as const,
  maxWait: 15000,
  timeout: 30000,
};

async function runSingle(
  rawInput: unknown,
  archive: boolean,
  source: MutationSource,
): Promise<ServiceResult<LifecycleResult>> {
  const parsed = LifecycleActionInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  const target = parsed.data;
  const now = new Date();

  try {
    const prisma = getPrisma();
    const result = await prisma.$transaction(async (tx) => {
      await acquireLifecycleGuard(tx, "update");
      return applyLifecycleChangeTx(tx, target, { archive, source, now });
    }, LIFECYCLE_TRANSACTION_OPTIONS);
    return ok(result);
  } catch (error) {
    const mapped = mapLifecycleError(error);
    if (mapped) return mapped;
    return handleServiceError(error);
  }
}

export async function archiveEntity(
  rawInput: unknown,
  source: MutationSource = "admin",
): Promise<ServiceResult<LifecycleResult>> {
  return runSingle(rawInput, true, source);
}

export async function restoreEntity(
  rawInput: unknown,
  source: MutationSource = "admin",
): Promise<ServiceResult<LifecycleResult>> {
  return runSingle(rawInput, false, source);
}

/**
 * One transaction for the whole explicit set. Every target is prevalidated
 * under the update lock before the first write; any failure rolls the batch
 * back and reports per-target success only after commit.
 */
async function runBulk(
  rawInput: unknown,
  archive: boolean,
  source: MutationSource,
): Promise<ServiceResult<BulkLifecycleResult>> {
  const parsed = BulkLifecycleInputSchema.safeParse(rawInput);
  if (!parsed.success) return handleServiceError(parsed.error);
  const now = new Date();

  // Fixed order: entity type, then ID. Deterministic and deadlock-free.
  const ordered = [...parsed.data.targets].sort((a, b) => {
    const typeCmp = a.entityType.localeCompare(b.entityType);
    return typeCmp !== 0 ? typeCmp : a.id.localeCompare(b.id);
  });

  try {
    const prisma = getPrisma();
    const results = await prisma.$transaction(async (tx) => {
      await acquireLifecycleGuard(tx, "update");

      // Prevalidate the entire set before any write.
      for (const target of ordered) {
        const row = await loadLifecycleRowTx(tx, target.entityType, target.id);
        if (!row) {
          throw new LifecycleError(
            "NOT_FOUND",
            `${TYPE_LABEL[target.entityType]} ${target.id} not found.`,
          );
        }
        const alreadyInState = archive ? row.archivedAt !== null : row.archivedAt === null;
        if (!alreadyInState && row.version !== target.expectedVersion) {
          throw new LifecycleError(
            "VERSION_CONFLICT",
            `${TYPE_LABEL[target.entityType]} ${target.id} is at version ${row.version}, not ${target.expectedVersion}.`,
          );
        }
        if (archive && target.entityType === "ASSET") {
          await assertAssetArchiveAllowedTx(tx, target.id, now);
        }
      }

      const out: LifecycleResult[] = [];
      for (const target of ordered) {
        out.push(await applyLifecycleChangeTx(tx, target, { archive, source, now }));
      }
      return out;
    }, LIFECYCLE_TRANSACTION_OPTIONS);

    return ok({
      results,
      changedCount: results.filter((r) => r.changed).length,
    });
  } catch (error) {
    const mapped = mapLifecycleError(error);
    if (mapped) return mapped;
    return handleServiceError(error);
  }
}

export async function archiveEntities(
  rawInput: unknown,
  source: MutationSource = "admin",
): Promise<ServiceResult<BulkLifecycleResult>> {
  return runBulk(rawInput, true, source);
}

export async function restoreEntities(
  rawInput: unknown,
  source: MutationSource = "admin",
): Promise<ServiceResult<BulkLifecycleResult>> {
  return runBulk(rawInput, false, source);
}
