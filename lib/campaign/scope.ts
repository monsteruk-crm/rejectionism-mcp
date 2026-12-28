import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import type { Scope } from "./schemas";

/**
 * One strict optional visibility scope for the six ordinary registers and
 * global search. `current` (default) excludes archived rows, `archived` shows
 * only archived rows, `all` includes both. Apply it alongside every existing
 * filter BEFORE counts, ordering, distinct, pagination, ranking and limits.
 *
 * Direct ID reads deliberately do not use this helper: an archived record
 * remains readable by ID for inspection and restore.
 */
export function scopeFilter(scope: Scope): Prisma.DateTimeNullableFilter | null | undefined {
  switch (scope) {
    case "current":
      return null;
    case "archived":
      return { not: null };
    case "all":
      return undefined;
    default: {
      const exhaustive: never = scope;
      throw new Error(`Unsupported scope: ${String(exhaustive)}`);
    }
  }
}

/** True when a row lifecycle value is visible in the requested scope. */
export function rowInScope(archivedAt: Date | null, scope: Scope): boolean {
  if (scope === "all") return true;
  if (scope === "archived") return archivedAt !== null;
  return archivedAt === null;
}
