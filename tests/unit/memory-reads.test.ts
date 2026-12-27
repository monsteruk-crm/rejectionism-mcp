import { beforeEach, describe, expect, it, vi } from "vitest";
import { getCampaignContext } from "@/lib/campaign/context";
import { listMemories } from "@/lib/campaign/memories";
import { buildMemoryScanner, type MemoryPrisma } from "@/lib/campaign/memory-query";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));

const now = new Date("2026-12-27T10:00:00Z");
const memory = (id: string, title: string, key: string | null = null) => ({
  id,
  key,
  title,
  content: "Artwork reference",
  contentHash: "a".repeat(64),
  category: "REFERENCE",
  status: "ACTIVE",
  importance: 50,
  confidence: 90,
  sourceType: "HUMAN",
  sourceLabel: null,
  sourceUrl: null,
  pinned: false,
  accessCount: 0,
  lastAccessedAt: null,
  expiresAt: null,
  version: 1,
  supersededById: null,
  supersedesId: null,
  createdAt: now,
  updatedAt: now,
});

const prisma = {
  campaignMemory: { findMany: vi.fn(), count: vi.fn() },
  entityTag: { findMany: vi.fn() },
  entityRelation: { findMany: vi.fn() },
  canonEntry: { findMany: vi.fn() },
  decision: { findMany: vi.fn() },
  workItem: { findMany: vi.fn() },
  asset: { findMany: vi.fn() },
  $transaction: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
  prisma.campaignMemory.findMany.mockResolvedValue([]);
  prisma.campaignMemory.count.mockResolvedValue(0);
  for (const table of [
    prisma.entityTag,
    prisma.entityRelation,
    prisma.canonEntry,
    prisma.decision,
    prisma.workItem,
    prisma.asset,
  ]) {
    table.findMany.mockResolvedValue([]);
  }
});

describe("Memory reads", () => {
  it.each(["UPDATED_DESC", "IMPORTANCE_DESC", "ACCESSED_DESC", "CREATED_ASC"])(
    "combines literal search and current expiry filters for %s",
    async (sort) => {
      await listMemories({ search: "100%", sort });
      const { where } = prisma.campaignMemory.findMany.mock.calls[0]![0];
      expect(where.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
      expect(where.AND[0].OR).toContainEqual({
        title: { contains: "100\\%", mode: "insensitive" },
      });
      expect(prisma.campaignMemory.count).toHaveBeenCalledWith({ where });
    },
  );

  it("distinguishes all records from expired records", async () => {
    await listMemories({ includeExpired: true });
    expect(prisma.campaignMemory.findMany.mock.calls[0]![0].where).not.toHaveProperty("OR");
    await listMemories({ includeExpired: true, expiredOnly: true });
    expect(prisma.campaignMemory.findMany.mock.calls[1]![0].where.expiresAt).toEqual({
      lte: expect.any(Date),
    });
  });

  it("retains ID and expiry constraints after crossing a full scanner batch", async () => {
    const where = {
      id: { in: ["a", "b", "c"] },
      AND: [{ expiresAt: null }],
    };
    prisma.campaignMemory.findMany
      .mockResolvedValueOnce([{ id: "a" }, { id: "b" }])
      .mockResolvedValueOnce([{ id: "c" }]);
    const scanner = buildMemoryScanner({
      prisma: prisma as unknown as MemoryPrisma,
      batchSize: 2,
      where,
    });
    await scanner.next();
    expect(await scanner.next()).toEqual([{ id: "c" }]);
    expect(prisma.campaignMemory.findMany.mock.calls[1]![0].where).toEqual({
      AND: [where, { id: { gt: "b" } }],
    });
    expect(where.AND).toEqual([{ expiresAt: null }]);
    expect(scanner.hasMore()).toBe(false);
  });

  it("returns ranked order even when the database reloads in ID order", async () => {
    const rows = [memory("a", "Artwork note"), memory("z", "Artwork", "artwork")];
    prisma.campaignMemory.findMany.mockResolvedValue(rows);
    const result = await listMemories({ search: "artwork", sort: "RELEVANCE" });
    expect(result).toMatchObject({
      ok: true,
      data: { total: 2, items: [{ id: "z" }, { id: "a" }] },
    });
    expect(prisma.campaignMemory.findMany.mock.calls[0]![0].where).toMatchObject({
      OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      AND: [{ OR: expect.any(Array) }],
    });
  });

  it("reports context memory overflow only for eligible ranked entries", async () => {
    const irrelevant = { ...memory("b", "Irrelevant"), content: "Completely unrelated" };
    prisma.campaignMemory.findMany.mockResolvedValue([memory("a", "Artwork"), irrelevant]);
    expect(await getCampaignContext({ task: "Artwork", maxMemories: 1 })).toMatchObject({
      ok: true,
      data: { memoriesTruncated: false, truncatedSections: [] },
    });
    prisma.campaignMemory.findMany.mockResolvedValue([
      memory("a", "Artwork"),
      memory("b", "Artwork reference"),
    ]);
    expect(await getCampaignContext({ task: "Artwork", maxMemories: 1 })).toMatchObject({
      ok: true,
      data: { memoriesTruncated: true, truncatedSections: ["memories"], memories: [{ id: "a" }] },
    });
  });

  it("reports omitted authority warnings while returning only the first 20", async () => {
    prisma.campaignMemory.findMany.mockResolvedValue([memory("a", "Artwork")]);
    prisma.canonEntry.findMany.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => ({
        id: String(i),
        key: "artwork-" + i,
        category: "reference",
        value: "Artwork",
        version: 1,
        updatedAt: now,
      })),
    );
    const result = await getCampaignContext({ task: "Artwork" });
    expect(result).toMatchObject({
      ok: true,
      data: { authorityWarningsTruncated: true, truncatedSections: ["canon", "authorityWarnings"] },
    });
    if (result.ok) expect(result.data.authorityWarnings).toHaveLength(20);
  });
});
