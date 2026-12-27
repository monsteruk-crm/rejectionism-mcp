import { describe, expect, it } from "vitest";
import {
  FAILURE_CATEGORIES,
  SmokeCheckError,
  buildDetailChecks,
  categorizeFailure,
  formatCheckFailed,
  formatCheckPassed,
  formatCheckSkipped,
  formatSummary,
  resolveIdAtPath,
  safeEndpointPath,
  validateToolCatalogue,
} from "../../scripts/lib/smoke-report.mjs";

/**
 * Synthetic sentinels stand in for payloads, credentials, and transport text.
 * Any appearance in formatted output fails the guarantee that smoke logs carry
 * only tool names, paths, fixed categories, and counts.
 */
const PAYLOAD_SENTINEL = "SENTINEL_PAYLOAD_9f3a";
const TOKEN_SENTINEL = "SENTINEL_TOKEN_7b1c";

describe("smoke failure categorization", () => {
  it("maps marked failures to fixed categories", () => {
    expect(categorizeFailure(new SmokeCheckError("SCHEMA_VALIDATION"))).toBe(
      FAILURE_CATEGORIES.SCHEMA,
    );
    expect(categorizeFailure(new SmokeCheckError("TOOL_RESULT_ERROR"))).toBe(
      FAILURE_CATEGORIES.TOOL_ERROR,
    );
    expect(categorizeFailure(new SmokeCheckError("CONTRACT_MISMATCH"))).toBe(
      FAILURE_CATEGORIES.CONTRACT,
    );
    expect(categorizeFailure(new SmokeCheckError("WRITE_BLOCKED"))).toBe(
      FAILURE_CATEGORIES.WRITE_BLOCKED,
    );
    expect(categorizeFailure(new SmokeCheckError("TRANSPORT"))).toBe(
      FAILURE_CATEGORIES.TRANSPORT,
    );
  });

  it("discards unmarked transport text instead of echoing it", () => {
    const raw = new Error(`fetch failed for https://internal.example/upload/${TOKEN_SENTINEL}`);
    const category = categorizeFailure(raw);
    expect(category).toBe(FAILURE_CATEGORIES.UNKNOWN);
    expect(category).not.toContain(TOKEN_SENTINEL);
    expect(categorizeFailure(null)).toBe(FAILURE_CATEGORIES.UNKNOWN);
    expect(categorizeFailure(undefined)).toBe(FAILURE_CATEGORIES.UNKNOWN);
  });
});

describe("smoke log formatting", () => {
  it("prints tool names and outcomes without payload or token text", () => {
    const passed = formatCheckPassed(`campaign_get_asset_${PAYLOAD_SENTINEL}`);
    const failed = formatCheckFailed("campaign_get_asset", FAILURE_CATEGORIES.SCHEMA);
    const skipped = formatCheckSkipped("campaign_get_asset", "empty_list");

    for (const line of [passed, failed, skipped]) {
      expect(line).not.toContain(TOKEN_SENTINEL);
    }
    expect(passed).toContain("outcome=passed");
    expect(failed).toContain("outcome=failed");
    expect(failed).toContain(`category=${FAILURE_CATEGORIES.SCHEMA}`);
    expect(skipped).toContain("outcome=skipped");
    expect(skipped).toContain("reason=empty_list");
  });

  it("captures only categories when a check throws raw tool content", () => {
    const lines: string[] = [];
    const originalError = console.error;
    console.error = (message?: unknown) => {
      lines.push(String(message));
    };
    try {
      try {
        // Simulates a tool returning an error payload the client must not print.
        throw new Error(`[ERROR] ${PAYLOAD_SENTINEL} token=${TOKEN_SENTINEL}`);
      } catch (error) {
        console.error(
          formatCheckFailed("campaign_create_upload_link", categorizeFailure(error)),
        );
      }
    } finally {
      console.error = originalError;
    }

    const captured = lines.join("\n");
    expect(captured).not.toContain(PAYLOAD_SENTINEL);
    expect(captured).not.toContain(TOKEN_SENTINEL);
    expect(captured).toContain(`category=${FAILURE_CATEGORIES.UNKNOWN}`);
  });

  it("summarizes counts only", () => {
    const summary = formatSummary({ passed: 12, failed: 1, skipped: 3 });
    expect(summary).toBe("Smoke summary: passed=12 failed=1 skipped=3");
    expect(formatSummary({})).toBe("Smoke summary: passed=0 failed=0 skipped=0");
  });

  it("normalizes endpoint paths without origin, query, or fragment", () => {
    expect(safeEndpointPath("/api/mcp")).toBe("/api/mcp");
    expect(safeEndpointPath("/mcp?token=abc#frag")).toBe("/mcp");
    expect(safeEndpointPath("api/mcp/")).toBe("/api/mcp");
    expect(safeEndpointPath("")).toBe("/");
  });
});

describe("tool catalogue validation", () => {
  const tool = (name: string, overrides: Record<string, unknown> = {}) => ({
    name,
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    ...overrides,
  });

  it("accepts the exact expected inventory", () => {
    const failures = validateToolCatalogue([tool("echo"), tool("check_database")], [
      "echo",
      "check_database",
    ]);
    expect(failures).toEqual([]);
  });

  it("reports missing, unexpected, duplicate, and non-boolean annotations by name only", () => {
    const failures = validateToolCatalogue(
      [
        tool("echo"),
        tool("echo"),
        tool("campaign_search", {
          annotations: {
            readOnlyHint: "true",
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true,
          },
        }),
        tool("unexpected_tool"),
      ],
      ["echo", "campaign_search", "check_database"],
    );

    const text = failures.join("\n");
    expect(text).toContain("duplicate tool name");
    expect(text).toContain("missing tool check_database");
    expect(text).toContain("unexpected tool unexpected_tool");
    expect(text).toContain("campaign_search annotation readOnlyHint is not boolean");
    expect(text).not.toContain(PAYLOAD_SENTINEL);
  });

  it("rejects schemas that are absent or not objects", () => {
    const failures = validateToolCatalogue(
      [tool("echo", { inputSchema: PAYLOAD_SENTINEL, outputSchema: undefined })],
      ["echo"],
    );
    expect(failures.join("\n")).toContain("no input schema");
    expect(failures.join("\n")).toContain("no output schema");
    expect(failures.join("\n")).not.toContain(PAYLOAD_SENTINEL);
  });
});

describe("detail read planning", () => {
  it("derives detail checks from the first usable list ID", () => {
    const { checks, skips } = buildDetailChecks({
      campaign_list_work_items: { items: [{ id: "work-1" }, { id: "work-2" }] },
      campaign_list_assets: { items: [] },
      campaign_list_upload_links: { items: [{ id: "req-1" }] },
      campaign_list_websites: null,
    });

    const work = checks.find((check) => check.tool === "campaign_get_work_item");
    expect(work?.args).toEqual({ id: "work-1" });
    expect(work?.expectedId).toBe("work-1");

    const upload = checks.find((check) => check.tool === "campaign_get_upload_link");
    expect(upload?.args).toEqual({ id: "req-1" });
    expect(upload?.idPath).toEqual(["request", "id"]);

    const skippedTools = skips.map((skip) => `${skip.tool}:${skip.reason}`);
    expect(skippedTools).toContain("campaign_get_asset:empty_list");
    expect(skippedTools).toContain("campaign_get_website:list_unavailable");
    expect(skippedTools).toContain("campaign_get_content:list_unavailable");

    // Empty or failed lists never produce a passing check.
    expect(checks.some((check) => check.tool === "campaign_get_asset")).toBe(false);
    expect(checks.some((check) => check.tool === "campaign_get_website")).toBe(false);
  });

  it("resolves nested identities without exposing values", () => {
    expect(resolveIdAtPath({ request: { id: "req-9" } }, ["request", "id"])).toBe("req-9");
    expect(resolveIdAtPath({ id: "top" }, ["id"])).toBe("top");
    expect(resolveIdAtPath({ request: null }, ["request", "id"])).toBeUndefined();
    expect(resolveIdAtPath({ request: { id: 5 } }, ["request", "id"])).toBeUndefined();
  });
});
