import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Single environment-file resolution policy shared by standalone scripts and
 * the Prisma 7 CLI config.
 *
 * Precedence:
 * 1. Explicit CLI flag: `--env-file=<path>` or `--env-file <path>`
 * 2. `process.env.CAMPAIGNOS_TEST_ENV_FILE` (test runners only)
 * 3. `process.env.DOTENV_CONFIG_PATH`
 * 4. Development/test default: `.env.local` then `.env`
 *
 * Production (`NODE_ENV=production`) loads no default files: only inherited
 * process environment variables and an explicitly supplied file are used.
 * `.env.development.local` and `.env.production.local` are Next.js-owned
 * files and are never read by this policy.
 *
 * Callers must load the returned files in order with `override: false` so
 * inherited process environment variables always win and earlier files beat
 * later ones (`.env.local` beats `.env`).
 *
 * @param {object} [options]
 * @param {string} [options.rootDir]
 * @param {string[]} [options.argv]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string | undefined} [options.nodeEnv]
 * @returns {{ files: string[], mode: "explicit" | "production-inherited" | "default" }}
 */
export function resolveEnvironmentFiles({
  rootDir = process.cwd(),
  argv = process.argv.slice(2),
  env = process.env,
  nodeEnv = env.NODE_ENV,
} = {}) {
  let explicitFile;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== "string") continue;
    if (arg.startsWith("--env-file=")) {
      explicitFile = arg.slice("--env-file=".length);
      break;
    }
    if (arg === "--env-file") {
      explicitFile = argv[i + 1] ?? "";
      break;
    }
  }

  if (explicitFile !== undefined && (!explicitFile.trim() || explicitFile.startsWith("--"))) {
    throw new Error("--env-file requires a file path.");
  }

  if (!explicitFile) {
    if (env.CAMPAIGNOS_TEST_ENV_FILE) {
      explicitFile = env.CAMPAIGNOS_TEST_ENV_FILE;
    } else if (env.DOTENV_CONFIG_PATH) {
      explicitFile = env.DOTENV_CONFIG_PATH;
    }
  }

  if (explicitFile) {
    const resolvedPath = resolve(rootDir, explicitFile);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Explicitly specified environment file not found: ${resolvedPath}`);
    }
    return { files: [resolvedPath], mode: "explicit" };
  }

  if (nodeEnv === "production") {
    return { files: [], mode: "production-inherited" };
  }

  const files = [];
  const localPath = resolve(rootDir, ".env.local");
  if (existsSync(localPath)) {
    files.push(localPath);
  }
  const envPath = resolve(rootDir, ".env");
  if (existsSync(envPath)) {
    files.push(envPath);
  }
  return { files, mode: "default" };
}
