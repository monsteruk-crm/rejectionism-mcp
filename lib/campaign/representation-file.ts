import "server-only";
import { getPrisma } from "@/lib/prisma";

export function getRepresentationFile(id: string) {
  return getPrisma().assetRepresentation.findUnique({
    where: { id },
    select: {
      id: true,
      storageType: true,
      mimeType: true,
      byteSize: true,
      blobPathname: true,
      sourceFilename: true,
      uploadFileId: true,
      uploadFile: { select: { status: true, verifiedAt: true } },
    },
  });
}
