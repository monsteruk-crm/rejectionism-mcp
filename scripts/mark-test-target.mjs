import "./lib/environment.mjs";
import { validateHarnessUrl, withPgQuery, writeDisposableMarker } from "./lib/test-target.mjs";

/**
 * Marks an explicitly authorized disposable test database with the
 * application-controlled target marker used by the integration guard.
 *
 * This writes to the database. It requires both:
 * - `CAMPAIGNOS_TEST_DISPOSABLE=1` (or `true`) acknowledgement in the environment
 *   variable `CAMPAIGNOS_TEST_DISPOSABLE`, and
 * - the explicit `--confirm-disposable` flag.
 *
 * Never run this against a shared, deployed, production or unverified target.
 * Raw URLs and marker tokens are never printed.
 */
async function main() {
  const args = new Set(process.argv.slice(2));
  if (!args.has("--confirm-disposable")) {
    console.error(
      "Refusing to write a target marker: pass --confirm-disposable after verifying the target is disposable.",
    );
    process.exit(1);
  }

  const ack = process.env.CAMPAIGNOS_TEST_DISPOSABLE;
  if (ack !== "1" && ack !== "true") {
    console.error("Refusing to write a target marker: CAMPAIGNOS_TEST_DISPOSABLE=1 is required.");
    process.exitCode = 1;
    return;
  }

  const testDatabaseUrl = process.env.TEST_MCP_PRISMA_DATABASE_URL;
  if (!testDatabaseUrl) {
    console.error("TEST_MCP_PRISMA_DATABASE_URL must identify the disposable test database.");
    process.exitCode = 1;
    return;
  }

  try {
    const normalized = validateHarnessUrl(testDatabaseUrl);
    if (testDatabaseUrl === process.env.MCP_PRISMA_DATABASE_URL) {
      throw new Error("Operational target.");
    }
    await withPgQuery(testDatabaseUrl, async (query) => {
      const [row] = await query("SELECT current_schema() AS active");
      if (row?.active !== normalized.schema) throw new Error("Unexpected schema.");
      await writeDisposableMarker({ query, schema: normalized.schema });
    });
    console.log(`Disposable test target marker is present in campaignos_guard.`);
  } catch {
    console.error("Marker setup failed. Verify the disposable URL, public schema and permissions.");
    process.exitCode = 1;
  }
}

await main();
