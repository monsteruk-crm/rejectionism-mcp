-- Optional vector-master designation for AssetRepresentation (asset formats addendum).
--
-- One revision may designate at most one representation as its vector master,
-- independently of `isPrimary`. The flag is additive and defaults to false, so
-- every pre-existing row, input and API shape stays valid, and nothing is
-- inferred or backfilled (an existing SVG is not automatically a master).
--
-- Rollout prerequisite: this migration must be applied before a server built
-- from the matching Prisma client serves asset reads, because asset queries now
-- select the new column. Never enable those reads against an unmigrated server.

ALTER TABLE "AssetRepresentation" ADD COLUMN "isVectorMaster" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "AssetRepresentation_assetRevisionId_isVectorMaster_idx"
  ON "AssetRepresentation"("assetRevisionId", "isVectorMaster");

CREATE UNIQUE INDEX "AssetRepresentation_one_vector_master_per_revision"
  ON "AssetRepresentation"("assetRevisionId")
  WHERE "isVectorMaster" = true;
