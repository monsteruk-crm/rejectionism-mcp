import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Revision-scoped internal upload entry point ("Add format or size").
 *
 * The action must forward the parent asset ID and the exact revision ID
 * together and never reduce the request to an asset-only or untargeted session.
 * The service re-validates the pair server-side, so a tampered link cannot
 * retarget an upload.
 */

vi.mock("@/lib/auth/boundaries", () => ({
  requireAdminAction: vi.fn(async () => {}),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/campaign/admin-upload-sessions", () => ({
  createAdminUploadSession: vi.fn(),
  cancelAdminUploadSession: vi.fn(),
  listAdminUploadSessions: vi.fn(),
}));

import { requireAdminAction } from "@/lib/auth/boundaries";
import { createAdminUploadSession } from "@/lib/campaign/admin-upload-sessions";
import { createAdminUploadSessionAction } from "@/app/admin/assets/upload/actions";

describe("internal upload session target forwarding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards the parent asset and exact revision together", async () => {
    (createAdminUploadSession as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      data: {
        id: "session1",
        status: "OPEN",
        effectiveStatus: "OPEN",
        expiresAt: "2026-12-28T00:00:00.000Z",
        maxItems: 50,
        targetAssetId: "asset1",
        targetRevisionId: "rev1",
        targetAssetVersion: 4,
        createdAt: "2026-12-27T00:00:00.000Z",
        submittedAt: null,
      },
    });

    const fd = new FormData();
    fd.set("targetAssetId", "asset1");
    fd.set("targetRevisionId", "rev1");

    const result = await createAdminUploadSessionAction(null, fd);

    expect(result.ok).toBe(true);
    expect(createAdminUploadSession).toHaveBeenCalledWith(
      { targetAssetId: "asset1", targetRevisionId: "rev1" },
      "admin",
    );
  });

  it("keeps an asset-only target distinct from a revision target", async () => {
    (createAdminUploadSession as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      data: {
        id: "session2",
        status: "OPEN",
        effectiveStatus: "OPEN",
        expiresAt: "2026-12-28T00:00:00.000Z",
        maxItems: 50,
        targetAssetId: "asset1",
        targetRevisionId: null,
        targetAssetVersion: 4,
        createdAt: "2026-12-27T00:00:00.000Z",
        submittedAt: null,
      },
    });

    const fd = new FormData();
    fd.set("targetAssetId", "asset1");

    await createAdminUploadSessionAction(null, fd);

    expect(createAdminUploadSession).toHaveBeenCalledWith(
      { targetAssetId: "asset1", targetRevisionId: null },
      "admin",
    );
  });

  it("surfaces a wrong-parent rejection from the service unchanged", async () => {
    (createAdminUploadSession as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "The revision does not belong to the target asset.",
      },
    });

    const fd = new FormData();
    fd.set("targetAssetId", "asset1");
    fd.set("targetRevisionId", "rev_other_asset");

    const result = await createAdminUploadSessionAction(null, fd);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("VALIDATION_ERROR");
    }
    expect(requireAdminAction).toHaveBeenCalled();
  });
});
