# MCP Tools Contract

Canonical Endpoint: `/api/mcp` (Streamable HTTP, `basePath: "/api"`)  
Legacy Endpoint: `/mcp`

All tool arguments use strict Zod validation. Unknown fields are rejected.

---

## Complete Tool Inventory (59 Tools)

### Diagnostics (2 Tools)

1. **`echo`**: Echo message back (`{ message: string(1..100) }`). Read-only `(true, true, false, false)`.
2. **`check_database`**: Diagnostic query verifying PostgreSQL connectivity (`{}`). Read-only `(true, true, false, true)`.

### Operational Status & Activity (2 Tools)

3. **`campaign_get_status`**: Operational overview (status counts, in-progress, blocked, top 3 next, missing assets, websites, decisions, activity). Read-only `(true, true, false, true)`.
4. **`campaign_activity_feed`**: Auditable event log (`{ entityType?, entityId?, limit?, offset? }`). Read-only `(true, true, false, true)`. Ordered by `createdAt desc, id desc`.

### Work Items (4 Tools)

5. **`campaign_list_work_items`**: List/filter work items by status, minPriority, dueBefore, search. Read-only `(true, true, false, true)`.
6. **`campaign_get_work_item`**: Retrieve complete work item details (`{ id }`). Read-only `(true, true, false, true)`.
7. **`campaign_create_work_item`**: Create a new work item. Moving to or creating in `DONE` status requires `evidenceUrl` or `completionNote`. `BLOCKED` requires `blockedReason`. Write `(false, false, false, true)`.
8. **`campaign_update_work_item`**: Update work item with optimistic concurrency (`{ id, expectedVersion, changes, completionNote? }`). Write `(false, false, false, true)`.

### Canon Entries (3 Tools)

9. **`campaign_get_canon`**: Query by unique key, category, or list all (`{ key?, category?, limit?, offset? }`). Read-only `(true, true, false, true)`.
10. **`campaign_create_canon`**: Create a new canon fact, slogan, or role (`{ key, value, category, notes? }`). Write `(false, false, false, true)`.
11. **`campaign_update_canon`**: Update value, category, notes with optimistic concurrency (`{ id, expectedVersion, changes }`). Key is immutable. Write `(false, false, false, true)`.

### Decisions (3 Tools)

12. **`campaign_list_decisions`**: List decisions with supersession lineage (`{ limit?, offset? }`). Read-only `(true, true, false, true)`.
13. **`campaign_get_decision`**: Retrieve decision record by ID (`{ id }`). Read-only `(true, true, false, true)`.
14. **`campaign_record_decision`**: Record decision with optional supersession and atomic canon create/update (`{ subject, decision, rationale, supersedesId?, decidedAt?, updateCanon? }`). Write `(false, false, false, true)`.

### Visual Assets & Revisions (10 Tools)

15. **`campaign_list_assets`**: Filter assets by status, kind, search substring, storageType (`BLOB` / `EXTERNAL_URL`), tags, or `missingVectorMaster: true` (assets whose **latest** revision carries no vector master; a master on older artwork does not count). Use `false` for assets with a master on the latest revision, or omit for both. Read-only `(true, true, false, true)`.
16. **`campaign_get_asset`**: Full conceptual asset details, all revisions, representations, tags, and relations (`{ id, selection?, derivative? }`). Optional `selection` ranks existing representations of one revision; optional `derivative` advertises an authenticated resized-copy path without generating bytes. Read-only `(true, true, false, true)`.
17. **`campaign_create_asset`**: Register conceptual asset metadata with empty revision 1 (`{ name, kind, status?, notes? }`). Write `(false, false, false, true)`.
18. **`campaign_update_asset`**: Update asset metadata or status with optimistic concurrency (`{ id, expectedVersion, changes }`). Write `(false, false, false, true)`.
19. **`campaign_add_external_asset`**: Create asset, revision 1, and primary external URL representation in one transaction (`{ asset, representation }`). Write `(false, false, false, true)`.
20. **`campaign_create_asset_revision`**: Create next sequential revision using CAS (`{ assetId, expectedVersion, label?, notes? }`). Write `(false, false, false, true)`.
21. **`campaign_add_asset_representation`**: Append external URL representation to revision (`{ assetRevisionId, expectedVersion, representation }`). Write `(false, false, false, true)`.
22. **`campaign_set_primary_asset_representation`**: Switch primary representation within revision using CAS (`{ representationId, expectedVersion }`). Write `(false, false, false, true)`.
23. **`campaign_set_asset_vector_master`**: Designate or clear the optional vector master of one revision, independently of the primary; only a verified uploaded SVG qualifies (`{ assetRevisionId, representationId: string | null, expectedVersion }`). A matching request is a no-op with no version bump and no Activity. Write `(false, false, true, true)`.
24. **`campaign_register_asset`**: Legacy compatibility registration / update tool. Write `(false, false, false, true)`.

### Upload Links & Capability Ingestion (5 Tools)

25. **`campaign_create_upload_link`**: Create single-submission contributor upload request returning raw URL once (`{ title, instructions?, expiresInDays?, maxItems?, targetAssetId?, targetRevisionId? }`). Write `(false, false, false, true)`.
26. **`campaign_list_upload_links`**: List contributor upload links by effective status (`OPEN`, `SUBMITTED`, `REVOKED`, `EXPIRED`) or target (`{ status?, targetAssetId?, limit?, offset? }`). Read-only `(true, true, false, true)`.
27. **`campaign_get_upload_link`**: Retrieve contributor upload link details and reserved/uploaded files (`{ id }`). Read-only `(true, true, false, true)`.
28. **`campaign_revoke_upload_link`**: Revoke open upload request (`{ id }`). Output `{ uploadRequest, changed: boolean }`. Idempotent repeat returns `changed: false` with zero Activity writes. Write `(false, true, true, true)`.
29. **`campaign_regenerate_upload_link`**: Replace an open upload request with a fresh token, a seven-day expiry, and a current target snapshot (`{ id }`). Write `(false, false, true, true)`.

### Websites & Domains (4 Tools)

30. **`campaign_list_websites`**: List all registered domains, purposes, status, and URLs (`{ limit?, offset? }`). Read-only `(true, true, false, true)`.
31. **`campaign_get_website`**: Retrieve website details (`{ id }`). Read-only `(true, true, false, true)`.
32. **`campaign_create_website`**: Register new website domain (`{ name, domain, purpose, status?, repositoryUrl?, deploymentUrl?, notes? }`). Write `(false, false, false, true)`.
33. **`campaign_update_website`**: Update website with optimistic concurrency (`{ id, expectedVersion, changes }`). Domain is immutable. Write `(false, false, false, true)`.

### Content Items (4 Tools)

34. **`campaign_list_content`**: List scheduled or published content (`{ status?, limit?, offset? }`). Read-only `(true, true, false, true)`.
35. **`campaign_get_content`**: Retrieve content item by ID (`{ id }`). Read-only `(true, true, false, true)`.
36. **`campaign_create_content`**: Create content item (`{ title, format, channel, status?, scheduledFor?, publishedUrl?, notes? }`). Write `(false, false, false, true)`.
37. **`campaign_update_content`**: Update content item with optimistic concurrency (`{ id, expectedVersion, changes }`). Write `(false, false, false, true)`.

### Contacts & Privacy Projections (4 Tools)

38. **`campaign_list_contacts`**: List contacts. Summary by default; `includePrivateFields: true` includes email and notes (`{ includePrivateFields?, limit?, offset? }`). Read-only `(true, true, false, true)`.
39. **`campaign_get_contact`**: Retrieve contact. Summary by default (`{ id, includePrivateFields? }`). Read-only `(true, true, false, true)`.
40. **`campaign_create_contact`**: Register contact. Returns summary projection (`{ name, organization?, role?, email?, status?, notes? }`). Write `(false, false, false, true)`.
41. **`campaign_update_contact`**: Update contact with optimistic concurrency (`{ id, expectedVersion, changes }`). Returns summary projection. Write `(false, false, false, true)`.

### Generic Tags & Directed Relationships (6 Tools)

42. **`campaign_list_tags`**: List normalized tag definitions (`{ search?, limit?, offset? }`). Read-only `(true, true, false, true)`.
43. **`campaign_tag_entity`**: Attach tag to any entity (`{ entityType, entityId, tag }`). Normalizes to slug. Idempotent. Write `(false, true, false, true)`.
44. **`campaign_untag_entity`**: Detach tag from entity (`{ entityType, entityId, tagSlug }`). Idempotent. Write `(false, true, true, true)`.
45. **`campaign_get_relationships`**: Read incoming, outgoing, or combined relationships (`{ entityType, entityId, direction?, relationType?, limit?, offset? }`). Read-only `(true, true, false, true)`.
46. **`campaign_link_entities`**: Create directed relationship between two entities (`{ from, to, relationType, notes? }`). Idempotent for identical edges; notes are immutable. Write `(false, true, false, true)`.
47. **`campaign_unlink_entities`**: Remove relationship (`{ relationId }`). Idempotent. Write `(false, true, true, true)`.

### Global Search (1 Tool)

48. **`campaign_search`**: Search across all 8 registers and tag associations (`{ query, entityTypes?, tags?, limit?, offset? }`). Read-only `(true, true, false, true)`.

### Persistent Cross-Tool Memory (8 Tools, ADR 0007)

49. **`campaign_remember`**: Persist a memory with duplicate-hash and key-conflict detection (`{ title, content, category, key?, importance?, confidence?, pinned?, sourceLabel?, sourceUrl?, expiresAt?, tags?, relationships? }`). Returns `CREATED`, `DUPLICATE`, `ALREADY_CURRENT`, or `KEY_CONFLICT`. Write `(false, false, true, true)`.
50. **`campaign_update_memory`**: Update an ACTIVE memory with optimistic concurrency (`{ id, expectedVersion, changes }`). Write `(false, true, false, true)`.
51. **`campaign_supersede_memory`**: Atomically supersede an ACTIVE or ARCHIVED memory with a new record (`{ supersedesId, expectedVersion, copyConnections?, newMemory }`). Write `(false, true, false, true)`.
52. **`campaign_archive_memory`**: Mark an ACTIVE memory ARCHIVED with optimistic concurrency (`{ id, expectedVersion }`). Write `(false, true, true, true)`.
53. **`campaign_get_memory`**: Retrieve memory by ID or key with tags, relationships, lineage, and access tracking (`{ id?, key?, trackAccess?, tagOffset?, relationshipOffset? }`). Non-read-only due to default access tracking `(false, false, false, true)`.
54. **`campaign_list_memories`**: List memories with filters and pagination (`{ search?, category?, status?, pinned?, tag?, minImportance?, includeExpired?, expiredOnly?, sort?, limit?, offset? }`). Read-only `(true, false, true, true)`.
55. **`campaign_recall`**: Deterministic rank-based recall with transparent scores and reasons (`{ query, categories?, tags?, entityContext?, limit?, includePinned?, includeExpired?, trackAccess? }`). Non-read-only due to default access tracking `(false, false, false, true)`.
56. **`campaign_get_context`**: Read-only compact context bootstrap with authority order and deterministic review warnings (`{ task, entityContext?, maxMemories? }`). Strictly read-only, no telemetry `(true, false, true, true)`.

### Archive and Restore (3 Tools, ADR 0008)

57. **`campaign_archive_entity`**: Archive one record of a closed six-type set (`{ entityType, id, expectedVersion }`, where `entityType` is one of `WORK_ITEM`, `CANON_ENTRY`, `ASSET`, `WEBSITE`, `CONTENT_ITEM`, `CONTACT`). Reversible. Write `(false, true, true, true)`.
58. **`campaign_restore_entity`**: Restore one archived record of the same six-type set (`{ entityType, id, expectedVersion }`). Write `(false, false, true, true)`.
59. **`campaign_restore_memory`**: Return an `ARCHIVED` memory to `ACTIVE` (`{ id, expectedVersion }`). Refused for a superseded row, a row with a successor, an expired row or a conflicting `ACTIVE` content hash. Write `(false, false, true, true)`.

All three return `{ entityType, id, archivedAt, version, changed }` (Memory returns `{ memory, changed, conflictingActiveMemoryId? }`), write exactly one `Activity` row per real transition, and return `changed: false` for an idempotent repeat at the same version. A stale version is `VERSION_CONFLICT`; an archived record that receives an ordinary edit gets `LIFECYCLE_BLOCKED`.

Tag attachment and new relationships to archived records return `LIFECYCLE_BLOCKED`, including links created while remembering or superseding Memory. Failed links roll back the Memory mutation. Creating a work item or asset with a permanently retired ID returns `ALREADY_EXISTS`.

**Permanent deletion is not available through MCP.** No tool previews, confirms, retries or performs it, and no MCP credential substitutes for the human Admin confirmation described in [ADR 0008](../adr/0008-human-only-permanent-deletion.md). Archived Canon is never authoritative in agent context, and the default Canon key lookup omits archived entries.

---

## Lifecycle scope on reads

`campaign_list_work_items`, `campaign_get_canon` (collection and key modes), `campaign_list_assets`, `campaign_list_websites`, `campaign_list_contacts`, `campaign_list_content_items` and `campaign_search` accept `scope: "current" | "archived" | "all"` (default `current`). The scope is applied with the other filters before counting, ordering and pagination. Archived records remain readable by direct ID (`campaign_get_work_item`, `campaign_get_asset`, `campaign_get_website`, `campaign_get_contact`, `campaign_get_content_item`, `campaign_get_canon` with an explicit historical scope) and are labelled non-authoritative. A `campaign_get_canon` key lookup in the default scope returns `NOT_FOUND` with guidance to pass `scope: "archived"` or restore the entry from `/admin/canon/<id>`.

Search result rows now include `archivedAt` (nullable ISO string), `version` (nullable integer) and `lifecycleLabel` (`current`, `archived`, `expired`, `superseded` or `null`) so an agent can distinguish historical matches without a second read.

---

## Memory lists and context limits

`campaign_list_memories` searches for literal, case-insensitive text in titles,
content, stable keys and source labels for every sort. Search combines with
category, status, tag and expiry filters before paging. Relevance returns the
same matches in ranked order. The default expiry filter includes current and
undated records. Use `includeExpired: true` for all expiry states, or add
`expiredOnly: true` for records that have reached their expiry time.

Context packs set `memoriesTruncated` when the memory limit omits eligible ranked
entries. Authority warnings are capped at 20. If warnings are omitted,
`authorityWarningsTruncated` is true and `truncatedSections` includes
`authorityWarnings`. Canon has its own truncation flag.

## Asset Format Selection, Vector Masters and Resized Copies

All fields below are additive and optional; omitting them preserves the
previous request and response shapes exactly.

**Vector master.** One revision may designate at most one representation as its
vector master, independently of `isPrimary`. Only a verified **uploaded SVG**
(`storageType: BLOB`, `mimeType: image/svg+xml`, attached upload file and recorded
verification time) qualifies; external links stay unverified and are refused. Nothing is
inferred from filenames, PDFs, variants, labels or renamed rasters, and existing
SVGs are not designated retroactively. `campaign_set_asset_vector_master`
accepts `representationId: null` to clear. A request matching the current
designation is a no-op: no version bump and no Activity entry.

**Selection.** `campaign_get_asset` accepts:

```json
{
  "id": "<assetId>",
  "selection": {
    "revisionId": "<revisionId, optional; default latest>",
    "format": "png",
    "width": 512,
    "height": 512,
    "purpose": "Social Card"
  }
}
```

Rules: a supplied `format` filters strictly (MIME types, extensions and bare
names are normalized; no fallback format). Ranking order is exact normalized
purpose, then exact requested dimensions, then the smallest adequate raster,
then the largest undersized raster, then unknown dimensions; remainder ties
prefer the primary and then a stable ID. With no dimensions, purpose then
primary decide. An explicitly requested SVG is treated as scalable without
inventing pixels; other vectors count as unknown dimensions. The response adds
`selection` with `matchedRepresentationId`, `revisionId`, a concise `reason`,
and `unmetPreferences`. Older artwork is never chosen silently, and all
representations stay visible in `revisions`.

**Derivative (resized copy).**

```json
{
  "id": "<assetId>",
  "derivative": { "format": "webp", "width": 512, "representationId": "<optional>" }
}
```

Source resolution is fixed server-side: `derivative.representationId` when
supplied, otherwise the `selection.matchedRepresentationId` of the same call,
otherwise the **primary** representation of the selected (default: latest)
revision. A representation owned by another asset returns `NOT_FOUND`; an
external, SVG, animated or malformed source returns `VALIDATION_ERROR`, and a
source above the size limit returns `UPLOAD_LIMIT_EXCEEDED`.

Response `derivative` contains `representationId`, `format`, `fit: "inside"`,
the requested `width`/`height`, `path` and `url` (null when no trusted origin is
configured). **The path does not contain bytes.** Retrieve them with the same
authentication used for any private file:

```bash
curl -H "Authorization: Bearer $CAMPAIGNOS_PASSWORD" \
  "http://localhost:3000/api/assets/representations/<representationId>/derivative?format=webp&width=512" \
  --output copy.webp
```

The route generates the copy on demand: PNG or WebP, fitted inside the box,
never enlarged, never cropped, transparency preserved, metadata stripped, and
at most 4096 px per axis. Only attached, byte-inspected private PNG, JPEG and
WebP sources are eligible; SVG, PDF, ZIP, animated/multipage images, external
links and oversized objects are refused. Nothing is stored and no revision or
Activity row is created.

## Bootstrap Diagnostic Tools

- `echo`: Echoes message back (`{ message: string }`). Read-only, closed-world.
- `check_database`: Runs `SELECT 1 AS result` through Prisma. Read-only, open-world.

Successful tools return at least one text content item plus `structuredContent` matching the registered output schema. The release smoke client validates discovery of all 59 tool names with input/output schemas and boolean annotations, then runs read families (`echo`, `check_database`, status, work items, canon, assets, websites, content, contacts, upload links, tags, decisions, search, activity). Detail reads reuse IDs from successful lists; an empty or unavailable list is an explicit SKIP, while a failed list stays a failure. Logs contain only tool names, the normalized endpoint path, outcome, and fixed failure categories - never payload text, tokens, or raw transport errors.

Smoke writes are opt-in with both `--test-writes` and `--disposable-database`. They create a uniquely identified work item and must never target persistent operational data.

The smoke client never invokes `campaign_set_asset_vector_master`: it is a mutation, and the default run is read-only. Vector-master and `missingVectorMaster` behaviour is covered by `tests/unit/asset-selection.test.ts`, `tests/unit/asset-formats-schemas.test.ts`, `tests/unit/mcp-adapter-parity.test.ts` and the authored `tests/integration/asset-formats.test.ts` instead.

---

## Standard Error Response Format

```json
{
  "content": [
    {
      "type": "text",
      "text": "[ERROR_CODE] Error description message"
    }
  ],
  "isError": true
}
```

Error Codes: `VALIDATION_ERROR`, `NOT_FOUND`, `VERSION_CONFLICT`, `ALREADY_EXISTS`, `DATABASE_UNAVAILABLE`, `INTERNAL_ERROR`, `UPLOAD_EXPIRED`, `UPLOAD_REVOKED`, `UPLOAD_ALREADY_SUBMITTED`, `UPLOAD_NOT_READY`, `UPLOAD_LIMIT_EXCEEDED`, `UPLOAD_FILE_REJECTED`, `STORAGE_UNAVAILABLE`, `AUTH_NOT_CONFIGURED`, `CONFIGURATION_ERROR`.

Transport authentication (ADR 0003): requests to `/api/mcp` and `/mcp` must carry `Authorization: Bearer <CAMPAIGNOS_PASSWORD>` on GET, POST, and DELETE. Failures return HTTP 401 with `WWW-Authenticate: Bearer realm="CampaignOS"`, `Cache-Control: no-store`, and a generic JSON body whose error code is `AUTH_REQUIRED`; the MCP handler is never invoked. A session cookie and an upload capability token are not MCP credentials.
