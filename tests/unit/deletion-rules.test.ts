import { describe, expect, it } from "vitest";
import {
  DELETION_CONFIRMATION_TTL_MS,
  DELETION_ENTITY_TYPES,
  DeletionConfirmInputSchema,
  DeletionPreviewInputSchema,
  DeletionTargetSchema,
} from "@/lib/campaign/deletion-schemas";
import { computeSnapshotDigest, sha256Hex, suppressionKeyFor } from "@/lib/campaign/deletion";

const target = (overrides: Record<string, unknown> = {}) => ({
  kind: "ENTITY",
  entityType: "ASSET",
  id: "as_1",
  expectedVersion: 2,
  ...overrides,
});

describe("deletion target contract", () => {
  it("covers the six registers plus standalone Memory", () => {
    expect([...DELETION_ENTITY_TYPES]).toEqual([
      "WORK_ITEM",
      "CANON_ENTRY",
      "ASSET",
      "WEBSITE",
      "CONTENT_ITEM",
      "CONTACT",
      "CAMPAIGN_MEMORY",
    ]);
  });

  it("requires an explicit ENTITY kind and a positive version", () => {
    expect(DeletionTargetSchema.safeParse(target()).success).toBe(true);
    expect(DeletionTargetSchema.safeParse(target({ kind: "PREFIX" })).success).toBe(false);
    expect(DeletionTargetSchema.safeParse(target({ kind: "QUERY" })).success).toBe(false);
    expect(DeletionTargetSchema.safeParse(target({ expectedVersion: 0 })).success).toBe(false);
  });

  it("rejects client-supplied storage paths, roles and note text", () => {
    expect(DeletionTargetSchema.safeParse({ ...target(), blobPathname: "private/x" }).success).toBe(
      false,
    );
    expect(DeletionTargetSchema.safeParse({ ...target(), role: "primary" }).success).toBe(false);
    expect(DeletionTargetSchema.safeParse({ ...target(), reason: "cleanup" }).success).toBe(false);
  });

  it("bounds a review to 50 targets and rejects duplicates", () => {
    const one = DeletionPreviewInputSchema.safeParse({ targets: [target()] });
    expect(one.success).toBe(true);

    const fifty = Array.from({ length: 50 }, (_, index) => target({ id: `as_${index}` }));
    expect(DeletionPreviewInputSchema.safeParse({ targets: fifty }).success).toBe(true);

    const fiftyOne = Array.from({ length: 51 }, (_, index) => target({ id: `as_${index}` }));
    expect(DeletionPreviewInputSchema.safeParse({ targets: fiftyOne }).success).toBe(false);

    expect(DeletionPreviewInputSchema.safeParse({ targets: [] }).success).toBe(false);
    expect(DeletionPreviewInputSchema.safeParse({ targets: [target(), target()] }).success).toBe(
      false,
    );
  });
});

describe("deletion confirmation contract", () => {
  const confirmation = {
    operationId: "dop_1",
    proof: "p".repeat(43),
    phrase: "DELETE",
    password: "secret",
    agreeToAllEffects: true,
  };

  it("accepts one complete human confirmation", () => {
    expect(DeletionConfirmInputSchema.safeParse(confirmation).success).toBe(true);
  });

  it("requires the password, the phrase and explicit agreement", () => {
    expect(DeletionConfirmInputSchema.safeParse({ ...confirmation, password: "" }).success).toBe(
      false,
    );
    expect(DeletionConfirmInputSchema.safeParse({ ...confirmation, phrase: "" }).success).toBe(
      false,
    );
    expect(
      DeletionConfirmInputSchema.safeParse({ ...confirmation, agreeToAllEffects: false }).success,
    ).toBe(false);
  });

  it("rejects a short proof so a guessed or truncated value fails early", () => {
    expect(DeletionConfirmInputSchema.safeParse({ ...confirmation, proof: "short" }).success).toBe(
      false,
    );
  });

  it("keeps the confirmation window at five minutes", () => {
    expect(DELETION_CONFIRMATION_TTL_MS).toBe(5 * 60 * 1000);
  });
});

describe("snapshot digest", () => {
  it("is stable across property order and undefined values", () => {
    const a = { asset: { id: "as_1", revisions: [1, 2] }, tags: 2 };
    const b = { tags: 2, asset: { revisions: [1, 2], id: "as_1" }, ignored: undefined };
    expect(computeSnapshotDigest(a)).toBe(computeSnapshotDigest(b));
  });

  it("changes when a tag, revision or relation changes", () => {
    const base = { asset: "as_1", tags: 2, relations: ["r1"] };
    expect(computeSnapshotDigest(base)).not.toBe(computeSnapshotDigest({ ...base, tags: 3 }));
    expect(computeSnapshotDigest(base)).not.toBe(
      computeSnapshotDigest({ ...base, relations: ["r1", "r2"] }),
    );
  });

  it("is a hex SHA-256, never a client-supplied value", () => {
    const digest = computeSnapshotDigest({ any: "value" });
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(sha256Hex(JSON.stringify({ any: "value" })));
  });
});

describe("suppression keys", () => {
  it("covers the identity-bearing registers only", () => {
    expect(suppressionKeyFor("CANON_ENTRY", "tone.voice")).toMatch(/^[0-9a-f]{64}$/);
    expect(suppressionKeyFor("WEBSITE", "Example.com")).toMatch(/^[0-9a-f]{64}$/);
    expect(suppressionKeyFor("WORK_ITEM", "wi_1")).toMatch(/^[0-9a-f]{64}$/);
    expect(suppressionKeyFor("ASSET", "as_1")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns null for types without a re-creatable unique identity", () => {
    expect(suppressionKeyFor("CONTENT_ITEM", "ct_1")).toBeNull();
    expect(suppressionKeyFor("CONTACT", "co_1")).toBeNull();
    expect(suppressionKeyFor("CAMPAIGN_MEMORY", "mem_1")).toBeNull();
  });

  it("is case-insensitive and trim-insensitive for keys and domains", () => {
    expect(suppressionKeyFor("WEBSITE", " Example.COM ")).toBe(
      suppressionKeyFor("WEBSITE", "example.com"),
    );
  });

  it("never returns a key for an empty identity", () => {
    expect(suppressionKeyFor("CANON_ENTRY", "")).toBeNull();
    expect(suppressionKeyFor("WEBSITE", "   ")).toBeNull();
    expect(suppressionKeyFor("WORK_ITEM", null)).toBeNull();
  });
});
