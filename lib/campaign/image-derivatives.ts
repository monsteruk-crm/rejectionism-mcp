import "server-only";
import sharp, { type Metadata } from "sharp";
import { canonicalExtensionForStoredMime } from "./file-validation";

/**
 * Deterministic resized copies ("derivatives") for verified private rasters
 * (asset formats addendum section 5).
 *
 * Two responsibilities live here and nowhere else:
 *
 * 1. `buildDerivativePlan` / `isEligibleDerivativeSource` — pure decisions about
 *    which representations may be resized and what the authenticated retrieval
 *    path looks like. No bytes are read, so the asset read can advertise a
 *    derivative without claiming any processing happened.
 * 2. `renderDerivative` — the only place that decodes and re-encodes pixels,
 *    using fixed encoder options so identical input yields identical output for
 *    the pinned processor. It never enlarges, never crops, always auto-orients,
 *    preserves transparency and strips incidental metadata.
 *
 * Nothing is stored: no derivative rows, no new revisions, no provider writes.
 */

export const DERIVATIVE_FORMATS = ["png", "webp"] as const;
export type DerivativeFormat = (typeof DERIVATIVE_FORMATS)[number];

/** Largest accepted source object. Bounds memory for one request. */
export const DERIVATIVE_MAX_INPUT_BYTES = 33_554_432; // 32 MiB
/** Largest accepted decoded source, matching the store-wide image limits. */
export const DERIVATIVE_MAX_INPUT_PIXELS = 100_000_000;
/** Largest requested output axis. */
export const DERIVATIVE_MAX_OUTPUT_AXIS = 4096;
/** Largest encoded output. */
export const DERIVATIVE_MAX_OUTPUT_BYTES = 8_388_608; // 8 MiB

/** Static raster formats only; SVG, PDF and ZIP are never rendered. */
export const DERIVATIVE_INPUT_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export class DerivativeError extends Error {
  readonly code:
    | "UNSUPPORTED_SOURCE"
    | "SOURCE_TOO_LARGE"
    | "ANIMATED_OR_MULTIPAGE"
    | "UNREADABLE_IMAGE"
    | "INVALID_DIMENSIONS"
    | "OUTPUT_TOO_LARGE"
    | "PROCESSOR_UNAVAILABLE";

  constructor(code: DerivativeError["code"], message: string) {
    super(message);
    this.name = "DerivativeError";
    this.code = code;
  }
}

export interface DerivativeSourceLike {
  id: string;
  storageType: string;
  mimeType: string | null;
  byteSize: bigint | number | null;
  blobPathname: string | null;
  uploadFile?: { status: string; verifiedAt: Date | null } | null;
  uploadFileId?: string | null;
}

export type DerivativeSourceCheck =
  | { ok: true; mimeType: string; byteSize: number }
  | { ok: false; code: "UNSUPPORTED_SOURCE" | "SOURCE_TOO_LARGE"; message: string };

/**
 * Eligibility for resizing: an attached, verified, private **static raster**.
 * External URLs, SVGs, PDFs, ZIPs, unverified rows and oversized objects are
 * refused before any provider call.
 */
export function isEligibleDerivativeSource(source: DerivativeSourceLike): DerivativeSourceCheck {
  if (source.storageType !== "BLOB" || !source.blobPathname) {
    return {
      ok: false,
      code: "UNSUPPORTED_SOURCE",
      message: "Only uploaded private files can be resized.",
    };
  }
  if (!source.mimeType || !DERIVATIVE_INPUT_MIME_TYPES.has(source.mimeType)) {
    return {
      ok: false,
      code: "UNSUPPORTED_SOURCE",
      message:
        "Only verified PNG, JPEG or WebP rasters can be resized. SVG, PDF and ZIP are never rendered.",
    };
  }
  if (
    (source.uploadFileId ?? null) === null ||
    source.uploadFile?.status !== "ATTACHED" ||
    source.uploadFile.verifiedAt == null
  ) {
    return { ok: false, code: "UNSUPPORTED_SOURCE", message: "The file has no verified metadata." };
  }
  const byteSize = source.byteSize === null ? null : Number(source.byteSize);
  if (byteSize === null || !Number.isSafeInteger(byteSize) || byteSize <= 0) {
    return { ok: false, code: "UNSUPPORTED_SOURCE", message: "The file has no verified size." };
  }
  if (byteSize > DERIVATIVE_MAX_INPUT_BYTES) {
    return {
      ok: false,
      code: "SOURCE_TOO_LARGE",
      message: `The source exceeds the ${DERIVATIVE_MAX_INPUT_BYTES}-byte resizing limit.`,
    };
  }
  return { ok: true, mimeType: source.mimeType, byteSize };
}

export interface DerivativeRequestLike {
  representationId?: string | null;
  format: DerivativeFormat;
  width?: number | null;
  height?: number | null;
  fit?: "inside";
}

export interface DerivativePlan {
  representationId: string;
  format: DerivativeFormat;
  fit: "inside";
  width: number | null;
  height: number | null;
  /** Authenticated application path; requires a session cookie or Bearer token. */
  path: string;
  /** Absolute form when a trusted origin is configured, otherwise null. */
  url: string | null;
}

/** Validates requested output bounds and builds the retrieval path. */
export function buildDerivativePlan(
  representationId: string,
  request: DerivativeRequestLike,
  trustedOrigin: string | null,
): DerivativePlan {
  const width = request.width ?? null;
  const height = request.height ?? null;

  if (width === null && height === null) {
    throw new DerivativeError("INVALID_DIMENSIONS", "At least one bounded dimension is required.");
  }
  for (const axis of [width, height]) {
    if (axis === null) continue;
    if (!Number.isInteger(axis) || axis < 1) {
      throw new DerivativeError("INVALID_DIMENSIONS", "Dimensions must be positive integers.");
    }
    if (axis > DERIVATIVE_MAX_OUTPUT_AXIS) {
      throw new DerivativeError(
        "INVALID_DIMENSIONS",
        `Dimensions must not exceed ${DERIVATIVE_MAX_OUTPUT_AXIS} pixels.`,
      );
    }
  }
  if (!DERIVATIVE_FORMATS.includes(request.format)) {
    throw new DerivativeError("INVALID_DIMENSIONS", "Format must be png or webp.");
  }

  const search = new URLSearchParams({ format: request.format });
  if (width !== null) search.set("width", String(width));
  if (height !== null) search.set("height", String(height));
  const path = `/api/assets/representations/${encodeURIComponent(representationId)}/derivative?${search.toString()}`;

  return {
    representationId,
    format: request.format,
    fit: "inside",
    width,
    height,
    path,
    url: trustedOrigin ? `${trustedOrigin}${path}` : null,
  };
}

export interface RenderedDerivative {
  bytes: Buffer;
  width: number;
  height: number;
  format: DerivativeFormat;
}

/**
 * Decodes and re-encodes one verified raster. Fixed options only:
 * auto-orient, fit inside the requested box, no enlargement, no crop, alpha
 * preserved, metadata stripped.
 */
export async function renderDerivative(
  input: Uint8Array,
  options: { format: DerivativeFormat; width?: number | null; height?: number | null },
): Promise<RenderedDerivative> {
  const width = options.width ?? undefined;
  const height = options.height ?? undefined;

  let metadata: Metadata;
  try {
    metadata = await sharp(input, {
      failOn: "error",
      limitInputPixels: DERIVATIVE_MAX_INPUT_PIXELS,
    }).metadata();
  } catch (error) {
    throw new DerivativeError(
      "UNREADABLE_IMAGE",
      "The stored file could not be decoded as an image.",
    );
  }

  if (metadata.format && !["png", "jpeg", "webp"].includes(metadata.format)) {
    throw new DerivativeError(
      "UNSUPPORTED_SOURCE",
      "Only static PNG, JPEG or WebP sources can be resized.",
    );
  }
  if ((metadata.pages ?? 1) > 1) {
    throw new DerivativeError(
      "ANIMATED_OR_MULTIPAGE",
      "Animated or multipage images cannot be resized.",
    );
  }
  if (!metadata.width || !metadata.height) {
    throw new DerivativeError(
      "UNREADABLE_IMAGE",
      "The stored file has no readable pixel dimensions.",
    );
  }

  const pipeline = sharp(input, {
    failOn: "error",
    limitInputPixels: DERIVATIVE_MAX_INPUT_PIXELS,
  })
    .rotate()
    .resize({
      width,
      height,
      fit: "inside",
      withoutEnlargement: true,
      kernel: "lanczos3",
    });

  const encoded =
    options.format === "png"
      ? await pipeline
          .png({ compressionLevel: 9, adaptiveFiltering: false })
          .toBuffer({ resolveWithObject: true })
      : await pipeline
          .webp({ quality: 82, effort: 4, smartSubsample: false })
          .toBuffer({ resolveWithObject: true });

  if (encoded.data.byteLength > DERIVATIVE_MAX_OUTPUT_BYTES) {
    throw new DerivativeError(
      "OUTPUT_TOO_LARGE",
      `The encoded copy exceeds the ${DERIVATIVE_MAX_OUTPUT_BYTES}-byte output limit.`,
    );
  }

  return {
    bytes: encoded.data,
    width: encoded.info.width,
    height: encoded.info.height,
    format: options.format,
  };
}

/** Safe download/extension metadata for the derivative response. */
export function derivativeContentInfo(format: DerivativeFormat): {
  mimeType: string;
  extension: string;
} {
  const mimeType = format === "png" ? "image/png" : "image/webp";
  return { mimeType, extension: canonicalExtensionForStoredMime(mimeType) };
}
