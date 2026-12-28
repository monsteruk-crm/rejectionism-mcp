import { afterAll, describe, expect, test } from "vitest";
import {
  archiveEntities,
  archiveEntity,
  createCanonEntry,
  createContact,
  createWebsite,
  createWorkItem,
  getCanon,
  getWorkItemById,
  listActivity,
  listContacts,
  listWorkItems,
  listWebsites,
  rememberMemory,
  archiveMemory,
  restoreMemory,
  restoreEntities,
  restoreEntity,
  updateCanonEntry,
  updateWorkItem,
} from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";

/**
 * Lifecycle integration coverage (ADR 0008) against the disposable
 * PostgreSQL target. These tests are authored for the guarded harness and are
 * NOT executed while the environment guard reports a shared target.
 */

const runId = `lifecycle-${Date.now()}`;
const ids = {
  work: `${runId}-work`,
  workTwo: `${runId}-work-2`,
  canon: `${runId}-canon`,
  website: `${runId}-website`,
  contact: `${runId}-contact`,
};

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

function expectFail(
  result: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } },
  code: string,
) {
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.error.code).toBe(code);
  }
}

afterAll(async () => {
  const prisma = getPrisma();
  const memories = await prisma.campaignMemory.findMany({
    where: { title: { startsWith: `${runId} ` } },
    select: { id: true },
  });
  const memoryIds = memories.map(({ id }) => id);
  await prisma.activity.deleteMany({
    where: {
      OR: [
        { entityId: { startsWith: runId } },
        { entityType: "CAMPAIGN_MEMORY", entityId: { in: memoryIds } },
      ],
    },
  });
  await prisma.deletionMarker.deleteMany({ where: { entityId: { startsWith: runId } } });
  await prisma.entityRelation.deleteMany({ where: { fromEntityId: { startsWith: runId } } });
  await prisma.entityTag.deleteMany({ where: { entityId: { startsWith: runId } } });
  await prisma.workItem.deleteMany({ where: { id: { startsWith: runId } } });
  await prisma.canonEntry.deleteMany({ where: { id: { startsWith: runId } } });
  await prisma.website.deleteMany({ where: { id: { startsWith: runId } } });
  await prisma.contact.deleteMany({ where: { id: { startsWith: runId } } });
  await prisma.campaignMemory.deleteMany({ where: { id: { in: memoryIds } } });
  await prisma.$disconnect();
});

describe("work-item lifecycle", () => {
  test("archive hides the record from current scope and blocks edits", async () => {
    const created = expectOk(
      await createWorkItem({ id: ids.work, title: `${runId} title`, description: "", priority: 5 }),
    );

    const archived = expectOk(
      await archiveEntity({
        entityType: "WORK_ITEM",
        id: created.id,
        expectedVersion: created.version,
      }),
    );
    expect(archived.changed).toBe(true);
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.version).toBe(created.version + 1);

    const current = expectOk(await listWorkItems({ search: runId, scope: "current" }));
    expect(current.items.map((item) => item.id)).not.toContain(ids.work);

    const archivedList = expectOk(await listWorkItems({ search: runId, scope: "archived" }));
    expect(archivedList.items.map((item) => item.id)).toContain(ids.work);

    // Direct ID reads stay available for inspection and restore.
    const byId = expectOk(await getWorkItemById(ids.work));
    expect(byId.archivedAt).not.toBeNull();

    expectFail(
      await updateWorkItem({
        id: ids.work,
        expectedVersion: byId.version,
        changes: { title: "nope" },
      }),
      "LIFECYCLE_BLOCKED",
    );

    const activity = expectOk(await listActivity({ entityType: "WORK_ITEM", entityId: ids.work }));
    expect(activity.items.some((row) => row.action === "ARCHIVED")).toBe(true);
  });

  test("a repeat archive at the same version is a no-op and writes no Activity", async () => {
    const byId = expectOk(await getWorkItemById(ids.work));
    const repeat = expectOk(
      await archiveEntity({
        entityType: "WORK_ITEM",
        id: ids.work,
        expectedVersion: byId.version,
      }),
    );
    expect(repeat.changed).toBe(false);

    const activity = expectOk(await listActivity({ entityType: "WORK_ITEM", entityId: ids.work }));
    expect(activity.items.filter((row) => row.action === "ARCHIVED")).toHaveLength(1);
  });

  test("restore returns the record to current scope with a new version", async () => {
    const byId = expectOk(await getWorkItemById(ids.work));
    const restored = expectOk(
      await restoreEntity({
        entityType: "WORK_ITEM",
        id: ids.work,
        expectedVersion: byId.version,
      }),
    );
    expect(restored.changed).toBe(true);
    expect(restored.archivedAt).toBeNull();

    const current = expectOk(await listWorkItems({ search: runId, scope: "current" }));
    expect(current.items.map((item) => item.id)).toContain(ids.work);
  });

  test("a stale version is rejected without changing the record", async () => {
    expectFail(
      await archiveEntity({ entityType: "WORK_ITEM", id: ids.work, expectedVersion: 1 }),
      "VERSION_CONFLICT",
    );
    const byId = expectOk(await getWorkItemById(ids.work));
    expect(byId.archivedAt).toBeNull();
  });
});

describe("bulk lifecycle", () => {
  test("a stale target rolls the whole batch back", async () => {
    const second = expectOk(
      await createWorkItem({
        id: ids.workTwo,
        title: `${runId} second`,
        description: "",
        priority: 3,
      }),
    );
    const first = expectOk(await getWorkItemById(ids.work));

    const result = await archiveEntities({
      targets: [
        { entityType: "WORK_ITEM", id: first.id, expectedVersion: first.version },
        { entityType: "WORK_ITEM", id: second.id, expectedVersion: 999 },
      ],
    });
    expect(result.ok).toBe(false);

    const reloadedFirst = expectOk(await getWorkItemById(first.id));
    expect(reloadedFirst.archivedAt).toBeNull();
    const reloadedSecond = expectOk(await getWorkItemById(second.id));
    expect(reloadedSecond.archivedAt).toBeNull();
  });

  test("an explicit valid set archives every target", async () => {
    const first = expectOk(await getWorkItemById(ids.work));
    const second = expectOk(await getWorkItemById(ids.workTwo));

    const result = expectOk(
      await archiveEntities({
        targets: [
          { entityType: "WORK_ITEM", id: first.id, expectedVersion: first.version },
          { entityType: "WORK_ITEM", id: second.id, expectedVersion: second.version },
        ],
      }),
    );
    expect(result.changedCount).toBe(2);

    const restored = expectOk(
      await restoreEntities({
        targets: [
          { entityType: "WORK_ITEM", id: first.id, expectedVersion: first.version + 1 },
          { entityType: "WORK_ITEM", id: second.id, expectedVersion: second.version + 1 },
        ],
      }),
    );
    expect(restored.changedCount).toBe(2);
  });
});

describe("reserved identities stay reserved while archived", () => {
  test("an archived Canon key is not authoritative and collides explicitly", async () => {
    const key = `${runId}.canon`;
    const created = expectOk(
      await createCanonEntry({ id: ids.canon, key, value: "value", category: "OTHER" }),
    );

    expectOk(
      await archiveEntity({
        entityType: "CANON_ENTRY",
        id: created.id,
        expectedVersion: created.version,
      }),
    );

    expectFail(await getCanon({ key }), "NOT_FOUND");
    const archived = expectOk(await getCanon({ key, scope: "archived" }));
    if (archived.mode !== "single") throw new Error("expected a single entry");
    expect(archived.entry.authoritative).toBe(false);

    expectFail(
      await createCanonEntry({ key, value: "other", category: "OTHER" }),
      "ALREADY_EXISTS",
    );

    expectFail(
      await updateCanonEntry({
        id: created.id,
        expectedVersion: created.version + 1,
        changes: { value: "x" },
      }),
      "LIFECYCLE_BLOCKED",
    );
  });

  test("an archived Website domain collides explicitly", async () => {
    const domain = `${runId}.example.com`;
    const created = expectOk(
      await createWebsite({
        id: ids.website,
        name: `${runId} site`,
        domain,
        purpose: "test",
        status: "PLANNED",
      }),
    );

    expectOk(
      await archiveEntity({
        entityType: "WEBSITE",
        id: created.id,
        expectedVersion: created.version,
      }),
    );

    expectFail(
      await createWebsite({
        name: `${runId} site dup`,
        domain,
        purpose: "test",
        status: "PLANNED",
      }),
      "ALREADY_EXISTS",
    );

    const current = expectOk(await listWebsites({ scope: "current" }));
    expect(current.items.map((item) => item.id)).not.toContain(created.id);
    const archived = expectOk(await listWebsites({ scope: "archived" }));
    expect(archived.items.map((item) => item.id)).toContain(created.id);
  });

  test("contacts honour the same scope semantics", async () => {
    const created = expectOk(
      await createContact({
        id: ids.contact,
        name: `${runId} contact`,
        email: `${runId}@example.com`,
      }),
    );

    expectOk(
      await archiveEntity({
        entityType: "CONTACT",
        id: created.id,
        expectedVersion: created.version,
      }),
    );

    const current = expectOk(await listContacts({ scope: "current" }));
    expect(current.items.map((item) => item.id)).not.toContain(created.id);
    const archived = expectOk(await listContacts({ scope: "archived" }));
    expect(archived.items.map((item) => item.id)).toContain(created.id);
  });
});

describe("memory lifecycle", () => {
  test("archive then restore writes a MEMORY_RESTORED Activity", async () => {
    const created = expectOk(
      await rememberMemory({
        title: `${runId} memory`,
        content: `${runId} durable note about the campaign`,
        category: "CONTEXT",
      }),
    );

    const archived = expectOk(
      await archiveMemory({ id: created.memory.id, expectedVersion: created.memory.version }),
    );
    expect(archived.memory.status).toBe("ARCHIVED");

    const restored = expectOk(
      await restoreMemory({ id: created.memory.id, expectedVersion: archived.memory.version }),
    );
    expect(restored.changed).toBe(true);
    expect(restored.memory.status).toBe("ACTIVE");

    const activity = expectOk(
      await listActivity({ entityType: "CAMPAIGN_MEMORY", entityId: created.memory.id }),
    );
    expect(activity.items.some((row) => row.action === "MEMORY_RESTORED")).toBe(true);
  });

  test("restoring while an ACTIVE memory owns the same content is refused", async () => {
    const created = expectOk(
      await rememberMemory({
        title: `${runId} duplicate source`,
        content: `${runId} content that will be duplicated for the restore guard`,
        category: "CONTEXT",
      }),
    );

    const archived = expectOk(
      await archiveMemory({ id: created.memory.id, expectedVersion: created.memory.version }),
    );

    const duplicate = expectOk(
      await rememberMemory({
        title: `${runId} duplicate source`,
        content: `${runId} content that will be duplicated for the restore guard`,
        category: "CONTEXT",
      }),
    );

    expectFail(
      await restoreMemory({ id: created.memory.id, expectedVersion: archived.memory.version }),
      "ALREADY_EXISTS",
    );

    // The surviving ACTIVE record keeps its own identity.
    expect(duplicate.memory.id).not.toBe(created.memory.id);
  });
});
