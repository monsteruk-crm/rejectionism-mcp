import "server-only";
import { z } from "zod";
import { getBlobToken } from "@/lib/storage/blob-config";
import { NextRequest, NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import {
  authorizeUploadFileTransfer,
  authorizeUploadFileTransferByRequestId,
  loadUploadFileForCallback,
  inspectAndVerifyUploadFile,
} from "@/lib/campaign/upload-files";
import { getTrustedOrigin, checkOrigin } from "@/lib/auth/origin";
import { isRawUploadToken } from "@/lib/campaign/upload-tokens";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth/session";
import {
  errorJsonResponse,
  parseBoundedJsonBody,
  UPLOAD_SECURITY_HEADERS,
} from "@/lib/uploads/capability-auth";

/**
 * POST /api/uploads/blob
 * Vercel Blob client direct upload bridge.
 */

const identifier = z.string().min(1).max(200);
const internalPayload = z.object({ fileId: identifier, requestId: identifier }).strict();
const transferPayload = z.union([
  internalPayload,
  z.object({ fileId: identifier, uploadToken: z.string().refine(isRawUploadToken) }).strict(),
]);

const MAX_BLOB_BODY_BYTES = 32_768;

export async function POST(req: NextRequest): Promise<NextResponse> {
  const parsed = await parseBoundedJsonBody<HandleUploadBody>(req, MAX_BLOB_BODY_BYTES);
  if (!parsed.ok) {
    return parsed.response;
  }

  const trustedOrigin = getTrustedOrigin();
  if (!trustedOrigin) {
    return errorJsonResponse("AUTH_NOT_CONFIGURED", "Storage is not configured.", 503);
  }

  try {
    const jsonResponse = await handleUpload({
      token: getBlobToken(),
      body: parsed.data,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const originHeader = req.headers.get("origin");
        if (checkOrigin(originHeader, "browser") !== "allowed") {
          throw new Error("Cross-origin token generation rejected.");
        }

        if (!clientPayload) {
          throw new Error("Missing clientPayload.");
        }

        let decoded: unknown;
        try {
          decoded = JSON.parse(clientPayload);
        } catch {
          throw new Error("Invalid clientPayload JSON.");
        }
        const result = transferPayload.safeParse(decoded);
        if (!result.success) throw new Error("Invalid fileId or upload credentials.");
        const payload = result.data;
        const { fileId } = payload;
        let auth;
        if ("uploadToken" in payload) {
          auth = await authorizeUploadFileTransfer(payload.uploadToken, { fileId });
        } else if (payload.requestId) {
          const cookieHeader = req.headers.get("cookie") ?? "";
          const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE_NAME}=([^;]+)`));
          const sessionCookie = match ? match[1] : undefined;
          if (!sessionCookie || !verifySessionToken(sessionCookie).valid) {
            throw new Error("Admin session required for internal upload.");
          }
          auth = await authorizeUploadFileTransferByRequestId(payload.requestId, { fileId });
        } else {
          throw new Error("Missing valid uploadToken or requestId in clientPayload.");
        }

        if (!auth.ok) {
          throw new Error(auth.error.message);
        }

        if (pathname !== auth.data.blobPathname) {
          throw new Error("Pathname mismatch between client and reservation.");
        }

        return {
          allowedContentTypes: auth.data.allowedContentTypes,
          maximumSizeInBytes: auth.data.maximumSizeInBytes,
          validUntil: auth.data.validUntil,
          addRandomSuffix: false,
          allowOverwrite: false,
          callbackUrl: auth.data.callbackUrl,
          tokenPayload: JSON.stringify({
            requestId: auth.data.requestId,
            fileId: auth.data.fileId,
          }),
        };
      },
      onUploadCompleted: async ({ blob, tokenPayload }) => {
        if (!tokenPayload) {
          return;
        }

        let parsedPayload: z.infer<typeof internalPayload>;
        try {
          parsedPayload = internalPayload.parse(JSON.parse(tokenPayload));
        } catch {
          return;
        }

        const loaded = await loadUploadFileForCallback({
          requestId: parsedPayload.requestId,
          fileId: parsedPayload.fileId,
        });
        if (!loaded.ok) {
          return;
        }

        if (blob.pathname !== loaded.data.blobPathname) {
          return;
        }

        // Idempotently inspect and verify uploaded bytes
        await inspectAndVerifyUploadFile(loaded.data.requestId, loaded.data.fileId);
      },
    });

    return NextResponse.json(jsonResponse, {
      status: 200,
      headers: UPLOAD_SECURITY_HEADERS,
    });
  } catch {
    return errorJsonResponse("UPLOAD_FAILED", "Unable to authorize this upload.", 400);
  }
}
