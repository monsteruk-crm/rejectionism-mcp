import "./lib/environment.mjs";
import { spawnSync } from "node:child_process";
import { assertDisposableTestTarget } from "./lib/test-target.mjs";

const testDatabaseUrl = process.env.MCP_PRISMA_DATABASE_URL;

try {
  await assertDisposableTestTarget({
    testDatabaseUrl,
  });
} catch (err) {
  console.error(
    `Integration test target check failed: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}

const environment = {
  ...process.env,
  // Integration fixtures require only PostgreSQL. Keep provider access disabled.
  REJECTIONISM_BLOB_READ_WRITE_TOKEN: "",
  BLOB_READ_WRITE_TOKEN: "",
};

function run(command, args) {
  const result = spawnSync(command, args, {
    env: environment,
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run("pnpm", ["db:deploy"]);
run("pnpm", ["db:backfill-assets"]);
run("pnpm", ["db:seed"]);
run("pnpm", ["exec", "vitest", "run", "--config", "vitest.integration.config.ts"]);
