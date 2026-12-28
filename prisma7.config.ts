// Prisma 7 CLI configuration (package `prisma` 7.x).
import dotenv from "dotenv";
import { defineConfig } from "prisma/config";
import { resolveEnvironmentFiles } from "./scripts/lib/env-policy.mjs";

// Shared environment-file policy (scripts/lib/env-policy.mjs): inherited
// variables win; explicit file flags win over defaults; `.env.local` then
// `.env` are loaded outside production; production loads no default files.
const { files } = resolveEnvironmentFiles({
  rootDir: process.cwd(),
  argv: process.argv.slice(2),
  env: process.env,
  nodeEnv: process.env.NODE_ENV,
});
for (const file of files) {
  dotenv.config({ path: file, override: false, quiet: true });
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx --conditions=react-server prisma/seed.ts",
  },
  datasource: {
    url: process.env["MCP_PRISMA_DATABASE_URL"],
  },
});
