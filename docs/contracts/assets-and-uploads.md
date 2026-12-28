# Assets, Revisions, Representations, and Upload Contracts

Updated: 2026-12-27. Covers architectural contracts from ADR 0004 and upgrade plan Phases 2, 3, 5, 6, 7.

---

## 1. Data Model Hierarchy

Visual assets in CampaignOS follow a three-tier append-only model:

1. **Asset (Conceptual Entity)**:
   - Contains conceptual identity (`name`, `kind`), workflow status (`MISSING`, `DRAFT`, `NEEDS_WORK`, `APPROVED`, `SUPERSEDED`), notes, optimistic concurrency counter (`version`), and legacy reference compatibility columns (`sourceFilename`, `url`).
   - Structural mutations increment `version` atomically via compare-and-set (`CAS`).
   - Every Asset has at least one sequential revision (initial empty revision 1 created upon asset registration).

2. **AssetRevision (Versioned Snapshot)**:
   - Contains `revisionNumber` (positive integer, sequential per asset), optional `label`, optional `notes`, `createdAt`.
   - Immutable; revisions are never deleted or renumbered.
   - Holds one or more `AssetRepresentation` records.

3. **AssetRepresentation (Concrete File or External URL)**:
   - `storageType`: `BLOB` (private Vercel Blob) or `EXTERNAL_URL` (public HTTP/HTTPS reference).
   - `isPrimary`: boolean flag. Services select one primary per non-empty revision. The database enforces at most one via partial unique index `AssetRepresentation_one_primary_per_revision`.
   - Metadata: `label`, `notes`, `variant`, `format`, `sourceFilename`, `mimeType`, `byteSize`, `width`, `height`, `checksumSha256`, `blobUrl`, `blobPathname`, `externalUrl`, `createdAt`.
   - Technical metadata on `BLOB` records is verified server-side; clients cannot supply unverified sizes, MIME types, or dimensions.

---

## 2. Storage Adapter & File Validation

- **Storage Provider**: Private Vercel Blob store (`@vercel/blob`).
- **File Restrictions**:
  - Allowed Formats: `PNG`, `JPEG`, `GIF`, `WebP`, `SVG`, `PDF`, `ZIP`.
  - Maximum File Size: `104,857,600` bytes (100 MB); `SVG` maximum: `2,097,152` bytes (2 MB).
  - Maximum Sum of Verified File Sizes in One Finalization: `524,288,000` bytes (500 MB).
  - Maximum Dimension: `32,768` px along any axis, `100,000,000` pixels area.
- **Server-Side Validation**:
  - First 256 KB inspected using `file-type` magic bytes.
  - SVG XML inspected using `fast-xml-parser` for well-formedness and safety (rejects `<!DOCTYPE>` and `<!ENTITY>` tags).
  - Image dimensions extracted safely using `image-size`.

---

## 3. Capability Upload Lifecycle

1. **Link & Session Creation (`createUploadRequest` / `createAdminUploadSession`)**:
   - `purpose: CONTRIBUTOR`: generates random 32 bytes base64url token, persists SHA-256 hash in `UploadRequest.tokenHash`, and returns the capability URL once.
   - `purpose: ADMIN_INTERNAL`: has fixed 24-hour expiration, max 50 items, generates no capability URL, and authenticates via admin session cookies and `X-CampaignOS-Upload-Request-Id`.
   - Captures `targetAssetVersion` at creation time if targeting an asset or revision.
   - Bounded parameters: `expiresInDays` (1..30, default 7), `maxItems` (1..50, default 20).

2. **Effective Status State Machine**:
   - Persisted `SUBMITTED` $\rightarrow$ `SUBMITTED`
   - Persisted `REVOKED` $\rightarrow$ `REVOKED`
   - Persisted `OPEN` and `now >= expiresAt` $\rightarrow$ `EXPIRED`
   - Otherwise $\rightarrow$ `OPEN`
   - Mutations (prepare, authorize, verify, finalize) are only accepted when effective status is `OPEN`.

3. **Direct-to-Storage Transfer & Status**:
   - `GET /api/uploads/status`: Rehydrates reservation IDs/states and retrieves receipts without tokens in query params. Browser GETs may omit `Origin`; when supplied it must match the configured origin, and contributor capability or admin-session authentication is always required.
   - `POST /api/uploads/prepare`: Reserves an immutable `UploadFile` record with server-generated pathname `campaignos/uploads/<requestId>/<fileId>.<ext>`. Streamed body capped at 16 KB.
   - Reservation checks lock the parent request row before reading lifetime slot and expected-byte aggregates, serializing concurrent prepares for the same request.
   - `POST /api/uploads/blob`: Vercel Blob client upload bridge (`handleUpload`). `onBeforeGenerateToken` validates capability token or admin session and consumes an authorization slot (max 3 authorizations per slot). `onUploadCompleted` triggers idempotent server-side byte inspection.
   - `POST /api/uploads/verify`: Server-side inspection verifying byte size, MIME type, dimensions, and SVG XML.
   - `POST /api/uploads/finalize`: Atomic finalization transaction locking the request row, verifying all files, CAS updating parent assets, appending revisions/representations, recording audit activity, and persisting a deterministic submission receipt. Streamed body capped at 2 MB.
   - Canceling an internal admin upload uses the same request lock as finalization. The first terminal change wins. A completed submission retains its receipt and cannot be canceled.
   - **Replay Safety**: Exactly repeating a successful finalization request with identical payload hash returns the existing receipt without duplicate mutations.
   - The UI retains one submission key across finalization retries until it receives that receipt.

---

## 4. Private-File Delivery Endpoint

- **Endpoint**: `GET /api/assets/representations/[id]/file`
- **Authentication**: Requires valid admin session cookie OR `Authorization: Bearer <CAMPAIGNOS_PASSWORD>`. Capability upload tokens cannot access file downloads.
- **Headers & CSP**:
  - `Cache-Control: private, no-store`
  - `X-Content-Type-Options: nosniff`
  - Inline disposition for raster images (`image/png`, `image/jpeg`, `image/gif`, `image/webp`) unless `?download=1` is provided.
  - Attachment disposition with sandbox CSP (`Content-Security-Policy: default-src 'none'; sandbox`) for non-raster formats (`SVG`, `PDF`, `ZIP`).
  - `EXTERNAL_URL` representations return HTTP 404 (contributors/admins open external URLs directly).

---

## 5. Optional Formats and the Vector Master

A revision is an artwork snapshot, not a checklist. Revision 1 may start with a
single 2048x2048 PNG and later receive a 512x512 website PNG, a 256x256 social
WebP, an SVG vector master and an optional print PDF **without a new revision**.
Only changed artwork needs a new revision. No format, dimension, label, variant,
vector master or completeness score is mandatory, and an asset with one PNG is
approvable and complete forever.

- Descriptive fields (`label`, `notes`, `variant`, `format`, `sourceFilename`)
  are free text and survive draft, finalize and detail mapping. Purpose is
  stored in `variant`; the label stays separate.
- The server inspects file size, type and available dimensions. Upload verification is recorded on the attached file. The optional checksum may be null. Display normalizes MIME and
  extension aliases (for example `image/svg+xml` shows as "SVG", and SVG
  dimensions show as "Scalable"); unknown dimensions stay null.
- `isVectorMaster` accepts **verified uploaded SVGs only**. External URL
  references stay unverified and cannot hold the role. No content inspection
  claims are made about true vector geometry, and a PDF or renamed raster is
  never treated as a vector.
- `setAssetVectorMaster` requires the revision ID, a representation ID or an
  explicit `null`, and the parent `expectedVersion`. A real change increments the
  Asset version once, clears the previous designation, sets the new one and
  writes `ASSET_VECTOR_MASTER_CHANGED` in one transaction. A matching request is
  a no-op with no version bump and no audit. Primary selection, revision
  numbering, artwork and approval status are untouched.
- `campaign_list_assets` accepts optional `missingVectorMaster: true`, evaluated
  on the **latest** revision only and applied before pagination so totals use
  the same predicate. Empty revisions and SVGs without a designation count as
  missing. A master on older artwork does not count. Omitting the filter
  preserves previous behaviour.

**Migration prerequisite.** The flag ships in
`prisma/migrations/20261227090000_asset_representation_vector_master`, an
additive column plus index and the per-revision partial unique index. Apply it
with `pnpm db:deploy` **before** serving a build that contains the matching
Prisma client: asset reads select the new column, so an unmigrated server would
fail on asset pages while every other route keeps working.

---

## 6. Resized Copies (Derivatives)

- **Endpoint**: `GET /api/assets/representations/[id]/derivative`
- **Query**: `format=png|webp` plus at least one of `width`/`height`, each a
  positive integer up to 4096.
- **Authentication**: admin session cookie or `Authorization: Bearer
<CAMPAIGNOS_PASSWORD>`; capability upload tokens are refused and
  unauthenticated callers never reach the provider.
- **Eligible sources**: attached, byte-inspected private `BLOB`
  representations with `image/png`, `image/jpeg` or `image/webp`. SVG, PDF, ZIP,
  animated or multipage images, external URLs and objects above 32 MiB are
  refused. Stored bytes are re-checked against the verified MIME type before
  decoding. The source is the requested representation, else the selection match
  of the same read, else the primary of the selected revision; a representation
  belonging to another asset is refused.
- **Processing**: auto-orientation, fit inside the requested box, aspect ratio
  preserved, no enlargement, no crop, transparency preserved, incidental
  metadata stripped, fixed encoder options for repeatability. Output is capped
  at 8 MiB.
- **Response**: `Content-Type` of the requested format, a safe attachment
  `<name>-<w>x<h>.<ext>` disposition, `Cache-Control: private, no-store`,
  `X-Content-Type-Options: nosniff`.
- **No persistence**: no derivative rows, no new revision, no Activity entry,
  no provider upload. Manual uploads of permanent variants remain available.

---

## 7. Asset Lifecycle: Archive, Restore, and Permanent Deletion (ADR 0008)

Updated: 2026-12-27.

- **Archive** sets `Asset.archivedAt` (nullable) and increments `version` once. It is refused with `LIFECYCLE_BLOCKED` while a contributor upload link or an internal upload session targeting the asset or any of its revisions is `OPEN` and unexpired (`ASSET_UPLOAD_OPEN`). Archiving never reopens or extends a request.
- Confirmed whole-asset deletion removes reviewed external representation rows before their revisions. It leaves external resources untouched and retires the asset ID.
- **Archived assets are frozen.** New revisions, new or changed representations, primary/vector changes, tag attachment and new relationships all return `LIFECYCLE_BLOCKED`. Reads, private-file retrieval with an Admin session, unlink/untag and Activity stay available. `asset-backfill.ts` skips archived assets, and `prisma/seed.ts` skips archived or suppressed seed rows.
- **Scope on reads.** `campaign_list_assets` and the Admin asset list accept `scope: "current" | "archived" | "all"` (default `current`), applied before counts, ordering and pagination. `campaign_get_asset` and `/admin/assets/<id>` remain readable for an archived asset.
- **Permanent deletion is human-only.** Whole archived assets with no private files are eligible for review. A private file blocks the entire operation. MCP, public routes and upload tokens cannot authorize deletion.
  - Review is read-only and server-derived. It lists each record and each file with role (`primary`, `vector`, `format`, `external`), byte size, private-object count and totals; external `EXTERNAL_URL` rows are shown but consume zero private bytes and never cause a provider call.
  - Deletion is blocked when a representation lacks one `ATTACHED`, verified `UploadFile` whose recorded pathname matches the representation, when the private store is unconfigured, when two representations claim the same object or upload file, when a relation leaves the reviewed selection, when another asset's representation still references this asset through `legacyAssetId`, when a terminal request is still open, or when a surviving `ContentItem.publishedUrl` / `Website.deploymentUrl` / `Website.repositoryUrl` contains an exact representation ID of a file being removed.
  - Terminal `UploadRequest` rows survive with `detachedTargetAssetId`, `detachedTargetRevisionId`, `detachedTargetAssetVersion` and `detachedAt` set while the live target triple is cleared together (see `UploadRequest_target_consistency_chk`). Receipts, status, expiry, token history and replacement chains are preserved, and a detached request is never a reusable link.
  - A committed record deletion retains a deletion marker. Existing private cleanup claims stay pending because a pathname alone cannot prove identity.
- **Selective removal of one representation inside a retained asset is not enabled in this build.** Replacement/downgrade rules (primary replacement from the same revision, vector-master clear, `APPROVED` → `NEEDS_WORK`) need their own reviewed implementation; the deletion planner returns an explicit blocker instead of guessing.
- **Registry.** `/admin/deletions/<operationId>` (Admin session only) shows the committed operation, per-object cleanup state, safe error categories and a Retry action that refuses unresolved private claims. It never renders a private storage path. The generic `scripts/cleanup-upload-files.ts` excludes deletion-owned files in both candidate selection and the locked recheck, so it cannot race the deletion cleanup.
