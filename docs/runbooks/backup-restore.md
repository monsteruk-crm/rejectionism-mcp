# Backup and Disaster Recovery Runbook

## Overview

This runbook documents procedures for backing up and restoring Rejectionism CampaignOS data, covering both the PostgreSQL database and the private Vercel Blob object store.

A database backup alone does NOT back up binary assets stored in Vercel Blob, and external URLs (`EXTERNAL_URL`) remain externally owned.

## Prerequisites & Security

- **Target Isolation**: Never restore into an active operational database without explicit operator authorization.
- **Credential Hygiene**: Load credentials via environment variables (`PGPASSWORD` or connection strings). Never hardcode credentials in scripts, command histories, or shared artifacts. Scripts use the shared environment policy (`scripts/lib/env-policy.mjs`): inherited variables win, `.env.local` then `.env` are loaded outside production, and production loads no default files (pass variables explicitly there).
- **Tooling**: Use `pg_dump` and `pg_restore` matching the PostgreSQL major version of the database cluster.

---

## 1. Database Backup Procedure

### Step 1: Compute Target Fingerprint and Verify Identity

> The fingerprint below hashes only the normalized URL shape (host/port/database/schema); it is a shape identifier, not proof of physical database identity. For test-target isolation the marker-based guard in `scripts/lib/test-target.mjs` is used instead (ADR 0009).

```bash
# Normalize and fingerprint current database URL
node -e '
  import("./scripts/lib/test-target.mjs").then(m => {
    console.log("Database Fingerprint:", m.computeDatabaseFingerprint(process.env.MCP_PRISMA_DATABASE_URL));
  });
'
```

### Step 2: Custom-Format Dump

Export a consistent PostgreSQL snapshot using custom format (`-Fc`):

```bash
BACKUP_TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_FILE="backup_campaignos_${BACKUP_TIMESTAMP}.dump"

pg_dump "$MCP_PRISMA_DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="$BACKUP_FILE"

echo "Backup saved to $BACKUP_FILE"
```

---

## 2. Blob Storage Manifest Export

Export an inventory of active Blob objects associated with visual asset representations:

```bash
# Dry-run inspection to verify active vs unreferenced storage
tsx --conditions=react-server scripts/cleanup-upload-files.ts --dry-run
```

This dry run is **not** a complete manifest and must not be read as one. Classify
objects separately:

| Class             | How to identify                                                                | Meaning                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Live              | `AssetRepresentation` with `storageType = BLOB` and an `ATTACHED` `UploadFile` | Must be kept and backed up                                                                                                |
| Deletion pending  | `DeletionObject` in `PENDING` or `CLAIMED`                                     | Recorded deletion whose provider removal is not yet verified; retain the row and inspect `/admin/deletions/<operationId>` |
| Deletion verified | `DeletionObject` in `VERIFIED`                                                 | Confirmed absent in the recorded store identity                                                                           |
| Abandoned upload  | unreferenced `UploadFile` aged past retention                                  | Eligible for the cleanup CLI after `--confirm-target`                                                                     |

A PostgreSQL restore does not restore deleted Blob objects, and restoring a dump
that predates a committed deletion can reintroduce rows whose files are already
gone. Reconcile before reopening writes: run the readiness probe, compare
`DeletionOperation`/`DeletionObject` rows with the store, re-attach or re-create
any missing file, and only then resume uploads or cleanup.

---

## 3. Disaster Recovery / Restore Procedure

### Step 1: Provision Separate Clean Target Database

Create a clean PostgreSQL database for restoration. Never drop or overwrite the operational database directly.

```bash
RESTORE_TARGET_URL="postgresql://user:pass@host:5432/campaignos_restored"
```

### Step 2: Restore Schema & Data

```bash
pg_restore \
  --dbname="$RESTORE_TARGET_URL" \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  "$BACKUP_FILE"
```

### Step 3: Run Migration Status & Readiness Check

Verify migration alignment and model tables on the restored target:

```bash
MCP_PRISMA_DATABASE_URL="$RESTORE_TARGET_URL" pnpm db:validate
MCP_PRISMA_DATABASE_URL="$RESTORE_TARGET_URL" pnpm db:deploy
```

### Step 4: Verify Sample Data Integrity

Check row counts and test private file retrieval:

```bash
# Verify table record counts and sample references
node -e '
  import("./lib/prisma.ts").then(async ({ getPrisma }) => {
    const prisma = getPrisma();
    const assets = await prisma.asset.count();
    const workItems = await prisma.workItem.count();
    console.log(`Restored database has ${assets} assets and ${workItems} work items.`);
  });
'
```

---

## 4. Rollback and Cutover Authorization

1. Ensure the restored target passes read-only smoke checks: `node scripts/test-client.mjs --origin <app_url>`.
2. Update deployment environment variable `MCP_PRISMA_DATABASE_URL` only upon formal operator sign-off.
