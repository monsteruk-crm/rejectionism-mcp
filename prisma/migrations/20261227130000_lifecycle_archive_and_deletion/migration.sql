-- CampaignOS lifecycle archive/restore and permanent-deletion infrastructure
-- (ADR 0008). Forward-only and additive: every existing row keeps its ID,
-- version, status, relationships, history and files. New columns are nullable
-- or defaulted, and nothing is backfilled or inferred.
--
-- Rollout prerequisite: this migration must be applied before a server built
-- from the matching Prisma client serves reads, because ordinary register
-- queries now select `archivedAt`. Never serve that build against an
-- unmigrated database.

-- ---------------------------------------------------------------------------
-- 1. Routine lifecycle flag (nullable, initially NULL for every existing row)
-- ---------------------------------------------------------------------------
ALTER TABLE "WorkItem" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "CanonEntry" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Asset" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Website" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Contact" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "ContentItem" ADD COLUMN "archivedAt" TIMESTAMP(3);

CREATE INDEX "WorkItem_archivedAt_status_priority_idx"
  ON "WorkItem"("archivedAt", "status", "priority");
CREATE INDEX "CanonEntry_archivedAt_category_idx"
  ON "CanonEntry"("archivedAt", "category");
CREATE INDEX "Asset_archivedAt_status_idx"
  ON "Asset"("archivedAt", "status");
CREATE INDEX "Website_archivedAt_name_idx"
  ON "Website"("archivedAt", "name");
CREATE INDEX "Contact_archivedAt_name_idx"
  ON "Contact"("archivedAt", "name");
CREATE INDEX "ContentItem_archivedAt_status_idx"
  ON "ContentItem"("archivedAt", "status");

-- ---------------------------------------------------------------------------
-- 2. Historical target retention on UploadRequest
-- ---------------------------------------------------------------------------
-- When a permanently deleted asset/revision owned by a terminal request is
-- removed, the live target triple is detached as a unit and its historical
-- identity is retained here. A detached request can never become a generic
-- reusable link, and an originally untargeted request stays distinguishable
-- (detachedAt NULL and no historical triple).
ALTER TABLE "UploadRequest" ADD COLUMN "detachedTargetAssetId" TEXT;
ALTER TABLE "UploadRequest" ADD COLUMN "detachedTargetRevisionId" TEXT;
ALTER TABLE "UploadRequest" ADD COLUMN "detachedTargetAssetVersion" INTEGER;
ALTER TABLE "UploadRequest" ADD COLUMN "detachedAt" TIMESTAMP(3);

ALTER TABLE "UploadRequest" ADD CONSTRAINT "UploadRequest_detached_target_chk" CHECK (
  (
    "detachedAt" IS NULL
    AND "detachedTargetAssetId" IS NULL
    AND "detachedTargetRevisionId" IS NULL
    AND "detachedTargetAssetVersion" IS NULL
  )
  OR (
    "detachedAt" IS NOT NULL
    AND "detachedTargetAssetId" IS NOT NULL
    AND "detachedTargetRevisionId" IS NULL
    AND "detachedTargetAssetVersion" IS NOT NULL
    AND "detachedTargetAssetVersion" > 0
    -- A detached request must not still hold live target pointers.
    AND "targetAssetId" IS NULL
    AND "targetRevisionId" IS NULL
    AND "targetAssetVersion" IS NULL
  )
  OR (
    "detachedAt" IS NOT NULL
    AND "detachedTargetAssetId" IS NOT NULL
    AND "detachedTargetRevisionId" IS NOT NULL
    AND "detachedTargetAssetVersion" IS NOT NULL
    AND "detachedTargetAssetVersion" > 0
    AND "targetAssetId" IS NULL
    AND "targetRevisionId" IS NULL
    AND "targetAssetVersion" IS NULL
  )
);

-- ---------------------------------------------------------------------------
-- 3. Deletion enums
-- ---------------------------------------------------------------------------
CREATE TYPE "DeletionOperationState" AS ENUM ('REVIEWED', 'CANCELLED', 'INVALIDATED', 'COMMITTED');
CREATE TYPE "DeletionObjectState" AS ENUM ('PENDING', 'CLAIMED', 'VERIFIED');

-- ---------------------------------------------------------------------------
-- 4. Singleton transaction guard
-- ---------------------------------------------------------------------------
CREATE TABLE "LifecycleGuard" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LifecycleGuard_pkey" PRIMARY KEY ("id")
);

INSERT INTO "LifecycleGuard" ("id", "createdAt", "updatedAt")
VALUES ('global', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);

-- ---------------------------------------------------------------------------
-- 5. Reviewed deletion intent
-- ---------------------------------------------------------------------------
CREATE TABLE "DeletionOperation" (
  "id" TEXT NOT NULL,
  "sessionDigest" CHAR(64) NOT NULL,
  "confirmationDigest" CHAR(64) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "request" JSONB NOT NULL,
  "snapshotDigest" CHAR(64) NOT NULL,
  "state" "DeletionOperationState" NOT NULL DEFAULT 'REVIEWED',
  "result" JSONB,
  "committedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeletionOperation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeletionOperation_confirmationDigest_key"
  ON "DeletionOperation"("confirmationDigest");
CREATE INDEX "DeletionOperation_state_expiresAt_idx"
  ON "DeletionOperation"("state", "expiresAt");
CREATE INDEX "DeletionOperation_createdAt_idx"
  ON "DeletionOperation"("createdAt");

ALTER TABLE "DeletionOperation" ADD CONSTRAINT "DeletionOperation_digests_chk" CHECK (
  "sessionDigest" ~ '^[0-9a-f]{64}$'
  AND "confirmationDigest" ~ '^[0-9a-f]{64}$'
  AND "snapshotDigest" ~ '^[0-9a-f]{64}$'
);

-- ---------------------------------------------------------------------------
-- 6. Durable pending private-object removals
-- ---------------------------------------------------------------------------
-- `representationId` and `assetId` are historical record-only identifiers and
-- deliberately carry no foreign key, so deleting the parent cannot cascade
-- away cleanup intent.
CREATE TABLE "DeletionObject" (
  "id" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "uploadFileId" TEXT NOT NULL,
  "representationId" TEXT,
  "assetId" TEXT,
  "storeIdentity" TEXT NOT NULL,
  "blobPathname" TEXT NOT NULL,
  "expectedByteSize" BIGINT,
  "identityEvidence" JSONB,
  "state" "DeletionObjectState" NOT NULL DEFAULT 'PENDING',
  "leaseToken" TEXT,
  "leaseExpiresAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "errorCategory" TEXT,
  "verifiedMissingAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeletionObject_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeletionObject_uploadFileId_key"
  ON "DeletionObject"("uploadFileId");
CREATE UNIQUE INDEX "DeletionObject_storeIdentity_blobPathname_key"
  ON "DeletionObject"("storeIdentity", "blobPathname");
CREATE INDEX "DeletionObject_state_leaseExpiresAt_idx"
  ON "DeletionObject"("state", "leaseExpiresAt");
CREATE INDEX "DeletionObject_operationId_state_idx"
  ON "DeletionObject"("operationId", "state");

ALTER TABLE "DeletionObject"
  ADD CONSTRAINT "DeletionObject_operationId_fkey"
  FOREIGN KEY ("operationId") REFERENCES "DeletionOperation"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "DeletionObject" ADD CONSTRAINT "DeletionObject_attempts_min_chk" CHECK ("attempts" >= 0);
ALTER TABLE "DeletionObject" ADD CONSTRAINT "DeletionObject_expected_size_chk" CHECK ("expectedByteSize" IS NULL OR "expectedByteSize" > 0);
ALTER TABLE "DeletionObject" ADD CONSTRAINT "DeletionObject_store_path_nonempty_chk" CHECK (
  length("storeIdentity") > 0 AND length("blobPathname") > 0
);
ALTER TABLE "DeletionObject" ADD CONSTRAINT "DeletionObject_lease_pair_chk" CHECK (
  ("leaseToken" IS NULL AND "leaseExpiresAt" IS NULL)
  OR ("leaseToken" IS NOT NULL AND "leaseExpiresAt" IS NOT NULL)
);

-- ---------------------------------------------------------------------------
-- 7. Minimal deletion markers and seed-identity suppression
-- ---------------------------------------------------------------------------
CREATE TABLE "DeletionMarker" (
  "id" TEXT NOT NULL,
  "entityType" "EntityType" NOT NULL,
  "entityId" TEXT NOT NULL,
  "suppressionKey" TEXT,
  "operationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeletionMarker_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeletionMarker_entityType_entityId_key"
  ON "DeletionMarker"("entityType", "entityId");
CREATE UNIQUE INDEX "DeletionMarker_suppressionKey_key"
  ON "DeletionMarker"("suppressionKey");
CREATE INDEX "DeletionMarker_operationId_idx"
  ON "DeletionMarker"("operationId");

-- ---------------------------------------------------------------------------
-- 8. Durable password-attempt limiter
-- ---------------------------------------------------------------------------
CREATE TABLE "PasswordAttemptCounter" (
  "id" TEXT NOT NULL,
  "sessionDigest" CHAR(64),
  "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sessionFailureCount" INTEGER NOT NULL DEFAULT 0,
  "overallFailureCount" INTEGER NOT NULL DEFAULT 0,
  "lockedUntil" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PasswordAttemptCounter_pkey" PRIMARY KEY ("id")
);

INSERT INTO "PasswordAttemptCounter"
  ("id", "windowStartedAt", "sessionFailureCount", "overallFailureCount", "updatedAt")
VALUES ('global', CURRENT_TIMESTAMP, 0, 0, CURRENT_TIMESTAMP);

ALTER TABLE "PasswordAttemptCounter" ADD CONSTRAINT "PasswordAttemptCounter_counts_min_chk" CHECK (
  "sessionFailureCount" >= 0 AND "overallFailureCount" >= 0
);
