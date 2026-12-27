import { afterAll, describe, expect, test } from "vitest";
import {
  addAssetRepresentation,
  createAsset,
  createAssetRevision,
  setPrimaryAssetRepresentation,
} from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";

/**
 * Optimistic-concurrency races for the asset aggregate (upgrade plan section 7,
 * "AssetRevision" / "AssetRepresentation", and the disposable-PostgreSQL
 * "Concurrency" case).
 *
 * Both racers start from the same parent version. The CAS on the parent Asset
 * must serialize them: one winner, one VERSION_CONFLICT, one version increment,
 * one new child row, one audit event, and — for primary changes — exactly one
 * primary per revision with no audit from the loser.
 *
 * NOT EXECUTED in this pass: requires a disposable PostgreSQL database.
 */

const runId = `int-asset-race-${Date.now()}`;
const ids = {
  revisions: `${runId}-revisions`,
  primary: `${runId}-primary`,
};

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

afterAll(async () => {
  const prisma = getPrisma();
  await prisma.activity.deleteMany({ where: { entityId: { startsWith: runId } } });
  const assets = await prisma.asset.findMany({
    where: { id: { startsWith: runId } },
    select: { id: true },
  });
  const assetIds = assets.map((asset) => asset.id);
  const revisions = await prisma.assetRevision.findMany({
    where: { assetId: { in: assetIds } },
    select: { id: true },
  });
  await prisma.assetRepresentation.deleteMany({
    where: { assetRevisionId: { in: revisions.map((revision) => revision.id) } },
  });
  await prisma.assetRevision.deleteMany({ where: { assetId: { in: assetIds } } });
  await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
  await prisma.$disconnect();
});

describe("Concurrent asset structural mutations", () => {
  test("two revision creates at one parent version yield one winner and one conflict", async () => {
    expectOk(await createAsset({ id: ids.revisions, name: runId, kind: "test" }));

    const [first, second] = await Promise.all([
      createAssetRevision({ assetId: ids.revisions, expectedVersion: 1, label: "alpha" }),
      createAssetRevision({ assetId: ids.revisions, expectedVersion: 1, label: "beta" }),
    ]);

    const outcomes = [first, second];
    const winners = outcomes.filter((outcome) => outcome.ok);
    const losers = outcomes.filter((outcome) => !outcome.ok);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });

    // Persisted state is queried independently of the service responses.
    const prisma = getPrisma();
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: ids.revisions } });
    expect(asset.version).toBe(2);

    const revisions = await prisma.assetRevision.findMany({
      where: { assetId: ids.revisions },
      orderBy: { revisionNumber: "asc" },
      select: { revisionNumber: true, label: true },
    });
    expect(revisions.map((revision) => revision.revisionNumber)).toEqual([1, 2]);
    expect(new Set(revisions.map((revision) => revision.revisionNumber)).size).toBe(2);

    const createdAudit = await prisma.activity.count({
      where: { entityId: ids.revisions, action: "ASSET_REVISION_CREATED" },
    });
    expect(createdAudit).toBe(1);

    const winner = winners[0]!;
    if (winner.ok) {
      expect(winner.data.revision.revisionNumber).toBe(2);
      expect(["alpha", "beta"]).toContain(winner.data.revision.label);
    }
  });

  test("two primary switches away from the current primary yield one winner and a single primary", async () => {
    const created = expectOk(
      await createAsset({
        id: ids.primary,
        name: runId,
        kind: "test",
        url: "https://example.com/primary-a.png",
      }),
    );
    expect(created.version).toBe(1);

    const revision = await getPrisma().assetRevision.findFirstOrThrow({
      where: { assetId: ids.primary },
    });
    const representations = await getPrisma().assetRepresentation.findMany({
      where: { assetRevisionId: revision.id },
      orderBy: { createdAt: "asc" },
    });
    const primaryA = representations.find((representation) => representation.isPrimary);
    expect(primaryA).toBeDefined();

    const b = expectOk(
      await addAssetRepresentation({
        assetRevisionId: revision.id,
        expectedVersion: 1,
        representation: { externalUrl: "https://example.com/variant-b.png" },
      }),
    );
    const c = expectOk(
      await addAssetRepresentation({
        assetRevisionId: revision.id,
        expectedVersion: 2,
        representation: { externalUrl: "https://example.com/variant-c.png" },
      }),
    );
    expect(b.assetVersion).toBe(2);
    expect(c.assetVersion).toBe(3);

    // Both racers start from the same committed version with distinct targets.
    const [toB, toC] = await Promise.all([
      setPrimaryAssetRepresentation({
        representationId: b.representation.id,
        expectedVersion: 3,
      }),
      setPrimaryAssetRepresentation({
        representationId: c.representation.id,
        expectedVersion: 3,
      }),
    ]);

    const outcomes = [toB, toC];
    const winners = outcomes.filter((outcome) => outcome.ok);
    const losers = outcomes.filter((outcome) => !outcome.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(losers[0]).toMatchObject({ ok: false, error: { code: "VERSION_CONFLICT" } });

    const prisma = getPrisma();
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: ids.primary } });
    expect(asset.version).toBe(4);

    const after = await prisma.assetRepresentation.findMany({
      where: { assetRevisionId: revision.id },
    });
    const primaries = after.filter((representation) => representation.isPrimary);
    expect(primaries).toHaveLength(1);

    const winner = winners[0]!;
    if (winner.ok) {
      expect(primaries[0]!.id).toBe(winner.data.primaryRepresentationId);
      expect(winner.data.assetVersion).toBe(4);
    }

    // One audit event total across the race: only the winner changed state.
    const primaryAudit = await prisma.activity.count({
      where: { entityId: ids.primary, action: "ASSET_PRIMARY_CHANGED" },
    });
    expect(primaryAudit).toBe(1);
  });

  test("an already-primary switch with the current version is a no-op without audit", async () => {
    const prisma = getPrisma();
    const revision = await prisma.assetRevision.findFirstOrThrow({
      where: { assetId: ids.primary },
      orderBy: { revisionNumber: "desc" },
    });
    const primary = await prisma.assetRepresentation.findFirstOrThrow({
      where: { assetRevisionId: revision.id, isPrimary: true },
    });
    const before = await prisma.asset.findUniqueOrThrow({ where: { id: ids.primary } });
    const auditBefore = await prisma.activity.count({
      where: { entityId: ids.primary, action: "ASSET_PRIMARY_CHANGED" },
    });

    const noop = expectOk(
      await setPrimaryAssetRepresentation({
        representationId: primary.id,
        expectedVersion: before.version,
      }),
    );

    expect(noop.assetVersion).toBe(before.version);
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: ids.primary } });
    expect(after.version).toBe(before.version);
    expect(
      await prisma.activity.count({
        where: { entityId: ids.primary, action: "ASSET_PRIMARY_CHANGED" },
      }),
    ).toBe(auditBefore);
  });
});
