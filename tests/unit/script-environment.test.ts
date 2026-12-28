import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { loadEnvironment } from "../../scripts/lib/environment.mjs";
import { resolveEnvironmentFiles } from "../../scripts/lib/env-policy.mjs";

describe("scripts/lib/env-policy.mjs and environment.mjs", () => {
  let testDir: string;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    testDir = resolve(tmpdir(), `test-env-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(testDir, { recursive: true });
    delete process.env.TEST_VAR_A;
    delete process.env.TEST_VAR_B;
    delete process.env.CAMPAIGNOS_TEST_ENV_FILE;
    delete process.env.DOTENV_CONFIG_PATH;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("loads .env.local and .env with inherited variables taking precedence", () => {
    writeFileSync(resolve(testDir, ".env"), "TEST_VAR_A=from_env\nTEST_VAR_B=from_env\n");
    writeFileSync(resolve(testDir, ".env.local"), "TEST_VAR_A=from_local\n");
    process.env.TEST_VAR_B = "from_process";

    loadEnvironment({ rootDir: testDir, argv: [] });

    expect(process.env.TEST_VAR_A).toBe("from_local");
    expect(process.env.TEST_VAR_B).toBe("from_process");
  });

  it.each(["--env-file", "--env-file="])("rejects %s without a path", (flag) => {
    expect(() => resolveEnvironmentFiles({ rootDir: testDir, argv: [flag] })).toThrow(
      /requires a file path/,
    );
  });

  it("loads explicit file via --env-file argument", () => {
    const customEnv = resolve(testDir, "custom.env");
    writeFileSync(customEnv, "TEST_VAR_A=from_custom\n");

    loadEnvironment({ rootDir: testDir, argv: [`--env-file=${customEnv}`] });
    expect(process.env.TEST_VAR_A).toBe("from_custom");
  });

  it("loads explicit file via --env-file <path> argument", () => {
    const customEnv = resolve(testDir, "custom-space.env");
    writeFileSync(customEnv, "TEST_VAR_A=from_space\n");

    loadEnvironment({ rootDir: testDir, argv: ["--env-file", customEnv] });
    expect(process.env.TEST_VAR_A).toBe("from_space");
  });

  it("loads explicit file via CAMPAIGNOS_TEST_ENV_FILE", () => {
    const customEnv = resolve(testDir, "test.env");
    writeFileSync(customEnv, "TEST_VAR_A=from_test_env_file\n");
    process.env.CAMPAIGNOS_TEST_ENV_FILE = customEnv;

    loadEnvironment({ rootDir: testDir, argv: [] });
    expect(process.env.TEST_VAR_A).toBe("from_test_env_file");
  });

  it("loads explicit file via DOTENV_CONFIG_PATH", () => {
    const customEnv = resolve(testDir, "dotenv-path.env");
    writeFileSync(customEnv, "TEST_VAR_A=from_dotenv_path\n");
    process.env.DOTENV_CONFIG_PATH = customEnv;

    loadEnvironment({ rootDir: testDir, argv: [] });
    expect(process.env.TEST_VAR_A).toBe("from_dotenv_path");
  });

  it("throws when explicit file is missing", () => {
    expect(() => {
      loadEnvironment({ rootDir: testDir, argv: ["--env-file=nonexistent.env"] });
    }).toThrow(/Explicitly specified environment file not found/);
  });

  it("never loads Next.js-only .env.development.local in default policy", () => {
    writeFileSync(resolve(testDir, ".env.development.local"), "TEST_VAR_A=from_dev_local\n");
    writeFileSync(resolve(testDir, ".env.local"), "TEST_VAR_B=from_local\n");

    const plan = resolveEnvironmentFiles({
      rootDir: testDir,
      argv: [],
      env: { NODE_ENV: "development" },
      nodeEnv: "development",
    });
    expect(plan.files.map((f) => f.split("/").pop())).toEqual([".env.local"]);
  });

  it("production ignores default .env.local and .env files", () => {
    writeFileSync(resolve(testDir, ".env"), "TEST_VAR_A=from_env\n");
    writeFileSync(resolve(testDir, ".env.local"), "TEST_VAR_B=from_local\n");

    const plan = resolveEnvironmentFiles({
      rootDir: testDir,
      argv: [],
      env: { NODE_ENV: "production" },
      nodeEnv: "production",
    });
    expect(plan.files).toEqual([]);
    expect(plan.mode).toBe("production-inherited");

    loadEnvironment({ rootDir: testDir, argv: [], nodeEnv: "production" });
    expect(process.env.TEST_VAR_A).toBeUndefined();
    expect(process.env.TEST_VAR_B).toBeUndefined();
  });

  it("production still honors an explicit environment file", () => {
    const customEnv = resolve(testDir, "prod-explicit.env");
    writeFileSync(customEnv, "TEST_VAR_A=from_explicit_prod\n");

    loadEnvironment({
      rootDir: testDir,
      argv: [`--env-file=${customEnv}`],
      nodeEnv: "production",
    });
    expect(process.env.TEST_VAR_A).toBe("from_explicit_prod");
  });

  it("inherited variables win over .env.local in production", () => {
    process.env.TEST_VAR_A = "from_process";

    const plan = resolveEnvironmentFiles({
      rootDir: testDir,
      argv: [],
      env: { NODE_ENV: "production" },
      nodeEnv: "production",
    });
    expect(plan.files).toEqual([]);
    expect(process.env.TEST_VAR_A).toBe("from_process");
  });

  it("ignores missing default files", () => {
    const plan = resolveEnvironmentFiles({
      rootDir: testDir,
      argv: [],
      env: {},
      nodeEnv: "development",
    });
    expect(plan.files).toEqual([]);
    expect(plan.mode).toBe("default");
  });
});
