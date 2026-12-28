import { requireAdminPage } from "@/lib/auth/boundaries";
import Link from "next/link";
import { AdminServiceError } from "../../_components/service-error";
import { ArchivedBanner } from "../../_components/scope-tabs";
import { LifecycleButton } from "../../_components/lifecycle-button";
import { DeletionPanel } from "../../_components/deletion-panel";
import { archiveEntityAction, restoreEntityAction } from "../../lifecycle-actions";
import { notFound } from "next/navigation";
import { getContentItemById, getRelationships } from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";
import { StatusBadge } from "../../_components/badge";
import { EntityConnections } from "../../_components/entity-connections";
import { EditContentForm } from "../../_components/forms/content-form";

export const dynamic = "force-dynamic";

export default async function EditContentItemPage(props: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const params = await props.params;
  const prisma = getPrisma();

  const [result, tagRows, relRes] = await Promise.all([
    getContentItemById(params.id),
    prisma.entityTag.findMany({
      where: { entityType: "CONTENT_ITEM", entityId: params.id },
      include: { tag: true },
      orderBy: { tag: { slug: "asc" } },
    }),
    getRelationships({
      entityType: "CONTENT_ITEM",
      entityId: params.id,
      direction: "both",
      limit: 50,
    }),
  ]);

  if (!result.ok) {
    if (result.error.code === "NOT_FOUND") {
      notFound();
    }

    return <AdminServiceError error={result.error} />;
  }

  const content = result.data;
  const scheduledDateVal = content.scheduledFor ? content.scheduledFor.slice(0, 10) : "";
  const tags = tagRows.map((r) => ({
    id: r.tag.id,
    name: r.tag.name,
    slug: r.tag.slug,
    createdAt: r.tag.createdAt.toISOString(),
  }));
  const relationships = relRes.ok ? relRes.data.items : [];

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <div className="flex flex-col gap-2 border-b-2 border-ink pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-heading text-xs font-bold uppercase tracking-wider text-rejection-red">
            Edit Content // ID: {content.id}
          </p>
          <h1 className="font-heading text-3xl font-black uppercase tracking-tight">
            {content.title}
          </h1>
        </div>
        <Link
          href="/admin/content"
          className="text-xs font-bold uppercase tracking-wider text-ink/70 hover:text-ink"
        >
          &larr; All Content
        </Link>
      </div>

      <div className="border-2 border-ink bg-paper p-6 shadow-[4px_4px_0px_0px_rgba(13,13,13,1)]">
        <div className="mb-6 flex items-center justify-between border-b border-ink/20 pb-3">
          <div className="flex items-center gap-2">
            <StatusBadge status={content.status} />
            <span className="font-mono text-xs text-ink/70">
              {content.format}
              {" // "}
              {content.channel}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-ink/70">Version {content.version}</span>
            <LifecycleButton
              action={content.archivedAt === null ? archiveEntityAction : restoreEntityAction}
              entityType="CONTENT_ITEM"
              id={content.id}
              expectedVersion={content.version}
              mode={content.archivedAt === null ? "archive" : "restore"}
              recordLabel={content.title}
              returnPath="/admin/content"
              compact
            />
          </div>
        </div>

        {content.archivedAt !== null ? (
          <div className="space-y-4">
            <ArchivedBanner recordLabel={content.title} href="/admin/content" />
            <p className="font-sans text-xs italic text-ink/70">
              Editing, new links and new files are blocked while this record is archived. Restore it
              above to edit again.
            </p>
          </div>
        ) : (
          <EditContentForm content={content} />
        )}
      </div>

      {/* Entity Connections */}
      <DeletionPanel
        entityType="CONTENT_ITEM"
        id={content.id}
        expectedVersion={content.version}
        recordLabel={content.title}
        returnHref="/admin/content"
        available={content.archivedAt !== null}
      />

      <EntityConnections
        entityType="CONTENT_ITEM"
        entityId={content.id}
        tags={tags}
        relationships={relationships}
        currentHref={`/admin/content/${content.id}`}
      />
    </div>
  );
}
