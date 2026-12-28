import dotenv from "dotenv";
import { resolveEnvironmentFiles } from "./env-policy.mjs";

/**
 * Standardized quiet environment loading.
 *
 * Policy (see scripts/lib/env-policy.mjs):
 * 1. Explicit CLI flag: `--env-file=<path>` or `--env-file <path>`
 * 2. `process.env.CAMPAIGNOS_TEST_ENV_FILE`
 * 3. `process.env.DOTENV_CONFIG_PATH`
 * 4. Development/test default: `.env.local` then `.env`
 *    (not loaded when `NODE_ENV=production`; explicit files still work)
 *
 * Inherited environment variables always win (`override: false`).
 * Missing explicit files throw an Error.
 * Missing default files are silently ignored.
 * Next.js-only `.env.development.local` files are never loaded here.
 */
export function loadEnvironment(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const argv = options.argv || process.argv.slice(2);
  const env = options.env || process.env;
  const nodeEnv = "nodeEnv" in options ? options.nodeEnv : process.env.NODE_ENV;

  const { files } = resolveEnvironmentFiles({ rootDir, argv, env, nodeEnv });

  for (const file of files) {
    dotenv.config({ path: file, override: false, quiet: true });
  }

  return { parsed: process.env, files };
}

// Auto-load on import for standalone scripts. Unit tests import this module
// directly; Vitest sets VITEST=true and tests call loadEnvironment explicitly
// with a temporary rootDir so repository env files are not read.
if (!process.env.VITEST) {
  loadEnvironment();
}
