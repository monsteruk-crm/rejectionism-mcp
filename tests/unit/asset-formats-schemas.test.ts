import { describe, expect, it } from "vitest";
import {
  AssetDerivativeRequestSchema,
  AssetSelectionInputSchema,
  GetAssetDetailInputSchema,
  SetAssetVectorMasterInputSchema,
} from "@/lib/campaign/asset-schemas";
import { isEligibleVectorMasterSource } from "@/lib/campaign/asset-vector-master";
import { ListAssetsQuerySchema } from "@/lib/campaign/schemas";

/**
 * Strict input contracts for the asset-formats addendum: the optional vector
 * master, the optional selection, the optional derivative request and the
 * optional latest-revision filter. All are additive; omission is the previous
 * behaviour.
 */

describe("set vector master input", () => {
  it("accepts a set, a clear, and coerces the version", () => {
    expect(
      SetAssetVectorMasterInputSchema.parse({
        assetRevisionId: "rev1",
        representationId: "rep1",
        expectedVersion: "3",
      }),
    ).toEqual({ assetRevisionId: "rev1", representationId: "rep1", expectedVersion: 3 });

    expect(
      SetAssetVectorMasterInputSchema.parse({
        assetRevisionId: "rev1",
        representationId: null,
        expectedVersion: 3,
      }).representationId,
    ).toBeNull();
  });

  it("rejects extra keys, a missing revision, a missing representation key and a bad version", () => {
    expect(() =>
      SetAssetVectorMasterInputSchema.parse({
        assetRevisionId: "rev1",
        representationId: "rep1",
        expectedVersion: 3,
        isPrimary: true,
      }),
    ).toThrow();

    expect(() =>
      SetAssetVectorMasterInputSchema.parse({ representationId: "rep1", expectedVersion: 3 }),
    ).toThrow();

    // `representationId` is required (explicit null clears); omission is not a clear.
    expect(() =>
      SetAssetVectorMasterInputSchema.parse({ assetRevisionId: "rev1", expectedVersion: 3 }),
    ).toThrow();

    expect(() =>
      SetAssetVectorMasterInputSchema.parse({
        assetRevisionId: "rev1",
        representationId: null,
        expectedVersion: 0,
      }),
    ).toThrow();
  });
});

describe("vector master eligibility", () => {
  const verified = {
    storageType: "BLOB",
    mimeType: "image/svg+xml",
    uploadFileId: "file1",
    checksumSha256: null,
    uploadFile: { status: "ATTACHED", verifiedAt: new Date() },
    byteSize: BigInt(1024),
  };

  it("accepts only a verified uploaded SVG", () => {
    expect(isEligibleVectorMasterSource(verified)).toBe(true);
    expect(isEligibleVectorMasterSource({ ...verified, storageType: "EXTERNAL_URL" })).toBe(false);
    expect(isEligibleVectorMasterSource({ ...verified, mimeType: "image/png" })).toBe(false);
    expect(isEligibleVectorMasterSource({ ...verified, mimeType: "application/pdf" })).toBe(false);
    expect(isEligibleVectorMasterSource({ ...verified, uploadFileId: null })).toBe(false);
    expect(
      isEligibleVectorMasterSource({
        ...verified,
        uploadFile: { status: "ATTACHED", verifiedAt: null },
      }),
    ).toBe(false);
    expect(isEligibleVectorMasterSource({ ...verified, byteSize: null })).toBe(false);
  });
});

describe("selection input", () => {
  it("accepts partial criteria and bounded pixels", () => {
    expect(AssetSelectionInputSchema.parse({ purpose: "social card" })).toEqual({
      purpose: "social card",
    });
    expect(AssetSelectionInputSchema.parse({ width: 512, format: "webp" })).toEqual({
      width: 512,
      format: "webp",
    });
    expect(AssetSelectionInputSchema.parse({}).format).toBeUndefined();
  });

  it("rejects unknown keys and out-of-range pixels", () => {
    expect(() => AssetSelectionInputSchema.parse({ mimetype: "image/png" })).toThrow();
    expect(() => AssetSelectionInputSchema.parse({ width: 0 })).toThrow();
    expect(() => AssetSelectionInputSchema.parse({ height: 32769 })).toThrow();
    expect(() => AssetSelectionInputSchema.parse({ width: 1.5 })).toThrow();
  });
});

describe("derivative request", () => {
  it("normalizes the format and requires a bounded dimension", () => {
    expect(AssetDerivativeRequestSchema.parse({ format: " WebP ", width: 256 })).toEqual({
      format: "webp",
      width: 256,
    });
    expect(() => AssetDerivativeRequestSchema.parse({ format: "png" })).toThrow();
    expect(() => AssetDerivativeRequestSchema.parse({ format: "gif", width: 32 })).toThrow();
    expect(() => AssetDerivativeRequestSchema.parse({ format: "png", width: 0 })).toThrow();
    expect(() =>
      AssetDerivativeRequestSchema.parse({ format: "png", width: 32, fit: "cover" }),
    ).toThrow();
  });
});

describe("asset detail input", () => {
  it("keeps the plain ID request working", () => {
    expect(GetAssetDetailInputSchema.parse({ id: "asset1" })).toEqual({ id: "asset1" });
  });

  it("accepts selection and derivative together and rejects nested extras", () => {
    const parsed = GetAssetDetailInputSchema.parse({
      id: "asset1",
      selection: { revisionId: "rev1", purpose: "social card", width: 512 },
      derivative: { format: "png", width: 512, representationId: "rep1" },
    });
    expect(parsed.selection?.purpose).toBe("social card");
    expect(parsed.derivative?.format).toBe("png");

    expect(() =>
      GetAssetDetailInputSchema.parse({ id: "asset1", selection: { purpose: "x", extra: true } }),
    ).toThrow();
    expect(() =>
      GetAssetDetailInputSchema.parse({
        id: "asset1",
        derivative: { format: "png", width: 32, quality: 90 },
      }),
    ).toThrow();
  });
});

describe("latest-revision missing-vector filter", () => {
  it("is optional and boolean; omission preserves the previous query", () => {
    const parsed = ListAssetsQuerySchema.parse({});
    expect(parsed.missingVectorMaster).toBeUndefined();
    expect(parsed.limit).toBe(50);

    expect(ListAssetsQuerySchema.parse({ missingVectorMaster: true }).missingVectorMaster).toBe(
      true,
    );
    expect(ListAssetsQuerySchema.parse({ missingVectorMaster: false }).missingVectorMaster).toBe(
      false,
    );
    expect(() => ListAssetsQuerySchema.parse({ missingVectorMaster: "yes" })).toThrow();
  });
});
