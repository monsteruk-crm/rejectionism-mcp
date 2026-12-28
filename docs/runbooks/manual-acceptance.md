# Manual Acceptance and Verification Runbook

This runbook specifies the manual verification procedure for **Rejectionism CampaignOS**, covering authentication boundaries, all seven Admin registers, the asset library with revisions and representations, upload-link capability lifecycles, public contributor submissions, generic tags, directed relationships, global search, MCP client interactions, and abandoned-file cleanup.

Follow these procedures after automated test suites (`pnpm test` and `pnpm test:integration`) pass.

---

## 1. Prerequisites and Local Environment

1. **Environment Configuration (`.env.local`)**:

   ```bash
   # Operational PostgreSQL database
   MCP_PRISMA_DATABASE_URL="postgresql://user:pass@host:5432/dbname"

   # Disposable test PostgreSQL database (must differ from operational)
   TEST_MCP_PRISMA_DATABASE_URL="postgresql://user:pass@host:5432/test_dbname"

   # High-entropy credential (32–256 chars, [A-Za-z0-9_-])
   CAMPAIGNOS_PASSWORD="example-shared-secret-must-be-32-chars-long-minimum"

   # Base URL origin (development default)
   CAMPAIGNOS_BASE_URL="http://localhost:3000"

   # Vercel Blob read-write token (optional for local mock tests; required for live blob acceptance)
   REJECTIONISM_BLOB_READ_WRITE_TOKEN="vercel_blob_rw_..."
   ```

2. **Initialize Database and Start Dev Server**:
   ```bash
   pnpm db:deploy
   pnpm db:backfill-assets
   pnpm db:seed
   pnpm dev
   ```
   Open `http://localhost:3000` in your browser.

---

## 2. Admin UI Acceptance Scenarios

### Scenario 1: Authentication Boundaries & Session Management

1. **Public Landing (`GET /`)**:
   - Navigate to `http://localhost:3000/`.
   - Verify: Static introduction renders with "Enter HQ" button. No campaign data, counters, or test-mode banners are visible.
2. **Unauthenticated Admin Redirect**:
   - Navigate to `http://localhost:3000/admin`.
   - Verify: Browser redirects immediately to `/login`.
3. **Login Form Validation**:
   - Enter an incorrect password (e.g. `wrong-password`). Submit.
   - Verify: Generic error message displayed ("Invalid credentials"). Password field is cleared and not echoed in URL or DOM.
   - Submit the valid configured `CAMPAIGNOS_PASSWORD`.
   - Verify: Redirects to `/admin` dashboard; `campaignos_session` HttpOnly cookie is set with 7-day expiry.
4. **Logout Flow**:
   - Click "Logout" in the Admin navigation.
   - Verify: Session cookie is expired and browser redirects to `/login`. Navigating back to `/admin` redirects to `/login`.

---

### Scenario 2: Dashboard & Register Navigation

1. Log in to `/admin`.
2. **Dashboard Metrics**:
   - Verify status summary cards render with real counts: Work Items by status, Assets (including Missing/Draft/Approved counters), Websites, Content Items, Contacts, and Recent Decisions.
   - Verify Activity Feed displays recent audit events with timestamps, entity types, and action summaries.
3. **Register Navigation**:
   - Click each navigation link: **Work Items**, **Canon**, **Decisions**, **Assets**, **Websites**, **Content**, **Contacts**, **Upload Links**.
   - Verify each register renders a table/list view with working filter controls, correct pagination, and links to detail pages.

---

### Scenario 3: Human Asset Creation, Revisions, and Representations

1. **Create Metadata-Only Asset**:
   - Navigate to `/admin/assets` and click **New Asset**.
   - Enter Name: `Primary Rejectionism Seal`, Kind: `seal`, Status: `DRAFT`, Notes: `Official seal master`. Leave URL empty.
   - Submit form.
   - Verify: Asset is created with `version: 1`, `revision: 1`, and zero representations. Status badge is `DRAFT`.
2. **Add External URL Representation**:
   - On the Asset detail page, navigate to **Add Representation**.
   - Select **External URL**. Enter URL: `https://drive.google.com/file/d/example/view`, Label: `Google Drive Archive`, Variant: `Archive`.
   - Submit form.
   - Verify: Representation is added to Revision 1. Because Revision 1 was empty, this first representation automatically becomes **Primary** (`isPrimary: true`). Asset version increments to 2.
3. **Create New Revision**:
   - Click **New Revision**. Label: `2026 Polish`, Notes: `Refined vector paths`.
   - Submit form.
   - Verify: Revision 2 is created. Because Revision 2 is empty, it has no primary representation yet. Asset version increments to 3.
4. **Switch Primary Representation**:
   - Add two representations to Revision 2 (e.g., two external URLs).
   - The first becomes primary. Click **Make Primary** on the second representation.
   - Verify: Second representation becomes primary; first loses primary status; parent Asset version increments by 1. Clicking Make Primary on the already-primary representation is a no-op (version unchanged).
5. **Approved Status Enforcement**:
   - Change Asset status to `APPROVED`.
   - Verify: Allowed only because Revision 2 has at least one representation.
   - Create a new Revision 3 (empty).
   - Verify: Asset status automatically reverts to `DRAFT` (or `NEEDS_WORK`) per section 7 rules.

---

### Scenario 4: Generic Tags and Directed Relationships

1. **Tagging Entities**:
   - Open any Work Item, Canon Entry, Asset, Website, Content Item, or Contact.
   - In the **Tags** section, enter `Campaign 2026` and click **Add Tag**.
   - Verify: Tag is attached as normalized slug `campaign-2026`.
   - Attach another tag `Visual Identity` -> slug `visual-identity`.
   - Detach `campaign-2026`.
   - Verify: Tag membership is removed; tag definition remains in system. Parent entity version is NOT incremented (set operation concurrency).
2. **Filtering by Tags**:
   - Navigate to `/admin/assets`. Filter by tag `visual-identity`.
   - Verify: Only assets carrying all specified tags are listed.
3. **Directed Relationships**:
   - Open a Content Item (e.g. `Coronation Speech`).
   - In the **Relationships** section, click **Link Entity**.
   - Select Direction: `Outgoing`, Target Type: `ASSET`, Target: `Primary Rejectionism Seal`, Relation Type: `USES_ASSET`, Notes: `Hero artwork in header`.
   - Submit.
   - Verify: Relation is created. Open the `Primary Rejectionism Seal` Asset page -> verify incoming relation from `Coronation Speech` is visible with correct type and notes.
   - Remove relation -> verify edge is removed from both endpoints without deleting the entities.

---

### Scenario 5: Upload Links & Contributor Submission Flow

1. **Create Upload Link**:
   - Navigate to `/admin/upload-links` -> **Create Upload Link**.
   - Title: `Kommissar Banner Submissions`, Max Items: `5`, Expiry: `7 days`, Target: `Primary Rejectionism Seal` (Revision 2).
   - Submit.
   - Verify: A raw capability URL `http://localhost:3000/upload/<43-char-token>` is displayed with a **Copy** button.
   - Refresh the page: Verify the raw token is **never shown again** (stored only as SHA-256 hash).
2. **Public Contributor Submission (`/upload/[token]`)**:
   - Open a **private/incognito window** (no admin session).
   - Navigate to the copied upload URL `http://localhost:3000/upload/<token>`.
   - Verify: Public submission form renders title and instructions. No admin navigation, database IDs, or internal asset metadata are exposed.
   - Add an External URL item: `https://example.com/banner-render.png`, Name: `Banner Render`, Kind: `banner`.
   - Click **Submit Artwork**.
   - Verify: Submission completes, displaying a confirmation with `submissionKey` and item count.
3. **Replay & Consumed Link Safety**:
   - Refresh the public upload page or click Back.
   - Verify: The page displays "Already Submitted" with the receipt. Re-submitting the same payload returns the existing receipt without creating new entities.
4. **Admin Verification of Submission**:
   - In your authenticated Admin window, open `Primary Rejectionism Seal`.
   - Verify: Revision 2 now includes the submitted representation (`Banner Render`), and Activity logs `UPLOAD_SUBMITTED`.

---

### Scenario 6: Admin Bulk Upload with Direct Blob Storage

1. Log in to `/admin`.
2. Navigate to `/admin/assets/upload` (or click **Bulk Upload** on `/admin/assets`).
3. Select grouping mode:
   - **Separate New Assets**: each uploaded file becomes a distinct asset.
   - **New Revision of One Asset**: combines all uploaded files into a newly created revision of an existing asset.
   - **Representations of One Revision**: appends files as representations to an existing revision.
4. Click **Start Upload Session**.
5. Drag and drop test files (or add external URLs).
6. Verify:
   - Progress bar tracks client-to-storage transfer via `@vercel/blob/client`.
   - Server-side inspection validates MIME types, byte sizes, and dimensions in real time.
   - Finalization atomically registers the assets and presents links to the created records.

---

### Scenario 7: Global Search

1. In the Admin header, locate the global search bar.
2. Enter search query `Rejectionism`.
3. Verify: Results return matching items across all registers (Work Items, Canon, Decisions, Assets, Websites, Content, Contacts) with direct navigation links and highlighted snippets.
4. Filter search by entity type (e.g., only `DECISION`) and by tag.
5. Verify: Contacts in global search results **never** disclose private email addresses or notes.

---

## 3. MCP Server Acceptance Scenarios

Two different checks are involved and must be reported separately:

- **Discovery** — `tools/list` returns the complete inventory. The contract inventory is **59 tools** (2 diagnostics + 57 `campaign_*`, including the 8 memory tools, the 3 lifecycle tools and `campaign_set_asset_vector_master`). Each entry needs an input schema, an output schema, and boolean annotations.
- **Invocations** — the smoke client executes a selected set of read families plus detail reads for any list that returned an ID. It never invokes all 59 tools.

### Option A: Testing with `scripts/test-client.mjs`

```bash
# 1. Unauthenticated rejection (must return HTTP 401 on each path)
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/mcp
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/mcp
# Expected: 401 for each

# 2. Read-only smoke against canonical /api/mcp (explicit path)
CAMPAIGNOS_PASSWORD="<your-configured-password>" pnpm test:client -- http://localhost:3000 --path=/api/mcp

# 3. Read-only smoke against legacy /mcp (explicit path)
CAMPAIGNOS_PASSWORD="<your-configured-password>" pnpm test:client -- http://localhost:3000 --path=/mcp

# 4. Opt-in write test against a disposable database-backed server only
CAMPAIGNOS_PASSWORD="<your-configured-password>" pnpm test:client -- http://localhost:3000 --path=/api/mcp --test-writes --disposable-database
```

The client prints only tool names, the normalized endpoint path, outcome, and fixed failure categories; it never prints payloads, tokens, or raw transport errors. Detail reads that cannot run because a list is empty are reported as `outcome=skipped` — a skip is not a pass.

Discovery is not invocation. `campaign_set_asset_vector_master` is a mutation and is **not** exercised by the default read-only smoke run; verify it through A3/A6 below or with `--test-writes` on a disposable database.

---

### Option B: Interactive Testing with MCP Inspector

1. **Launch Inspector**:
   ```bash
   npx @modelcontextprotocol/inspector http://localhost:3000/api/mcp
   ```
2. **Provide Authorization**:
   - In the MCP Inspector UI, add header: `Authorization: Bearer <CAMPAIGNOS_PASSWORD>`.
3. **Verify Tool Inventory**:
   - Click **List Tools**.
   - Verify discovery returns all 59 tools matching [the MCP tools contract](../contracts/mcp-tools.md). Discovery is not an invocation: only the tools whose arguments you actually supply are executed.
4. **Execute Sample Tool Calls**:
   - `campaign_list_work_items` with `{}` -> returns structured list of items and total count.
   - `campaign_search` with `{"query": "Rejectionism"}` -> returns structured search results.
   - `campaign_get_asset` with `{"id": "<asset-id>"}` -> returns asset detail with revisions and representations.
   - `campaign_tag_entity` with `{"entityType": "ASSET", "entityId": "<asset-id>", "tag": "mcp-verified"}` -> returns attached tag.
   - `campaign_list_tags` with `{"search": "mcp"}` -> returns `mcp-verified`.

---

## 4. Asset Format Acceptance Script (A1–A6)

See [current verification](../STATUS.md) for dated results. Run these checks on the authorized operational database and approved private Blob store, using only uniquely prefixed synthetic records (for example `af-<yyyymmdd>-a1-logo`).

Prerequisites:

- Migration `20261227090000_asset_representation_vector_master` applied (`pnpm db:deploy`). A build containing the new Prisma client selects `isVectorMaster`, so it must not be served against an unmigrated database.
- `pnpm dev` running at `http://localhost:3000`, `CAMPAIGNOS_PASSWORD` and `REJECTIONISM_BLOB_READ_WRITE_TOKEN` configured.
- Fixtures ready: transparent 2048×2048 PNG, 512×512 PNG, 256×256 WebP, a real `image/svg+xml` document, optional small PDF, plus a PNG renamed to `.svg` for the rejection check.
- Record every ID, version and SHA-256 digest you observe. Never print capability tokens or passwords.

MCP arguments below are pasted into MCP Inspector (**List Tools** → select tool → JSON arguments) or issued by an equivalent authenticated Streamable HTTP client against `/api/mcp`. Every call carries `Authorization: Bearer $CAMPAIGNOS_PASSWORD`.

### A1 — PNG-only asset is creatable and approvable

1. `/admin/assets/upload` → **Separate New Assets** → start the session, upload the 2048×2048 PNG (label `Master`, purpose `Web`) and finalize.
2. Open the created asset at `/admin/assets/<assetId>`.
   - Expected: revision 1, one `BLOB` `png` representation, `2048 × 2048`, human-readable size, **Primary**, no vector badge, no approval warning.
3. Record the asset ID, revision ID, representation ID, `version`, and the digest from the authenticated download (`/api/assets/representations/<representationId>/file?download=1`).
4. `campaign_update_asset`:
   ```json
   { "id": "<assetId>", "expectedVersion": 1, "changes": { "status": "APPROVED" } }
   ```
   Expected: succeeds. A single PNG is sufficient; nothing requires a vector master, variant, or second format.
5. `campaign_get_asset`:
   ```json
   { "id": "<assetId>" }
   ```
   Expected: `vectorMasterRepresentationId: null`, one revision, one representation, `selection`/`derivative` absent.
6. `campaign_list_assets`:
   ```json
   { "missingVectorMaster": true, "search": "af-" }
   ```
   Expected: the asset appears, and `total` reflects the filtered set (the predicate is applied before pagination).

### A2 — Late formats and sizes append to the unchanged revision

1. On `/admin/assets/<assetId>`, click **Add format or size** on revision 1.
   - Expected: `/admin/assets/upload?assetId=<assetId>&revisionId=<revisionId>` opens with **Add format or size** naming the fixed asset and revision, and no contributor link generated.
2. Upload the 512×512 PNG (label `Website`, variant `Website`) and the 256×256 WebP (label `Social`, variant `Social Card`) in one session. Finalize.
3. Reload the detail page.
   - Expected: revision ID unchanged, representation count +2, labels/dimensions/purposes/size correct, original PNG still **Primary**, original digest unchanged.
4. Open a **fresh private window** (no admin session). Create a revision-targeted contributor link:
   ```json
   {
     "title": "af-<date>-a2 late svg",
     "targetAssetId": "<assetId>",
     "targetRevisionId": "<revisionId>",
     "maxItems": 2,
     "expiresInDays": 1
   }
   ```
   Expected: a one-time `http://localhost:3000/upload/<token>` URL; open it, submit the SVG (and optionally the print PDF). Confirm that a reload shows a receipt without further submission controls.
5. Reload the detail page.
   - Expected: same revision ID, SVG present with `Scalable` for dimensions and **◆ Vector Master** _not_ set automatically; asset status follows the existing append policy (`APPROVED` → `DRAFT` is acceptable and expected when a new pending representation is appended).

### A3 — Vector master is independent of primary

1. On the SVG row, activate **Set vector master** (keyboard: Tab to the control, Enter/Space to submit).
   - Expected: pending state, then the badge moves to the SVG; the primary marker does not move; asset `version` +1.
2. `campaign_get_asset` `{ "id": "<assetId>" }`
   - Expected: `revisions[0].vectorMasterRepresentationId` = SVG ID, the SVG representation has `isVectorMaster: true`, `primaryRepresentationId` still the PNG/WebP primary.
3. `campaign_list_assets` `{ "missingVectorMaster": true, "search": "af-" }`
   - Expected: the asset is excluded.
4. Move the primary with MCP:
   ```json
   { "representationId": "<socialWebpId>", "expectedVersion": <currentVersion> }
   ```
   via `campaign_set_primary_asset_representation`; reload Admin.
   - Expected: primary marker moves; vector badge stays on the SVG.
5. Both roles on one row: set the vector master to the row that is currently primary, or set primary to the SVG. Expected: one row shows both **Primary** and **◆ Vector Master**; `isPrimary` and `isVectorMaster` are independent flags.
6. Clear and restore:
   ```json
   { "assetRevisionId": "<revisionId>", "representationId": null, "expectedVersion": <currentVersion> }
   ```
   Expected: badge removed, version +1, asset returns to the `missingVectorMaster` set. Repeat the clear with the returned version → response reports the **same** `assetVersion`, and neither a version bump nor a new `ASSET_VECTOR_MASTER_CHANGED` Activity row appears (the output has no `changed` flag).
7. Eligibility and privacy:
   - Append an external URL ending in `.svg` to the same revision, then attempt `campaign_set_asset_vector_master` with it → expected `VALIDATION_ERROR` (external references are unverified).
   - `curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/assets/representations/<representationId>/file` → expected `401`.

### A4 — Selection and resized copies

1. Purpose-based selection:
   ```json
   { "id": "<assetId>", "selection": { "format": "webp", "purpose": "Social Card" } }
   ```
   Expected: `selection.matchedRepresentationId` = social WebP; `reason` cites the exact purpose match; `unmetPreferences` empty.
2. Dimension-based selection:
   ```json
   {
     "id": "<assetId>",
     "selection": { "format": "png", "width": 512, "height": 512, "purpose": "Website" }
   }
   ```
   Expected: website PNG, exact dimensions.
3. Unavailable format:
   ```json
   { "id": "<assetId>", "selection": { "format": "pdf" } }
   ```
   Expected when no PDF exists: `matchedRepresentationId: null`, a no-match `reason`, `unmetPreferences` naming the format. No silent fallback to another format.
4. Derivative advertisement, then retrieval:
   ```json
   {
     "id": "<assetId>",
     "derivative": { "format": "webp", "width": 256, "representationId": "<socialWebpId>" }
   }
   ```
   ```bash
   curl -fsS -H "Authorization: Bearer $CAMPAIGNOS_PASSWORD" \
     "http://localhost:3000/api/assets/representations/<socialWebpId>/derivative?format=webp&width=256" \
     --output /tmp/af-a4-256.webp
   ```
   Expected: `derivative.fit: "inside"`, HTTP 200, `Content-Type: image/webp`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, a safe attachment filename, and a decoded 256×256 WebP with transparency preserved. The advertised path alone generates nothing.
5. Non-square box: request `format=png&width=100&height=50` from the 512×512 PNG → decoded 50×50 (fitted inside, never cropped or enlarged). Request `format=png&width=1024` from the 256 WebP → 256-wide result (no upscaling).
6. Bounds: `width=5000` and `format=jpeg` → HTTP 400 `VALIDATION_ERROR`; explicit SVG source → HTTP 422; an external-URL representation → HTTP 422.
7. Prove no persistence: `campaign_get_asset` again → representation count, IDs, digests, `version` and Activity feed unchanged; no `derivative` files exist in Blob.

### A5 — Separate PNG-only asset keeps working from both channels

1. Create a second asset with one PNG only and approve it; do not add a vector master, variant, or extra format.
2. Admin: list `/admin/assets`, open detail, download the file, switch primary (single representation → no-op), verify no completeness error or approval warning about the missing master.
3. MCP: `campaign_get_asset`, `campaign_list_assets` with `{ "missingVectorMaster": true }`, and a download via the advertised `downloadUrl` all succeed. A PNG-only asset is a normal asset, never an incomplete one.

### A6 — Concurrency, conflicts, and residual records

1. Stale version: submit `campaign_set_asset_vector_master` with an outdated `expectedVersion` → `VERSION_CONFLICT`; in Admin the same stale state shows the conflict review with the draft preserved.
2. Cross-revision mismatch: pass revision 1's `assetRevisionId` with revision 2's `representationId` → `VALIDATION_ERROR` (`TARGET_MISMATCH`); no write occurs.
3. Duplicate click/retry: repeat the same designation using the current version → second call performs no version bump and writes no Activity.
4. Disguised file: upload the PNG renamed to `.svg` → rejected during byte inspection; it is never eligible as a vector master.
5. Denied contributor access: `GET /api/assets/representations/<representationId>/file` with an `Authorization: Upload <token>` capability → 401; capability tokens cannot read files.
6. Latest vs older artwork: create revision 2 on the fixture asset with a single PNG → `campaign_list_assets { "missingVectorMaster": true }` includes the asset even though revision 1 holds an SVG master. `campaign_list_assets { "missingVectorMaster": false }` excludes it.
7. Ergonomics: complete one vector set/clear cycle using only the keyboard, and inspect the detail page at a 390 px viewport — no clipped controls, no horizontal scrolling.
8. Record every residual asset, revision, representation, upload link, and Activity row created. Revoke test capability links with `campaign_revoke_upload_link` `{ "id": "<uploadRequestId>" }` once authorized; never print tokens.

## Memory browsing and admin save checks

- Open `/admin/memory` with at least 26 matching records in a disposable database. Search with Recently updated and Relevance. Verify each record links to its detail page and Next preserves the filters. Compare Current, All and Expired only with a known expired record.
- Create a work item and click **Create another**. The creation form should reopen empty. Open the first record and save two edits in succession.
- With the edit form open, save two updates through a second client. Submit the first form and confirm the draft stays visible. The conflict control must show the current version. Choose to use the draft against that version and save. Check that the saved record contains the preserved draft.
- Run the internal upload cancellation race in the disposable integration suite. Confirm there is one terminal result and any submitted receipt is preserved.

## 5. Abandoned File Cleanup CLI

1. **Dry-Run Mode (Default)**:
   ```bash
   pnpm files:cleanup-uploads
   ```
   Verify: Outputs candidate unreferenced upload files without deleting anything (`dryRun=true`, `deleted=0`).
2. **Apply Deletion Mode**:
   ```bash
   pnpm files:cleanup-uploads --apply
   ```
   Verify: Eligible unreferenced files older than 24 hours are set to `DISCARDED` and removed from private storage (`dryRun=false`).

---

## 6. End-to-End Human Acceptance Walkthrough

Execute the following sequential scenario using disposable test fixtures:

1. **Login**: Navigate to `/login`, enter `CAMPAIGNOS_PASSWORD`, and submit. Verify redirection to `/admin`.
2. **Create Work Item**: Click `+ Work Item` on the dashboard. Submit an empty form to verify inline field error feedback without loss of entered text. Fill title `Acceptance Test Work Item`, priority `50`, status `BACKLOG`. Verify created record appears with "View record".
3. **Select & Link Asset**: On the work item page, click `+ Link Entity`. Select relation `USES_ASSET` (which restricts target type to `ASSET`). Use `EntityPicker` to search and select an asset (e.g. `logo` or `poster`). Save relationship and verify directed link `USES_ASSET` is visible.
4. **Internal Bulk Upload**: Navigate to `/admin/assets/upload`. Select `Separate New Assets`. Click `Start Upload Session`. Drag and drop or browse test image files. Verify per-row upload progress and automatic byte verification. Finalize and verify resulting asset links.
5. **Inspect Revision & Primary**: Open the created asset detail page. Verify Revision 1 exists with one primary representation. Add a secondary external URL representation -> verify primary remains on the first item unless switched.
6. **Workflow Status & Concurrency**: Change asset status to `APPROVED`. Verify allowed because a valid representation exists.
7. **Complete Work Item**: Return to `Acceptance Test Work Item`. Move status to `DONE` and provide a completion note or evidence URL. Submit and verify status updates to `DONE`.
8. **Search & Discovery**: In the global search bar, query `Acceptance Test`. Verify the work item appears in results with snippets and tags.
9. **MCP Protocol Read**: Query `campaign_search` or `campaign_get_work_item` using `test:client` to verify external protocol parity.
10. **Logout**: Click `Log Out` in navigation and verify session destruction.

---

## 7. Archive, Restore and Permanent Deletion (ADR 0008)

Prerequisites: a schema-compatible target that has migration `20261227130000_lifecycle_archive_and_deletion` applied, `CAMPAIGNOS_BASE_URL` matching the browser origin, and **fresh synthetic fixtures created for this run**. Record every created ID and version. Never select existing campaign records for deletion. Use file-free fixtures for success cases. Private files must block confirmation and retries must leave pending objects untouched. Provider removal checks below are deferred.

1. **Archive gate.** Open a fixture detail page. Verify Archive is present and separate from Save. Archive it and confirm the record disappears from the default (Current) list, the row is marked in Archived, and its detail page shows the archived banner with editing disabled. Verify `Activity` gained exactly one `ARCHIVED` row and `version` increased by exactly one. Repeat Archive at the same version and confirm "nothing changed" with no new Activity.
2. **Blocked writes.** Attempt an edit, a new relationship, a new tag and (for assets) a new revision or representation on the archived record. Each must fail with an archived/locked message; unlinking and untagging must still work.
3. **Reserved identity.** Create a Canon entry with a fresh key, archive it, then try to create the same key again. Verify `ALREADY_EXISTS` naming the archived record and linking to its detail page; verify the default `campaign_get_canon` key lookup returns `NOT_FOUND` and `scope: "archived"` returns the entry labelled non-authoritative.
4. **Restore.** Restore from the detail page and from the Archived list row. Verify the record returns to Current with the **returned** version, the value/status/keys/links/files are unchanged, and exactly one `RESTORED` Activity row exists.
5. **Bulk selection.** Select records across two pages of the same list; verify the sticky bar counts by type, the selection survives pagination, and changing the query, filter, register or scope clears it. Remove one target and verify the count drops. Submit a batch containing one stale row and verify the whole batch is refused with per-item reasons and nothing changed.
6. **Deletion review.** On an archived fixture, open the danger section and start a review. Verify the review lists the record, its files with roles and byte sizes, internal relationships, tag membership count, retained refs and the five-minute expiry; verify Cancel is focused. Confirm that no traversal happened: the record still exists, no cleanup run started, and no provider object changed.
7. **Confirmation negatives.** Check each in turn — wrong phrase, wrong case, wrong password, unchecked agreement, a review opened in a second tab with a stale selection, a review older than five minutes, and a review from a different session. Each must refuse and leave the record intact. After five failed passwords verify the rate-limit message and that waiting is required.
8. **Successful deletion.** Confirm with the exact phrase and password. Verify: the record is gone from the register and by ID; `Activity` retains the `PERMANENTLY_DELETED` row; siblings, retained tags and neighbouring records are untouched; old file/derivative URLs return 404/403; the result page reports removed records and pending cleanup; Retry is safe to press twice.
9. **Cross-channel parity.** Archive through MCP `campaign_archive_entity` and read back through Admin and the legacy `/mcp` path. Restore through Admin and verify through both MCP paths. Confirm no MCP tool can preview, confirm, retry or perform deletion.
10. **Scope and context.** Before/after counts on the dashboard for the same filters; global search in all three scopes for all eight types; confirm archived Canon no longer influences context or authority warnings, and that restoring it brings it back.

---

## 8. Summary Checklist for Release Verification

- [ ] `pnpm db:validate` — Prisma schema is valid.
- [ ] `pnpm type-check` — Strict TypeScript compilation passes with 0 errors.
- [ ] `pnpm test` — All unit tests pass.
- [ ] `pnpm test:integration` — Integration tests pass against disposable PostgreSQL (`TEST_MCP_PRISMA_DATABASE_URL`).
- [ ] `pnpm test:client -- http://localhost:3000 --path=/api/mcp` and `... --path=/mcp` — discovery returns 59 tools on each path and the selected read/detail invocations pass (SKIPs recorded separately).
- [ ] Browser Acceptance Scenarios 1–7, the A1–A6 asset format script, and the End-to-End Walkthrough complete without errors.
- [ ] Archive/Restore and the human-only deletion flow in section 7 complete on fresh synthetic fixtures only, with recorded IDs, versions, before/after counts, retained Activity and cleanup outcomes.
- [ ] `git --no-pager diff --check` — No merge markers, trailing whitespace, or uncommitted secrets.
