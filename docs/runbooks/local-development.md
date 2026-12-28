# Local Development and Verification

Use pnpm 8.15.7 and a Prisma-compatible Node release: **20.19+**, **22.12+**, or **24+**.

## Setup

1. Copy `.env.example` to `.env.local` (or configure your development database):
   ```bash
   cp .env.example .env.local
   ```
2. Set `MCP_PRISMA_DATABASE_URL` to your local or development PostgreSQL database (named `MCP_PRISMA_DATABASE_URL` because Vercel reserves `DATABASE_URL`).
3. Set `TEST_MCP_PRISMA_DATABASE_URL` to a disposable PostgreSQL database for integration tests.
4. Set `CAMPAIGNOS_PASSWORD` to a generated 32–256 character credential (allowed: letters, digits, `-`, `_`). It is the admin login password and the MCP Bearer token.
5. Set `REJECTIONISM_BLOB_READ_WRITE_TOKEN` to your private Vercel Blob store token.
6. `CAMPAIGNOS_BASE_URL` defaults to `http://localhost:3000` in development. Missing or invalid configuration fails closed (ADR 0003).

```bash
pnpm install
pnpm db:generate
pnpm dev
```

App will be available at `http://localhost:3000` (Admin at `http://localhost:3000/admin`, MCP at `http://localhost:3000/api/mcp`).

Run `pnpm db:deploy` before `pnpm dev` whenever the checkout contains migrations your database has not applied — for example `20261227090000_asset_representation_vector_master` (asset reads depend on it) or `20261227130000_lifecycle_archive_and_deletion` (every ordinary register read selects `archivedAt`, and lifecycle/deletion coordination needs `LifecycleGuard`, `DeletionOperation`, `DeletionObject`, `DeletionMarker` and `PasswordAttemptCounter`).

---

## Prisma Database Operations

All Prisma scripts use `prisma7.config.ts`. Inherited variables take precedence, followed by `.env.local` and then `.env`. Check the target with `pnpm prisma migrate status --config prisma7.config.ts` before applying migrations.

```bash
# Validate Prisma schema
pnpm db:validate

# Generate Prisma Client
pnpm db:generate

# Apply migrations in development
pnpm db:migrate

# Apply migrations in production / CI
pnpm db:deploy

# Run idempotent database seed
pnpm db:seed

# Idempotent legacy asset reference backfill (counts only; safe to repeat)
pnpm db:backfill-assets
```

### Legacy Asset Migration Cutover

Migration `20260906090000_assets_and_upload_requests` is purely additive: new
enums, tables, and authored CHECK constraints, plus a revision-1 row for every
existing Asset. The authorized cutover sequence for any database that already
holds Assets is, in order:

1. `pnpm db:deploy` — applies the migration (also inserts revision 1 rows).
2. `pnpm db:backfill-assets` — creates an EXTERNAL_URL representation on
   revision 1 for each Asset whose legacy URL passes validation. Idempotent:
   runs safely multiple times and ignores Assets already possessing a
   primary representation.
3. `pnpm db:seed` — seeds missing fixtures; existing Assets are never
   refreshed.

### CampaignMemory Migrations

Migrations `20260910100000_campaign_memory_entity_type` and
`20260910100100_campaign_memory` are purely additive. They introduce the
`CAMPAIGN_MEMORY` entity type, memory enums and table, numeric/hash/partial-unique
constraints, and widen the generic tag/relation allowlists without altering
existing records. `pnpm db:seed` deliberately does not seed speculative operational
memories (ADR 0007).

Run the sequence on an explicitly disposable development database first. For
any shared or deployed database, the backfill is a separately authorized
cutover step and is never executed by build, startup, or a page request.

### Asset Representation Vector Master Migration

Migration `20261227090000_asset_representation_vector_master` is purely additive:
it adds `AssetRepresentation.isVectorMaster` (`boolean not null default false`),
a supporting index, and a **partial unique index** allowing at most one vector
master per revision. No row is backfilled and no existing representation is
designated retroactively; every asset therefore reports "no vector master"
until a verified uploaded SVG is explicitly designated.

Apply it with `pnpm db:deploy` **before** starting a server build that contains
the matching Prisma client: asset detail and list reads select `isVectorMaster`,
so an older schema paired with the new client fails those queries. This is a
schema-before-code prerequisite, not an optional enhancement — apply and verify
it on a disposable database first, then on the authorized target.

---

## Testing & Quality Commands

```bash
# Run unit test suite (Vitest)
pnpm test

# Run tests in watch mode
pnpm test:watch

# Apply migrations and seed data, then run integration tests. TEST_MCP_PRISMA_DATABASE_URL
# must be a disposable PostgreSQL database and must differ from MCP_PRISMA_DATABASE_URL.
CAMPAIGNOS_TEST_DISPOSABLE=1 TEST_MCP_PRISMA_DATABASE_URL=postgresql://... pnpm test:integration

# Run MCP protocol suite (tool discovery + echo parity on both paths)
pnpm test:mcp -- --origin=http://localhost:3000

# Run functional release verification gate
pnpm verify:functional --origin=http://localhost:3000

# Format code with Prettier
pnpm format
pnpm format:check

# Run smoke test client against running local server
pnpm test:client -- http://localhost:3000

# Run smoke writes only against a disposable database-backed server.
pnpm test:client -- http://localhost:3000 --test-writes --disposable-database
```

The default smoke command is a release gate: tool registration, `echo`, database connectivity, and required campaign reads must succeed with the documented structured response shape. It exits nonzero for degraded results. Write mode creates a uniquely identified work item, requires the disposable-database acknowledgement, and must never target persistent operational data.

The integration harness refuses to run without `CAMPAIGNOS_TEST_DISPOSABLE=1` and `TEST_MCP_PRISMA_DATABASE_URL`, or when the test target matches `MCP_PRISMA_DATABASE_URL` after normalization. It does not reset or drop the target. Tests remove run-specific records, while deterministic seed fixtures remain for subsequent idempotent runs.

**Target-identity limits.** `scripts/lib/test-target.mjs` compares host, port, database, and schema; it drops credentials and ignores other query parameters. Two different URLs can therefore reach the same physical database and still compare as "different":

- a DNS alias, container name, tunnelled port, or proxy that maps to the same server;
- an IP address versus a hostname for the same host;
- differing `?sslmode=`/`?options=` parameters with the same database and schema.

The comparison is a guardrail, not proof of physical isolation. Confirm target identity independently (server host, database name, and a marker row you control) before authorizing any integration or write run.

### Integration Harness Behavior

`scripts/test-integration.mjs` is self-configuring — no shell exports required:

- It resolves both targets from the canonical `.env.local`: `TEST_MCP_PRISMA_DATABASE_URL` (disposable test database) and `MCP_PRISMA_DATABASE_URL` (operational target used only for the isolation check). Inherited environment variables take precedence when set, but the file is the source of truth; stale `DATABASE_URL` values in the shell cannot defeat the check.
- It runs, in order: `pnpm db:deploy` (apply migrations), `pnpm db:backfill-assets` (idempotent legacy backfill), `pnpm db:seed`, then the Vitest integration suites. Child processes receive `MCP_PRISMA_DATABASE_URL` set to the test target.
- `vitest.integration.config.ts` runs test files sequentially (they share one database), with 240s per-test/hook timeouts for remote-database latency.

### Server-Only Script Convention

`lib/campaign/*` modules import the `server-only` guard package, which throws when resolved outside Next.js's `react-server` condition. Any standalone TS script that transitively imports them (seed, asset backfill) MUST run through tsx with that condition enabled:

```bash
tsx --conditions=react-server <script.ts>
```

This is already configured for `db:seed` (via `prisma7.config.ts`) and `db:backfill-assets` (via `package.json`). The `--conditions` flag maps `server-only` to its empty entry, matching Next.js server behavior; the seed additionally allows up to 120s for its single atomic transaction because it performs ~200 sequential queries and remote PostgreSQL latency can exceed the default 20s interactive-transaction budget.

---

## MCP Inspector Debugging

Connect MCP Inspector to inspect tools and run interactive calls:

```bash
npx @modelcontextprotocol/inspector http://localhost:3000/api/mcp
```
