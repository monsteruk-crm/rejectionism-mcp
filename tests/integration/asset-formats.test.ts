import { afterAll, describe, expect, test } from "vitest";
import {
  addAssetRepresentation,
  createAsset,
  createAssetRevision,
  getAssetById,
  listAssets,
  setAssetVectorMaster,
  updateAsset,
} from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";

/**
 * Asset formats addendum, database behaviour (sections 2, 3 and 6).
 *
 * Uses the existing disposable-database helpers: run-scoped identifiers, no
 * table-wide deletes, and children removed before parents in dependency order.
 * NOT EXECUTED by the implementation pass; the reviewer owns execution.
 */

const runId = `int-formats-${Date.now()}`;
const ids = {
  logo: `${runId}-logo`,
  pngOnly: `${runId}-png-only`,
  superseded: `${runId}-superseded`,
  request: `${runId}-request`,
};

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

/** Creates a verified uploaded representation row directly, as finalization would. */
async function seedVerifiedRepresentation(params: {
  assetId: string;
  revisionId: string;
  id: string;
  mimeType: "image/svg+xml" | "image/png";
  extension: string;
  label?: string | null;
  variant?: string | null;
  width?: number | null;
  height?: number | null;
  isPrimary?: boolean;
}) {
  const prisma = getPrisma();
  const fileId = `${params.id}-file`;
  await prisma.uploadFile.create({
    data: {
      id: fileId,
      uploadRequestId: ids.request,
      clientItemId: crypto.randomUUID(),
      status: "ATTACHED",
      sourceFilename: `logo.${params.extension}`,
      declaredMimeType: params.mimeType,
      expectedByteSize: BigInt(1024),
      blobPathname: `campaignos/uploads/${runId}/${params.id}.${params.extension}`,
      mimeType: params.mimeType,
      byteSize: BigInt(1024),
      width: params.width ?? null,
      height: params.height ?? null,
      verifiedAt: new Date(),
    },
  });
  return prisma.assetRepresentation.create({
    data: {
      id: params.id,
      assetRevisionId: params.revisionId,
      storageType: "BLOB",
      mimeType: params.mimeType,
      byteSize: BigInt(1024),
      width: params.width ?? null,
      height: params.height ?? null,
      checksumSha256: "d".repeat(64),
      blobUrl: `https://blob.example/${runId}/${params.id}`,
      blobPathname: `campaignos/uploads/${runId}/${params.id}.${params.extension}`,
      uploadFileId: fileId,
      uploadRequestId: ids.request,
      label: params.label ?? null,
      variant: params.variant ?? null,
      format: params.extension,
      isPrimary: params.isPrimary ?? false,
    },
  });
}

async function latestRevisionId(assetId: string): Promise<string> {
  const prisma = getPrisma();
  const revision = await prisma.assetRevision.findFirst({
    where: { assetId },
    orderBy: { revisionNumber: "desc" },
    select: { id: true },
  });
  if (!revision) throw new Error("missing revision");
  return revision.id;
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
  const revisionIds = revisions.map((revision) => revision.id);
  const representations = await prisma.assetRepresentation.findMany({
    where: { assetRevisionId: { in: revisionIds } },
    select: { uploadFileId: true },
  });
  await prisma.assetRepresentation.deleteMany({ where: { assetRevisionId: { in: revisionIds } } });
  const fileIds = representations
    .map((representation) => representation.uploadFileId)
    .filter((value): value is string => typeof value === "string");
  await prisma.uploadFile.deleteMany({ where: { id: { in: fileIds } } });
  await prisma.uploadRequest.deleteMany({ where: { id: ids.request } });
  await prisma.assetRevision.deleteMany({ where: { assetId: { in: assetIds } } });
  await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
  await prisma.$disconnect();
});

describe("one revision, many optional formats", () => {
  test("appending later formats keeps the revision, earlier identities, checksums and the primary", async () => {
    const prisma = getPrisma();
    const created = expectOk(
      await createAsset({ id: ids.logo, name: `${runId} logo`, kind: "LOGO" }),
    );
    expect(created.version).toBe(1);
    const revisionId = await latestRevisionId(ids.logo);

    await prisma.uploadRequest.create({
      data: {
        id: ids.request,
        tokenHash: "e".repeat(64),
        purpose: "ADMIN_INTERNAL",
        title: `${runId} internal session`,
        status: "OPEN",
        expiresAt: new Date(Date.now() + 86_400_000),
        maxItems: 50,
      },
    });

    const original = await seedVerifiedRepresentation({
      assetId: ids.logo,
      revisionId,
      id: `${runId}-png-2048`,
      mimeType: "image/png",
      extension: "png",
      width: 2048,
      height: 2048,
      label: "Original",
      variant: "master",
      isPrimary: true,
    });

    // A later external URL append must not change the revision or the primary.
    const appended = expectOk(
      await addAssetRepresentation(
        {
          assetRevisionId: revisionId,
          expectedVersion: 1,
          representation: {
            label: "Print PDF",
            variant: "print",
            format: "PDF",
            sourceFilename: "logo.pdf",
            externalUrl: "https://drive.example/logo.pdf",
          },
        },
        "admin",
      ),
    );
    expect(appended.assetVersion).toBe(2);
    expect(appended.representation.isPrimary).toBe(false);

    const detail = expectOk(await getAssetById(ids.logo));
    expect(detail.revisions).toHaveLength(1);
    expect(detail.primaryRepresentationId).toBe(original.id);
    const png = detail.revisions[0]!.representations.find((item) => item.id === original.id)!;
    expect(png.checksumSha256).toBe("d".repeat(64));
    expect(png.label).toBe("Original");
    expect(png.variant).toBe("master");
    expect(png.width).toBe(2048);
    const pdf = detail.revisions[0]!.representations.find(
      (item) => item.id === appended.representation.id,
    )!;
    expect(pdf.variant).toBe("print");
    expect(pdf.storageType).toBe("EXTERNAL_URL");
    // The asset version moved, the revision did not.
    expect(detail.version).toBe(2);
  });

  test("a PNG alone can be approved and lists as missing a vector master", async () => {
    expectOk(await createAsset({ id: ids.pngOnly, name: `${runId} png only`, kind: "SEAL" }));
    const revisionId = await latestRevisionId(ids.pngOnly);
    await seedVerifiedRepresentation({
      assetId: ids.pngOnly,
      revisionId,
      id: `${runId}-png-only-512`,
      mimeType: "image/png",
      extension: "png",
      width: 512,
      height: 512,
      isPrimary: true,
    });

    const approved = expectOk(
      await updateAsset(
        { id: ids.pngOnly, expectedVersion: 1, changes: { status: "APPROVED" } },
        "admin",
      ),
    );
    expect(approved.status).toBe("APPROVED");

    const listing = expectOk(await listAssets({ missingVectorMaster: true, limit: 100 }));
    expect(listing.items.some((item) => item.id === ids.pngOnly)).toBe(true);
    const listed = listing.items.find((item) => item.id === ids.pngOnly)!;
    expect(listed.vectorMasterRepresentation).toBeNull();
    expect(listed.primaryRepresentation?.id).toBe(`${runId}-png-only-512`);
  });
});

describe("optional vector master", () => {
  test("sets, projects, filters, and clears without touching primary or approval", async () => {
    const revisionId = await latestRevisionId(ids.logo);
    const svg = await seedVerifiedRepresentation({
      assetId: ids.logo,
      revisionId,
      id: `${runId}-svg`,
      mimeType: "image/svg+xml",
      extension: "svg",
      label: "Vector master",
      variant: "source",
    });

    const before = expectOk(await getAssetById(ids.logo));
    const set = expectOk(
      await setAssetVectorMaster(
        { assetRevisionId: revisionId, representationId: svg.id, expectedVersion: before.version },
        "admin",
      ),
    );
    expect(set.vectorMasterRepresentationId).toBe(svg.id);
    expect(set.assetVersion).toBe(before.version + 1);

    const after = expectOk(await getAssetById(ids.logo));
    expect(after.vectorMasterRepresentationId).toBe(svg.id);
    expect(after.revisions[0]!.vectorMasterRepresentationId).toBe(svg.id);
    expect(
      after.revisions[0]!.representations.find((item) => item.id === svg.id)!.isVectorMaster,
    ).toBe(true);
    // Primary and status are untouched by role selection.
    expect(after.primaryRepresentationId).toBe(`${runId}-png-2048`);
    expect(after.status).toBe(before.status);

    const excluded = expectOk(await listAssets({ missingVectorMaster: true, limit: 100 }));
    expect(excluded.items.some((item) => item.id === ids.logo)).toBe(false);
    const full = expectOk(await listAssets({ limit: 100 }));
    expect(full.items.find((item) => item.id === ids.logo)?.vectorMasterRepresentation?.id).toBe(
      svg.id,
    );

    // Matching request: no version bump, no new audit entry.
    const prisma = getPrisma();
    const auditBefore = await prisma.activity.count({
      where: { entityId: ids.logo, action: "ASSET_VECTOR_MASTER_CHANGED" },
    });
    const noop = expectOk(
      await setAssetVectorMaster(
        { assetRevisionId: revisionId, representationId: svg.id, expectedVersion: after.version },
        "admin",
      ),
    );
    expect(noop.assetVersion).toBe(after.version);
    const auditAfter = await prisma.activity.count({
      where: { entityId: ids.logo, action: "ASSET_VECTOR_MASTER_CHANGED" },
    });
    expect(auditAfter).toBe(auditBefore);

    // Clear returns the asset to the missing-vector listing.
    const cleared = expectOk(
      await setAssetVectorMaster(
        { assetRevisionId: revisionId, representationId: null, expectedVersion: after.version },
        "admin",
      ),
    );
    expect(cleared.vectorMasterRepresentationId).toBeNull();
    const missingAgain = expectOk(await listAssets({ missingVectorMaster: true, limit: 100 }));
    expect(missingAgain.items.some((item) => item.id === ids.logo)).toBe(true);
  });

  test("rejects stale versions, foreign revisions and ineligible sources", async () => {
    const revisionId = await latestRevisionId(ids.logo);
    const detail = expectOk(await getAssetById(ids.logo));

    const stale = await setAssetVectorMaster(
      {
        assetRevisionId: revisionId,
        representationId: `${runId}-svg`,
        expectedVersion: detail.version - 1,
      },
      "admin",
    );
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("VERSION_CONFLICT");

    // A representation from a different revision is refused.
    const prismaForLookup = getPrisma();
    const otherRevision = await prismaForLookup.assetRevision.findFirstOrThrow({
      where: { assetId: ids.pngOnly },
      select: { id: true, asset: { select: { version: true } } },
    });
    const foreign = await setAssetVectorMaster(
      {
        assetRevisionId: otherRevision.id,
        representationId: `${runId}-svg`,
        expectedVersion: otherRevision.asset.version,
      },
      "admin",
    );
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe("VALIDATION_ERROR");

    // A verified PNG cannot hold the vector role.
    const pngAttempt = await setAssetVectorMaster(
      {
        assetRevisionId: revisionId,
        representationId: `${runId}-png-2048`,
        expectedVersion: detail.version,
      },
      "admin",
    );
    expect(pngAttempt.ok).toBe(false);
    if (!pngAttempt.ok) expect(pngAttempt.error.code).toBe("VALIDATION_ERROR");
  });

  test("conflicting concurrent assignments leave exactly one master and one winner", async () => {
    const revisionId = await latestRevisionId(ids.logo);
    await seedVerifiedRepresentation({
      assetId: ids.logo,
      revisionId,
      id: `${runId}-svg-second`,
      mimeType: "image/svg+xml",
      extension: "svg",
    });
    const detail = expectOk(await getAssetById(ids.logo));

    const [first, second] = await Promise.all([
      setAssetVectorMaster(
        {
          assetRevisionId: revisionId,
          representationId: `${runId}-svg`,
          expectedVersion: detail.version,
        },
        "admin",
      ),
      setAssetVectorMaster(
        {
          assetRevisionId: revisionId,
          representationId: `${runId}-svg-second`,
          expectedVersion: detail.version,
        },
        "admin",
      ),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    const loser = outcomes.find((outcome) => !outcome.ok);
    expect(loser && !loser.ok ? loser.error.code : null).toBe("VERSION_CONFLICT");

    const prisma = getPrisma();
    const masters = await prisma.assetRepresentation.count({
      where: { assetRevisionId: revisionId, isVectorMaster: true },
    });
    expect(masters).toBe(1);
    const after = expectOk(await getAssetById(ids.logo));
    expect(after.version).toBe(detail.version + 1);
  });

  test("a master on older artwork does not satisfy the latest-revision filter", async () => {
    const prisma = getPrisma();
    const olderRevision = await latestRevisionId(ids.logo);
    const oldDetail = expectOk(await getAssetById(ids.logo));
    expectOk(
      await setAssetVectorMaster(
        {
          assetRevisionId: olderRevision,
          representationId: `${runId}-svg`,
          expectedVersion: oldDetail.version,
        },
        "admin",
      ),
    );

    // A new revision with only a PNG: the older master must not count.
    const refreshed = expectOk(await getAssetById(ids.logo));
    const createdRevision = expectOk(
      await createAssetRevision(
        { assetId: ids.logo, expectedVersion: refreshed.version, label: "New artwork" },
        "admin",
      ),
    );
    await seedVerifiedRepresentation({
      assetId: ids.logo,
      revisionId: createdRevision.revision.id,
      id: `${runId}-png-rev2`,
      mimeType: "image/png",
      extension: "png",
      width: 1024,
      height: 1024,
      isPrimary: true,
    });

    const latest = expectOk(await getAssetById(ids.logo));
    expect(latest.latestRevisionNumber).toBe(2);
    expect(latest.vectorMasterRepresentationId).toBeNull();
    expect(
      latest.revisions.find((rev) => rev.revisionNumber === 1)?.vectorMasterRepresentationId,
    ).toBe(`${runId}-svg`);

    const missing = expectOk(await listAssets({ missingVectorMaster: true, limit: 100 }));
    expect(missing.items.some((item) => item.id === ids.logo)).toBe(true);

    const prismaCount = await prisma.assetRepresentation.count({
      where: { assetRevisionId: olderRevision, isVectorMaster: true },
    });
    expect(prismaCount).toBe(1);
  });

  test("SUPERSEDED assets reject role changes without a version bump", async () => {
    expectOk(await createAsset({ id: ids.superseded, name: `${runId} superseded`, kind: "SEAL" }));
    const revisionId = await latestRevisionId(ids.superseded);
    await seedVerifiedRepresentation({
      assetId: ids.superseded,
      revisionId,
      id: `${runId}-svg-superseded`,
      mimeType: "image/svg+xml",
      extension: "svg",
      isPrimary: true,
    });
    const approved = expectOk(
      await updateAsset(
        { id: ids.superseded, expectedVersion: 1, changes: { status: "APPROVED" } },
        "admin",
      ),
    );
    const superseded = expectOk(
      await updateAsset(
        {
          id: ids.superseded,
          expectedVersion: approved.version,
          changes: { status: "SUPERSEDED" },
        },
        "admin",
      ),
    );

    const rejected = await setAssetVectorMaster(
      {
        assetRevisionId: revisionId,
        representationId: `${runId}-svg-superseded`,
        expectedVersion: superseded.version,
      },
      "admin",
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error.code).toBe("VALIDATION_ERROR");

    const prisma = getPrisma();
    const stored = await prisma.asset.findUniqueOrThrow({
      where: { id: ids.superseded },
      select: { version: true },
    });
    expect(stored.version).toBe(superseded.version);
    const masters = await prisma.assetRepresentation.count({
      where: { assetRevisionId: revisionId, isVectorMaster: true },
    });
    expect(masters).toBe(0);
  });
});
