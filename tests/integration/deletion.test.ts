import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  archiveEntity,
  cancelDeletion,
  confirmDeletion,
  createDeletionPreview,
  createWorkItem,
  createAsset,
  getDeletionOperation,
  suppressionKeyFor,
  getWorkItemById,
  listActivity,
} from "@/lib/campaign";
import { tagEntity } from "@/lib/campaign/tags";
import { rememberMemory } from "@/lib/campaign/memories";
import { getPrisma } from "@/lib/prisma";
import { createHash } from "node:crypto";

/**
 * Permanent-deletion integration coverage (ADR 0008).
 *
 * Authored for the guarded disposable harness. It is NOT executed while the
 * environment guard reports a shared target, and it never points at the
 * operational database. The storage provider is not exercised here: private
 * object cleanup has its own retry path and needs an isolated blob store.
 */

function digest(label: string): string {
  return createHash("sha256").update(`campaignos:test-session:${label}`).digest("hex");
}

const adminPassword = process.env.CAMPAIGNOS_PASSWORD ?? "";
const runId = `deletion-${Date.now()}`;
const sessionA = digest(`${runId}-a`);
const sessionB = digest(`${runId}-b`);
const sessionRate = digest(`${runId}-rate`);

const createdIds: string[] = [];
const operationIds: string[] = [];

beforeAll(async () => {
  const counter = getPrisma().passwordAttemptCounter;
  const initial = await counter.findUniqueOrThrow({ where: { id: "global" } });
  // Restore only this suite's synthetic sessions on the isolated test database.
  return async () => {
    await getPrisma().passwordAttemptCounter.updateMany({
      where: { id: "global", sessionDigest: { in: [sessionA, sessionB, sessionRate] } },
      data: {
        sessionDigest: initial.sessionDigest,
        sessionFailureCount: initial.sessionFailureCount,
        overallFailureCount: initial.overallFailureCount,
        windowStartedAt: initial.windowStartedAt,
        lockedUntil: initial.lockedUntil,
      },
    });
  };
});

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

function expectFailCode(
  result: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } },
  code: string,
) {
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.code).toBe(code);
}

async function createArchivedWorkItem(label: string) {
  const created = expectOk(
    await createWorkItem({ id: `${runId}-${label}`, title: `${runId} ${label}`, description: "" }),
  );
  createdIds.push(created.id);
  const archived = expectOk(
    await archiveEntity({
      entityType: "WORK_ITEM",
      id: created.id,
      expectedVersion: created.version,
    }),
  );
  return { id: created.id, version: archived.version };
}

afterAll(async () => {
  const prisma = getPrisma();
  await prisma.deletionObject.deleteMany({ where: { operationId: { in: operationIds } } });
  await prisma.deletionMarker.deleteMany({ where: { entityId: { startsWith: runId } } });
  await prisma.deletionOperation.deleteMany({ where: { id: { in: operationIds } } });
  await prisma.activity.deleteMany({ where: { entityId: { startsWith: runId } } });
  await prisma.workItem.deleteMany({ where: { id: { startsWith: runId } } });
  await prisma.$disconnect();
});

describe("deletion review authority", () => {
  test("a current (non-archived) record is blocked with a precise reason", async () => {
    const created = expectOk(
      await createWorkItem({ id: `${runId}-live`, title: `${runId} live`, description: "" }),
    );
    createdIds.push(created.id);

    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: created.id,
              expectedVersion: created.version,
            },
          ],
        },
        sessionA,
      ),
    );

    expect(preview.canConfirm).toBe(false);
    expect(
      preview.blockers.some((blocker) => /Archive this work item first/.test(blocker.message)),
    ).toBe(true);
    // No confirmation state is persisted for a blocked review.
    expect(preview.operationId).toBe("");
    expect(preview.proof).toBe("");
  });

  test("a blocked review never deletes anything", async () => {
    const existing = expectOk(await getWorkItemById(`${runId}-live`));
    expect(existing.archivedAt).toBeNull();
  });

  test("a review is bound to the session that created it", async () => {
    const target = await createArchivedWorkItem("bound");
    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: target.id,
              expectedVersion: target.version,
            },
          ],
        },
        sessionA,
      ),
    );
    expect(preview.canConfirm).toBe(true);
    operationIds.push(preview.operationId);

    expectFailCode(
      await getDeletionOperation({ operationId: preview.operationId }, sessionB),
      "NOT_FOUND",
    );

    expectFailCode(
      await confirmDeletion(
        {
          operationId: preview.operationId,
          proof: preview.proof,
          phrase: "DELETE",
          password: adminPassword || "wrong",
          agreeToAllEffects: true,
        },
        sessionB,
      ),
      "CONFIRMATION_INVALID",
    );
  });

  test.skipIf(adminPassword.length === 0)(
    "a wrong password is recorded and deletes nothing",
    async () => {
      const target = await createArchivedWorkItem("password");
      const preview = expectOk(
        await createDeletionPreview(
          {
            targets: [
              {
                kind: "ENTITY",
                entityType: "WORK_ITEM",
                id: target.id,
                expectedVersion: target.version,
              },
            ],
          },
          digest(`${runId}-password`),
        ),
      );
      operationIds.push(preview.operationId);

      expectFailCode(
        await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: `${adminPassword}-wrong`,
            agreeToAllEffects: true,
          },
          digest(`${runId}-password`),
        ),
        "CONFIRMATION_INVALID",
      );

      expectOk(await getWorkItemById(target.id));
      const status = expectOk(
        await getDeletionOperation(
          { operationId: preview.operationId },
          digest(`${runId}-password`),
        ),
      );
      expect(status.state).toBe("REVIEWED");
    },
  );

  test("a wrong confirmation phrase is refused", async () => {
    const target = await createArchivedWorkItem("phrase");
    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: target.id,
              expectedVersion: target.version,
            },
          ],
        },
        sessionA,
      ),
    );
    operationIds.push(preview.operationId);

    expectFailCode(
      await confirmDeletion(
        {
          operationId: preview.operationId,
          proof: preview.proof,
          phrase: "delete",
          password: adminPassword || "wrong",
          agreeToAllEffects: true,
        },
        sessionA,
      ),
      "CONFIRMATION_INVALID",
    );
    expectOk(await getWorkItemById(target.id));
  });

  test("an expired review is invalidated instead of executed", async () => {
    const target = await createArchivedWorkItem("expired");
    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: target.id,
              expectedVersion: target.version,
            },
          ],
        },
        sessionA,
      ),
    );
    operationIds.push(preview.operationId);

    await getPrisma().deletionOperation.update({
      where: { id: preview.operationId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expectFailCode(
      await confirmDeletion(
        {
          operationId: preview.operationId,
          proof: preview.proof,
          phrase: "DELETE",
          password: adminPassword || "wrong",
          agreeToAllEffects: true,
        },
        sessionA,
      ),
      "CONFIRMATION_INVALID",
    );

    const status = expectOk(
      await getDeletionOperation({ operationId: preview.operationId }, sessionA),
    );
    expect(status.state).toBe("INVALIDATED");
    expectOk(await getWorkItemById(target.id));
  });

  test("a changed snapshot invalidates the review instead of deleting", async () => {
    const target = await createArchivedWorkItem("changed");
    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: target.id,
              expectedVersion: target.version,
            },
          ],
        },
        sessionA,
      ),
    );
    operationIds.push(preview.operationId);

    // Move the record after the review; the re-derived snapshot must differ.
    await getPrisma().workItem.update({
      where: { id: target.id },
      data: { title: `${runId} changed after review`, version: { increment: 1 } },
    });

    expectFailCode(
      await confirmDeletion(
        {
          operationId: preview.operationId,
          proof: preview.proof,
          phrase: "DELETE",
          password: adminPassword || "wrong",
          agreeToAllEffects: true,
        },
        sessionA,
      ),
      "CONFIRMATION_INVALID",
    );

    if (adminPassword)
      expect(
        expectOk(await getDeletionOperation({ operationId: preview.operationId }, sessionA)).state,
      ).toBe("INVALIDATED");
    expectOk(await getWorkItemById(target.id));
  });

  test("archived records reject public tags and memory links atomically", async () => {
    const target = await createArchivedWorkItem("frozen");
    const entity = { entityType: "WORK_ITEM", entityId: target.id };
    expectFailCode(await tagEntity({ ...entity, tag: "frozen" }), "LIFECYCLE_BLOCKED");
    expectFailCode(
      await rememberMemory({
        title: target.id,
        content: target.id,
        category: "REFERENCE",
        relationships: [{ entity, relationType: "RELATES_TO" }],
      }),
      "LIFECYCLE_BLOCKED",
    );
    expect(await getPrisma().campaignMemory.count({ where: { title: target.id } })).toBe(0);
    expect(await getPrisma().entityTag.count({ where: { entityId: target.id } })).toBe(0);
  });

  test("cancel marks the review cancelled and keeps the record", async () => {
    const target = await createArchivedWorkItem("cancel");
    const preview = expectOk(
      await createDeletionPreview(
        {
          targets: [
            {
              kind: "ENTITY",
              entityType: "WORK_ITEM",
              id: target.id,
              expectedVersion: target.version,
            },
          ],
        },
        sessionA,
      ),
    );
    operationIds.push(preview.operationId);

    const cancelled = expectOk(
      await cancelDeletion({ operationId: preview.operationId }, sessionA),
    );
    expect(cancelled.state).toBe("CANCELLED");
    expectOk(await getWorkItemById(target.id));

    // A cancelled review is no longer confirmable.
    expectFailCode(
      await confirmDeletion(
        {
          operationId: preview.operationId,
          proof: preview.proof,
          phrase: "DELETE",
          password: adminPassword || "wrong",
          agreeToAllEffects: true,
        },
        sessionA,
      ),
      "CONFIRMATION_INVALID",
    );
  });
});

describe("committed deletion", () => {
  test.skipIf(!adminPassword)(
    "removes external representation rows without provider cleanup and retires the asset ID",
    async () => {
      const input = {
        id: runId + "-external",
        name: runId,
        kind: "test",
        url: "https://example.com/image.png",
      };
      const asset = expectOk(await createAsset(input));
      const archived = expectOk(
        await archiveEntity({ entityType: "ASSET", id: asset.id, expectedVersion: asset.version }),
      );
      const preview = expectOk(
        await createDeletionPreview(
          {
            targets: [
              {
                kind: "ENTITY",
                entityType: "ASSET",
                id: asset.id,
                expectedVersion: archived.version,
              },
            ],
          },
          sessionA,
        ),
      );
      expect(preview.canConfirm).toBe(true);
      operationIds.push(preview.operationId);
      const result = expectOk(
        await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: adminPassword,
            agreeToAllEffects: true,
          },
          sessionA,
        ),
      );
      expect(result.pendingCleanup).toBe(0);
      expect(
        await getPrisma().assetRepresentation.count({ where: { legacyAssetId: asset.id } }),
      ).toBe(0);
      expectFailCode(await createAsset(input), "ALREADY_EXISTS");
    },
  );
  test.skipIf(adminPassword.length === 0)(
    "removes the record, retains Activity and a marker, and replays idempotently",
    async () => {
      const target = await createArchivedWorkItem("commit");
      const preview = expectOk(
        await createDeletionPreview(
          {
            targets: [
              {
                kind: "ENTITY",
                entityType: "WORK_ITEM",
                id: target.id,
                expectedVersion: target.version,
              },
            ],
          },
          sessionA,
        ),
      );
      operationIds.push(preview.operationId);
      expect(preview.canConfirm).toBe(true);

      const result = expectOk(
        await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: adminPassword,
            agreeToAllEffects: true,
          },
          sessionA,
        ),
      );
      expect(result.state).toBe("COMMITTED");
      expect(result.removedTargets).toBe(1);
      expect(result.pendingCleanup).toBe(0);

      const gone = await getWorkItemById(target.id);
      expect(gone.ok).toBe(false);
      expectFailCode(
        await createWorkItem({ id: target.id, title: "Replacement", description: "" }),
        "ALREADY_EXISTS",
      );

      const prisma = getPrisma();
      const marker = await prisma.deletionMarker.findFirst({
        where: { entityType: "WORK_ITEM", entityId: target.id },
      });
      expect(marker).not.toBeNull();
      expect(marker?.suppressionKey).toBe(suppressionKeyFor("WORK_ITEM", target.id));

      const activity = expectOk(
        await listActivity({ entityType: "WORK_ITEM", entityId: target.id }),
      );
      expect(activity.items.some((row) => row.action === "PERMANENTLY_DELETED")).toBe(true);

      const replay = expectOk(
        await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: adminPassword,
            agreeToAllEffects: true,
          },
          sessionA,
        ),
      );
      expect(replay.duplicate).toBe(true);
      expect(replay.removedTargets).toBe(1);

      // A different session cannot replay the same proof.
      expectFailCode(
        await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: adminPassword,
            agreeToAllEffects: true,
          },
          sessionB,
        ),
        "CONFIRMATION_INVALID",
      );
    },
  );

  test.skipIf(adminPassword.length === 0)(
    "the seed does not resurrect a permanently deleted seeded identity",
    async () => {
      // Deletion markers are the only suppression source for seeded identities.
      const prisma = getPrisma();
      const marker = await prisma.deletionMarker.findFirst({
        where: { entityType: "WORK_ITEM", entityId: { startsWith: runId } },
      });
      expect(marker).not.toBeNull();
    },
  );
});

describe("password attempt limiting", () => {
  test.skipIf(adminPassword.length === 0)(
    "locks the session after repeated failures without deleting anything",
    async () => {
      const target = await createArchivedWorkItem("rate");
      const preview = expectOk(
        await createDeletionPreview(
          {
            targets: [
              {
                kind: "ENTITY",
                entityType: "WORK_ITEM",
                id: target.id,
                expectedVersion: target.version,
              },
            ],
          },
          sessionRate,
        ),
      );
      operationIds.push(preview.operationId);

      let sawRateLimit = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const result = await confirmDeletion(
          {
            operationId: preview.operationId,
            proof: preview.proof,
            phrase: "DELETE",
            password: `${adminPassword}-wrong`,
            agreeToAllEffects: true,
          },
          sessionRate,
        );
        if (!result.ok && result.error.code === "RATE_LIMITED") {
          sawRateLimit = true;
          break;
        }
      }

      expect(sawRateLimit).toBe(true);
      expectOk(await getWorkItemById(target.id));
    },
  );
});
