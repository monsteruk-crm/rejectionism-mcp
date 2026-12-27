/**
 * Payload-safe reporting helpers for the MCP smoke client.
 *
 * The smoke client executes real tools against a live server. Nothing here may
 * echo tool payloads, structured content, transport error text, request
 * headers, tokens, or URLs: only tool names, a normalized endpoint path, a
 * fixed outcome category, and aggregate counts leave the process.
 *
 * Exported as pure functions so unit tests can exercise success, error, catch,
 * and summary paths with synthetic sentinel strings without a server.
 */

/** Fixed failure categories. Never build these from raw error text. */
export const FAILURE_CATEGORIES = Object.freeze({
  TRANSPORT: "transport_error",
  TOOL_ERROR: "tool_error",
  SCHEMA: "schema_validation",
  CONTRACT: "contract_mismatch",
  WRITE_BLOCKED: "write_not_allowed",
  UNKNOWN: "unexpected_error",
});

const CATEGORY_BY_MARKER = [
  ["SCHEMA_VALIDATION", FAILURE_CATEGORIES.SCHEMA],
  ["CONTRACT_MISMATCH", FAILURE_CATEGORIES.CONTRACT],
  ["TOOL_RESULT_ERROR", FAILURE_CATEGORIES.TOOL_ERROR],
  ["WRITE_BLOCKED", FAILURE_CATEGORIES.WRITE_BLOCKED],
  ["TRANSPORT", FAILURE_CATEGORIES.TRANSPORT],
];

/**
 * Maps any thrown value to a fixed category. Unknown text is discarded, so a
 * raw transport message or payload can never reach the log.
 */
export function categorizeFailure(error) {
  if (error === null || error === undefined) {
    return FAILURE_CATEGORIES.UNKNOWN;
  }
  const message = typeof error === "string" ? error : String(error.message ?? "");
  for (const [marker, category] of CATEGORY_BY_MARKER) {
    if (message.startsWith(marker)) {
      return category;
    }
  }
  return FAILURE_CATEGORIES.UNKNOWN;
}

/** Error carrying a fixed category marker instead of printable payload text. */
export class SmokeCheckError extends Error {
  constructor(categoryMarker, detail) {
    super(detail ? `${categoryMarker}: ${detail}` : categoryMarker);
    this.name = "SmokeCheckError";
  }
}

/** Sends only the tool name; payload text is intentionally dropped. */
export function formatCheckPassed(toolName) {
  return `   ✓ tool=${toolName} outcome=passed`;
}

export function formatCheckFailed(toolName, category) {
  return `   ✗ tool=${toolName} outcome=failed category=${category}`;
}

export function formatCheckSkipped(toolName, reason = "fixture_unavailable") {
  return `   - tool=${toolName} outcome=skipped reason=${reason}`;
}

/** Normalizes an endpoint for display: path only, no origin, query, or fragment. */
export function safeEndpointPath(endpointPath) {
  if (typeof endpointPath !== "string" || endpointPath.length === 0) {
    return "/";
  }
  const withoutQuery = endpointPath.split(/[?#]/)[0];
  const trimmed = withoutQuery.endsWith("/") && withoutQuery.length > 1
    ? withoutQuery.slice(0, -1)
    : withoutQuery;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Summary line counts only; no per-check payload or error detail. */
export function formatSummary({ passed = 0, failed = 0, skipped = 0 } = {}) {
  return `Smoke summary: passed=${passed} failed=${failed} skipped=${skipped}`;
}

/**
 * Validates the discovered tool catalogue: exact name set, unique names, and
 * per-tool annotations/input/output schema presence. Returns safe failure
 * strings that never include schema contents.
 */
export function validateToolCatalogue(tools, expectedNames) {
  const failures = [];
  if (!Array.isArray(tools)) {
    failures.push(`contract_mismatch: tool list missing`);
    return failures;
  }

  const names = tools.map((tool) => tool?.name).filter((name) => typeof name === "string");
  if (names.length !== tools.length) {
    failures.push("contract_mismatch: unnamed tool entry");
  }
  if (new Set(names).size !== names.length) {
    failures.push("contract_mismatch: duplicate tool name");
  }

  const expectedSorted = [...expectedNames].sort();
  const actualSorted = [...names].sort();
  if (actualSorted.length !== expectedSorted.length) {
    failures.push(
      `contract_mismatch: expected ${expectedSorted.length} tools, discovered ${actualSorted.length}`,
    );
  }
  for (const expected of expectedSorted) {
    if (!actualSorted.includes(expected)) {
      failures.push(`contract_mismatch: missing tool ${expected}`);
    }
  }
  for (const name of actualSorted) {
    if (!expectedSorted.includes(name)) {
      failures.push(`contract_mismatch: unexpected tool ${name}`);
    }
  }

  for (const tool of tools) {
    const name = typeof tool?.name === "string" ? tool.name : "unnamed";
    if (!tool?.inputSchema || typeof tool.inputSchema !== "object") {
      failures.push(`contract_mismatch: tool ${name} has no input schema`);
    }
    if (!tool?.outputSchema || typeof tool.outputSchema !== "object") {
      failures.push(`contract_mismatch: tool ${name} has no output schema`);
    }
    const annotations = tool?.annotations;
    if (!annotations || typeof annotations !== "object") {
      failures.push(`contract_mismatch: tool ${name} has no annotations`);
      continue;
    }
    for (const hint of [
      "readOnlyHint",
      "destructiveHint",
      "idempotentHint",
      "openWorldHint",
    ]) {
      if (typeof annotations[hint] !== "boolean") {
        failures.push(`contract_mismatch: tool ${name} annotation ${hint} is not boolean`);
      }
    }
  }

  return failures;
}

/**
 * Builds detail-read checks from successful list results. Each entry points at
 * the ID field of the list payload; a missing or empty list yields an explicit
 * skip instead of a false pass.
 *
 * `listResults` maps a list tool name to its structured content (or null when
 * the list already failed).
 */
export function buildDetailChecks(listResults) {
  const plan = [
    { from: "campaign_list_work_items", tool: "campaign_get_work_item" },
    { from: "campaign_list_assets", tool: "campaign_get_asset" },
    { from: "campaign_list_websites", tool: "campaign_get_website" },
    { from: "campaign_list_content", tool: "campaign_get_content" },
    { from: "campaign_list_contacts", tool: "campaign_get_contact" },
    { from: "campaign_list_decisions", tool: "campaign_get_decision" },
    {
      from: "campaign_list_upload_links",
      tool: "campaign_get_upload_link",
      // The upload-link detail payload nests the request DTO.
      idPath: ["request", "id"],
    },
  ];

  const checks = [];
  const skips = [];
  for (const { from, tool, idPath = ["id"] } of plan) {
    const payload = listResults?.[from];
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const candidate = items.find((item) => typeof item?.id === "string" && item.id.length > 0);
    if (!candidate) {
      skips.push({ tool, reason: payload ? "empty_list" : "list_unavailable" });
      continue;
    }
    checks.push({ tool, args: { id: candidate.id }, expectedId: candidate.id, idPath });
  }
  return { checks, skips };
}

/** Resolves a nested identity value for detail validation without logging it. */
export function resolveIdAtPath(payload, idPath) {
  let current = payload;
  for (const key of idPath ?? ["id"]) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = current[key];
  }
  return typeof current === "string" ? current : undefined;
}
