import { describe, it, expect } from "vitest";
import {
  createAdminUploadSession,
  listAdminUploadSessions,
  cancelAdminUploadSession,
  getUploadRequest,
  finalizeUploadRequestByRequestId,
  listUploadRequests,
  regenerateUploadRequest,
  revokeUploadRequest,
} from "../../lib/campaign";

import { getPrisma } from "../../lib/prisma";

describe("Internal Upload Sessions Integration", () => {
  it("creates an internal admin upload session with ADMIN_INTERNAL purpose", async () => {
    const res = await createAdminUploadSession();
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.id).toBeDefined();
      expect(res.data.status).toBe("OPEN");
      expect(res.data.effectiveStatus).toBe("OPEN");
      expect(res.data.maxItems).toBe(50);
      expect((res.data as any).uploadUrl).toBeUndefined();

      // Cancel session
      const cancelRes = await cancelAdminUploadSession(res.data.id);
      expect(cancelRes.ok).toBe(true);
      if (cancelRes.ok) {
        expect(cancelRes.data.status).toBe("REVOKED");
      }
    }
  });

  it("serializes cancellation with finalization and preserves the terminal state", async () => {
    const session = await createAdminUploadSession();
    if (!session.ok) throw new Error(session.error.message);
    const id = session.data.id;
    const [finalized, canceled] = await Promise.all([
      finalizeUploadRequestByRequestId(
        id,
        {
          submissionKey: crypto.randomUUID(),
          items: [
            {
              clientItemId: crypto.randomUUID(),
              type: "EXTERNAL_URL",
              externalUrl: "https://example.org/test-race",
              name: "Internal cancellation race fixture",
              kind: "artwork",
            },
          ],
        },
        "admin",
      ),
      cancelAdminUploadSession(id),
    ]);
    expect(Number(finalized.ok) + Number(canceled.ok)).toBe(1);
    const stored = await getPrisma().uploadRequest.findUniqueOrThrow({ where: { id } });
    if (finalized.ok) {
      expect(canceled).toMatchObject({ error: { code: "UPLOAD_ALREADY_SUBMITTED" } });
      expect(stored.status).toBe("SUBMITTED");
      expect(stored.submissionReceipt).toBeTruthy();
      expect(stored.revokedAt).toBeNull();
    } else {
      expect(finalized.error.code).toBe("UPLOAD_REVOKED");
      expect(stored.status).toBe("REVOKED");
      expect(stored.submissionReceipt).toBeNull();
    }
  });

  it("lists internal upload sessions separately from contributor links", async () => {
    const session = await createAdminUploadSession();
    expect(session.ok).toBe(true);

    if (session.ok) {
      const internalList = await listAdminUploadSessions({ limit: 10 });
      expect(internalList.ok).toBe(true);
      if (internalList.ok) {
        const found = internalList.data.items.some((i) => i.id === session.data.id);
        expect(found).toBe(true);
      }

      const contributorList = await listUploadRequests({ limit: 100 });
      expect(contributorList.ok).toBe(true);
      if (contributorList.ok) {
        expect(contributorList.data.items.some((i) => i.id === session.data.id)).toBe(false);
      }
      expect(await getUploadRequest({ id: session.data.id })).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(await revokeUploadRequest({ id: session.data.id })).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(await regenerateUploadRequest({ id: session.data.id })).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });

      // Cleanup session
      await cancelAdminUploadSession(session.data.id);
    }
  });
});
