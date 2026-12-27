import { describe, expect, it } from "vitest";
import {
  candidateFormat,
  normalizeFormatToken,
  normalizePurpose,
  selectRepresentation,
  type SelectionCandidate,
} from "@/lib/campaign/asset-selection";

/**
 * Pure ranking tests for the optional representation selection
 * (asset formats addendum section 4). No database, storage or bytes involved.
 */

function candidate(overrides: Partial<SelectionCandidate> & { id: string }): SelectionCandidate {
  return {
    label: null,
    variant: null,
    format: null,
    mimeType: null,
    sourceFilename: null,
    width: null,
    height: null,
    byteSize: null,
    isPrimary: false,
    isVectorMaster: false,
    storageType: "BLOB",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("format and purpose normalization", () => {
  it("normalizes MIME types, extensions and bare names", () => {
    expect(normalizeFormatToken("image/svg+xml")).toBe("SVG");
    expect(normalizeFormatToken("SVG")).toBe("SVG");
    expect(normalizeFormatToken(" .JPG ")).toBeNull();
    expect(normalizeFormatToken("jpeg")).toBe("JPEG");
    expect(normalizeFormatToken("image/webp")).toBe("WEBP");
    expect(normalizeFormatToken("png")).toBe("PNG");
    expect(normalizeFormatToken("tiff")).toBeNull();
    expect(normalizeFormatToken(null)).toBeNull();
  });

  it("derives a candidate format from MIME, then the stored token, then a known extension", () => {
    expect(candidateFormat(candidate({ id: "a", mimeType: "image/png" }))).toBe("PNG");
    expect(candidateFormat(candidate({ id: "b", format: "webp" }))).toBe("WEBP");
    expect(candidateFormat(candidate({ id: "c", sourceFilename: "logo.SVG" }))).toBe("SVG");
    // A filename alone never invents a vector from an unknown extension.
    expect(candidateFormat(candidate({ id: "d", sourceFilename: "logo.psd" }))).toBeNull();
  });

  it("normalizes purpose text only for comparison", () => {
    expect(normalizePurpose("  Social   Card ")).toBe("social card");
    expect(normalizePurpose("   ")).toBeNull();
    expect(normalizePurpose(null)).toBeNull();
  });
});

describe("representation selection", () => {
  it("applies a requested format strictly and never falls back", () => {
    const candidates = [
      candidate({ id: "png", mimeType: "image/png", width: 2048, height: 2048, isPrimary: true }),
      candidate({ id: "webp", mimeType: "image/webp", width: 256, height: 256 }),
    ];
    const result = selectRepresentation(candidates, { format: "webp" }, "rev1");
    expect(result.matchedRepresentationId).toBe("webp");
    expect(result.normalizedFormat).toBe("WEBP");
  });

  it("returns an explicit no-match instead of another format", () => {
    const result = selectRepresentation(
      [candidate({ id: "png", mimeType: "image/png" })],
      { format: "svg" },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBeNull();
    expect(result.reason).toContain("No SVG representation");
    expect(result.unmetPreferences.length).toBeGreaterThan(0);
  });

  it("ranks an exact purpose match first, ahead of dimensions", () => {
    const candidates = [
      candidate({ id: "big", mimeType: "image/png", width: 2048, height: 2048 }),
      candidate({
        id: "social",
        mimeType: "image/png",
        width: 1000,
        height: 1000,
        variant: "Social Card",
      }),
    ];
    const result = selectRepresentation(
      candidates,
      { format: "png", width: 512, height: 512, purpose: "social card" },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("social");
    expect(result.reason).toContain("purpose");
  });

  it("prefers exact dimensions, then the smallest adequate raster", () => {
    const exact = selectRepresentation(
      [
        candidate({ id: "a", mimeType: "image/png", width: 512, height: 512 }),
        candidate({ id: "b", mimeType: "image/png", width: 1024, height: 1024 }),
      ],
      { format: "png", width: 512, height: 512 },
      "rev1",
    );
    expect(exact.matchedRepresentationId).toBe("a");

    const adequate = selectRepresentation(
      [
        candidate({ id: "large", mimeType: "image/png", width: 4096, height: 4096 }),
        candidate({ id: "smaller", mimeType: "image/png", width: 1024, height: 1024 }),
      ],
      { format: "png", width: 800, height: 800 },
      "rev1",
    );
    expect(adequate.matchedRepresentationId).toBe("smaller");
    expect(adequate.reason).toContain("smallest adequate");
  });

  it("falls back to the largest undersized raster and reports the shortfall", () => {
    const result = selectRepresentation(
      [
        candidate({ id: "tiny", mimeType: "image/png", width: 128, height: 128 }),
        candidate({ id: "mid", mimeType: "image/png", width: 512, height: 300 }),
      ],
      { format: "png", width: 2048, height: 2048 },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("mid");
    expect(result.reason).toContain("below the requested size");
    expect(result.unmetPreferences.join(" ")).toContain("at least 2048px wide");
  });

  it("compares only the supplied axes", () => {
    const result = selectRepresentation(
      [
        candidate({ id: "wide", mimeType: "image/png", width: 2048, height: 100 }),
        candidate({ id: "tall", mimeType: "image/png", width: 100, height: 2048 }),
      ],
      { format: "png", width: 512 },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("wide");
  });

  it("prefers the primary representation when no dimensions are supplied", () => {
    const result = selectRepresentation(
      [
        candidate({ id: "a", mimeType: "image/png" }),
        candidate({ id: "z", mimeType: "image/png", isPrimary: true }),
      ],
      { format: "png" },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("z");
    expect(result.reason).toContain("primary");
  });

  it("breaks remaining ties by stable ID", () => {
    const result = selectRepresentation(
      [
        candidate({ id: "beta", mimeType: "image/png" }),
        candidate({ id: "alpha", mimeType: "image/png" }),
      ],
      { format: "png" },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("alpha");
  });

  it("treats an explicitly requested SVG as scalable without inventing pixels", () => {
    const result = selectRepresentation(
      [
        candidate({ id: "svg", mimeType: "image/svg+xml" }),
        candidate({ id: "png", mimeType: "image/png", width: 4096, height: 4096 }),
      ],
      { format: "svg", width: 512, height: 512 },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("svg");
    expect(result.unmetPreferences).toEqual([]);
    expect(result.reason).toContain("scalable");
  });

  it("treats non-requested vectors as unknown dimensions and says so", () => {
    const result = selectRepresentation(
      [candidate({ id: "svg", mimeType: "image/svg+xml" })],
      { width: 512, height: 512 },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBe("svg");
    expect(result.unmetPreferences.join(" ")).toContain("dimensions are unknown");
  });

  it("reports an unrecognized format request without matching anything", () => {
    const result = selectRepresentation(
      [candidate({ id: "png", mimeType: "image/png" })],
      { format: "psd" },
      "rev1",
    );
    expect(result.matchedRepresentationId).toBeNull();
    expect(result.unmetPreferences[0]).toContain("not a recognized format");
  });
});
