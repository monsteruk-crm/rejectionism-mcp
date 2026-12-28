import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

/**
 * Fail-closed test-target identity guard.
 *
 * A valid marker in the dedicated guard schema identifies a database
 * provisioned for disposable integration tests. URL shape is useful for
 * operator checks only.
 *
 * Credentials, raw URLs and marker tokens are never returned in errors or
 * printed to logs.
 */

export const TEST_TARGET_MARKER_TABLE = "campaignos_test_target_marker";
export const TEST_TARGET_MARKER_VERSION = 1;
export const TEST_TARGET_CLASS_DISPOSABLE = "disposable";

const MARKER_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_SCHEMA_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSafeSchema(schema) {
  if (typeof schema !== "string" || !SAFE_SCHEMA_PATTERN.test(schema)) {
    throw new Error("Database URL uses an unsupported schema name.");
  }
}

function quoteIdent(identifier) {
  assertSafeSchema(identifier);
  return `"${identifier}"`;
}

function markerTableReference() {
  return `${quoteIdent("campaignos_guard")}.${quoteIdent(TEST_TARGET_MARKER_TABLE)}`;
}

/**
 * Normalizes a PostgreSQL database URL into host, port, database, and schema components.
 * Strips user credentials and unrelated query parameters.
 */
export function normalizeDatabaseUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("Database URL must be a non-empty string.");
  }

  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
      throw new Error(`Unsupported database protocol: ${parsed.protocol}`);
    }

    const host = parsed.hostname.toLowerCase();
    const port = parsed.port ? parseInt(parsed.port, 10) : 5432;
    const database = parsed.pathname.replace(/^\//, "").toLowerCase();
    const schema = parsed.searchParams.get("schema") ?? "public";
    assertSafeSchema(schema);

    const normalizedString = `postgresql://${host}:${port}/${database}?schema=${schema}`;

    return {
      host,
      port,
      database,
      schema,
      normalizedString,
    };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Unsupported database protocol")) {
      throw err;
    }
    if (err instanceof Error && err.message.startsWith("Database URL uses an unsupported")) {
      throw err;
    }
    throw new Error("Failed to parse database URL.");
  }
}

/**
 * Computes a deterministic SHA-256 fingerprint of the normalized URL shape.
 * This identifies a URL shape, not a physical database target.
 */
export function computeDatabaseFingerprint(rawUrl) {
  const { normalizedString } = normalizeDatabaseUrl(rawUrl);
  return createHash("sha256").update(normalizedString, "utf8").digest("hex");
}

export function generateMarkerToken() {
  return randomBytes(32).toString("hex");
}

/**
 * Reads a non-secret server-side identity for the database and schema selected
 * by the connection: current database name, server-reported current schema,
 * configured target schema, and the application marker row if present.
 *
 * `query(sql, params?)` returns rows and runs over a single connection.
 */
export async function inspectDatabaseIdentity({ query, schema }) {
  if (typeof query !== "function") {
    throw new Error("Database query function is required.");
  }
  assertSafeSchema(schema);
  const tableRef = markerTableReference();

  const metaRows = await query(
    "SELECT current_database() AS database, current_schema() AS current_schema",
  );
  const meta = Array.isArray(metaRows) ? metaRows[0] : undefined;
  if (!meta || typeof meta.database !== "string" || typeof meta.current_schema !== "string") {
    throw new Error("Database did not return a server-side identity.");
  }

  const tableRows = await query("SELECT to_regclass($1) IS NOT NULL AS marker_present", [tableRef]);
  const markerPresent = tableRows?.[0]?.marker_present;
  if (typeof markerPresent !== "boolean") throw new Error("Missing marker lookup result.");

  let marker = null;
  if (markerPresent) {
    const rows = await query(
      `SELECT marker_version, target_class, target_token FROM ${tableRef} WHERE id = 1 LIMIT 2`,
    );
    if (!Array.isArray(rows) || rows.length !== 1) {
      throw new Error("Expected exactly one visible marker row.");
    } else {
      const row = rows[0];
      marker = {
        version: Number(row.marker_version),
        targetClass: typeof row.target_class === "string" ? row.target_class : "",
        token: typeof row.target_token === "string" ? row.target_token : "",
      };
    }
  }

  return {
    database: meta.database,
    currentSchema: meta.current_schema,
    schema,
    marker,
  };
}

function assertValidMarker(marker, label) {
  if (!marker) {
    throw new Error(`${label} identity is not proven: the target marker is missing.`);
  }
  if (marker.version !== TEST_TARGET_MARKER_VERSION) {
    throw new Error(`${label} identity is not proven: unsupported target marker version.`);
  }
  if (marker.targetClass !== TEST_TARGET_CLASS_DISPOSABLE) {
    throw new Error(`${label} identity is not proven: the target marker is not disposable.`);
  }
  if (!MARKER_TOKEN_PATTERN.test(marker.token)) {
    throw new Error(`${label} identity is not proven: the target marker is malformed.`);
  }
}

/**
 * Strip Prisma's schema parameter before probing the actual pg search path.
 * The marker table is always qualified with the dedicated guard schema.
 */
async function defaultConnect(rawUrl) {
  const parsed = new URL(rawUrl);
  parsed.searchParams.delete("schema");
  const client = new pg.Client({
    connectionString: parsed.toString(),
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
  });
  await client.connect();
  return {
    query: async (sql, params) => {
      const result =
        params === undefined ? await client.query(sql) : await client.query(sql, params);
      return result.rows;
    },
    close: async () => {
      await client.end().catch(() => {});
    },
  };
}

async function readIdentityWithConnection(url, schema, connect) {
  const connection = await connect(url);
  try {
    return await inspectDatabaseIdentity({ query: connection.query, schema });
  } finally {
    if (connection && typeof connection.close === "function") {
      await connection.close().catch(() => {});
    }
  }
}

/**
 * Verifies, fail-closed, that the test database target is disposable and
 * explicitly marked on the server. Credentials and raw URLs never appear
 * in returned values or error messages. `connect` is injectable for unit tests.
 *
 * @param {object} options
 * @param {string} options.testDatabaseUrl
 * @param {boolean} [options.requireDisposableAck]
 * @param {string | undefined} [options.expectedFingerprint]
 * @param {(url: string) => Promise<{ query: (sql: string, params?: unknown[]) => Promise<any[]>, close?: () => Promise<void> }>} [options.connect]
 * @param {Record<string, string | undefined>} [options.env]
 */
export async function assertDisposableTestTarget({
  testDatabaseUrl,
  requireDisposableAck = true,
  expectedFingerprint = undefined,
  connect = defaultConnect,
  env = process.env,
}) {
  if (!testDatabaseUrl) {
    throw new Error("MCP_PRISMA_DATABASE_URL must identify a disposable PostgreSQL database.");
  }

  const testNorm = validateHarnessUrl(testDatabaseUrl);
  const testFingerprint = computeDatabaseFingerprint(testDatabaseUrl);

  if (requireDisposableAck) {
    const ack = env.CAMPAIGNOS_TEST_DISPOSABLE;
    if (ack !== "1" && ack !== "true") {
      throw new Error(
        "CAMPAIGNOS_TEST_DISPOSABLE=1 is required before executing write operations against a test database.",
      );
    }
  }

  if (expectedFingerprint && testFingerprint !== expectedFingerprint) {
    throw new Error(
      `Test database fingerprint mismatch. Expected ${expectedFingerprint}, got ${testFingerprint}.`,
    );
  }

  let testIdentity;
  try {
    testIdentity = await readIdentityWithConnection(testDatabaseUrl, testNorm.schema, connect);
  } catch {
    throw new Error(
      "Test target identity is not proven: could not read the test database identity or marker.",
    );
  }

  if (testIdentity.currentSchema !== "public") {
    throw new Error("The application requires public as the active schema.");
  }
  assertValidMarker(testIdentity.marker, "Test target");

  return {
    normalized: testNorm,
    fingerprint: testFingerprint,
    identity: { proven: true, mode: "marker" },
  };
}

/**
 * Creates the marker table in the guard schema if needed and inserts the
 * single disposable marker row idempotently. This is a database write and must
 * only be run against an explicitly authorized disposable target.
 */
export async function writeDisposableMarker({ query, schema, token = generateMarkerToken() }) {
  if (typeof query !== "function") {
    throw new Error("Database query function is required.");
  }
  assertSafeSchema(schema);
  if (!MARKER_TOKEN_PATTERN.test(token)) {
    throw new Error("Marker token must be a 64-character lowercase hex string.");
  }

  const existing = await inspectDatabaseIdentity({ query, schema });
  if (existing.currentSchema !== "public") throw new Error("Expected public as the active schema.");
  if (existing.marker) {
    assertValidMarker(existing.marker, "Test target");
    return { markerPresent: true };
  }

  // Only initialise freshly provisioned databases. Check for relations in
  // every user schema so an application in a different schema is also protected.
  const [state] = await query(`
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
        AND n.nspname NOT LIKE 'pg_temp_%'
        AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ) AS empty
  `);
  if (state?.empty !== true) throw new Error("Marker setup requires a fresh database.");

  const tableRef = markerTableReference();
  await query("CREATE SCHEMA IF NOT EXISTS campaignos_guard");
  await query(
    `CREATE TABLE IF NOT EXISTS ${tableRef} (
      id smallint PRIMARY KEY CHECK (id = 1),
      marker_version smallint NOT NULL CHECK (marker_version = 1),
      target_class text NOT NULL CHECK (target_class = 'disposable'),
      target_token text NOT NULL CHECK (target_token ~ '^[0-9a-f]{64}$'),
      created_at timestamptz(3) NOT NULL DEFAULT now()
    )`,
  );
  await query(
    `INSERT INTO ${tableRef} (id, marker_version, target_class, target_token)
     VALUES (1, $1, $2, $3)
     ON CONFLICT (id) DO NOTHING`,
    [TEST_TARGET_MARKER_VERSION, TEST_TARGET_CLASS_DISPOSABLE, token],
  );

  const identity = await inspectDatabaseIdentity({ query, schema });
  assertValidMarker(identity?.marker, "Test target");
  return { markerPresent: true };
}

/**
 * Opens a single pg connection, runs `fn(query)` and always closes it.
 * Used by the marker-creation CLI.
 */
export async function withPgQuery(rawUrl, fn, connect = defaultConnect) {
  const connection = await connect(rawUrl);
  try {
    return await fn(connection.query);
  } finally {
    if (connection && typeof connection.close === "function") {
      await connection.close().catch(() => {});
    }
  }
}

// PrismaPg uses public, and the raw transaction queries use the session search path.
export function validateHarnessUrl(rawUrl) {
  const normalized = normalizeDatabaseUrl(rawUrl);
  const params = new URL(rawUrl).searchParams;
  if (
    !normalized.host ||
    !normalized.database ||
    normalized.schema !== "public" ||
    params.getAll("schema").length > 1 ||
    params.has("options")
  ) {
    throw new Error("Require an explicit database and an unambiguous public schema.");
  }
  return normalized;
}
