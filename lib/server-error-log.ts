const connectionCodes = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
]);

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return;
  for (const key of ["code", "errorCode"] as const) {
    const code = (error as Record<string, unknown>)[key];
    if (
      typeof code === "string" &&
      (/^P\d{4}$/.test(code) || connectionCodes.has(code) || code === "28P01")
    ) {
      return code;
    }
  }
}

export function logServerError(
  event: "request_error" | "service_error" | "database_check_failed",
  error: unknown,
  context: { code?: string; route?: string; operation?: string },
): void {
  // Emit only selected metadata. Driver errors and request objects can
  // contain connection strings, credentials, queries, or user input.
  console.error(JSON.stringify({ event, ...context, errorCode: getErrorCode(error) }));
}
