import "server-only";
import { z } from "zod";
import { NonEmptyString, ScopeSchema } from "./schemas";

/**
 * Closed lifecycle contract (ADR 0008). Only the six ordinary registers carry a
 * nullable `archivedAt` flag. CampaignMemory keeps its own status/expiry model,
 * Decisions are immutable and superseded explicitly, and revisions,
 * representations, Activity, Tags and relationships have no standalone
 * lifecycle action. Permanent deletion is a separate, human-only path.
 */
export const LIFECYCLE_ENTITY_TYPES = [
  "WORK_ITEM",
  "CANON_ENTRY",
  "ASSET",
  "WEBSITE",
  "CONTENT_ITEM",
  "CONTACT",
] as const;

export const LifecycleEntityTypeSchema = z.enum(LIFECYCLE_ENTITY_TYPES);
export type LifecycleEntityType = z.infer<typeof LifecycleEntityTypeSchema>;

export const LifecycleTargetSchema = z
  .object({
    entityType: LifecycleEntityTypeSchema,
    id: NonEmptyString(100),
    expectedVersion: z.coerce.number().int().min(1),
  })
  .strict();
export type LifecycleTarget = z.infer<typeof LifecycleTargetSchema>;

/** One explicit archive/restore request. */
export const LifecycleActionInputSchema = LifecycleTargetSchema;
export type LifecycleActionInput = z.infer<typeof LifecycleActionInputSchema>;

/**
 * Bounded explicit bulk request. Selection is always an explicit typed list,
 * never a query, prefix, wildcard or tag. Duplicate typed IDs are rejected
 * rather than silently merged so the operator reviews the real set.
 */
export const BulkLifecycleInputSchema = z
  .object({
    targets: z.array(LifecycleTargetSchema).min(1).max(50),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (const target of value.targets) {
      const key = `${target.entityType}:${target.id}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate target ${key}. Remove the duplicate before submitting.`,
          path: ["targets"],
        });
      }
      seen.add(key);
    }
  });
export type BulkLifecycleInput = z.infer<typeof BulkLifecycleInputSchema>;

export const LifecycleResultSchema = z
  .object({
    entityType: LifecycleEntityTypeSchema,
    id: z.string(),
    archivedAt: z.string().nullable(),
    version: z.number().int().min(1),
    changed: z.boolean(),
  })
  .strict();
export type LifecycleResult = z.infer<typeof LifecycleResultSchema>;

export const BulkLifecycleResultSchema = z
  .object({
    results: z.array(LifecycleResultSchema),
    changedCount: z.number().int().min(0),
  })
  .strict();
export type BulkLifecycleResult = z.infer<typeof BulkLifecycleResultSchema>;

export { ScopeSchema };
export type LifecycleScope = z.infer<typeof ScopeSchema>;
