import "./lib/environment.mjs";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { EXPECTED_MCP_TOOLS } from "./lib/mcp-contract.mjs";
import {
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
} from "./lib/smoke-report.mjs";

const args = process.argv.slice(2).filter((arg) => arg !== "--");

const origin =
  args.find((a) => a.startsWith("http://") || a.startsWith("https://")) || "http://localhost:3000";

const pathArg = args.find((a) => a.startsWith("--path="));
const endpointPath = pathArg ? pathArg.split("=")[1] : "/api/mcp";
const allowWrites = args.includes("--test-writes");
const disposableDatabase = args.includes("--disposable-database");

const campaignPassword = process.env.CAMPAIGNOS_PASSWORD;
if (typeof campaignPassword !== "string" || campaignPassword.length === 0) {
  console.error("CAMPAIGNOS_PASSWORD must be set in the environment for the smoke client.");
  process.exit(1);
}

const textContentSchema = z
  .array(z.object({ type: z.literal("text"), text: z.string().min(1) }).passthrough())
  .min(1);

const paginationSchema = {
  total: z.number().int().nonnegative(),
  limit: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
};

const requiredResultSchemas = {
  echo: z.object({ message: z.literal("Smoke test ping") }).strict(),
  check_database: z
    .object({
      status: z.literal("ok"),
      result: z.literal(1),
      latencyMs: z.number().int().nonnegative(),
    })
    .strict(),
  campaign_get_status: z.object({ workItemCounts: z.record(z.string(), z.number()) }).passthrough(),
  campaign_list_work_items: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_get_canon: z.discriminatedUnion("mode", [
    z
      .object({
        mode: z.literal("single"),
        entry: z.object({ key: z.string() }).passthrough(),
      })
      .passthrough(),
    z
      .object({
        mode: z.literal("collection"),
        items: z.array(z.unknown()),
        ...paginationSchema,
      })
      .passthrough(),
  ]),
  campaign_list_decisions: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_assets: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_upload_links: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_websites: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_content: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_contacts: z
    .object({
      items: z.array(z.object({ id: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_list_tags: z
    .object({
      items: z.array(z.object({ id: z.string(), slug: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_search: z
    .object({
      items: z.array(z.object({ id: z.string(), entityType: z.string() }).passthrough()),
      ...paginationSchema,
    })
    .passthrough(),
  campaign_activity_feed: z
    .object({
      items: z.array(z.record(z.string(), z.unknown())),
      total: z.number().int().nonnegative(),
      limit: z.number().int().nonnegative(),
      offset: z.number().int().nonnegative(),
    })
    .passthrough(),
};

/**
 * Detail reads validate identity and shape only. They never print payload data.
 */
function validateToolResult(toolName, result, expectedId, idPath) {
  if (result.isError) {
    throw new SmokeCheckError("TOOL_RESULT_ERROR");
  }

  try {
    textContentSchema.parse(result.content);
    if (requiredResultSchemas[toolName]) {
      requiredResultSchemas[toolName].parse(result.structuredContent);
    }
    if (typeof expectedId === "string") {
      if (resolveIdAtPath(result.structuredContent, idPath) !== expectedId) {
        throw new SmokeCheckError("SCHEMA_VALIDATION");
      }
    }
  } catch {
    throw new SmokeCheckError("SCHEMA_VALIDATION");
  }
}

async function main() {
  console.log(`=== Rejectionism CampaignOS MCP Smoke Test ===`);
  console.log(`Target path:     ${safeEndpointPath(endpointPath)}`);
  console.log(`Test write ops:  ${allowWrites ? "ENABLED" : "DISABLED (read-only mode)"}`);

  if (allowWrites && !disposableDatabase) {
    throw new SmokeCheckError(
      "WRITE_BLOCKED",
      "--test-writes requires --disposable-database so smoke records cannot pollute persistent data.",
    );
  }

  const client = new Client({
    name: "rejectionism-mcp-smoke-client",
    version: "1.0.0",
  });

  const endpoint = new URL(endpointPath, `${origin}/`);
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: {
      headers: {
        Authorization: `Bearer ${campaignPassword}`,
      },
    },
  });

  const failures = [];
  const skips = [];
  let passed = 0;

  try {
    console.log(`Connecting to ${safeEndpointPath(endpointPath)}...`);
    await client.connect(transport);

    console.log("Listing and validating available tools...");
    const { tools } = await client.listTools();
    const catalogueFailures = validateToolCatalogue(tools, EXPECTED_MCP_TOOLS);
    for (const failure of catalogueFailures) {
      console.error(`   ✗ catalogue outcome=failed category=${categorizeFailure(failure)}`);
      failures.push(failure);
    }
    if (catalogueFailures.length === 0) {
      passed += 1;
      console.log(`   ✓ catalogue outcome=passed tools=${tools.length}`);
    }

    const readChecks = [
      { name: "echo", args: { message: "Smoke test ping" } },
      { name: "check_database", args: {} },
      { name: "campaign_get_status", args: {} },
      { name: "campaign_list_work_items", args: { limit: 5 } },
      { name: "campaign_get_canon", args: { limit: 5 } },
      { name: "campaign_list_decisions", args: { limit: 5 } },
      { name: "campaign_list_assets", args: { limit: 5 } },
      { name: "campaign_list_upload_links", args: { limit: 5 } },
      { name: "campaign_list_websites", args: { limit: 5 } },
      { name: "campaign_list_content", args: { limit: 5 } },
      { name: "campaign_list_contacts", args: { limit: 5 } },
      { name: "campaign_list_tags", args: { limit: 5 } },
      { name: "campaign_search", args: { query: "rejection", limit: 3 } },
      { name: "campaign_activity_feed", args: { limit: 5 } },
    ];

    console.log(`Executing read family checks (${readChecks.length})...`);
    const listResults = {};
    for (const check of readChecks) {
      try {
        const res = await client.callTool({
          name: check.name,
          arguments: check.args,
        });
        validateToolResult(check.name, res);
        if (requiredResultSchemas[check.name] && check.name.startsWith("campaign_list_")) {
          listResults[check.name] = res.structuredContent ?? null;
        }
        passed += 1;
        console.log(formatCheckPassed(check.name));
      } catch (err) {
        const category = categorizeFailure(err);
        failures.push(`${check.name}: ${category}`);
        console.error(formatCheckFailed(check.name, category));
      }
    }

    // Detail reads reuse IDs from successful lists; empty or unavailable lists
    // are explicit SKIPs, never passes.
    const { checks: detailChecks, skips: detailSkips } = buildDetailChecks(listResults);
    console.log(
      `Executing detail read checks (${detailChecks.length}, skipped ${detailSkips.length})...`,
    );
    for (const skip of detailSkips) {
      skips.push(`${skip.tool}: ${skip.reason}`);
      console.log(formatCheckSkipped(skip.tool, skip.reason));
    }
    for (const check of detailChecks) {
      try {
        const res = await client.callTool({ name: check.tool, arguments: check.args });
        validateToolResult(check.tool, res, check.expectedId, check.idPath);
        passed += 1;
        console.log(formatCheckPassed(check.tool));
      } catch (err) {
        const category = categorizeFailure(err);
        failures.push(`${check.tool}: ${category}`);
        console.error(formatCheckFailed(check.tool, category));
      }
    }

    if (allowWrites) {
      console.log("Testing write operation 'campaign_create_work_item'...");
      try {
        const createResult = await client.callTool({
          name: "campaign_create_work_item",
          arguments: {
            id: `smoke-${crypto.randomUUID()}`,
            title: "Temporary Smoke Test Item",
            description: "Created by smoke test script to verify write flow.",
            status: "BACKLOG",
            priority: 5,
          },
        });

        if (createResult.isError) {
          throw new SmokeCheckError("TOOL_RESULT_ERROR");
        }
        try {
          textContentSchema.parse(createResult.content);
          z.object({ id: z.string(), version: z.literal(1) })
            .passthrough()
            .parse(createResult.structuredContent);
        } catch {
          throw new SmokeCheckError("SCHEMA_VALIDATION");
        }
        passed += 1;
        console.log(formatCheckPassed("campaign_create_work_item"));
      } catch (err) {
        const category = categorizeFailure(err);
        failures.push(`campaign_create_work_item: ${category}`);
        console.error(formatCheckFailed("campaign_create_work_item", category));
      }
    }

    console.log(`\n${formatSummary({ passed, failed: failures.length, skipped: skips.length })}`);
    if (failures.length > 0) {
      console.error(`Smoke test finished with ${failures.length} failure(s).`);
      process.exitCode = 1;
    } else {
      console.log("All smoke test assertions completed successfully.");
    }
  } catch (error) {
    const category = categorizeFailure(error);
    failures.push(`connection: ${category}`);
    console.error(`\n${formatCheckFailed("connection", category)}`);
    console.error(formatSummary({ passed, failed: failures.length, skipped: skips.length }));
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  const category = categorizeFailure(error);
  console.error(`Smoke test failed category=${category}`);
  process.exitCode = 1;
});
