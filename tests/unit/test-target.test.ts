import { describe, it, expect } from "vitest";
import {
  TEST_TARGET_MARKER_TABLE,
  assertDisposableTestTarget,
  computeDatabaseFingerprint,
  evaluateTargetIdentity,
  generateMarkerToken,
  inspectDatabaseIdentity,
  normalizeDatabaseUrl,
  writeDisposableMarker,
} from "../../scripts/lib/test-target.mjs";

type Marker = { version: number; targetClass: string; token: string };
type Identity = { database: string; currentSchema: string; schema?: string; marker: Marker | null };

const DISPOSABLE_TOKEN = "a".repeat(64);
const OTHER_TOKEN = "b".repeat(64);

function marker(overrides: Partial<Marker> = {}): Marker {
  return {
    version: 1,
    targetClass: "disposable",
    token: DISPOSABLE_TOKEN,
    ...overrides,
  };
}

function fakeIdentity(overrides: Partial<Identity> = {}): Identity {
  return {
    database: "campaignos",
    currentSchema: "public",
    schema: "public",
    marker: marker(),
    ...overrides,
  };
}

function createFakeConnect({
  test,
  operational,
  failTest = false,
  failOperational = false,
  operationalUrl,
}: {
  test?: Identity;
  operational?: Identity;
  failTest?: boolean;
  failOperational?: boolean;
  operationalUrl?: string;
}) {
  return async (url: string) => {
    const isOperational = operationalUrl
      ? url === operationalUrl
      : url.includes("operational.example");
    const identity = isOperational ? operational : test;
    const shouldFail = isOperational ? failOperational : failTest;
    return {
      query: async (sql: string) => {
        if (shouldFail) throw new Error("connection failed");
        if (!identity) throw new Error("no identity configured");
        if (sql.includes("current_database")) {
          return [
            {
              database: identity.database,
              current_schema: identity.currentSchema,
            },
          ];
        }
        if (sql.includes("to_regclass")) {
          return [{ marker_present: identity.marker !== null }];
        }
        if (sql.includes("marker_version")) {
          return identity.marker
            ? [
                {
                  marker_version: identity.marker.version,
                  target_class: identity.marker.targetClass,
                  target_token: identity.marker.token,
                },
              ]
            : [];
        }
        throw new Error("unexpected query");
      },
      close: async () => {},
    };
  };
}

const TEST_URL = "postgresql://u1:p1@test.example:5432/campaignos_test?schema=public";
const OP_URL = "postgresql://u2:p2@operational.example:5432/campaignos?schema=public";
const ACK_ENV = { CAMPAIGNOS_TEST_DISPOSABLE: "1" };

describe("URL helpers", () => {
  it("normalizes PostgreSQL database URLs without credentials", () => {
    const url = "postgresql://user:secret@localhost:5432/campaignos?schema=public&sslmode=disable";
    const norm = normalizeDatabaseUrl(url);
    expect(norm.host).toBe("localhost");
    expect(norm.port).toBe(5432);
    expect(norm.database).toBe("campaignos");
    expect(norm.schema).toBe("public");
    expect(norm.normalizedString).toBe("postgresql://localhost:5432/campaignos?schema=public");
  });

  it("rejects malformed URLs and non-postgres protocols fail-closed", () => {
    expect(() => normalizeDatabaseUrl("not a url")).toThrow(/Failed to parse database URL/);
    expect(() => normalizeDatabaseUrl("mysql://user@host:3306/db")).toThrow(
      /Unsupported database protocol/,
    );
    expect(() => normalizeDatabaseUrl("")).toThrow(/non-empty string/);
    expect(() => normalizeDatabaseUrl("postgresql://u:p@host:5432/db?schema=bad%22schema")).toThrow(
      /unsupported schema/,
    );
  });

  it("computes deterministic SHA-256 fingerprints of the normalized URL shape", () => {
    const fp1 = computeDatabaseFingerprint(TEST_URL);
    const fp2 = computeDatabaseFingerprint(
      "postgresql://different:credentials@test.example:5432/campaignos_test",
    );
    expect(fp1).toBe(fp2);
    expect(fp1).toHaveLength(64);
    expect(computeDatabaseFingerprint("postgresql://localhost:5432/db2")).not.toBe(fp1);
  });
});

describe("inspectDatabaseIdentity", () => {
  it("reads server identity and marker from the dedicated guard schema", async () => {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const identity = await inspectDatabaseIdentity({
      schema: "test_schema",
      query: async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes("current_database")) {
          return [{ database: "campaignos", current_schema: "test_schema" }];
        }
        if (sql.includes("to_regclass")) {
          return [{ marker_present: true }];
        }
        if (sql.includes("marker_version")) {
          return [
            { marker_version: 1, target_class: "disposable", target_token: DISPOSABLE_TOKEN },
          ];
        }
        throw new Error("unexpected query");
      },
    });
    expect(identity.database).toBe("campaignos");
    expect(identity.currentSchema).toBe("test_schema");
    expect(identity.schema).toBe("test_schema");
    expect(identity.marker?.token).toBe(DISPOSABLE_TOKEN);
    expect(queries[1]?.params?.[0]).toContain(`"campaignos_guard"."${TEST_TARGET_MARKER_TABLE}"`);
  });

  it("reports a missing marker row as null", async () => {
    const identity = await inspectDatabaseIdentity({
      schema: "public",
      query: async (sql: string) => {
        if (sql.includes("current_database")) {
          return [{ database: "campaignos", current_schema: "public" }];
        }
        return [{ marker_present: false }];
      },
    });
    expect(identity.marker).toBeNull();
  });
});

describe("evaluateTargetIdentity", () => {
  it("proves isolation when the disposable marker exists and operational is unmarked", () => {
    const result = evaluateTargetIdentity({
      testIdentity: fakeIdentity(),
      operationalIdentity: fakeIdentity({ database: "campaignos_operational", marker: null }),
    });
    expect(result).toEqual({ proven: true, mode: "marker" });
  });

  it("rejects same target when both connections see the same marker token (alias)", () => {
    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity({ database: "campaignos" }),
        operationalIdentity: fakeIdentity({
          database: "alias_name",
          marker: marker({ token: DISPOSABLE_TOKEN }),
        }),
      }),
    ).toThrow(/same database and schema as the operational/);
  });

  it("rejects missing test marker", () => {
    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity({ marker: null }),
        operationalIdentity: fakeIdentity({ database: "ops", marker: null }),
      }),
    ).toThrow(/disposable target marker is missing/);
  });

  it("rejects malformed or non-disposable markers", () => {
    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity({ marker: marker({ version: 2 }) }),
        operationalIdentity: fakeIdentity({ database: "ops", marker: null }),
      }),
    ).toThrow(/unsupported target marker version/);

    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity({ marker: marker({ targetClass: "production" }) }),
        operationalIdentity: fakeIdentity({ database: "ops", marker: null }),
      }),
    ).toThrow(/not disposable/);

    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity({ marker: marker({ token: "short" }) }),
        operationalIdentity: fakeIdentity({ database: "ops", marker: null }),
      }),
    ).toThrow(/malformed/);
  });

  it("rejects a malformed operational marker fail-closed", () => {
    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity(),
        operationalIdentity: fakeIdentity({
          database: "campaignos_operational",
          marker: marker({ token: "malformed" }),
        }),
      }),
    ).toThrow(/Operational target identity is not proven/);
  });

  it("treats different marker tokens as distinct even with identical database/schema names", () => {
    const result = evaluateTargetIdentity({
      testIdentity: fakeIdentity({ database: "postgres", schema: "public" }),
      operationalIdentity: fakeIdentity({
        database: "postgres",
        schema: "public",
        marker: marker({ token: OTHER_TOKEN }),
      }),
    });
    expect(result.proven).toBe(true);
  });

  it("rejects when operational identity is missing", () => {
    expect(() =>
      evaluateTargetIdentity({
        testIdentity: fakeIdentity(),
        operationalIdentity: undefined,
      }),
    ).toThrow(/operational target identity was not read/);
  });
});

describe("assertDisposableTestTarget", () => {
  it("passes for a proven disposable, distinct target with acknowledgement", async () => {
    const result = await assertDisposableTestTarget({
      testDatabaseUrl: TEST_URL,
      operationalDatabaseUrl: OP_URL,
      connect: createFakeConnect({
        test: fakeIdentity({ database: "campaignos_test" }),
        operational: fakeIdentity({ database: "campaignos", marker: null }),
      }),
      env: ACK_ENV,
    });
    expect(result.identity).toEqual({ proven: true, mode: "marker" });
    expect(result.fingerprint).toHaveLength(64);
  });

  it("requires CAMPAIGNOS_TEST_DISPOSABLE acknowledgement for write suites", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({
          test: fakeIdentity({ database: "campaignos_test" }),
          operational: fakeIdentity({ database: "campaignos", marker: null }),
        }),
        env: {},
      }),
    ).rejects.toThrow(/CAMPAIGNOS_TEST_DISPOSABLE=1 is required/);
  });

  it("requires an operational URL to prove distinction", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: undefined,
        connect: createFakeConnect({ test: fakeIdentity() }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/MCP_PRISMA_DATABASE_URL is required/);
  });

  it("rejects credential-routed endpoints that reach the same target (same marker)", async () => {
    // Same db.prisma.io:5432/db/postgres?schema=public shape, different raw credentials.
    const routedTest =
      "postgresql://token_test:secret_test@db.prisma.io:5432/postgres?schema=public";
    const routedOperational =
      "postgresql://token_prod:secret_prod@db.prisma.io:5432/postgres?schema=public";

    expect(normalizeDatabaseUrl(routedTest).normalizedString).toBe(
      normalizeDatabaseUrl(routedOperational).normalizedString,
    );

    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: routedTest,
        operationalDatabaseUrl: routedOperational,
        connect: createFakeConnect({
          test: fakeIdentity({ database: "postgres", marker: marker() }),
          operational: fakeIdentity({ database: "postgres", marker: marker() }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/same database and schema as the operational/);
  });

  it("allows credential-routed endpoints that reach distinct targets (different markers)", async () => {
    const routedTest =
      "postgresql://token_test:secret_test@db.prisma.io:5432/postgres?schema=public";
    const routedOperational =
      "postgresql://token_prod:secret_prod@db.prisma.io:5432/postgres?schema=public";

    const result = await assertDisposableTestTarget({
      testDatabaseUrl: routedTest,
      operationalDatabaseUrl: routedOperational,
      connect: createFakeConnect({
        test: fakeIdentity({ database: "postgres", marker: marker() }),
        operational: fakeIdentity({ database: "postgres", marker: marker({ token: OTHER_TOKEN }) }),
        operationalUrl: routedOperational,
      }),
      env: ACK_ENV,
    });
    expect(result.identity.proven).toBe(true);
  });

  it("detects pooled/direct endpoints pointing at the same target via marker", async () => {
    const pooled = "postgresql://u:p@pooler.example:6543/campaignos_test?schema=public";
    const direct = "postgresql://u:p@direct.example:5432/campaignos_test?schema=public";

    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: pooled,
        operationalDatabaseUrl: direct,
        connect: createFakeConnect({
          test: fakeIdentity({ database: "campaignos_test" }),
          operational: fakeIdentity({ database: "campaignos_test" }),
          operationalUrl: direct,
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/same database and schema as the operational/);
  });

  it("rejects when the test target has no marker", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({
          test: fakeIdentity({ marker: null }),
          operational: fakeIdentity({ database: "ops", marker: null }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/disposable target marker is missing/);
  });

  it.each(["test_schema", "public&schema=other"])("rejects unsafe schema %s", async (schema) => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL.replace("public", schema),
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({}),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/unambiguous public schema/);
  });

  it("rejects a conflicting server search path despite a valid marker", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({
          test: fakeIdentity({ currentSchema: "other" }),
          operational: fakeIdentity({ marker: null }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/public as the active schema/);
  });

  it("rejects malformed URLs fail-closed", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: "not-a-url",
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({ test: fakeIdentity() }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/Failed to parse database URL/);
  });

  it("rejects when the operational target cannot be probed", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({
          test: fakeIdentity({ database: "campaignos_test" }),
          failOperational: true,
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/could not read the operational target identity/);
  });

  it("rejects when the test target cannot be probed", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({
          failTest: true,
          operational: fakeIdentity({ database: "campaignos", marker: null }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/could not read the test database identity/);
  });

  it("never exposes credentials or raw URLs in errors", async () => {
    const secret = "super-secret-password-value";
    const url = `postgresql://u:${secret}@test.example:5432/campaignos_test?schema=public`;
    let message = "";
    try {
      await assertDisposableTestTarget({
        testDatabaseUrl: url,
        operationalDatabaseUrl: OP_URL,
        connect: createFakeConnect({ failTest: true }),
        env: ACK_ENV,
      });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).not.toContain(secret);
    expect(message).not.toContain("postgresql://");
  });

  it("checks expected fingerprint", async () => {
    const expected = computeDatabaseFingerprint(TEST_URL);
    const connect = createFakeConnect({
      test: fakeIdentity({ database: "campaignos_test" }),
      operational: fakeIdentity({ database: "campaignos", marker: null }),
    });
    const result = await assertDisposableTestTarget({
      testDatabaseUrl: TEST_URL,
      operationalDatabaseUrl: OP_URL,
      connect,
      env: ACK_ENV,
      expectedFingerprint: expected,
    });
    expect(result.fingerprint).toBe(expected);

    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        operationalDatabaseUrl: OP_URL,
        connect,
        env: ACK_ENV,
        expectedFingerprint: "0".repeat(64),
      }),
    ).rejects.toThrow(/fingerprint mismatch/);
  });
});

describe("writeDisposableMarker", () => {
  it("generates 64-character lowercase hex tokens", () => {
    const token = generateMarkerToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(generateMarkerToken()).not.toBe(token);
  });

  it("creates the marker table and inserts idempotently, then verifies the row", async () => {
    const statements: string[] = [];
    let storedToken: string | null = null;
    const query = async (sql: string, params?: unknown[]) => {
      statements.push(sql);
      if (sql.includes("CREATE SCHEMA")) return [];
      if (sql.includes("CREATE TABLE IF NOT EXISTS")) return [];
      if (sql.includes("INSERT INTO")) {
        if (storedToken === null) storedToken = String(params?.[2]);
        return [];
      }
      if (sql.includes("current_database")) {
        return [{ database: "campaignos_test", current_schema: "public" }];
      }
      if (sql.includes("to_regclass")) {
        return [{ marker_present: true }];
      }
      if (sql.includes("marker_version")) {
        return [
          {
            marker_version: 1,
            target_class: "disposable",
            target_token: storedToken,
          },
        ];
      }
      throw new Error(`unexpected query: ${sql}`);
    };

    await writeDisposableMarker({ query, schema: "public" });
    expect(statements.some((s) => s.includes("CREATE TABLE IF NOT EXISTS"))).toBe(true);
    expect(statements.some((s) => s.includes("ON CONFLICT (id) DO NOTHING"))).toBe(true);
    expect(storedToken).toMatch(/^[0-9a-f]{64}$/);

    await writeDisposableMarker({ query, schema: "public" });
    expect(storedToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects malformed tokens", async () => {
    await expect(
      writeDisposableMarker({ query: async () => [], schema: "public", token: "bad" }),
    ).rejects.toThrow(/64-character lowercase hex/);
  });
});
