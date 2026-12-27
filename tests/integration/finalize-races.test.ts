import { afterAll, describe, expect, test } from "vitest";
import {
  createUploadRequest,
  finalizeUploadRequest,
  reserveUploadFile,
  revokeUploadRequest,
  runUploadCleanup,
  selectDiscardableUploadFiles,
  verifyUploadFile,
} from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";
import { MockBlobStorage } from "../__mocks__/blob-storage";

/**
 * Finalization and reservation races (upgrade plan section 6, "Atomic
 * persistence and races", "Failure and retry outcomes"; plan test-matrix cases
 * "File reservation" races, "Finalize races", and "Terminal states").
 *
 * Every case starts its racers together with independent service calls (no
 * sleeps), creates run-scoped rows, snapshots before, reads persisted state
 * after, and cleans only the IDs it owns. Real PostgreSQL transactions are
 * used; storage stays the in-memory fake.
 *
 * NOT EXECUTED in this pass: requires a disposable PostgreSQL database.
 */

const runId = `int-fin-race-${Date.now()}`;
const requestIds: string[] = [];
const provider = new MockBlobStorage();

function expectOk<T>(result: { ok: true; data: T } | { ok: false; error: unknown }): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

function expectFail(
  result: { ok: true; data: unknown } | { ok: false; error: { code: string } },
  code: string,
): void {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected failure but got success");
  expect(result.error.code).toBe(code);
}

function rawTokenFrom(uploadUrl: string): string {
  const token = uploadUrl.split("/upload/")[1];
  expect(token).toHaveLength(43);
  return token;
}

function pngBytes(size: number, width = 2, height = 3): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes[24] = 0x08;
  bytes[25] = 0x06;
  return bytes;
}

async function createOpenRequest(maxItems = 20): Promise<{ id: string; rawToken: string }> {
  const created = expectOk(
    await createUploadRequest({ title: `${runId} link ${requestIds.length + 1}`, maxItems }),
  );
  requestIds.push(created.id);
  return { id: created.id, rawToken: rawTokenFrom(created.uploadUrl) };
}

async function reserveAndVerifyPng(
  request: { rawToken: string },
  clientItemId: string,
  size = 33,
): Promise<{ fileId: string; clientItemId: string }> {
  const reserved = expectOk(
    await reserveUploadFile(request.rawToken, {
      clientItemId,
      sourceFilename: "artwork.png",
      declaredMimeType: "image/png",
      expectedByteSize: size,
    }),
  );
  provider.put(reserved.blobPathname, pngBytes(size));
  const verified = expectOk(
    await verifyUploadFile(request.rawToken, { fileId: reserved.fileId }, { provider }),
  );
  expect(verified.status).toBe("VERIFIED");
  return { fileId: reserved.fileId, clientItemId };
}

function finalizeInput(submissionKey: string, items: Array<Record<string, unknown>>) {
  return { submissionKey, items };
}

function singleFileItem(fileId: string, clientItemId: string, notes = runId) {
  return {
    clientItemId,
    type: "FILE" as const,
    fileId,
    name: `${runId} artwork`,
    kind: "artwork",
    notes,
  };
}

afterAll(async () => {
  const prisma = getPrisma();
  const untargeted = await prisma.asset.findMany({ where: { notes: runId }, select: { id: true } });
  const assetIds = untargeted.map((asset) => asset.id);
  const revisions = await prisma.assetRevision.findMany({
    where: { assetId: { in: assetIds } },
    select: { id: true },
  });
  const revisionIds = revisions.map((revision) => revision.id);

  await prisma.activity.deleteMany({
    where: { entityId: { in: [...assetIds, ...requestIds] } },
  });
  await prisma.assetRepresentation.deleteMany({
    where: {
      OR: [{ assetRevisionId: { in: revisionIds } }, { uploadRequestId: { in: requestIds } }],
    },
  });
  await prisma.uploadFile.deleteMany({ where: { uploadRequestId: { in: requestIds } } });
  await prisma.uploadRequest.deleteMany({ where: { id: { in: requestIds } } });
  await prisma.assetRevision.deleteMany({ where: { assetId: { in: assetIds } } });
  await prisma.asset.deleteMany({ where: { id: { in: assetIds } } });
  await prisma.$disconnect();
});

describe("Reservation races", () => {
  test("two distinct items racing for the last lifetime slot fit exactly one", async () => {
    // maxItems 1 → 3 lifetime slots.
    const request = await createOpenRequest(1);
    for (let index = 0; index < 2; index += 1) {
      expectOk(
        await reserveUploadFile(request.rawToken, {
          clientItemId: crypto.randomUUID(),
          sourceFilename: `filled-${index}.png`,
          declaredMimeType: "image/png",
          expectedByteSize: 33,
        }),
      );
    }

    const before = await getPrisma().uploadFile.count({
      where: { uploadRequestId: request.id },
    });
    expect(before).toBe(2);

    const clientA = crypto.randomUUID();
    const clientB = crypto.randomUUID();
    const [a, b] = await Promise.all([
      reserveUploadFile(request.rawToken, {
        clientItemId: clientA,
        sourceFilename: "race-a.png",
        declaredMimeType: "image/png",
        expectedByteSize: 33,
      }),
      reserveUploadFile(request.rawToken, {
        clientItemId: clientB,
        sourceFilename: "race-b.png",
        declaredMimeType: "image/png",
        expectedByteSize: 33,
      }),
    ]);

    const successes = [a, b].filter((outcome) => outcome.ok);
    const failures = [a, b].filter((outcome) => !outcome.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expectFail(failures[0]!, "UPLOAD_LIMIT_EXCEEDED");

    const rows = await getPrisma().uploadFile.findMany({
      where: { uploadRequestId: request.id },
    });
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((row) => row.clientItemId)).size).toBe(3);
  });

  test("two distinct items racing for the last byte budget fit exactly one", async () => {
    const request = await createOpenRequest(20);
    const bigSize = 104_857_600;

    // 9 × 100 MB = 943,718,400 B; budget is 1,073,741,824 B, so exactly one
    // further 100 MB reservation fits.
    for (let index = 0; index < 9; index += 1) {
      expectOk(
        await reserveUploadFile(request.rawToken, {
          clientItemId: crypto.randomUUID(),
          sourceFilename: `budget-${index}.zip`,
          declaredMimeType: "application/zip",
          expectedByteSize: bigSize,
        }),
      );
    }

    const before = await getPrisma().uploadFile.aggregate({
      _sum: { expectedByteSize: true },
      where: { uploadRequestId: request.id },
    });
    expect(Number(before._sum.expectedByteSize)).toBe(9 * bigSize);

    const [a, b] = await Promise.all([
      reserveUploadFile(request.rawToken, {
        clientItemId: crypto.randomUUID(),
        sourceFilename: "budget-race-a.zip",
        declaredMimeType: "application/zip",
        expectedByteSize: bigSize,
      }),
      reserveUploadFile(request.rawToken, {
        clientItemId: crypto.randomUUID(),
        sourceFilename: "budget-race-b.zip",
        declaredMimeType: "application/zip",
        expectedByteSize: bigSize,
      }),
    ]);

    expect([a, b].filter((outcome) => outcome.ok)).toHaveLength(1);
    const failures = [a, b].filter((outcome) => !outcome.ok);
    expectFail(failures[0]!, "UPLOAD_LIMIT_EXCEEDED");

    const after = await getPrisma().uploadFile.aggregate({
      _sum: { expectedByteSize: true },
      where: { uploadRequestId: request.id },
    });
    expect(Number(after._sum.expectedByteSize)).toBe(10 * bigSize);
    const count = await getPrisma().uploadFile.count({ where: { uploadRequestId: request.id } });
    expect(count).toBe(10);
  });

  test("authorizations at count two allow exactly one more transfer", async () => {
    const request = await createOpenRequest(2);
    const reserved = expectOk(
      await reserveUploadFile(request.rawToken, {
        clientItemId: crypto.randomUUID(),
        sourceFilename: "authorization.png",
        declaredMimeType: "image/png",
        expectedByteSize: 33,
      }),
    );

    const { authorizeUploadFileTransfer } = await import("@/lib/campaign");
    // Two authorizations already consumed.
    for (let index = 0; index < 2; index += 1) {
      expectOk(await authorizeUploadFileTransfer(request.rawToken, { fileId: reserved.fileId }));
    }

    const [a, b] = await Promise.all([
      authorizeUploadFileTransfer(request.rawToken, { fileId: reserved.fileId }),
      authorizeUploadFileTransfer(request.rawToken, { fileId: reserved.fileId }),
    ]);

    expect([a, b].filter((outcome) => outcome.ok)).toHaveLength(1);
    const failures = [a, b].filter((outcome) => !outcome.ok);
    expectFail(failures[0]!, "UPLOAD_LIMIT_EXCEEDED");

    const row = await getPrisma().uploadFile.findUniqueOrThrow({
      where: { id: reserved.fileId },
    });
    expect(row.authorizationCount).toBe(3);
  });
});

describe("Finalization races and replay", () => {
  test("identical concurrent finalizations both receive the same receipt and persist one submission", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());
    const submissionKey = crypto.randomUUID();
    const input = finalizeInput(submissionKey, [
      singleFileItem(item.fileId, item.clientItemId),
    ]);

    const [first, second] = await Promise.all([
      finalizeUploadRequest(request.rawToken, input),
      finalizeUploadRequest(request.rawToken, input),
    ]);

    const firstReceipt = expectOk(first);
    const secondReceipt = expectOk(second);
    expect(firstReceipt.receipt).toEqual(secondReceipt.receipt);
    expect(firstReceipt.receipt.submissionKey).toBe(submissionKey);
    expect(firstReceipt.receipt.itemCount).toBe(1);

    const prisma = getPrisma();
    const row = await prisma.uploadRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("SUBMITTED");

    const assets = await prisma.asset.findMany({ where: { notes: runId } });
    expect(assets).toHaveLength(1);
    const revisions = await prisma.assetRevision.findMany({
      where: { assetId: assets[0]!.id },
    });
    expect(revisions).toHaveLength(1);
    const representations = await prisma.assetRepresentation.findMany({
      where: { assetRevisionId: revisions[0]!.id },
    });
    expect(representations).toHaveLength(1);
    expect(
      await prisma.activity.count({
        where: { entityId: request.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(1);
    const files = await prisma.uploadFile.findMany({
      where: { uploadRequestId: request.id, status: "ATTACHED" },
    });
    expect(files).toHaveLength(1);
  });

  test("different concurrent keys produce one winner and UPLOAD_ALREADY_SUBMITTED for the loser", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());
    const itemPayload = singleFileItem(item.fileId, item.clientItemId);

    const [a, b] = await Promise.all([
      finalizeUploadRequest(
        request.rawToken,
        finalizeInput(crypto.randomUUID(), [itemPayload]),
      ),
      finalizeUploadRequest(
        request.rawToken,
        finalizeInput(crypto.randomUUID(), [itemPayload]),
      ),
    ]);

    const successes = [a, b].filter((outcome) => outcome.ok);
    const failures = [a, b].filter((outcome) => !outcome.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expectFail(failures[0]!, "UPLOAD_ALREADY_SUBMITTED");

    const assets = await getPrisma().asset.findMany({ where: { notes: runId } });
    expect(assets.length).toBeGreaterThanOrEqual(1);
    const row = await getPrisma().uploadRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(row.status).toBe("SUBMITTED");
    expect(
      await getPrisma().activity.count({
        where: { entityId: request.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(1);
  });

  test("reusing the same key with a changed payload is rejected as already submitted", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());
    const submissionKey = crypto.randomUUID();

    expectOk(
      await finalizeUploadRequest(
        request.rawToken,
        finalizeInput(submissionKey, [singleFileItem(item.fileId, item.clientItemId)]),
      ),
    );

    expectFail(
      await finalizeUploadRequest(
        request.rawToken,
        finalizeInput(submissionKey, [
          singleFileItem(item.fileId, item.clientItemId, `${runId} edited notes`),
        ]),
      ),
      "UPLOAD_ALREADY_SUBMITTED",
    );

    // Exactly one UPLOAD_SUBMITTED event; the rejected replay wrote nothing.
    expect(
      await getPrisma().activity.count({
        where: { entityId: request.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(1);
  });

  test("an identical replay after expiry still returns the stored receipt", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());
    const submissionKey = crypto.randomUUID();
    const input = finalizeInput(submissionKey, [
      singleFileItem(item.fileId, item.clientItemId),
    ]);

    const original = expectOk(await finalizeUploadRequest(request.rawToken, input));

    // Terminal-state expiry: the authored constraint keeps expiresAt > createdAt,
    // so the original validity interval is preserved rather than rewritten.
    await getPrisma().uploadRequest.update({
      where: { id: request.id },
      data: {
        createdAt: new Date(Date.now() - 26 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      },
    });

    const replay = expectOk(await finalizeUploadRequest(request.rawToken, input));
    expect(replay.receipt).toEqual(original.receipt);
    expect(
      await getPrisma().activity.count({
        where: { entityId: request.id, action: "UPLOAD_SUBMITTED" },
      }),
    ).toBe(1);
  });

  test("revoke racing finalize leaves a coherent terminal state in either order", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());

    const [revokeOutcome, finalizeOutcome] = await Promise.all([
      revokeUploadRequest({ id: request.id }),
      finalizeUploadRequest(
        request.rawToken,
        finalizeInput(crypto.randomUUID(), [singleFileItem(item.fileId, item.clientItemId)]),
      ),
    ]);

    const prisma = getPrisma();
    const row = await prisma.uploadRequest.findUniqueOrThrow({ where: { id: request.id } });
    const file = await prisma.uploadFile.findUniqueOrThrow({ where: { id: item.fileId } });

    if (finalizeOutcome.ok) {
      // Finalize won: the request is SUBMITTED and the revoke was refused.
      expect(row.status).toBe("SUBMITTED");
      expect(revokeOutcome.ok).toBe(false);
      if (!revokeOutcome.ok) {
        expect(revokeOutcome.error.code).toBe("UPLOAD_ALREADY_SUBMITTED");
      }
      expect(file.status).toBe("ATTACHED");
    } else {
      // Revoke won: the request is REVOKED and nothing was attached.
      expect(row.status).toBe("REVOKED");
      expect(revokeOutcome.ok).toBe(true);
      expect(finalizeOutcome.error.code).toBe("UPLOAD_REVOKED");
      expect(file.status).toBe("VERIFIED");
      const attached = await prisma.uploadFile.findMany({
        where: { uploadRequestId: request.id, status: "ATTACHED" },
      });
      expect(attached).toHaveLength(0);
    }
  });
});

describe("Cleanup safety for attached files", () => {
  test("cleanup never selects an ATTACHED file even when every deadline is old", async () => {
    const request = await createOpenRequest();
    const item = await reserveAndVerifyPng(request, crypto.randomUUID());
    expectOk(
      await finalizeUploadRequest(
        request.rawToken,
        finalizeInput(crypto.randomUUID(), [singleFileItem(item.fileId, item.clientItemId)]),
      ),
    );

    // Age every timestamp that could make the file a cleanup candidate.
    const ancient = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await getPrisma().uploadFile.update({
      where: { id: item.fileId },
      data: { createdAt: ancient, authorizationExpiresAt: ancient },
    });
    await getPrisma().uploadRequest.update({
      where: { id: request.id },
      data: { createdAt: ancient, expiresAt: new Date(ancient.getTime() + 60_000) },
    });

    const candidates = await selectDiscardableUploadFiles({ requestId: request.id });
    expect(candidates.map((candidate) => candidate.id)).not.toContain(item.fileId);

    const summary = await runUploadCleanup({
      requestId: request.id,
      provider,
      apply: true,
    });
    expect(summary.deletedCount).toBe(0);

    const file = await getPrisma().uploadFile.findUniqueOrThrow({ where: { id: item.fileId } });
    expect(file.status).toBe("ATTACHED");
    expect(provider.has(file.blobPathname)).toBe(true);
  });
});
