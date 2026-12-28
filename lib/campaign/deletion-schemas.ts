import "server-only";
import { z } from "zod";
import { NonEmptyString } from "./schemas";

/**
 * Permanent-deletion inputs (ADR 0008). Every target is an explicit typed ID
 * with an observed version. A selection is bounded to 50 targets and never
 * expands from a query, prefix, wildcard or tag. No client path, URL, provider
 * credential, role choice for a parent that is being deleted, or descriptive
 * content is accepted here.
 */

export const DELETION_ENTITY_TYPES = [
  "WORK_ITEM",
  "CANON_ENTRY",
  "ASSET",
  "WEBSITE",
  "CONTENT_ITEM",
  "CONTACT",
  "CAMPAIGN_MEMORY",
] as const;

export const DeletionEntityTypeSchema = z.enum(DELETION_ENTITY_TYPES);
export type DeletionEntityType = z.infer<typeof DeletionEntityTypeSchema>;

export const DeletionTargetSchema = z
  .object({
    kind: z.literal("ENTITY"),
    entityType: DeletionEntityTypeSchema,
    id: NonEmptyString(100),
    expectedVersion: z.coerce.number().int().min(1),
  })
  .strict();
export type DeletionTarget = z.infer<typeof DeletionTargetSchema>;

const DeletionTargetsArray = z.array(DeletionTargetSchema).min(1).max(50);

export const DeletionPreviewInputSchema = z
  .object({
    targets: DeletionTargetsArray,
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const target of value.targets) {
      const key = `${target.entityType}:${target.id}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate deletion target ${key}.`,
          path: ["targets"],
        });
      }
      seen.add(key);
    }
  });
export type DeletionPreviewInput = z.infer<typeof DeletionPreviewInputSchema>;

export const DeletionConfirmInputSchema = z
  .object({
    operationId: NonEmptyString(100),
    proof: z.string().trim().min(32).max(256),
    phrase: z.string().trim().min(1).max(40),
    password: z.string().min(1).max(256),
    /** Explicit agreement is required at the schema boundary, not just in UI. */
    agreeToAllEffects: z.literal(true),
  })
  .strict();
export type DeletionConfirmInput = z.infer<typeof DeletionConfirmInputSchema>;

export const DeletionCancelInputSchema = z.object({ operationId: NonEmptyString(100) }).strict();

export const DeletionRetryInputSchema = z.object({ operationId: NonEmptyString(100) }).strict();

export const DeletionGetInputSchema = z.object({ operationId: NonEmptyString(100) }).strict();

export const DELETION_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

export interface DeletionBlockerDto {
  code: string;
  message: string;
  entityType?: string;
  entityId?: string;
  href?: string;
}

export interface DeletionTargetPreviewDto {
  entityType: DeletionEntityType;
  id: string;
  label: string;
  version: number;
  archivedAt: string | null;
  /** Present for assets: every owned revision. */
  revisionNumbers: number[];
  fileCount: number;
  privateObjectCount: number;
  privateBytes: string;
}

export interface DeletionFilePreviewDto {
  /** Historical IDs only; no private path is ever returned to the browser. */
  representationId: string;
  revisionId: string;
  assetId: string;
  fileName: string;
  format: string | null;
  role: "primary" | "vector" | "format" | "external";
  external: boolean;
  privateObject: boolean;
  bytes: string;
}

export interface DeletionPreviewDto {
  operationId: string;
  /** Opaque single-use proof; only the confirming session receives it. */
  proof: string;
  expiresAt: string;
  snapshotDigest: string;
  environment: { storeIdentity: string };
  canConfirm: boolean;
  targets: DeletionTargetPreviewDto[];
  files: DeletionFilePreviewDto[];
  removals: {
    internalRelationships: Array<{
      id: string;
      fromEntityType: string;
      fromEntityId: string;
      toEntityType: string;
      toEntityId: string;
      relationType: string;
    }>;
    tagMemberships: number;
    detachedUploadRequests: Array<{
      id: string;
      status: string;
      historicalTargetAssetId: string;
      historicalTargetRevisionId: string | null;
      historicalTargetVersion: number;
    }>;
  };
  totals: {
    targets: number;
    files: number;
    privateObjects: number;
    privateBytes: string;
  };
  blockers: DeletionBlockerDto[];
  retained: string;
}

export interface DeletionOperationResultDto {
  operationId: string;
  state: "REVIEWED" | "CANCELLED" | "INVALIDATED" | "COMMITTED";
  committedAt: string | null;
  removedTargets: number;
  removedFiles: number;
  pendingCleanup: number;
  bytesRemoved: string;
  bytesPending: string;
  duplicate: boolean;
}
