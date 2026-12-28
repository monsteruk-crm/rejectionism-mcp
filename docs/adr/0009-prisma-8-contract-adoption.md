# ADR 0009: Prisma 8 Contract-First Adoption

## Status

Accepted (2026-12-28). This ADR records the Prisma 8 target architecture and the
safeguards implemented in this task. The runtime cutover is **not yet applied**:
the checkout still runs Prisma ORM 7.10.0 (`prisma/schema.prisma`,
`prisma7.config.ts`, `@prisma/client`, `@prisma/adapter-pg`,
`app/generated/prisma/`). No Prisma 8 package, contract artifact or migration
graph is committed yet, and no Prisma 8 command has been run against any
shared, deployed or operational database.

## Context

The repository runs Prisma ORM 7.10.0 on PostgreSQL through
`@prisma/adapter-pg`, with a 565-line `prisma/schema.prisma` (22 models, 15
enums) and nine hand-reviewed migrations. Prisma 8.0.1 (the stable release
published as `prisma` and `@prisma/orm-postgres` 8.0.1) is contract-first: it
replaces `schema.prisma` + generated `PrismaClient` with an authored contract
(`contract.prisma` or `contract.ts`), emitted `contract.json`/`contract.d.ts`
artifacts, and runtime surfaces `db.orm`, `db.sql`, `db.raw.sql` and
`db.transaction` supplied by `@prisma/orm-postgres`.

A capability audit was run against the installed 8.0.1 skill
(`node_modules/@prisma/orm-postgres/skills/prisma-8`, `library_version: 8.0.1`)
and a scratch spike outside the repository. The audit confirmed that Prisma 8
can preserve the repository's required semantics:

- interactive transactions with `isolationLevel` and `timeout`, nested
  savepoints via `tx.transaction(...)`, and rollback on throw;
- typed raw SQL via `db.raw.sql` / `tx.raw.sql` with `.returnsRow(...)` and
  `.affectedCount()`;
- row locking via `forUpdate()`, `forNoKeyUpdate()`, `forShare()`,
  `forKeyShare()`, `{ nowait }` and `{ skipLocked }` on ORM and SQL-builder
  plans, plus raw SQL for explicit `FOR SHARE`/`FOR UPDATE` statements;
- bulk and single writes (`create`, `createAll`, `updateFirst`, `updateAll`,
  `updateAndCount`, `deleteFirst`, `deleteAll`, `deleteAndCount`, `upsert`),
  aggregates (`aggregate`, `count`, `groupBy`), relation `include` and
  optional filters (`optionalFilters`), with explicit `where(all())` required
  for deliberately unfiltered bulk writes;
- optimistic concurrency through `updateAndCount` (returns a row count) in an
  interactive transaction;
- compound/partial uniqueness and authored CHECK constraints in the contract
  (`@@index(..., unique: true, where: sql\`...\`)`,
`@@check(expression: sql\`...\`, map: "...")`), native PostgreSQL enums
(`pg.enum`), `Json`, `BigInt`, `DateTime(storage: timestamp)`, nullable
  fields and generated input/result types;
- process-level client reuse for Next.js via a module/global singleton
  (`postgres({ contract, url })`), lazy connection, and `db.close()` teardown
  for scripts;
- structured SQL errors (`SqlQueryError` with `sqlState`, e.g. `23505`, and
  `isStructuredError` for dotted codes) to replace Prisma 7
  `PrismaClientKnownRequestError`/`P2002` handling;
- seed, backfill, cleanup and integration scripts because Prisma 8 has no
  first-class `prisma db seed`; scripts own their invocation and teardown.

The audit also identified two independent safety defects that are fixed in
this task without waiting for the runtime cutover:

1. **Environment loading was split.** `prisma7.config.ts` loaded
   `.env.local` and `.env`, scripts imported `dotenv/config` (`.env` only), and
   production had no explicit rule against loading local files.
2. **Test-target isolation was not proven.** `scripts/lib/test-target.mjs`
   compared normalized host/port/database/schema URL shapes. Credential-routed
   Prisma Postgres URLs share `db.prisma.io:5432` and the same database path
   while reaching different databases, so the guard could neither detect
   aliases/pooled variants of the same target nor distinguish separate
   credential-routed targets.

## Decision

### 1. Target versions and package model

Adopt Prisma 8.0.1 with the exact package set documented by
`prisma orm init` and the installed 8.0.1 skill:

- `prisma@8.0.1` (CLI);
- `@prisma/orm-postgres@8.0.1` (database package; user code imports only its
  `/config`, `/runtime`, `/static` subpaths);
- peer platform packages pinned to the same release:
  `@prisma/orm-framework@8.0.1`, `@prisma/orm-family-sql@8.0.1`,
  `@prisma/orm-target-postgres@8.0.1`, `@prisma/orm-toolchain@8.0.1`;
- `pg`, `temporal-polyfill`, and existing `dotenv`.

Prisma 7 packages (`@prisma/client`, `@prisma/adapter-pg`, `prisma@7.10.0`),
`prisma7.config.ts`, `prisma/schema.prisma` (after parity is complete) and
the generated `app/generated/prisma/` client are removed only after all
callers are migrated and verified. There is no coexistence period: a single
data layer is used at all times. After installation, `prisma skills sync` is
run and the newly installed skill is re-read before source translation.

### 2. Contract location, ownership and generated artifacts

- Contract source: `prisma/contract.prisma` (PSL, `// use prisma-8` header),
  owned by the application. `prisma.config.ts` at the repository root declares
  the contract path, database connection and migrations directory using
  `definePrismaConfig({ orm: ormConfig({ contract: "./prisma/contract.prisma", db: { connection: ... }, migrations: { dir: "./migrations" } }) })`.
- Emitted artifacts `prisma/contract.json` and `prisma/contract.d.ts` are
  generated by `prisma contract emit`, committed with the contract source, and
  never hand-edited.
- Runtime entry remains `lib/prisma.ts`: a server-only module that imports the
  emitted artifacts (`contractFromJson<Contract>(contractJson)` with the
  required `with { type: "json" }` import attribute), constructs a lazy
  `postgres({ contract, url })` client once per process (using `globalThis`
  to avoid duplicate pools in Next.js development), and exposes `closePrisma()`
  calling `db.close()` for scripts. All database access stays server-side.
- Contract source of truth is **not** `prisma7Schema(...)` alone. The 8.0.1
  spike showed `prisma7Schema("prisma/schema.prisma", …)` emits native enums
  and columns but omits authored CHECK constraints and partial unique indexes
  because those exist only in the nine migrations. The final contract is
  produced by `prisma contract infer --db <disposable schema built from the
nine migrations> --output prisma/contract.prisma` and reviewed manually; the
  spike inferred a 569-line contract preserving all 22 models, 15 native
  enums, 25 hand-written `@@check` constraints and 67 indexes including the
  partial unique indexes (`AssetRepresentation_one_primary_per_revision`,
  `AssetRepresentation_one_vector_master_per_revision`,
  `CampaignMemory_active_content_hash_key`). `@@check`/partial indexes use
  `map:` with the exact live names; emit warnings `PN_EXACT_NAME_BODY_COMPARISON`
  are expected for `map:` bodies and are not defects. Parity is confirmed with
  an empty schema diff before any database adoption.

### 3. Migration history and baseline strategy

Prisma 8 has no importer for Prisma 7 migration directories. The nine
historical SQL migrations under `prisma/migrations/` remain untouched as the
immutable Prisma 7 history record and are not deleted or rewritten.

The Prisma 8 migration graph lives under `migrations/` (`migrations/snapshots/<hex>/`
content-addressed contract snapshots and `migrations/app/<timestamp>_<slug>/`
packages/plan/apply output). Its origin is established deliberately:

1. Build the schema from the nine Prisma 7 migrations on an explicitly
   disposable database only.
2. Infer and review the full-fidelity contract (section 2), emit artifacts,
   and verify an empty schema diff against that database.
3. On each authorized database, adopt the verified schema with `prisma db sign`
   (which records the `prisma.signatures` row and advances the `db` ref to the
   signed snapshot by default). `db sign` is a database write and is never run
   against a shared, deployed or operational database without explicit
   authorization.
4. Future Prisma 8 migrations chain from that signed baseline snapshot. Never
   run a from-empty baseline (`--from @empty` / `from: (baseline)`) over the
   existing migration graph; every `migration plan` must show the intended
   `from:` origin.

No `db init`, `db update`, `db migrate`, `migration plan` application or
signature write is performed against shared/operational databases in this
task.

### 4. Runtime and query surface

All domain services under `lib/campaign/` move to the Prisma 8 ORM/SQL lanes:

- `db.orm.public.<Model>` (PascalCase model names; no `@@map` is used, so
  table names stay model names) for model queries, filters via `where(...)`
  and `optionalFilters(...)`, `first()`/`all()`, `include(...)`,
  `orderBy(...)`, `groupBy`/`aggregate`, and writes (`create`, `createAll`,
  `updateFirst`/`updateAll`/`updateAndCount`, `deleteFirst`/`deleteAll`/`deleteAndCount`,
  `upsert`).
- `db.transaction(async (tx) => ...)` with explicit `isolationLevel`/`timeout`
  where the current code uses `Prisma.TransactionIsolationLevel.RepeatableRead`
  or custom timeouts, and `tx.transaction(...)` for savepoints. Every audit
  write and version-guarded update stays in the same transaction as its
  entity mutation.
- Lifecycle ordering stays explicit: ordinary writers acquire `FOR SHARE` on
  `LifecycleGuard` as their first statement; archive/restore/deletion acquire
  `FOR UPDATE` and re-read protected state. These are expressed with
  `forShare()`/`forUpdate()` on ORM/SQL plans or typed `tx.raw.sql` statements
  as the existing code requires (including `SET LOCAL lock_timeout` /
  `statement_timeout` and `FOR UPDATE` in upload reservation/finalization).
- Optimistic concurrency remains compare-and-set in the transaction;
  `updateAndCount` returns a number instead of `{ count }`.
- Raw SQL statements (`health`, `readiness`, `lifecycle`, `deletion`,
  `upload-cleanup`, `upload-requests`, `memories`, `asset-vector-master`,
  `memory-access`) move to `db.raw.sql` / `tx.raw.sql` with typed
  `.returnsRow(...)`, `.affectedCount()`, or `db.query`/`db.execute` plans.
- Unique-conflict handling (`P2002` on tags/asset representations) is rewritten
  to structured errors (`SqlQueryError` with `sqlState === "23505"` and
  constraint/table metadata, or `isStructuredError` codes). No error matching
  is done by string message.

### 5. Next.js 16 / Turbopack contract emission

Prisma 8.0.1 has no first-party Next.js/Turbopack or Webpack plugin; none is
invented. Build/prebuild runs `prisma contract emit` explicitly before
`next build` (package script chain), and developers re-run the same command
when editing the contract during development. `contract.json` and
`contract.d.ts` are committed so cold builds and clean checkouts work; clean
checkout verification removes the emitted artifacts and confirms `contract emit`
reproduces them deterministically before type-check and build.

### 6. Environment-file precedence and secret handling

One shared policy is implemented in `scripts/lib/env-policy.mjs` and used by
`scripts/lib/environment.mjs`, `prisma7.config.ts` (and the future
`prisma.config.ts`) and standalone scripts (`prisma/seed.ts`,
`scripts/backfill-assets.ts`, `scripts/cleanup-upload-files.ts`, test and
verification scripts):

1. explicit `--env-file <path>` / `--env-file=<path>` (missing file throws);
2. `CAMPAIGNOS_TEST_ENV_FILE` (test runners only);
3. `DOTENV_CONFIG_PATH`;
4. development/test default: `.env.local` then `.env`, each loaded with
   `override: false` so inherited process variables always win and
   `.env.local` beats `.env`;
5. production (`NODE_ENV=production`): no default files are loaded; only
   inherited process environment variables and an explicit file are used.

Next.js-owned `.env.development.local` / `.env.production.local` files are
never read by the CLI or standalone scripts; Next.js development may load its
own files as documented. `.env.local` remains the canonical local source for
CLI and scripts; secrets are not duplicated into `.env` or documentation, are
not committed, and are never printed or hashed into logs. Test variables
(`TEST_MCP_PRISMA_DATABASE_URL`, `CAMPAIGNOS_TEST_*`) stay separate from
operational variables (`MCP_PRISMA_DATABASE_URL`, `CAMPAIGNOS_*`).
`tests/unit/script-environment.test.ts` covers precedence, explicit files,
production isolation and missing-file behavior.

### 7. Operational/test target identity and isolation

URL-shape normalization is retained only as a non-secret shape fingerprint
(for legacy `--confirm-target` and expected-fingerprint checks); it is not
treated as proof of physical target identity. The fail-closed identity guard in
`scripts/lib/test-target.mjs` works as follows:

- `scripts/mark-test-target.mjs --confirm-disposable` (with
  `CAMPAIGNOS_TEST_DISPOSABLE=1` and `TEST_MCP_PRISMA_DATABASE_URL`) creates a
  single-row marker table `campaignos_guard.campaignos_test_target_marker`
  outside the migration schema and inserts a random non-secret 64-hex token.
  Creating the marker is a database write and is only permitted on an
  explicitly authorized disposable target; it is never run against shared or
  operational databases.
- The guard opens read-only connections to both the test and operational URLs,
  reads server-side identity (`current_database()`, configured schema) and the
  marker row (if present) from `campaignos_guard`. Both connections must use `public` as the active application schema. Connection success is
  reported separately from proven identity.
- The test target must expose a valid `disposable` marker; missing, malformed
  or non-disposable markers abort. The operational probe must succeed; failure
  aborts. If both connections read the same marker token, they are the same
  physical target (aliases, pooled/direct endpoints, credential-routed managed
  URLs) and the run aborts. A different token, or an unmarked operational
  schema, proves distinct targets even when database/schema names match.
- `CAMPAIGNOS_TEST_DISPOSABLE=1` remains required for write suites; it is never
  set merely to bypass the guard.
- Errors never include credentials, raw URLs or marker tokens.
- Limitations are documented in the local-development runbook: the mechanism
  proves marker-level identity (database-scoped), requires the marker role to be
  able to read the table on both connections, requires operational
  reachability to prove distinction, and does not itself prove that a database
  has no other shared usage outside CampaignOS.

### 8. Rollback and halt strategy

- The Prisma 7 runtime remains fully working and verified until the complete
  Prisma 8 call-site migration (domain services, Admin/MCP callers, scripts,
  tests, mocks) passes all static and disposable-database gates in one
  reviewed cutover. Partial dual data layers are not committed.
- Any capability regression discovered while translating a call site
  (transaction boundaries, audit atomicity, lifecycle lock ordering, deletion
  proof/rate limiting, upload finalization locking, idempotency) halts the
  cutover, reverts the dependency/config edits, and reports the gap rather
  than approximating it with unsafe raw SQL or weakened tests.
- Database-affecting Prisma 8 commands (`contract infer` against a disposable
  DB, `db sign`, migration application) are limited to explicitly disposable
  targets during implementation; any operational adoption is a separate
  explicitly authorized step.
- The independent environment-loading and target-identity fixes are
  compatible with Prisma 7 and remain valid after the cutover.

## Alternatives Considered

- **Remain on Prisma 7.10.0.** Lower immediate risk, but leaves the repository
  on the previous-generation data layer with no supported migration path
  later; rejected as a long-term decision, while retained as the verified
  working state until the staged cutover completes.
- **Use `prisma7Schema(...)` as the final contract source.** Supported only as
  an adoption bridge and omits hand-authored CHECK constraints and partial
  unique indexes that live in the nine migrations; rejected as final because
  it would silently lose database-enforced invariants.
- **Infer contract and accept it without review.** Rejected; inferred PSL is a
  starting point requiring review and empty-diff verification.
- **Rewrite all raw/limited queries into direct `pg` SQL.** Rejected; loses
  typed query surface and bulk/transaction ergonomics, and is unnecessary
  because Prisma 8 supports the required locking and raw SQL.
- **Build a Prisma 7 compatibility facade over Prisma 8.** Rejected; would
  hide semantic differences and complicate auditability of locking,
  transactions and error mapping.
- **Big-bang dependency swap without staged verification.** Rejected due to
  the ~1,000 Prisma call sites across 28 domain files and 15 integration
  suites; the staged ADR + independent safeguard fixes keeps the tree
  buildable and testable.

## Consequences

- Positive: documented Prisma 8 architecture that preserves all locked,
  transactional, lifecycle, deletion and upload semantics; reproducible
  contract/migration strategy; environment loading and target identity are
  now fail-closed and tested independently.
- Negative / pending: the runtime cutover is a substantial remaining task;
  Prisma 8 is not yet active in the repository. The contract cannot be emitted
  and committed until Prisma 8 packages replace Prisma 7 (the CLI binary name
  conflicts), so dependency installation is the first step of the cutover
  implementation.
- Operational adoption of Prisma 8 migration signatures requires a separate
  authorized database operation per target.

## Implementation References

- Environment policy: `scripts/lib/env-policy.mjs`,
  `scripts/lib/environment.mjs`, `prisma7.config.ts`, `prisma/seed.ts`,
  `scripts/backfill-assets.ts`, `tests/unit/script-environment.test.ts`
- Target identity: `scripts/lib/test-target.mjs`, `scripts/mark-test-target.mjs`,
  `scripts/test-integration.mjs`, `tests/unit/test-target.test.ts`
- Current runtime/schema (Prisma 7 until cutover): `lib/prisma.ts`,
  `prisma/schema.prisma`, `prisma7.config.ts`, `prisma/migrations/`
- Capability evidence (scratch, not committed): Prisma 8.0.1 installed in an
  external temp directory; `prisma7Schema` emit and `contract infer` from a
  disposable loopback PostgreSQL 18 schema built from the nine migrations.
