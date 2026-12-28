import { describe, expect, it } from "vitest";
import {
  BulkLifecycleInputSchema,
  BulkLifecycleResultSchema,
  LIFECYCLE_ENTITY_TYPES,
  LifecycleResultSchema,
  LifecycleTargetSchema,
  ScopeSchema,
} from "@/lib/campaign/lifecycle-schemas";
import { rowInScope, scopeFilter } from "@/lib/campaign/scope";

const target = (overrides: Record<string, unknown> = {}) => ({
  entityType: "WORK_ITEM",
  id: "wi_1",
  expectedVersion: 3,
  ...overrides,
});

describe("closed lifecycle contract", () => {
  it("covers exactly the six ordinary registers and never Memory or Decisions", () => {
    expect([...LIFECYCLE_ENTITY_TYPES]).toEqual([
      "WORK_ITEM",
      "CANON_ENTRY",
      "ASSET",
      "WEBSITE",
      "CONTENT_ITEM",
      "CONTACT",
    ]);
    expect(LIFECYCLE_ENTITY_TYPES).not.toContain("CAMPAIGN_MEMORY");
    expect(LIFECYCLE_ENTITY_TYPES).not.toContain("DECISION");
  });

  it("rejects unknown entity types, missing ids and non-positive versions", () => {
    expect(LifecycleTargetSchema.safeParse(target({ entityType: "MEMORY" })).success).toBe(false);
    expect(LifecycleTargetSchema.safeParse(target({ id: "" })).success).toBe(false);
    expect(LifecycleTargetSchema.safeParse(target({ expectedVersion: 0 })).success).toBe(false);
    expect(LifecycleTargetSchema.safeParse(target({ expectedVersion: 1.5 })).success).toBe(false);
  });

  it("rejects extra properties so an optimistic-concurrency hint cannot be smuggled in", () => {
    const result = LifecycleTargetSchema.safeParse({ ...target(), archivedAt: "2026-01-01" });
    expect(result.success).toBe(false);
  });

  it("accepts numeric strings for expectedVersion (form submissions)", () => {
    const parsed = LifecycleTargetSchema.parse(target({ expectedVersion: "7" }));
    expect(parsed.expectedVersion).toBe(7);
  });
});

describe("bulk lifecycle input", () => {
  it("accepts 1..50 explicit targets", () => {
    expect(BulkLifecycleInputSchema.safeParse({ targets: [target()] }).success).toBe(true);

    const fifty = Array.from({ length: 50 }, (_, index) => target({ id: `wi_${index}` }));
    expect(BulkLifecycleInputSchema.safeParse({ targets: fifty }).success).toBe(true);
  });

  it("rejects an empty selection and a selection above the bound", () => {
    expect(BulkLifecycleInputSchema.safeParse({ targets: [] }).success).toBe(false);

    const fiftyOne = Array.from({ length: 51 }, (_, index) => target({ id: `wi_${index}` }));
    expect(BulkLifecycleInputSchema.safeParse({ targets: fiftyOne }).success).toBe(false);
  });

  it("rejects duplicate typed IDs instead of silently merging them", () => {
    const result = BulkLifecycleInputSchema.safeParse({ targets: [target(), target()] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => /Duplicate target/.test(issue.message))).toBe(
        true,
      );
    }
  });

  it("treats the same id under different types as distinct targets", () => {
    const result = BulkLifecycleInputSchema.safeParse({
      targets: [target(), target({ entityType: "ASSET" })],
    });
    expect(result.success).toBe(true);
  });
});

describe("lifecycle result schemas", () => {
  it("round-trips a single result", () => {
    const parsed = LifecycleResultSchema.parse({
      entityType: "CANON_ENTRY",
      id: "ce_1",
      archivedAt: "2026-12-27T00:00:00.000Z",
      version: 4,
      changed: true,
    });
    expect(parsed.archivedAt).toBe("2026-12-27T00:00:00.000Z");
  });

  it("requires non-negative changed counts in a bulk result", () => {
    const base = {
      entityType: "WEBSITE",
      id: "ws_1",
      archivedAt: null,
      version: 2,
      changed: false,
    };
    expect(BulkLifecycleResultSchema.safeParse({ results: [base], changedCount: -1 }).success).toBe(
      false,
    );
    expect(BulkLifecycleResultSchema.safeParse({ results: [base], changedCount: 0 }).success).toBe(
      true,
    );
  });
});

describe("scope contract", () => {
  it("defaults to current and rejects unknown scopes", () => {
    expect(ScopeSchema.parse(undefined)).toBe("current");
    expect(ScopeSchema.safeParse("deleted").success).toBe(false);
    expect(ScopeSchema.parse("archived")).toBe("archived");
  });

  it("maps scope to a Prisma filter that is applied before counts and pagination", () => {
    expect(scopeFilter("current")).toBeNull();
    expect(scopeFilter("archived")).toEqual({ not: null });
    expect(scopeFilter("all")).toBeUndefined();
  });

  it("exposes row visibility consistently with the filter", () => {
    const archived = new Date("2026-01-01T00:00:00.000Z");
    expect(rowInScope(null, "current")).toBe(true);
    expect(rowInScope(null, "archived")).toBe(false);
    expect(rowInScope(null, "all")).toBe(true);
    expect(rowInScope(archived, "current")).toBe(false);
    expect(rowInScope(archived, "archived")).toBe(true);
    expect(rowInScope(archived, "all")).toBe(true);
  });
});
