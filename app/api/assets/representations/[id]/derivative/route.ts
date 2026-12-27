import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authenticateFileRequest } from "@/lib/auth/boundaries";
import { getPrisma } from "@/lib/prisma";
import { detectMimeTypeFromBytes } from "@/lib/campaign/file-validation";
import {
  DERIVATIVE_MAX_INPUT_BYTES,
  DERIVATIVE_MAX_OUTPUT_AXIS,
  DerivativeError,
  derivativeContentInfo,
  isEligibleDerivativeSource,
  renderDerivative,
} from "@/lib/campaign/image-derivatives";
import { StorageUnavailableError } from "@/lib/campaign/storage";
import { getStorageProvider } from "@/lib/storage/vercel-blob";

/**
 * GET /api/assets/representations/[id]/derivative
 *
 * Deterministic, on-demand resized copy of one verified private raster. No
 * derivative is stored: nothing is written back to the database, no new
 * revision is created and no provider upload happens.
 *
 * - Admin session cookie OR CampaignOS Bearer token. Capability upload tokens
 *   cannot read files, and unauthenticated callers are refused before the
 *   provider is touched.
 * - Only attached, checksum-verified private PNG/JPEG/WebP sources are eligible.
 *   SVG, PDF, ZIP, animated/multipage images and external links are rejected.
 * - Output is PNG or WebP, fitted inside the requested box, never enlarged and
 *   never cropped. Requested axes are bounded to 4096 px.
 */

const QuerySchema = z
  .object({
    format: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.enum(["png", "webp"])),
    width: z.coerce.number().int().min(1).max(DERIVATIVE_MAX_OUTPUT_AXIS).optional(),
    height: z.coerce.number().int().min(1).max(DERIVATIVE_MAX_OUTPUT_AXIS).optional(),
  })
  .strict()
  .refine((value) => value.width !== undefined || value.height !== undefined, {
    message: "At least one bounded dimension (width or height) is required.",
  });

function errorJson(code: string, message: string, status: number): NextResponse {
  const headers = new Headers();
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return NextResponse.json({ ok: false, error: { code, message } }, { status, headers });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await authenticateFileRequest(req);
  if (!auth.ok) {
    return auth.response;
  }

  const { id } = await params;
  const parsed = QuerySchema.safeParse({
    format: req.nextUrl.searchParams.get("format") ?? undefined,
    width: req.nextUrl.searchParams.get("width") ?? undefined,
    height: req.nextUrl.searchParams.get("height") ?? undefined,
  });
  if (!parsed.success) {
    return errorJson(
      "VALIDATION_ERROR",
      "Provide format=png|webp and at least one bounded positive integer dimension up to 4096.",
      400,
    );
  }

  const representation = await getPrisma().assetRepresentation.findUnique({
    where: { id },
    select: {
      id: true,
      storageType: true,
      mimeType: true,
      byteSize: true,
      blobPathname: true,
      checksumSha256: true,
      uploadFileId: true,
      sourceFilename: true,
    },
  });

  if (!representation) {
    return errorJson("NOT_FOUND", "Representation not found.", 404);
  }

  const eligibility = isEligibleDerivativeSource(representation);
  if (!eligibility.ok) {
    return errorJson(
      eligibility.code === "SOURCE_TOO_LARGE" ? "UPLOAD_LIMIT_EXCEEDED" : "UNSUPPORTED_SOURCE",
      eligibility.message,
      eligibility.code === "SOURCE_TOO_LARGE" ? 413 : 422,
    );
  }

  const provider = getStorageProvider();
  let source: Uint8Array;
  try {
    source = await provider.readSmallFile(
      representation.blobPathname as string,
      DERIVATIVE_MAX_INPUT_BYTES,
    );
  } catch (error) {
    if (error instanceof StorageUnavailableError) {
      return errorJson("STORAGE_UNAVAILABLE", "Blob storage is currently unreachable.", 503);
    }
    return errorJson("NOT_FOUND", "The stored file could not be read.", 404);
  }

  // Bytes must still look like the verified format: a swapped object is refused
  // rather than decoded.
  const detected = await detectMimeTypeFromBytes(source);
  if (detected === null || detected !== representation.mimeType) {
    return errorJson("UNSUPPORTED_SOURCE", "The stored file does not match its verified format.", 422);
  }

  let rendered;
  try {
    rendered = await renderDerivative(source, {
      format: parsed.data.format,
      width: parsed.data.width ?? null,
      height: parsed.data.height ?? null,
    });
  } catch (error) {
    if (error instanceof DerivativeError) {
      const status =
        error.code === "OUTPUT_TOO_LARGE"
          ? 413
          : error.code === "UNREADABLE_IMAGE"
            ? 422
            : error.code === "ANIMATED_OR_MULTIPAGE"
              ? 422
              : 422;
      return errorJson(error.code, error.message, status);
    }
    return errorJson("INTERNAL_ERROR", "The resized copy could not be generated.", 500);
  }

  const info = derivativeContentInfo(rendered.format);
  const baseName = (representation.sourceFilename ?? `asset-${representation.id}`).replace(
    /\.[A-Za-z0-9]{1,8}$/,
    "",
  );
  const filename = `${baseName}-${rendered.width}x${rendered.height}.${info.extension}`;

  const headers = new Headers();
  headers.set("Content-Type", info.mimeType);
  headers.set("Content-Length", String(rendered.bytes.byteLength));
  headers.set("Content-Disposition", `inline; filename="${filename.replace(/[^\w.-]/g, "_")}"`);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");

  return new Response(new Uint8Array(rendered.bytes), { status: 200, headers });
}
