import { afterAll, describe, expect, test, vi } from "vitest";

/**
 * Scoped module mock: only the UPLOAD_SUBMITTED audit call can be made to fail.
 * Every other activity call delegates to the original implementation, and the
 * Prisma transaction itself is never mocked.
 */
const activityControl = vi.hoisted(() => ({ failNextUploadSubmitted: false }));

vi.mock("@/lib/campaign/activity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/campaign/activity")>();
  return {
    ...actual,
    createActivityTx: async (tx: unknown, params: { action?: string }) => {
      if (activityControl.failNextUploadSubmitted && params?.action === "UPLOAD_SUBMITTED") {
        activityControl.failNextUploadSubmitted = false;
        throw new Error("SIMULATED_ACTIVITY_FAILURE");
      }
      return actual.createActivityTx(tx as never, params as never);
    },
  };
});

import {
  createAsset,
  createUploadRequest,
  finalizeUploadRequest,
  reserveUploadFile,
  verifyUploadFile,
} from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";
import { MockBlobStorage } from "../__mocks__/blob-storage";

/**
 * Finalization rollback (upgrade plan section 6, "Atomic persistence and
 * races" item 11; test-matrix case "Finalize failure — inject Activity failure
 * after data writes — no Assets/representations/request consumption survive
 * rollback").
 *
 * A failure raised by createActivityTx for UPLOAD_SUBMITTED happens after the
 * conditional request update and all child writes, so it proves the whole
 * PostgreSQL transaction rolls back while staged VERIFIED files survive for an
 * identical retry.
 *
 * NOT EXECUTED in this pass: requires a disposable PostgreSQL database.
 */

const runId = `int-fin-rollback-${Date.now()}`;
const provider = new MockBlobStorage();
const requestIds: string[] = [];
const assetIds: string[] = [];

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

function pngBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(bytes.buffer).setUint32(16, 2);
  new DataView(bytes.buffer).setUint32(20, 3);
  bytes[24] = 0x08;
  bytes[25] = 0x06;
  return bytes;
}

afterAll(async () => {
  const prisma = getPrisma();
  const revisions = await prisma.assetRevision.findMany({
    where: { assetId: { in: assetIds } },
    select: { id: true },
  });
  await prisma.activity.deleteMany({
    where: { entityId: { in: [...assetIds, ...requestIds] } },
  });
  await prisma.assetRepresentation.deleteMany({
    where: { assetRevisionId: { in: revisions.map((revision) => revision.id) } },
  });
  await prisma.uploadFile.deleteMany({ where: { uploadRequestId: { in: requestIds } } });
  await prisma.uploadRequest.deleteMany({ where: { id: { in: requestIds } } });
  await prisma.assetRevision.deleteMany({ where: { assetId: { in: assetIds } } });
  await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
  await prisma.$disconnect();
});

describe("Finalization activity rollback", () => {
  test("a UPLOAD_SUBMITTED audit failure rolls back every write and permits an exact retry", async () => {
    // Targeted mode proves the parent Asset is unchanged by the failed attempt.
    const asset = expectOk(
      await createAsset({ id: `${runId}-target`, name: runId, kind: "test" }),
    );
    assetIds.push(asset.id);
    expect(asset.version).toBe(1);
    const revisionBefore = await getPrisma().assetRevision.findFirstOrThrow({
      where: { assetId: asset.id },
    });

    const created = expectOk(
      await createUploadRequest({
        title: `${runId} rollback`,
        targetAssetId: asset.id,
      }),
    );
    requestIds.push(created.id);
    const rawToken = created.uploadUrl.split("/upload/")[1]!;

    const clientItemId = crypto.randomUUID();
    const reserved = expectOk(
      await reserveUploadFile(rawToken, {
        clientItemId,
        sourceFilename: "rollback.png",
        declaredMimeType: "image/png",
        expectedByteSize: 40,
      }),
    );
    provider.put(reserved.blobPathname, pngBytes(40));
    const verified = expectOk(
      await verifyUploadFile(rawToken, { fileId: reserved.fileId }, { provider }),
    );
    expect(verified.status).toBe("VERIFIED");

    const submissionKey = crypto.randomUUID();
    const input = {
      submissionKey,
      items: [
        {
          clientItemId,
          type: "FILE" as const,
          fileId: reserved.fileId,
          name: `${runId} artwork`,
          kind: "artwork",
          notes: runId,
        },
      ],
    };

    activityControl.failNextUploadSubmitted = true;
    const failed = await finalizeUploadRequest(rawToken, input);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe("INTERNAL_ERROR");
      expect(JSON.stringify(failed.error)).not.toContain("SIMULATED_ACTIVITY_FAILURE");
    }

    const prisma = getPrisma();

    // Request still OPEN with no receipt or hash from the failed attempt.
    const requestRow = await prisma.uploadRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(requestRow.status).toBe("OPEN");
    expect(requestRow.submittedAt).toBeNull();
    expect(requestRow.submissionKey).toBeNull();
    expect(requestRow.submissionHash).toBeNull();
    expect(requestRow.submissionReceipt).toBeNull();

    // Staged file is untouched and still unbound.
    const fileRow = await prisma.uploadFile.findUniqueOrThrow({ where: { id: reserved.fileId } });
    expect(fileRow.status).toBe("VERIFIED");
    expect(
      await prisma.assetRepresentation.count({ where: { uploadFileId: reserved.fileId } }),
    ).toBe(0);

    // Parent Asset unchanged: same version, no new revision or representation.
    const assetRow = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(assetRow.version).toBe(1);
    const revisionsAfter = await prisma.assetRevision.findMany({ where: { assetId: asset.id } });
    expect(revisionsAfter).toHaveLength(1);
    expect(revisionsAfter[0]!.id).toBe(revisionBefore.id);
    expect(
      await prisma.assetRepresentation.count({
        where: { assetRevisionId: revisionBefore.id },
      }),
    ).toBe(0);

    // No audit survived the rollback for either the request or the parent.
    expect(
      await prisma.activity.count({
        where: { entityId: created.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(0);
    expect(
      await prisma.activity.count({
        where: { entityId: asset.id, action: "ASSET_REPRESENTATION_ADDED" },
      }),
    ).toBe(0);

    // Implementation restored: the identical input now succeeds.
    activityControl.failNextUploadSubmitted = false;
    const retried = expectOk(await finalizeUploadRequest(rawToken, input));
    expect(retried.receipt.submissionKey).toBe(submissionKey);
    expect(retried.receipt.itemCount).toBe(1);

    const submittedRow = await prisma.uploadRequest.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(submittedRow.status).toBe("SUBMITTED");
    expect(submittedRow.submissionKey).toBe(submissionKey);

    const attachedRow = await prisma.uploadFile.findUniqueOrThrow({
      where: { id: reserved.fileId },
    });
    expect(attachedRow.status).toBe("ATTACHED");

    const finalAsset = await prisma.asset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(finalAsset.version).toBe(2);
    const finalRevisions = await prisma.assetRevision.findMany({
      where: { assetId: asset.id },
      orderBy: { revisionNumber: "asc" },
    });
    expect(finalRevisions).toHaveLength(2);
    expect(
      await prisma.assetRepresentation.count({
        where: { assetRevisionId: finalRevisions[1]!.id },
      }),
    ).toBe(1);
    expect(
      await prisma.activity.count({
        where: { entityId: created.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(1);
  });
});
