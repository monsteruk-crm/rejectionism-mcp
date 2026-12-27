import { describe, expect, it } from "vitest";
import {
  computeLegacyReferenceWarning,
  mapAssetDetailToDto,
  mapRepresentationToDto,
  mapRevisionToDto,
} from "@/lib/campaign/asset-dtos";

/**
 * Unit coverage for the asset DTO mappers (upgrade plan section 9 "DTOs").
 * Asserts date/BigInt conversion, deterministic ordering, derived links and the
 * legacy-pointer warning without touching the database.
 */

const ORIGIN = "https://campaignos.example";
const CREATED = new Date("2026-01-02T03:04:05.000Z");

function representation(overrides: Record<string, unknown> = {}) {
  return {
    id: "rep_1",
    assetRevisionId: "rev_1",
    storageType: "BLOB",
    label: null,
    notes: null,
    variant: null,
    format: "png",
    sourceFilename: "seal.png",
    mimeType: "image/png",
    byteSize: BigInt(2048),
    width: 64,
    height: 64,
    checksumSha256: "checksum",
    blobUrl: "https://blob.example/private/seal.png",
    blobPathname: "uploads/internal/2026/01/seal.png",
    externalUrl: null,
    isPrimary: true,
    createdAt: CREATED,
    ...overrides,
  };
}

describe("asset DTO mapping", () => {
  it("converts BigInt byte sizes to safe numbers and dates to ISO strings", () => {
    const dto = mapRepresentationToDto(representation() as never, ORIGIN);
    expect(dto.byteSize).toBe(2048);
    expect(typeof dto.byteSize).toBe("number");
    expect(dto.createdAt).toBe("2026-01-02T03:04:05.000Z");
  });

  it("drops byte sizes beyond the safe integer range and keeps nulls explicit", () => {
    const unsafe = mapRepresentationToDto(
      representation({ byteSize: BigInt("9007199254740993") }) as never,
      ORIGIN,
    );
    expect(unsafe.byteSize).toBeNull();

    const missing = mapRepresentationToDto(representation({ byteSize: null }) as never, ORIGIN);
    expect(missing.byteSize).toBeNull();
  });

  it("derives private retrieval links only when a trusted origin is configured", () => {
    const withOrigin = mapRepresentationToDto(representation() as never, ORIGIN);
    expect(withOrigin.openUrl).toBe(`${ORIGIN}/api/assets/representations/rep_1/file`);
    expect(withOrigin.downloadUrl).toBe(
      `${ORIGIN}/api/assets/representations/rep_1/file?download=1`,
    );

    const withoutOrigin = mapRepresentationToDto(representation() as never, null);
    expect(withoutOrigin.openUrl).toBeNull();
    expect(withoutOrigin.downloadUrl).toBeNull();
  });

  it("uses the external URL directly and never fabricates a file route for it", () => {
    const dto = mapRepresentationToDto(
      representation({
        storageType: "EXTERNAL_URL",
        externalUrl: "https://drive.example/master.mp4",
        blobUrl: null,
        blobPathname: null,
        byteSize: null,
      }) as never,
      ORIGIN,
    );
    expect(dto.openUrl).toBe("https://drive.example/master.mp4");
    expect(dto.downloadUrl).toBeNull();
  });

  it("sorts representations by createdAt then id and revisions newest-first", () => {
    const earlier = new Date("2026-01-01T00:00:00.000Z");
    const revision = mapRevisionToDto(
      {
        id: "rev_1",
        assetId: "asset_1",
        revisionNumber: 2,
        label: null,
        notes: null,
        createdAt: CREATED,
        representations: [
          representation({ id: "rep_b", createdAt: CREATED }),
          representation({ id: "rep_a", createdAt: CREATED }),
          representation({ id: "rep_z", createdAt: earlier }),
        ],
      } as never,
      ORIGIN,
    );
    expect(revision.representations.map((item) => item.id)).toEqual(["rep_z", "rep_a", "rep_b"]);
  });

  it("surfaces the latest revision, its primary representation, and the legacy warning", () => {
    const detail = mapAssetDetailToDto(
      {
        id: "asset_1",
        name: "Seal",
        kind: "SEAL",
        status: "APPROVED",
        sourceFilename: null,
        url: "https://legacy.example/old-seal.png",
        notes: null,
        version: 3,
        createdAt: CREATED,
        updatedAt: CREATED,
        revisions: [
          {
            id: "rev_1",
            assetId: "asset_1",
            revisionNumber: 1,
            label: null,
            notes: null,
            createdAt: CREATED,
            representations: [representation({ id: "rep_old", isPrimary: false })],
          },
          {
            id: "rev_2",
            assetId: "asset_1",
            revisionNumber: 2,
            label: null,
            notes: null,
            createdAt: CREATED,
            representations: [
              representation({
                id: "rep_new",
                storageType: "EXTERNAL_URL",
                externalUrl: "https://drive.example/new-seal.png",
                isPrimary: true,
              }),
            ],
          },
        ],
      } as never,
      ORIGIN,
      { tags: [], relationships: [] },
    );

    expect(detail.latestRevisionNumber).toBe(2);
    expect(detail.primaryRepresentationId).toBe("rep_new");
    expect(detail.legacyReferenceWarning).toBe(true);
    expect(detail.createdAt).toBe("2026-01-02T03:04:05.000Z");
  });

  it("projects the vector-master flag per representation and per revision", () => {
    const plain = mapRepresentationToDto(
      representation({ isVectorMaster: false }) as never,
      ORIGIN,
    );
    expect(plain.isVectorMaster).toBe(false);

    const master = mapRepresentationToDto(
      representation({ isVectorMaster: true, isPrimary: true }) as never,
      ORIGIN,
    );
    expect(master.isVectorMaster).toBe(true);
    expect(master.isPrimary).toBe(true);

    const legacyRow = mapRepresentationToDto(
      representation({ isVectorMaster: undefined }) as never,
      ORIGIN,
    );
    expect(legacyRow.isVectorMaster).toBe(false);

    const revision = mapRevisionToDto(
      {
        id: "rev_1",
        assetId: "asset_1",
        revisionNumber: 1,
        label: null,
        notes: null,
        createdAt: CREATED,
        representations: [
          representation({ id: "rep_png", isPrimary: true, isVectorMaster: false }),
          representation({ id: "rep_svg", isPrimary: false, isVectorMaster: true }),
        ],
      } as never,
      ORIGIN,
    );
    expect(revision.vectorMasterRepresentationId).toBe("rep_svg");
  });

  it("reports no vector master when a revision has none designated", () => {
    const revision = mapRevisionToDto(
      {
        id: "rev_1",
        assetId: "asset_1",
        revisionNumber: 1,
        label: null,
        notes: null,
        createdAt: CREATED,
        representations: [
          representation({ id: "rep_png", isPrimary: true, isVectorMaster: false }),
        ],
      } as never,
      ORIGIN,
    );
    expect(revision.vectorMasterRepresentationId).toBeNull();
  });

  it("scopes the asset-level vector master to the latest revision", () => {
    const detail = mapAssetDetailToDto(
      {
        id: "asset_1",
        name: "Seal",
        kind: "SEAL",
        status: "DRAFT",
        sourceFilename: null,
        url: null,
        notes: null,
        version: 4,
        createdAt: CREATED,
        updatedAt: CREATED,
        revisions: [
          {
            id: "rev_1",
            assetId: "asset_1",
            revisionNumber: 1,
            label: null,
            notes: null,
            createdAt: CREATED,
            representations: [
              representation({ id: "rep_old_svg", isPrimary: false, isVectorMaster: true }),
            ],
          },
          {
            id: "rev_2",
            assetId: "asset_1",
            revisionNumber: 2,
            label: null,
            notes: null,
            createdAt: CREATED,
            representations: [
              representation({ id: "rep_new_png", isPrimary: true, isVectorMaster: false }),
            ],
          },
        ],
      } as never,
      ORIGIN,
      { tags: [], relationships: [] },
    );

    expect(detail.latestRevisionNumber).toBe(2);
    expect(detail.primaryRepresentationId).toBe("rep_new_png");
    expect(detail.vectorMasterRepresentationId).toBeNull();
    // Revisions are newest-first, so the older revision carrying the master is index 1.
    expect(detail.revisions[1]?.vectorMasterRepresentationId).toBe("rep_old_svg");
  });

  it("computes the legacy pointer warning only for two different non-empty URLs", () => {
    expect(computeLegacyReferenceWarning(null, "https://x.example/a.png")).toBe(false);
    expect(computeLegacyReferenceWarning("   ", "https://x.example/a.png")).toBe(false);
    expect(computeLegacyReferenceWarning("https://x.example/a.png", null)).toBe(false);
    expect(
      computeLegacyReferenceWarning("https://x.example/a.png", "https://x.example/a.png"),
    ).toBe(false);
    expect(
      computeLegacyReferenceWarning("https://x.example/old.png", "https://x.example/new.png"),
    ).toBe(true);
  });
});
