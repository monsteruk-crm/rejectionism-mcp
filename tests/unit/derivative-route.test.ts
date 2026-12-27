import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import sharp from "sharp";

/**
 * Authenticated resized-copy route (asset formats addendum section 5).
 *
 * Storage and Prisma are fakes; the image processor is real so the response
 * bytes can be decoded and measured. Denied callers must never reach the
 * provider, and ineligible sources must be refused before any read.
 */

const prismaMock = vi.hoisted(() => ({
  assetRepresentation: { findUnique: vi.fn() },
}));

const providerMock = vi.hoisted(() => ({
  readSmallFile: vi.fn(),
  openStream: vi.fn(),
  head: vi.fn(),
  readPrefix: vi.fn(),
  delete: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => prismaMock }));

vi.mock("@/lib/storage/vercel-blob", () => ({
  getStorageProvider: () => providerMock,
}));

const PASSWORD = "k".repeat(32);
const REP_ID = "rep_derivative_1";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: REP_ID,
    storageType: "BLOB",
    mimeType: "image/png",
    byteSize: 2048,
    blobPathname: `campaignos/uploads/req/${REP_ID}.png`,
    checksumSha256: null,
    uploadFile: { status: "ATTACHED", verifiedAt: new Date() },
    uploadFileId: "file_1",
    sourceFilename: "logo.png",
    ...overrides,
  };
}

async function transparentPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .png()
    .toBuffer();
}

function request(query: string, authenticated = true): NextRequest {
  const headers = new Headers();
  if (authenticated) {
    headers.set("authorization", `Bearer ${PASSWORD}`);
  }
  return new NextRequest(
    `http://localhost:3000/api/assets/representations/${REP_ID}/derivative?${query}`,
    {
      headers,
    },
  );
}

async function callRoute(req: NextRequest) {
  const { GET } = await import("../../app/api/assets/representations/[id]/derivative/route");
  return GET(req, { params: Promise.resolve({ id: REP_ID }) });
}

describe("resized-copy route", () => {
  const originalPassword = process.env.CAMPAIGNOS_PASSWORD;

  beforeEach(() => {
    process.env.CAMPAIGNOS_PASSWORD = PASSWORD;
    prismaMock.assetRepresentation.findUnique.mockReset();
    for (const fn of Object.values(providerMock)) fn.mockReset();
  });

  afterEach(() => {
    if (originalPassword === undefined) delete process.env.CAMPAIGNOS_PASSWORD;
    else process.env.CAMPAIGNOS_PASSWORD = originalPassword;
  });

  it("denies unauthenticated callers before the provider is touched", async () => {
    const response = await callRoute(request("format=png&width=32", false));
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="CampaignOS"');
    expect(prismaMock.assetRepresentation.findUnique).not.toHaveBeenCalled();
    expect(providerMock.readSmallFile).not.toHaveBeenCalled();
  });

  it("rejects missing or out-of-range parameters without a provider read", async () => {
    expect((await callRoute(request("format=png"))).status).toBe(400);
    expect((await callRoute(request("format=gif&width=32"))).status).toBe(400);
    expect((await callRoute(request("format=png&width=5000"))).status).toBe(400);
    expect(providerMock.readSmallFile).not.toHaveBeenCalled();
  });

  it("serves a fitted PNG with private no-store and a safe disposition", async () => {
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(row());
    providerMock.readSmallFile.mockResolvedValue(await transparentPng(64, 48));

    const response = await callRoute(request("format=png&width=32"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment;.*logo-32x24\.png/);

    const bytes = Buffer.from(await response.arrayBuffer());
    const metadata = await sharp(bytes).metadata();
    expect(metadata.width).toBe(32);
    expect(metadata.height).toBe(24);
    expect(metadata.hasAlpha).toBe(true);
  });

  it("serves WebP when requested", async () => {
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(row());
    providerMock.readSmallFile.mockResolvedValue(await transparentPng(64, 64));

    const response = await callRoute(request("format=webp&width=48&height=48"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/webp");
    const metadata = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(48);
  });

  it("refuses ineligible sources before reading bytes", async () => {
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(
      row({ mimeType: "image/svg+xml", sourceFilename: "logo.svg" }),
    );
    const svg = await callRoute(request("format=png&width=32"));
    expect(svg.status).toBe(422);

    prismaMock.assetRepresentation.findUnique.mockResolvedValue(
      row({ storageType: "EXTERNAL_URL" }),
    );
    const external = await callRoute(request("format=png&width=32"));
    expect(external.status).toBe(422);

    prismaMock.assetRepresentation.findUnique.mockResolvedValue(row({ uploadFileId: null }));
    const unverified = await callRoute(request("format=png&width=32"));
    expect(unverified.status).toBe(422);

    expect(providerMock.readSmallFile).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown representation", async () => {
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(null);
    const response = await callRoute(request("format=png&width=32"));
    expect(response.status).toBe(404);
    expect(providerMock.readSmallFile).not.toHaveBeenCalled();
  });

  it("refuses bytes that do not match the verified format", async () => {
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(row());
    providerMock.readSmallFile.mockResolvedValue(
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
      })
        .jpeg()
        .toBuffer(),
    );

    const response = await callRoute(request("format=png&width=4"));
    expect(response.status).toBe(422);
  });

  it("maps storage unavailability to 503", async () => {
    const { StorageUnavailableError } = await import("@/lib/campaign/storage");
    prismaMock.assetRepresentation.findUnique.mockResolvedValue(row());
    providerMock.readSmallFile.mockRejectedValue(new StorageUnavailableError());

    const response = await callRoute(request("format=png&width=32"));
    expect(response.status).toBe(503);
  });
});
