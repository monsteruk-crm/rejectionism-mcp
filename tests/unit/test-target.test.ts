import { describe, it, expect } from "vitest";
import {
  TEST_TARGET_MARKER_TABLE,
  assertDisposableTestTarget,
  computeDatabaseFingerprint,
  generateMarkerToken,
  inspectDatabaseIdentity,
  normalizeDatabaseUrl,
  writeDisposableMarker,
} from "../../scripts/lib/test-target.mjs";

type Marker = { version: number; targetClass: string; token: string };
type Identity = { database: string; currentSchema: string; schema?: string; marker: Marker | null };

const DISPOSABLE_TOKEN = "a".repeat(64);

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

function createFakeConnect({ test, failTest = false }: { test?: Identity; failTest?: boolean }) {
  return async () => {
    const identity = test;
    const shouldFail = failTest;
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

describe("assertDisposableTestTarget", () => {
  it("passes for a marked disposable target with acknowledgement", async () => {
    const result = await assertDisposableTestTarget({
      testDatabaseUrl: TEST_URL,

      connect: createFakeConnect({
        test: fakeIdentity({ database: "campaignos_test" }),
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

        connect: createFakeConnect({
          test: fakeIdentity({ database: "campaignos_test" }),
        }),
        env: {},
      }),
    ).rejects.toThrow(/CAMPAIGNOS_TEST_DISPOSABLE=1 is required/);
  });

  it("requires the shared database variable", async () => {
    await expect(assertDisposableTestTarget({ testDatabaseUrl: "", env: ACK_ENV })).rejects.toThrow(
      /MCP_PRISMA_DATABASE_URL/,
    );
  });

  it("rejects an invalid disposable marker", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,
        connect: createFakeConnect({
          test: fakeIdentity({ marker: marker({ targetClass: "other" }) }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/marker is not disposable/);
  });

  it("rejects when the test target has no marker", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,

        connect: createFakeConnect({
          test: fakeIdentity({ marker: null }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/target marker is missing/);
  });

  it.each(["test_schema", "public&schema=other"])("rejects unsafe schema %s", async (schema) => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL.replace("public", schema),

        connect: createFakeConnect({}),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/unambiguous public schema/);
  });

  it("rejects a conflicting server search path despite a valid marker", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,

        connect: createFakeConnect({
          test: fakeIdentity({ currentSchema: "other" }),
        }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/public as the active schema/);
  });

  it("rejects malformed URLs fail-closed", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: "not-a-url",

        connect: createFakeConnect({ test: fakeIdentity() }),
        env: ACK_ENV,
      }),
    ).rejects.toThrow(/Failed to parse database URL/);
  });

  it("rejects when the test target cannot be probed", async () => {
    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,

        connect: createFakeConnect({
          failTest: true,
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
    });
    const result = await assertDisposableTestTarget({
      testDatabaseUrl: TEST_URL,

      connect,
      env: ACK_ENV,
      expectedFingerprint: expected,
    });
    expect(result.fingerprint).toBe(expected);

    await expect(
      assertDisposableTestTarget({
        testDatabaseUrl: TEST_URL,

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
        return [{ marker_present: storedToken !== null }];
      }
      if (sql.includes("NOT EXISTS")) return [{ empty: true }];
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

  it("refuses to mark an unmarked database with existing objects before any writes", async () => {
    const query = async (sql: string) => {
      if (sql.includes("current_database"))
        return [{ database: "existing", current_schema: "public" }];
      if (sql.includes("to_regclass")) return [{ marker_present: false }];
      if (sql.includes("NOT EXISTS")) return [{ empty: false }];
      throw new Error("Unexpected write");
    };
    await expect(writeDisposableMarker({ query, schema: "public" })).rejects.toThrow(
      /fresh database/,
    );
  });

  it("rejects malformed tokens", async () => {
    await expect(
      writeDisposableMarker({ query: async () => [], schema: "public", token: "bad" }),
    ).rejects.toThrow(/64-character lowercase hex/);
  });
});
