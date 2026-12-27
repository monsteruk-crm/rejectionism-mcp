# Current status

Updated: 2026-12-27.

## Capability

- **Rejectionism CampaignOS**: Full shared domain service layer (`lib/campaign/`) backing both the `/admin` web interface and the remote MCP server.
- **MCP Server Endpoints**:
  - `/api/mcp` (canonical): Serves 56 tools, including 8 persistent-memory tools and the optional vector-master mutation, over Streamable HTTP with canonical instructions.
  - `/mcp` (legacy compatibility): Serves the exact same authenticated 56 tools via the shared handler factory (`lib/mcp/handler.ts`).
  - Extended tool inputs: `campaign_activity_feed` supports `entityId` filtering, pagination `offset`, and strict `createdAt desc, id desc` ordering; `campaign_list_upload_links` supports effective `EXPIRED` status and `targetAssetId` filtering; `campaign_revoke_upload_link` correctly reports `changed: false` on idempotent repeats.
- **Admin Interface (`/admin`)**:
  - Command Dashboard with status counters, Now, Next, Blocked, Missing assets, Website statuses, Recent decisions, Activity feed, and search.
  - Full management screens for Work Items, Canon, Decisions, Assets, Contributor Links, Websites, Content, and Contacts.
  - Form reliability: Controlled draft state with `useActionState`, typed `ActionResult` return values (`lib/admin/action-result.ts`), field error mapping (`FieldError`), and explicit conflict review (`ConflictReview`) on optimistic concurrency collisions without destroying user input.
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
  - Additive `AssetRepresentation.isVectorMaster` flag with partial unique index `AssetRepresentation_one_vector_master_per_revision` (migration `20261227090000_asset_representation_vector_master`, pending application). The designation is independent of `isPrimary`; exactly one container can carry both roles.
  - `lib/campaign/asset-vector-master.ts` is the single set/replace/clear service for Admin and MCP: verified uploaded SVG only, ownership and `SUPERSEDED` checks, parent `Asset.version` CAS, one version bump per real change, and an `ASSET_VECTOR_MASTER_CHANGED` Activity row in the same transaction. A matching request is a no-op with no version bump and no audit.
  - `campaign_list_assets` accepts `missingVectorMaster: true`, resolved against the **latest** revision before pagination so totals stay exact; masters on older artwork never satisfy the filter.
  - `campaign_get_asset` accepts an optional `selection` (strict format, exact purpose, then exact/smallest-adequate/largest-undersized/unknown dimensions, primary and stable-ID tie-breaks) and an optional `derivative` plan; omitting both preserves the previous response exactly.
  - `GET /api/assets/representations/[id]/derivative` renders deterministic PNG/WebP copies on demand through `lib/campaign/image-derivatives.ts` (sharp): fitted inside the requested box, never enlarged or cropped, alpha preserved, metadata stripped, 4096 px per axis, 32 MiB input, 8 MiB output. Nothing is stored and no revision or Activity row is written.
  - Admin asset detail offers **Add format or size** on every revision (including empty ones), which opens the internal upload flow with the parent asset and exact revision preselected and shown before confirmation; set/replace/clear vector controls sit on each eligible SVG row and never demand a master.
  - **Migration prerequisite:** the column must be applied (`pnpm db:deploy`) before serving a build that contains the matching Prisma client, because asset reads select `isVectorMaster`.
- **Persistent Memory (ADR 0007)**:
  - Durable, provenance-bearing CampaignMemory records are shared by Admin and eight MCP tools; stable keys transfer atomically to successors and context packs return persisted category, confidence, source, URL, and version metadata.
- **Database Architecture**:
  - Prisma 7 schema with 16 campaign domain models plus the bootstrap User model and 8 authored migrations.
  - Integer-based optimistic concurrency (`version`) and transactional audit logging on all mutations.

## Verification Evidence

- **Unit Test Suite (`tests/unit/`)**: 37 test files, 357 tests, all passing locally on 2026-12-27 (`pnpm exec vitest run tests/unit`), with `pnpm type-check` clean. Covers memory schemas, hashing and relevance, auth boundaries, storage routes, upload finalization, MCP adapter parity and contracts, asset DTO mapping, format selection, vector-master schema rules, and derivative rendering against real sharp.
- **Integration Test Harness (`tests/integration/`)**: Covers asset migration, visual asset workflow, campaign services, entity connections, global substring search, upload request lifecycle, internal upload sessions, finalize races and rollback, asset concurrency, and asset formats/vector masters. The asset-format, concurrency, and finalize suites were authored during the second pass and have **not** been executed (they require the disposable database harness).
- **Tooling & Build**: TypeScript strict compilation (`pnpm type-check`) passing with 0 errors on 2026-12-27. The last recorded production build (`pnpm build`) success is from 2026-09-10; it was **not** re-run in the 2026-12-27 pass because a dev server owns `.next`.
- **Pending rollout**: apply `20261227090000_asset_representation_vector_master` with `pnpm db:deploy` (schema before code), then seed and restart the dev/production server. Browser A1–A6 and the integration harness are still outstanding; see [manual acceptance](runbooks/manual-acceptance.md).

## Deferred work

- [ ] **Publish selected assets on public websites.** Keep the Blob store private. Let an administrator explicitly publish an approved PNG or WebP representation at a stable website URL. Limit anonymous reads to the published file. Keep masters, other sizes and future revisions private by default. Define how approval changes, replacement, unpublishing and cache invalidation work. Verify anonymous access before publication, while published and after withdrawal. Record the public access decision in an ADR before implementation.
