# Current status

Updated: 2026-12-28.

## Capability

- **Rejectionism CampaignOS**: Full shared domain service layer (`lib/campaign/`) backing both the `/admin` web interface and the remote MCP server.
- **MCP Server Endpoints**:
  - `/api/mcp` (canonical): Serves 59 tools (57 campaign + 2 diagnostics), including 8 persistent-memory tools, 3 lifecycle tools and the optional vector-master mutation, over Streamable HTTP with canonical instructions.
  - `/mcp` (legacy compatibility): Serves the exact same authenticated 59 tools via the shared handler factory (`lib/mcp/handler.ts`).
  - Extended tool inputs: `campaign_activity_feed` supports `entityId` filtering, pagination `offset`, and strict `createdAt desc, id desc` ordering; `campaign_list_upload_links` supports effective `EXPIRED` status and `targetAssetId` filtering; `campaign_revoke_upload_link` correctly reports `changed: false` on idempotent repeats.
- **Admin Interface (`/admin`)**:
  - Command Dashboard with status counters, Now, Next, Blocked, Missing assets, Website statuses, Recent decisions, Activity feed, and search.
  - Full management screens for Work Items, Canon, Decisions, Assets, Contributor Links, Websites, Content, and Contacts.
  - Form reliability: Draft preservation with `useActionState`, typed `ActionResult` return values (`lib/admin/action-result.ts`), field error mapping (`FieldError`), and explicit conflict review (`ConflictReview`) on optimistic concurrency collisions without destroying user input.
  - Navigation & Pagination: Responsive navigation with mobile menu disclosure, 25-row limit/offset pagination (`Pagination`) across all registers and global search, and accessible record selector (`EntityPicker`) eliminating raw ID copying and 100-asset truncation.
- **Upload Services & Purpose Separation (ADR 0004 & ADR 0006)**:
  - Additive `UploadRequestPurpose` enum (`CONTRIBUTOR`, `ADMIN_INTERNAL`) and `UploadRequest.purpose` column with migration `20260907130000_upload_request_purpose`.
  - Contributor links remain capability-authorized via `Authorization: Upload <token>`; internal administrative uploads use active admin session cookies and `X-CampaignOS-Upload-Request-Id`.
  - Unified byte-inspection core (`inspectAndVerifyUploadFile`) invoked by browser verification, signed SDK completion callbacks, and admin retry actions.
  - Finalization serializes competing submissions by locking the request row (token hash for contributor capabilities, primary key for internal sessions) inside `lib/campaign/upload-finalization.ts`; the contract clock is read after the lock, so an identical replay returns the stored receipt and a different key/payload returns `UPLOAD_ALREADY_SUBMITTED`.
  - Contributor upload UI renews the frozen `submissionKey` whenever the finalize payload is edited (name, kind, notes, label, variant, format, URL, membership) while keeping it across transport-state changes, so uncertain-response retries stay identical.
  - Read-only status endpoint (`GET /api/uploads/status`) for session recovery and reservation rehydration.
  - Contributor list/get/revoke/regenerate and token services are purpose-scoped; reservation budgets are serialized by locking the request row before counting lifetime slots and bytes.
  - Status recovery accepts an absent browser `Origin` on GET while rejecting a supplied cross-origin value, then merges persisted reservation IDs and states into contributor and admin drafts.
  - Strict cleanup CLI (`scripts/cleanup-upload-files.ts`) requiring target fingerprint confirmation (`--confirm-target`).
- **Asset Formats, Vector Masters and Resized Copies**:
  - One revision may hold any number of optionally labelled formats and sizes. No format, dimension, variant, label or vector master is mandatory, and a single PNG remains a complete, approvable asset.
  - Additive `AssetRepresentation.isVectorMaster` flag with partial unique index `AssetRepresentation_one_vector_master_per_revision` (migration `20261227090000_asset_representation_vector_master`). The designation is independent of `isPrimary`; one representation may carry both roles.
  - `lib/campaign/asset-vector-master.ts` is the single set/replace/clear service for Admin and MCP: verified uploaded SVG only, ownership and `SUPERSEDED` checks, parent `Asset.version` CAS, one version bump per real change, and an `ASSET_VECTOR_MASTER_CHANGED` Activity row in the same transaction. A matching request is a no-op with no version bump and no audit.
  - `campaign_list_assets` accepts `missingVectorMaster: true`, resolved against the **latest** revision before pagination so totals stay exact; masters on older artwork never satisfy the filter.
  - `campaign_get_asset` accepts an optional `selection` (strict format, exact purpose, then exact/smallest-adequate/largest-undersized/unknown dimensions, primary and stable-ID tie-breaks) and an optional `derivative` plan; omitting both preserves the previous response exactly.
  - `GET /api/assets/representations/[id]/derivative` renders deterministic PNG/WebP copies on demand through `lib/campaign/image-derivatives.ts` (sharp): fitted inside the requested box, never enlarged or cropped, alpha preserved, metadata stripped, 4096 px per axis, 32 MiB input, 8 MiB output. Nothing is stored and no revision or Activity row is written.
  - Admin asset detail offers **Add format or size** on every revision (including empty ones), which opens the internal upload flow with the parent asset and exact revision preselected and shown before confirmation; set/replace/clear vector controls sit on each eligible SVG row and never demand a master.
  - **Migration prerequisite:** the column must be applied (`pnpm db:deploy`) before serving a build that contains the matching Prisma client, because asset reads select `isVectorMaster`.
- **Archive, Restore and Permanent Deletion (ADR 0008, authored 2026-12-27)**:
  - Nullable `archivedAt` on the six ordinary registers in migration `20261227130000_lifecycle_archive_and_deletion`; Memory keeps its own status model, Decisions stay immutable, and revisions/representations/Activity/Tags/relations get no standalone lifecycle.
  - One shared lifecycle service (`lib/campaign/lifecycle.ts`) behind Admin Server Actions and MCP `campaign_archive_entity` / `campaign_restore_entity` / `campaign_restore_memory`; single and bulk requests are atomic, version-guarded, audited once per real transition, and no-op repeats write nothing.
  - `LifecycleGuard` singleton orders writers: ordinary writes take `FOR SHARE`, archive/restore/deletion take `FOR UPDATE` and re-read protected state afterwards. Archived rows reject edits, new links, tags, revisions, representation changes and decision-driven Canon updates with `LIFECYCLE_BLOCKED`.
  - One `scope: current | archived | all` contract (default current) for the six lists, Canon key lookups and global search, applied before counts, ordering and pagination; dashboard, pickers, context packs and search exclude archived rows in current scope. Archived Canon is non-authoritative and cannot influence agent context.
  - Reserved Canon keys and Website domains stay reserved while archived (`ALREADY_EXISTS` with the archived ID and a Restore link). Seed and legacy backfill skip archived and marker-suppressed identities.
  - Admin deletion uses a session-bound review, exact phrase, fresh password and a transaction followed by a session-scoped result page. Private files block deletion. Pending object retries refuse provider access. MCP exposes no deletion tool.
  - Local review checks on 2026-12-28 passed against disposable PostgreSQL 18 (112 integration tests). Chrome on the local development server verified scoped filters and dismissal of a blocked review. External-only deletion removes representation rows without provider calls. Stale confirmations persist invalidation. No deployed verification is implied.
  - Whole-record deletion covers the six registers and eligible standalone archived Memory. **Selective representation removal inside a retained asset is not implemented** and returns an explicit blocker.
  - **Migration prerequisite:** apply `20261227130000_lifecycle_archive_and_deletion` before serving a build that selects `archivedAt` or the deletion tables.

- **Persistent Memory (ADR 0007)**:
  - The Admin Memory list displays matching records and preserves filters through pagination. Memory expiry and search filters apply before sorting. Context packs report omissions from memory and authority warnings independently.
  - Durable, provenance-bearing CampaignMemory records are shared by Admin and eight MCP tools; stable keys transfer atomically to successors and context packs return persisted category, confidence, source, URL, and version metadata.
- **Server error logging**: Next.js request errors, unexpected service failures, and caught database probe errors emit structured error-level events with selected metadata. See the [Vercel runbook](runbooks/vercel-deployment.md#runtime-error-logs).
- **Database Architecture**:
  - Prisma reads `MCP_PRISMA_DATABASE_URL` in each environment. Integration runs require a valid disposable marker on the selected database and the operator acknowledgement. Marker setup only initializes fresh databases.
  - Prisma 7.10.0 schema with 16 campaign domain models plus the bootstrap User model and 9 authored migrations (current runtime: `prisma/schema.prisma`, `prisma7.config.ts`, `@prisma/client`, `@prisma/adapter-pg`, `app/generated/prisma/`).
  - Integer-based optimistic concurrency (`version`) and transactional audit logging on all mutations.
  - ADR 0009 records the accepted Prisma 8.0.1 contract-first adoption architecture, contract/migration-baseline and Next.js emission strategy, shared environment-loading policy and fail-closed marker-based test-target identity. The Prisma 8 runtime cutover is **not yet applied**; no Prisma 8 packages, contract artifacts or migration graph are committed.

## Verification evidence

On 2026-12-27 the local server at `http://localhost:3000` used the existing CampaignOS PostgreSQL database and a private Vercel Blob store. All eight migrations were current. The vector flag default and unique partial index were checked directly.

- Prisma validation and generation, TypeScript, lint, 358 unit tests in 37 files and an isolated production build passed. The repository formatting check reported 122 files at that time. The TypeScript files edited in the review passed Prettier.
- Both MCP routes exposed 56 tools and passed 22 smoke checks each without skips. Anonymous GET, POST and DELETE returned 401 on both.
- Chrome and MCP verified PNG-only approval, five representations on one revision, independent primary and vector roles, resizing, retrieval and privacy. The original PNG download remained byte-identical. Real private Blob transfers and server inspection passed. An anonymous storage read returned 403.
- The restart used one database. The disposable integration suite, deployment, a real provider callback to a hosted URL and live expiry were not run. The local server rejected an invalid callback signature. See [manual acceptance](runbooks/manual-acceptance.md) for the repeatable steps.

The follow-up review passed TypeScript, lint, 367 unit tests, an isolated production build and 87 integration tests on a disposable PostgreSQL 18 database. The integration suite includes the internal upload cancellation and finalization race. Chrome on `http://localhost:3118` verified Memory browsing, activity timestamps, creation reset, consecutive saves and draft recovery after a conflict. Both MCP paths passed 18 smoke checks each. Four detail checks per path were skipped because their fixtures were absent. Repository-wide formatting still flagged 105 files at that point. No deployed verification was performed for this follow-up.

The formatting cleanup pass on 2026-12-27 at `96f4ab5` reformatted the 105 flagged files (Prettier 3.9.6, `.prettierrc` and `.prettierignore` unchanged) and `pnpm format:check` now exits zero with no remaining flagged files. Formatting was the only change: whitespace, line wrapping, redundant type-union and cast parentheses, JSX text expression spacing, Markdown table delimiter widths, list-marker normalization, and `----` to `---` rules. No runtime behaviour, schema, generated Prisma client, or lockfile content changed.

That pass re-ran the CI-ordered checks on this checkout: `db:validate`, `db:generate`, `type-check`, `lint`, `format:check`, 367 unit tests in 38 files, the production build with the workflow's dummy build environment, and `git diff --check`, all passing. The integration harness ran separately against a temporary loopback PostgreSQL 18.7 cluster (`127.0.0.1:55432`, database `campaignos_it`, guard `CAMPAIGNOS_TEST_DISPOSABLE=1`), not against the operational database: migrations, backfill and seed plus 87 tests in 13 files passed. MCP smoke checks, browser acceptance, attachment and upload transport, provider callbacks, deployment and the Blob store were not exercised in this pass, and no ADR applies to routine formatting cleanup.

### Lifecycle and deletion pass (2026-12-27, implementation only)

The lifecycle, scope, bulk-selection and permanent-deletion work was implemented on this checkout without any database write. `pnpm db:validate`, `pnpm db:generate`, `pnpm type-check`, `pnpm lint`, `pnpm format:check`, `pnpm test` (417 unit tests in 42 files), `pnpm build` with the workflow dummy build environment, and `pnpm exec tsc --noEmit` all exited zero. `git diff --check` was clean.

Independent verification on 2026-12-27 applied five pending migrations to test and one to production. Both reached 9/9 with matching checksums, Prisma status and application readiness via direct Postgres connection overrides. Both default local MCP database credentials failed authentication. No stored configuration or deployment changed. Both local MCP routes against test exposed 59 tools and passed 19 read checks each with three empty-list skips.

### Local verification (2026-12-28)

Rotated direct and pooled connections in `.env.local` passed table read probes. Default Prisma status found nine current migrations. The managed URLs still collide under the integration guard. All write checks used a new loopback PostgreSQL 18 cluster with synthetic credentials and Blob disabled. All 417 unit and 110 integration tests passed, including repeated integration runs on the same database.

Chrome at `http://localhost:3159` exercised all six registers and Memory through archive/restore, a stale Contact conflict, cross-page asset selection, mixed search selection, cancellation, invalid confirmation and file-free Work Item deletion. MCP verified retained Activity. Both local routes advertised 59 tools and rejected anonymous GET. Each read smoke run passed 18 checks with four empty-list skips.

**Acceptance remains partial.** Private-file deletion, provider recovery and selective representation removal remain blocked. The full manual runbook, concurrent upload/archive interleavings and deployed behavior are unverified.

### Prisma 8 adoption groundwork and safety fixes (2026-12-28)

Phase 1 feasibility audit completed against the installed `@prisma/orm-postgres` 8.0.1 skill and an external scratch install of Prisma 8.0.1 (CLI, database package, platform peer packages and `pg`). Capabilities required by this repository — interactive transactions with isolation/timeouts and savepoints, raw SQL, `FOR SHARE`/`FOR UPDATE` locking, bulk writes/upserts/aggregates/relations, optimistic concurrency, partial unique indexes, authored CHECK constraints, native enums, JSON/BigInt/DateTime/nullable fields, generated types, Next.js connection reuse and script teardown — are supported. In the scratch environment, `prisma7Schema` emission omitted authored CHECK constraints and partial indexes that live only in migrations, while `contract infer` from a disposable loopback PostgreSQL 18 schema built from the nine migrations preserved all 22 models, 15 native enums, 25 `@@check` constraints and 67 indexes (including the three partial unique indexes). No Prisma 8 dependency, config, contract or migration was added to this repository; runtime remains Prisma 7.10.0.

Historical groundwork and verification before the single-variable change:

- Shared environment-loading policy (`scripts/lib/env-policy.mjs`, used by `scripts/lib/environment.mjs`, `prisma7.config.ts`, `prisma/seed.ts`, `scripts/backfill-assets.ts` and scripts): explicit `--env-file` / `CAMPAIGNOS_TEST_ENV_FILE` / `DOTENV_CONFIG_PATH`, then `.env.local` then `.env` outside production; production loads no default files; inherited variables win; `.env.development.local` (0 bytes in this checkout) is never read by CLI/scripts. Shell has no database/Prisma/CampaignOS override variables (key names checked without values).
- Fail-closed marker-based test-target identity (`scripts/lib/test-target.mjs`, `scripts/mark-test-target.mjs`, updated `scripts/test-integration.mjs`): server-side read-only identity probe of test and operational targets, `campaignos_guard.campaignos_test_target_marker` outside the required `public` application schema, disposable acknowledgement required, same marker abort, missing/malformed/unreachable operational probe abort, no URLs/credentials/tokens in errors. Covered by new unit tests (same target, distinct target, missing marker, malformed URL, credential-routed, pooled/direct, schema selection, operational probe failure, secret non-disclosure).

Checks run on 2026-12-28 (repository checkout at `723e062` plus uncommitted task changes):

- `pnpm type-check`, `pnpm lint`, `pnpm format:check`, `git diff --check`: passed.
- `pnpm test`: 447 unit tests in 43 files passed (includes 40 env/target tests; previously 417).
- `pnpm build` (Prisma 7 generate + Next.js production build): passed.
- `pnpm db:validate`: schema valid. `pnpm exec prisma migrate status --config prisma7.config.ts` using `.env.local` under the shared policy without manual credential injection: 9 migrations found, database schema up to date (read-only status; no writes).
- Independent recheck (2026-12-28) on loopback PostgreSQL 18, port 55449, separate `cleanqa` and `postgres` databases. Moving the marker outside `public` fixed P3005 on an empty target. All nine migrations, backfill, seed, 110 integration and 450 unit tests passed. Run the build separately because it regenerates the Prisma client.
- Disposable integration target: local loopback PostgreSQL 18 cluster (`127.0.0.1:55433`, database `campaignos_it`, created for this task; marker table written there only with `--confirm-disposable`). Target guard passed after read-only identity probe of the operational URL (no marker there), and `pnpm test:integration` applied/checked migrations, backfill and seed then passed 110 integration tests in 15 files. No writes were performed against shared, deployed or operational databases.
- Not run in this pass: Prisma 8 contract emission/validation in-repo (no Prisma 8 project yet), application server gates (`/api/health`, `/api/readiness`, MCP smoke, Admin reads), and Prisma 8 runtime/migration adoption.

### Remaining Prisma 8 cutover work (ADR 0009)

The runtime migration is not started: ~1,000 Prisma call sites across 28 `lib/campaign` files, Admin/MCP callers, scripts, 15 integration suites and unit-test mocks still use the Prisma 7 generated client and `$queryRaw`/`P2002` APIs. The next decision is authorization to begin the staged cutover: install Prisma 8.0.1 packages (removing Prisma 7 CLI/client in the same step), commit the reviewed inferred contract and emitted artifacts, re-emit in build/prebuild, then migrate domain services and tests preserving transaction/locking/audit semantics, verified on a disposable database before any authorized operational `db sign`.

## Deferred work

- [ ] **Complete Prisma 8 runtime cutover (ADR 0009).** Install Prisma 8.0.1 packages, commit contract + emitted artifacts, migrate all query call sites and tests with parity verification on a disposable database, and perform separately authorized operational `db sign`/adoption. Contract emission/validation and runtime migration have not been executed in this checkout yet.
- [ ] **Publish selected assets on public websites.** Keep the Blob store private. Let an administrator explicitly publish an approved PNG or WebP representation at a stable website URL. Limit anonymous reads to the published file. Keep masters, other sizes and future revisions private by default. Define how approval changes, replacement, unpublishing and cache invalidation work. Verify anonymous access before publication, while published and after withdrawal. Record the public access decision in an ADR before implementation.
