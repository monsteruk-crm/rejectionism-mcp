import "server-only";

export function getBlobToken(): string | undefined {
  return process.env.REJECTIONISM_BLOB_READ_WRITE_TOKEN || process.env.BLOB_READ_WRITE_TOKEN;
}
