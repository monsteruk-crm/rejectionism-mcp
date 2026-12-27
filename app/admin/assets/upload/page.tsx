import { requireAdminPage } from "@/lib/auth/boundaries";
import Link from "next/link";
import { AdminAssetUpload } from "../_components/asset-upload";
import { listAdminUploadSessions } from "@/lib/campaign/admin-upload-sessions";
import { getAssetById } from "@/lib/campaign";
import { AdminSessionHistory } from "./_components/session-history";

export const dynamic = "force-dynamic";

export default async function AdminAssetUploadPage(props: {
  searchParams: Promise<{
    requestId?: string;
    offset?: string;
    assetId?: string;
    revisionId?: string;
  }>;
}) {
  await requireAdminPage();
  const searchParams = await props.searchParams;
  const requestId = searchParams.requestId;
  const offset = searchParams.offset ? Math.max(0, parseInt(searchParams.offset, 10) || 0) : 0;

  // Revision-scoped entry point ("Add format or size" on an asset revision).
  // Both IDs are captured together; the upload session service re-validates that
  // the revision belongs to the asset, so a tampered link cannot retarget.
  const initialAssetId = searchParams.assetId?.trim() || null;
  const initialRevisionId = searchParams.revisionId?.trim() || null;
  let initialTarget: {
    assetId: string;
    revisionId: string;
    assetLabel: string;
    revisionLabel: string;
  } | null = null;
  if (initialAssetId && initialRevisionId) {
    const assetRes = await getAssetById(initialAssetId);
    if (assetRes.ok) {
      const revision = assetRes.data.revisions.find((item) => item.id === initialRevisionId);
      if (revision) {
        initialTarget = {
          assetId: assetRes.data.id,
          revisionId: revision.id,
          assetLabel: assetRes.data.name,
          revisionLabel: `Revision ${revision.revisionNumber}${revision.label ? ` — ${revision.label}` : ""}`,
        };
      }
    }
  }

  if (
    (searchParams.assetId !== undefined || searchParams.revisionId !== undefined) &&
    (!initialTarget || requestId)
  ) {
    return (
      <p role="alert">
        Cannot confirm the target revision.{" "}
        <Link href="/admin/assets">Choose the artwork again</Link>
      </p>
    );
  }

  const sessionsRes = await listAdminUploadSessions({ limit: 10, offset });
  const sessions = sessionsRes.ok ? sessionsRes.data.items : [];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col gap-2 border-b-2 border-ink pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-heading text-xs font-bold uppercase tracking-wider text-rejection-red">
            Artwork Ingestion & Multi-File Transfer
          </p>
          <h1 className="font-heading text-4xl font-black uppercase tracking-tight">
            Admin Bulk Upload
          </h1>
        </div>
        <div className="flex items-center gap-4">
          <Link
            href="/admin/assets"
            className="text-xs font-bold uppercase tracking-wider text-ink/70 hover:text-ink"
          >
            &larr; Asset Library
          </Link>
          <Link
            href="/admin/upload-links"
            className="text-xs font-bold uppercase tracking-wider text-ink/70 hover:text-ink"
          >
            Contributor Links
          </Link>
        </div>
      </div>

      <AdminAssetUpload
        key={requestId ?? initialTarget?.revisionId ?? "new"}
        initialRequestId={requestId}
        initialTarget={initialTarget}
      />

      <AdminSessionHistory sessions={sessions} currentRequestId={requestId} />
    </div>
  );
}
