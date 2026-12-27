/**
 * Optional representation selection for the asset detail read (asset formats
 * addendum section 4). Pure module: no database, storage or HTTP access, so it
 * is unit-testable and safe to reuse from any adapter.
 *
 * The selection never mutates, never resizes and never inspects bytes. It ranks
 * the representations that already belong to one revision and reports why the
 * winner won, including preferences it could not satisfy.
 */

export interface SelectionCandidate {
  id: string;
  label: string | null;
  /** Free-text purpose, stored in the representation `variant` column. */
  variant: string | null;
  format: string | null;
  mimeType: string | null;
  sourceFilename: string | null;
  width: number | null;
  height: number | null;
  byteSize: number | null;
  isPrimary: boolean;
  isVectorMaster: boolean;
  storageType: "BLOB" | "EXTERNAL_URL";
  createdAt: string;
}

export interface SelectionRequest {
  revisionId?: string | null;
  format?: string | null;
  width?: number | null;
  height?: number | null;
  purpose?: string | null;
}

export interface SelectionResult {
  matchedRepresentationId: string | null;
  revisionId: string;
  /** Concise, payload-free explanation of the decision. */
  reason: string;
  /** Requested preferences the winner (or candidate set) could not satisfy. */
  unmetPreferences: string[];
  normalizedFormat: string | null;
  normalizedPurpose: string | null;
}

const FORMAT_ALIASES: Record<string, string> = {
  svg: "SVG",
  svgz: "SVG",
  "image/svg+xml": "SVG",
  png: "PNG",
  "image/png": "PNG",
  jpg: "JPEG",
  jpeg: "JPEG",
  "image/jpeg": "JPEG",
  webp: "WEBP",
  "image/webp": "WEBP",
  gif: "GIF",
  "image/gif": "GIF",
  pdf: "PDF",
  "application/pdf": "PDF",
  zip: "ZIP",
  "application/zip": "ZIP",
};

/**
 * Normalizes a format token for comparison and display only. Accepts MIME
 * types, extensions and bare names; anything unknown returns null rather than
 * being guessed from a filename.
 */
export function normalizeFormatToken(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const key = value.trim().toLowerCase();
  if (key.length === 0) {
    return null;
  }
  return FORMAT_ALIASES[key] ?? null;
}

/** Candidate format: stored MIME type, then the stored format token, then a known extension. */
export function candidateFormat(candidate: SelectionCandidate): string | null {
  const fromMime = normalizeFormatToken(candidate.mimeType);
  if (fromMime) {
    return fromMime;
  }
  const fromFormat = normalizeFormatToken(candidate.format);
  if (fromFormat) {
    return fromFormat;
  }
  const filename = candidate.sourceFilename;
  if (typeof filename === "string" && filename.includes(".")) {
    return normalizeFormatToken(filename.slice(filename.lastIndexOf(".") + 1));
  }
  return null;
}

/** Normalizes a free-text purpose (variant) for comparison only. */
export function normalizePurpose(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  return normalized.length === 0 ? null : normalized;
}

const DIMENSION_TIER = {
  EXACT: 0,
  ADEQUATE: 1,
  UNDERSIZED: 2,
  UNKNOWN: 3,
} as const;

interface RankedCandidate {
  candidate: SelectionCandidate;
  purposeMatch: boolean;
  tier: number;
  /** Comparison area used inside a dimension tier. */
  area: number;
}

function dimensionTier(
  candidate: SelectionCandidate,
  request: SelectionRequest,
  requestedFormat: string | null,
): number {
  const wantsWidth = typeof request.width === "number" && request.width > 0;
  const wantsHeight = typeof request.height === "number" && request.height > 0;
  if (!wantsWidth && !wantsHeight) {
    return DIMENSION_TIER.UNKNOWN;
  }

  // An explicitly requested SVG is scalable; pixels are never invented for it.
  const format = candidateFormat(candidate);
  if (requestedFormat === "SVG" && format === "SVG") {
    return DIMENSION_TIER.EXACT;
  }

  const width = candidate.width;
  const height = candidate.height;
  if (width === null || height === null || width <= 0 || height <= 0) {
    return DIMENSION_TIER.UNKNOWN;
  }

  const widthOk = !wantsWidth || width === request.width;
  const heightOk = !wantsHeight || height === request.height;
  if (widthOk && heightOk) {
    return DIMENSION_TIER.EXACT;
  }

  const adequate =
    (!wantsWidth || width >= (request.width as number)) &&
    (!wantsHeight || height >= (request.height as number));
  return adequate ? DIMENSION_TIER.ADEQUATE : DIMENSION_TIER.UNDERSIZED;
}

function compareRanked(a: RankedCandidate, b: RankedCandidate, request: SelectionRequest): number {
  // 1. Exact normalized purpose first.
  if (a.purposeMatch !== b.purposeMatch) {
    return a.purposeMatch ? -1 : 1;
  }

  // 2. Dimension tiers: exact, then smallest adequate, then largest undersized,
  //    then unknown dimensions.
  if (a.tier !== b.tier) {
    return a.tier - b.tier;
  }

  const wantsDimensions =
    (typeof request.width === "number" && request.width > 0) ||
    (typeof request.height === "number" && request.height > 0);

  if (wantsDimensions && a.tier === DIMENSION_TIER.ADEQUATE && a.area !== b.area) {
    return a.area - b.area; // smallest adequate raster
  }
  if (wantsDimensions && a.tier === DIMENSION_TIER.UNDERSIZED && a.area !== b.area) {
    return b.area - a.area; // largest undersized raster
  }

  // 3. With no dimensions supplied, prefer the primary after purpose.
  if (a.candidate.isPrimary !== b.candidate.isPrimary) {
    return a.candidate.isPrimary ? -1 : 1;
  }

  // 4. Stable tie-break by ID.
  return a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0;
}

/**
 * Ranks candidates that already belong to the selected revision.
 *
 * Rules: a supplied format filters strictly (no fallback format); purpose
 * matches rank first; then exact dimensions, smallest adequate raster, largest
 * undersized raster, and finally unknown dimensions; remaining ties prefer the
 * primary and then a stable ID. With no dimensions supplied, purpose then
 * primary decide.
 */
export function selectRepresentation(
  candidates: readonly SelectionCandidate[],
  request: SelectionRequest,
  revisionId: string,
): SelectionResult {
  const requestedFormat = normalizeFormatToken(request.format);
  const requestedPurpose = normalizePurpose(request.purpose);
  const unmetPreferences: string[] = [];

  if (
    typeof request.format === "string" &&
    request.format.trim().length > 0 &&
    requestedFormat === null
  ) {
    unmetPreferences.push(`format '${request.format.trim()}' is not a recognized format`);
  }

  const usable = candidates.filter((candidate) => {
    if (requestedFormat === null) {
      return typeof request.format === "string" && request.format.trim().length > 0
        ? false // recognized format was requested but the token is unknown
        : true;
    }
    return candidateFormat(candidate) === requestedFormat;
  });

  if (usable.length === 0) {
    return {
      matchedRepresentationId: null,
      revisionId,
      reason:
        requestedFormat === null
          ? "No representation matched the requested criteria."
          : `No ${requestedFormat} representation exists on this revision.`,
      unmetPreferences: [...unmetPreferences, "no candidate matched the requested format"],
      normalizedFormat: requestedFormat,
      normalizedPurpose: requestedPurpose,
    };
  }

  const ranked: RankedCandidate[] = usable.map((candidate) => ({
    candidate,
    purposeMatch:
      requestedPurpose !== null && normalizePurpose(candidate.variant) === requestedPurpose,
    tier: dimensionTier(candidate, request, requestedFormat),
    area:
      candidate.width !== null && candidate.height !== null
        ? candidate.width * candidate.height
        : Number.POSITIVE_INFINITY,
  }));

  ranked.sort((a, b) => compareRanked(a, b, request));
  const winner = ranked[0]!;

  if (requestedPurpose !== null && !winner.purposeMatch) {
    unmetPreferences.push(`no representation with purpose '${request.purpose?.trim()}'`);
  }

  const wantsWidth = typeof request.width === "number" && request.width > 0;
  const wantsHeight = typeof request.height === "number" && request.height > 0;
  if ((wantsWidth || wantsHeight) && requestedFormat !== "SVG") {
    if (winner.tier === DIMENSION_TIER.UNKNOWN) {
      unmetPreferences.push("stored pixel dimensions are unknown for the match");
    } else if (winner.tier === DIMENSION_TIER.UNDERSIZED) {
      const requested = [
        wantsWidth ? `${request.width}px wide` : null,
        wantsHeight ? `${request.height}px high` : null,
      ]
        .filter(Boolean)
        .join(" by ");
      unmetPreferences.push(`no raster at least ${requested}; the largest smaller one was chosen`);
    }
  }

  const reasonParts: string[] = [];
  if (winner.purposeMatch) {
    reasonParts.push(`purpose '${request.purpose?.trim()}' matched`);
  }
  if (winner.tier === DIMENSION_TIER.EXACT && requestedFormat === "SVG") {
    reasonParts.push("scalable vector formatting matched the requested dimensions");
  } else if (winner.tier === DIMENSION_TIER.EXACT) {
    reasonParts.push("exact requested dimensions");
  } else if (winner.tier === DIMENSION_TIER.ADEQUATE) {
    reasonParts.push("smallest adequate raster");
  } else if (winner.tier === DIMENSION_TIER.UNDERSIZED) {
    reasonParts.push("largest available raster below the requested size");
  }
  if (reasonParts.length === 0) {
    reasonParts.push(
      winner.candidate.isPrimary
        ? "primary representation of the revision"
        : "stable fallback order",
    );
  }

  return {
    matchedRepresentationId: winner.candidate.id,
    revisionId,
    reason: reasonParts.join("; ") + ".",
    unmetPreferences,
    normalizedFormat: requestedFormat,
    normalizedPurpose: requestedPurpose,
  };
}
