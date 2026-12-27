import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";

/**
 * Unit coverage for the Vercel Blob client bridge route
 * (`app/api/uploads/blob/route.ts`, upgrade plan section 9 "Blob bridge").
 *
 * The SDK's `handleUpload` is mocked so the route's own token-generation and
 * completion-callback policy can be exercised directly. No network or provider
 * access occurs: every storage function is a fake.
 */

type HandleUploadArgs = {
  body: unknown;
  request: NextRequest;
  onBeforeGenerateToken: (
    pathname: string,
    clientPayload?: string,
  ) => Promise<Record<string, unknown>>;
  onUploadCompleted?: (args: {
    blob: { pathname: string };
    tokenPayload?: string;
  }) => Promise<void>;
};

const sdk = vi.hoisted(() => ({
  captured: null as HandleUploadArgs | null,
  response: { type: "blob.generate-client-token", clientToken: "fake-client-token" } as unknown,
}));

const storage = vi.hoisted(() => ({
  authorizeUploadFileTransfer: vi.fn(),
  authorizeUploadFileTransferByRequestId: vi.fn(),
  loadUploadFileForCallback: vi.fn(),
  inspectAndVerifyUploadFile: vi.fn(),
}));

vi.mock("server-only", () => ({}));

vi.mock("@vercel/blob/client", () => ({
  handleUpload: vi.fn(async (args: HandleUploadArgs) => {
    sdk.captured = args;
    return sdk.response;
  }),
}));

vi.mock("@/lib/campaign/upload-files", () => ({
  authorizeUploadFileTransfer: storage.authorizeUploadFileTransfer,
  authorizeUploadFileTransferByRequestId: storage.authorizeUploadFileTransferByRequestId,
  loadUploadFileForCallback: storage.loadUploadFileForCallback,
  inspectAndVerifyUploadFile: storage.inspectAndVerifyUploadFile,
}));

const TRUSTED_ORIGIN = "http://localhost:3000";
const VALID_PASSWORD = "a".repeat(32);
const RAW_TOKEN = "A".repeat(43);
const REQUEST_ID = "req_blob_1";
const FILE_ID = "file_blob_1";
const BLOB_PATHNAME = "uploads/internal/2026/01/blob.png";

function jsonRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${TRUSTED_ORIGIN}/api/uploads/blob`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: TRUSTED_ORIGIN,
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function authorizationOk(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    data: {
      requestId: REQUEST_ID,
      fileId: FILE_ID,
      blobPathname: BLOB_PATHNAME,
      allowedContentTypes: ["image/png"],
      maximumSizeInBytes: 1024,
      validUntil: 1_800_000_000_000,
      callbackUrl: `${TRUSTED_ORIGIN}/api/uploads/blob`,
      ...overrides,
    },
  };
}

async function callRoute(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import("../../app/api/uploads/blob/route");
  return POST(jsonRequest(body, headers));
}

describe("Vercel Blob client upload bridge", () => {
  const originalPassword = process.env.CAMPAIGNOS_PASSWORD;
  const originalBaseUrl = process.env.CAMPAIGNOS_BASE_URL;

  beforeEach(() => {
    process.env.CAMPAIGNOS_PASSWORD = VALID_PASSWORD;
    process.env.CAMPAIGNOS_BASE_URL = TRUSTED_ORIGIN;
    sdk.captured = null;
    for (const fn of Object.values(storage)) fn.mockReset();
    storage.authorizeUploadFileTransfer.mockResolvedValue(authorizationOk());
    storage.authorizeUploadFileTransferByRequestId.mockResolvedValue(authorizationOk());
  });

  afterEach(() => {
    if (originalPassword === undefined) delete process.env.CAMPAIGNOS_PASSWORD;
    else process.env.CAMPAIGNOS_PASSWORD = originalPassword;
    if (originalBaseUrl === undefined) delete process.env.CAMPAIGNOS_BASE_URL;
    else process.env.CAMPAIGNOS_BASE_URL = originalBaseUrl;
  });

  it("mints a token only after the capability resolves the same reservation pathname", async () => {
    const response = await callRoute({ type: "blob.generate-client-token" });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const args = sdk.captured;
    expect(args).not.toBeNull();
    const result = await args!.onBeforeGenerateToken(
      BLOB_PATHNAME,
      JSON.stringify({ uploadToken: RAW_TOKEN, fileId: FILE_ID }),
    );

    expect(storage.authorizeUploadFileTransfer).toHaveBeenCalledWith(RAW_TOKEN, {
      fileId: FILE_ID,
    });
    expect(result).toMatchObject({
      allowedContentTypes: ["image/png"],
      maximumSizeInBytes: 1024,
      addRandomSuffix: false,
      allowOverwrite: false,
    });
    // The SDK token payload carries only identifiers, never the raw capability.
    expect(JSON.parse(String(result.tokenPayload))).toEqual({
      requestId: REQUEST_ID,
      fileId: FILE_ID,
    });
  });

  it("rejects token generation when the client pathname differs from the reservation", async () => {
    const response = await callRoute({ type: "blob.generate-client-token" });
    expect(response.status).toBe(200);
    const args = sdk.captured!;

    await expect(
      args.onBeforeGenerateToken(
        "uploads/internal/attacker/other.png",
        JSON.stringify({ uploadToken: RAW_TOKEN, fileId: FILE_ID }),
      ),
    ).rejects.toThrow(/Pathname mismatch/);
  });

  it("rejects token generation without an Origin or from a cross-origin caller", async () => {
    const response = await callRoute(
      { type: "blob.generate-client-token" },
      { origin: "https://evil.example" },
    );
    expect(response.status).toBe(200);
    const args = sdk.captured!;

    await expect(
      args.onBeforeGenerateToken(
        BLOB_PATHNAME,
        JSON.stringify({ uploadToken: RAW_TOKEN, fileId: FILE_ID }),
      ),
    ).rejects.toThrow(/Cross-origin/);
    expect(storage.authorizeUploadFileTransfer).not.toHaveBeenCalled();
  });

  it("rejects token generation with no client payload, bad JSON, or a missing fileId", async () => {
    await callRoute({ type: "blob.generate-client-token" });
    const args = sdk.captured!;

    await expect(args.onBeforeGenerateToken(BLOB_PATHNAME, undefined)).rejects.toThrow(
      /Missing clientPayload/,
    );
    await expect(args.onBeforeGenerateToken(BLOB_PATHNAME, "{not-json")).rejects.toThrow(
      /Invalid clientPayload/,
    );
    await expect(
      args.onBeforeGenerateToken(BLOB_PATHNAME, JSON.stringify({ uploadToken: RAW_TOKEN })),
    ).rejects.toThrow(/Invalid fileId/);
    expect(storage.authorizeUploadFileTransfer).not.toHaveBeenCalled();
  });

  it("rejects mixed credentials and extra callback properties before service access", async () => {
    await callRoute({ type: "blob.generate-client-token" });
    const mixed = JSON.stringify({
      requestId: REQUEST_ID,
      fileId: FILE_ID,
      uploadToken: RAW_TOKEN,
    });
    await expect(sdk.captured!.onBeforeGenerateToken(BLOB_PATHNAME, mixed)).rejects.toThrow();
    await sdk.captured!.onUploadCompleted!({
      blob: { pathname: BLOB_PATHNAME },
      tokenPayload: mixed,
    });
    expect(storage.authorizeUploadFileTransfer).not.toHaveBeenCalled();
    expect(storage.authorizeUploadFileTransferByRequestId).not.toHaveBeenCalled();
    expect(storage.loadUploadFileForCallback).not.toHaveBeenCalled();
  });

  it("requires an admin session for the internal requestId path", async () => {
    const payload = JSON.stringify({ requestId: REQUEST_ID, fileId: FILE_ID });

    await callRoute({ type: "blob.generate-client-token" });
    await expect(sdk.captured!.onBeforeGenerateToken(BLOB_PATHNAME, payload)).rejects.toThrow(
      /Admin session required/,
    );
    expect(storage.authorizeUploadFileTransferByRequestId).not.toHaveBeenCalled();

    const cookieToken = createSessionToken();
    expect(cookieToken).not.toBeNull();
    await callRoute(
      { type: "blob.generate-client-token" },
      { cookie: `${SESSION_COOKIE_NAME}=${cookieToken}` },
    );
    const result = await sdk.captured!.onBeforeGenerateToken(BLOB_PATHNAME, payload);
    expect(storage.authorizeUploadFileTransferByRequestId).toHaveBeenCalledWith(REQUEST_ID, {
      fileId: FILE_ID,
    });
    expect(result).toMatchObject({ addRandomSuffix: false, allowOverwrite: false });
  });

  it("surfaces capability failures without minting a token", async () => {
    storage.authorizeUploadFileTransfer.mockResolvedValue({
      ok: false as const,
      error: { code: "UPLOAD_REVOKED", message: "Upload request revoked." },
    });
    await callRoute({ type: "blob.generate-client-token" });
    const args = sdk.captured!;

    await expect(
      args.onBeforeGenerateToken(
        BLOB_PATHNAME,
        JSON.stringify({ uploadToken: RAW_TOKEN, fileId: FILE_ID }),
      ),
    ).rejects.toThrow(/revoked/i);
  });

  it("verifies only the attested reservation on the completion callback", async () => {
    const response = await callRoute({
      type: "blob.upload-completed",
      blob: { pathname: BLOB_PATHNAME },
    });
    expect(response.status).toBe(200);
    const args = sdk.captured!;
    expect(typeof args.onUploadCompleted).toBe("function");

    storage.loadUploadFileForCallback.mockResolvedValue({
      ok: true as const,
      data: { requestId: REQUEST_ID, fileId: FILE_ID, blobPathname: BLOB_PATHNAME },
    });

    await args.onUploadCompleted!({
      blob: { pathname: BLOB_PATHNAME },
      tokenPayload: JSON.stringify({ requestId: REQUEST_ID, fileId: FILE_ID }),
    });

    expect(storage.loadUploadFileForCallback).toHaveBeenCalledWith({
      requestId: REQUEST_ID,
      fileId: FILE_ID,
    });
    expect(storage.inspectAndVerifyUploadFile).toHaveBeenCalledWith(REQUEST_ID, FILE_ID);
  });

  it("ignores completion callbacks with absent, malformed, unknown, or mismatched payloads", async () => {
    await callRoute({ type: "blob.upload-completed", blob: { pathname: BLOB_PATHNAME } });
    const args = sdk.captured!;
    const onCompleted = args.onUploadCompleted!;

    await onCompleted({ blob: { pathname: BLOB_PATHNAME }, tokenPayload: undefined });
    await onCompleted({ blob: { pathname: BLOB_PATHNAME }, tokenPayload: "{bad-json" });
    await onCompleted({
      blob: { pathname: BLOB_PATHNAME },
      tokenPayload: JSON.stringify({ requestId: REQUEST_ID }),
    });
    expect(storage.loadUploadFileForCallback).not.toHaveBeenCalled();

    storage.loadUploadFileForCallback.mockResolvedValue({
      ok: false as const,
      error: { code: "NOT_FOUND" },
    });
    await onCompleted({
      blob: { pathname: BLOB_PATHNAME },
      tokenPayload: JSON.stringify({ requestId: REQUEST_ID, fileId: FILE_ID }),
    });
    expect(storage.inspectAndVerifyUploadFile).not.toHaveBeenCalled();

    storage.loadUploadFileForCallback.mockReset();
    storage.loadUploadFileForCallback.mockResolvedValue({
      ok: true as const,
      data: {
        requestId: REQUEST_ID,
        fileId: FILE_ID,
        blobPathname: "uploads/internal/2026/01/other.png",
      },
    });
    await onCompleted({
      blob: { pathname: BLOB_PATHNAME },
      tokenPayload: JSON.stringify({ requestId: REQUEST_ID, fileId: FILE_ID }),
    });
    expect(storage.inspectAndVerifyUploadFile).not.toHaveBeenCalled();
  });

  it("rejects non-JSON bodies and fails closed when the base URL is invalid", async () => {
    const { POST } = await import("../../app/api/uploads/blob/route");

    const notJson = await POST(
      new NextRequest(`${TRUSTED_ORIGIN}/api/uploads/blob`, {
        method: "POST",
        headers: { "content-type": "text/plain", origin: TRUSTED_ORIGIN },
        body: "hello",
      }),
    );
    expect(notJson.status).toBe(415);
    expect(sdk.captured).toBeNull();

    process.env.CAMPAIGNOS_BASE_URL = "http://user:secret@localhost:3000";
    const unconfigured = await POST(jsonRequest({ type: "blob.generate-client-token" }));
    expect(unconfigured.status).toBe(503);
    expect(sdk.captured).toBeNull();
  });
});
