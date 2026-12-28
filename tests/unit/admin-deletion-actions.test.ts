import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelDeletionAction,
  confirmDeletionAction,
  previewDeletionAction,
  retryDeletionCleanupAction,
} from "../../app/admin/deletion-actions";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));

const mocks = vi.hoisted(() => ({
  requireDestructiveAdminAction: vi.fn(),
  createDeletionPreview: vi.fn(),
  confirmDeletion: vi.fn(),
  cancelDeletion: vi.fn(),
  getDeletionOperation: vi.fn(),
  retryDeletionCleanup: vi.fn(),
}));

vi.mock("@/lib/auth/boundaries", () => ({
  requireDestructiveAdminAction: mocks.requireDestructiveAdminAction,
}));

vi.mock("@/lib/campaign", () => ({
  createDeletionPreview: mocks.createDeletionPreview,
  confirmDeletion: mocks.confirmDeletion,
  cancelDeletion: mocks.cancelDeletion,
  getDeletionOperation: mocks.getDeletionOperation,
  retryDeletionCleanup: mocks.retryDeletionCleanup,
}));

const {
  requireDestructiveAdminAction,
  createDeletionPreview,
  confirmDeletion,
  cancelDeletion,
  getDeletionOperation,
  retryDeletionCleanup,
} = mocks;

function targetForm() {
  const formData = new FormData();
  formData.set("entityType", "WORK_ITEM");
  formData.set("id", "wi_1");
  formData.set("expectedVersion", "4");
  return formData;
}

beforeEach(() => {
  requireDestructiveAdminAction.mockReset();
  requireDestructiveAdminAction.mockResolvedValue({ sessionDigest: "digest-abc" });
  createDeletionPreview.mockReset();
  confirmDeletion.mockReset();
  cancelDeletion.mockReset();
  getDeletionOperation.mockReset();
  retryDeletionCleanup.mockReset();
});

describe("previewDeletionAction", () => {
  it("always takes the destructive guard before parsing input", async () => {
    createDeletionPreview.mockResolvedValue({ ok: true, data: { canConfirm: true } });
    await previewDeletionAction(null, targetForm());
    expect(requireDestructiveAdminAction).toHaveBeenCalledTimes(1);
  });

  it("forwards only explicit typed targets and the session digest", async () => {
    createDeletionPreview.mockResolvedValue({ ok: true, data: { canConfirm: true } });
    await previewDeletionAction(null, targetForm());

    expect(createDeletionPreview).toHaveBeenCalledWith(
      {
        targets: [{ kind: "ENTITY", entityType: "WORK_ITEM", id: "wi_1", expectedVersion: 4 }],
      },
      "digest-abc",
    );
  });

  it("refuses a request without explicit targets", async () => {
    const result = await previewDeletionAction(null, new FormData());
    expect(result.ok).toBe(false);
    expect(createDeletionPreview).not.toHaveBeenCalled();
  });

  it("refuses malformed parallel arrays", async () => {
    const formData = new FormData();
    formData.append("entityType", "WORK_ITEM");
    formData.append("id", "wi_1");
    const result = await previewDeletionAction(null, formData);
    expect(result.ok).toBe(false);
    expect(createDeletionPreview).not.toHaveBeenCalled();
  });

  it("surfaces a blocked preview unchanged so the UI can list blockers", async () => {
    createDeletionPreview.mockResolvedValue({
      ok: true,
      data: { canConfirm: false, blockers: [{ code: "BLOCKED", message: "Archive first." }] },
    });
    const result = await previewDeletionAction(null, targetForm());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result.data as { canConfirm: boolean }).canConfirm).toBe(false);
    }
  });
});

describe("confirmDeletionAction", () => {
  function confirmForm(password = "s3cret") {
    const formData = new FormData();
    formData.set("operationId", "dop_1");
    formData.set("proof", "p".repeat(43));
    formData.set("phrase", "DELETE");
    formData.set("password", password);
    formData.set("agreeToAllEffects", "on");
    return formData;
  }

  it("passes the human confirmation through and returns no password", async () => {
    confirmDeletion.mockResolvedValue({
      ok: true,
      data: {
        operationId: "dop_1",
        state: "COMMITTED",
        committedAt: "2026-12-27T00:00:00.000Z",
        removedTargets: 1,
        removedFiles: 0,
        pendingCleanup: 0,
        bytesRemoved: "0",
        bytesPending: "0",
        duplicate: false,
      },
    });

    await expect(confirmDeletionAction(null, confirmForm())).rejects.toThrow(
      /^redirect \/admin\/deletions\/dop_1$/,
    );

    expect(confirmDeletion).toHaveBeenCalledWith(
      {
        operationId: "dop_1",
        proof: "p".repeat(43),
        phrase: "DELETE",
        password: "s3cret",
        agreeToAllEffects: true,
      },
      "digest-abc",
    );
  });

  it("treats an unchecked agreement as false", async () => {
    confirmDeletion.mockResolvedValue({
      ok: false,
      error: { code: "CONFIRMATION_INVALID", message: "no" },
    });
    const formData = new FormData();
    formData.set("operationId", "dop_1");
    formData.set("proof", "p".repeat(43));
    formData.set("phrase", "DELETE");
    formData.set("password", "s3cret");

    await confirmDeletionAction(null, formData);
    expect(confirmDeletion).toHaveBeenCalledWith(
      expect.objectContaining({ agreeToAllEffects: false }),
      "digest-abc",
    );
  });

  it("replaces a rate-limit failure with an explanatory message and no password", async () => {
    confirmDeletion.mockResolvedValue({
      ok: false,
      error: { code: "RATE_LIMITED", message: "raw internal text" },
    });

    const result = await confirmDeletionAction(null, confirmForm());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("RATE_LIMITED");
      expect(result.error).toMatch(/Too many failed password attempts/);
      expect(result.error).not.toContain("raw internal text");
    }
    expect(JSON.stringify(result)).not.toContain("s3cret");
  });
});

describe("cancelDeletionAction", () => {
  it("reports a cancelled review", async () => {
    cancelDeletion.mockResolvedValue({
      ok: true,
      data: { operationId: "dop_1", state: "CANCELLED" },
    });

    const formData = new FormData();
    formData.set("operationId", "dop_1");
    const result = await cancelDeletionAction(null, formData);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toMatch(/Nothing was deleted/);
  });

  it("explains that an already-committed review cannot be cancelled", async () => {
    cancelDeletion.mockResolvedValue({
      ok: true,
      data: { operationId: "dop_1", state: "COMMITTED" },
    });

    const formData = new FormData();
    formData.set("operationId", "dop_1");
    const result = await cancelDeletionAction(null, formData);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toMatch(/already committed/);
  });
});

describe("retryDeletionCleanupAction", () => {
  it("refuses to touch the provider for an operation this session does not own", async () => {
    getDeletionOperation.mockResolvedValue({
      ok: false,
      error: { code: "NOT_FOUND", message: "Deletion operation not found for this session." },
    });

    const formData = new FormData();
    formData.set("operationId", "dop_other");
    const result = await retryDeletionCleanupAction(null, formData);

    expect(result.ok).toBe(false);
    expect(retryDeletionCleanup).not.toHaveBeenCalled();
  });

  it("retries cleanup for an owned operation", async () => {
    getDeletionOperation.mockResolvedValue({
      ok: true,
      data: { operationId: "dop_1", state: "COMMITTED" },
    });
    retryDeletionCleanup.mockResolvedValue({
      ok: true,
      data: {
        operationId: "dop_1",
        processed: 2,
        verifiedMissing: 1,
        alreadyMissing: 1,
        remaining: 0,
      },
    });

    const formData = new FormData();
    formData.set("operationId", "dop_1");
    const result = await retryDeletionCleanupAction(null, formData);

    expect(retryDeletionCleanup).toHaveBeenCalledWith({ operationId: "dop_1" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.message).toMatch(/confirmed removed/);
  });
});
