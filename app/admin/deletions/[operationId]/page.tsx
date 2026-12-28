import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/auth/boundaries";
import { SESSION_COOKIE_NAME, sessionDigestFor } from "@/lib/auth/session";
import { getDeletionOperation } from "@/lib/campaign";
import { getPrisma } from "@/lib/prisma";
import { DeletionCleanupButton } from "../../_components/deletion-cleanup";

export const dynamic = "force-dynamic";

const REGISTER_PATHS: Record<string, string> = {
  WORK_ITEM: "/admin/work-items",
  CANON_ENTRY: "/admin/canon",
  ASSET: "/admin/assets",
  WEBSITE: "/admin/websites",
  CONTENT_ITEM: "/admin/content",
  CONTACT: "/admin/contacts",
  CAMPAIGN_MEMORY: "/admin/memory",
};

/**
 * Post-deletion reconciliation page. It shows only what the confirming session
 * owns, and it never renders a private storage path: object identity stays
 * server-side, the browser sees counts, states and attempt categories.
 */
export default async function DeletionOperationPage(props: {
  params: Promise<{ operationId: string }>;
}) {
  await requireAdminPage();
  const { operationId } = await props.params;

  const cookieStore = await cookies();
  const sessionDigest = sessionDigestFor(cookieStore.get(SESSION_COOKIE_NAME)?.value);
  if (sessionDigest === null) notFound();

  const operationResult = await getDeletionOperation({ operationId }, sessionDigest);
  if (!operationResult.ok) notFound();
  const operation = operationResult.data;

  const prisma = getPrisma();
  const [objects, pendingCount] = await Promise.all([
    prisma.deletionObject.findMany({
      where: { operationId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        representationId: true,
        assetId: true,
        state: true,
        attempts: true,
        errorCategory: true,
        verifiedMissingAt: true,
      },
    }),
    prisma.deletionObject.count({ where: { operationId, state: { not: "VERIFIED" } } }),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="flex flex-col gap-2 border-b-2 border-ink pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-heading text-xs font-bold uppercase tracking-wider text-rejection-red">
            Deletion operation
          </p>
          <h1 className="font-heading text-3xl font-black uppercase tracking-tight">
            {operation.state}
          </h1>
          <p className="font-mono text-xs text-ink/60">{operation.operationId}</p>
        </div>
        <Link
          href="/admin"
          className="text-xs font-bold uppercase tracking-wider text-ink/70 hover:text-ink"
        >
          &larr; Dashboard
        </Link>
      </div>

      <section className="border-2 border-ink bg-paper p-6 shadow-[4px_4px_0px_0px_rgba(13,13,13,1)]">
        <h2 className="font-heading text-sm font-black uppercase tracking-wider">
          Database deletion
        </h2>
        <dl className="mt-3 grid gap-2 font-sans text-xs sm:grid-cols-2">
          <div>
            <dt className="font-bold uppercase tracking-wide text-ink/60">Records removed</dt>
            <dd className="font-mono">{operation.removedTargets}</dd>
          </div>
          <div>
            <dt className="font-bold uppercase tracking-wide text-ink/60">Files removed</dt>
            <dd className="font-mono">{operation.removedFiles}</dd>
          </div>
          <div>
            <dt className="font-bold uppercase tracking-wide text-ink/60">Committed</dt>
            <dd className="font-mono">{operation.committedAt ?? "not committed"}</dd>
          </div>
          <div>
            <dt className="font-bold uppercase tracking-wide text-ink/60">Pending cleanup</dt>
            <dd className="font-mono">{pendingCount}</dd>
          </div>
        </dl>
        <p className="mt-3 font-sans text-xs text-ink/70">
          Committed deletions are final. Activity and audit history stay in the database and the
          deleted identifiers are never reused.
        </p>
      </section>

      <section className="border-2 border-ink bg-paper p-6">
        <h2 className="font-heading text-sm font-black uppercase tracking-wider">
          Private object cleanup
        </h2>
        {objects.length === 0 ? (
          <p className="mt-2 font-sans text-xs text-ink/70">
            This operation has no private stored objects to remove.
          </p>
        ) : (
          <table className="mt-3 w-full border-collapse font-mono text-[11px]">
            <thead>
              <tr className="border-b border-ink/30 text-left">
                <th className="py-1 pr-2">Object</th>
                <th className="py-1 pr-2">State</th>
                <th className="py-1 pr-2">Attempts</th>
                <th className="py-1">Note</th>
              </tr>
            </thead>
            <tbody>
              {objects.map((object) => (
                <tr key={object.id} className="border-b border-ink/10">
                  <td className="py-1 pr-2">{object.representationId ?? object.id}</td>
                  <td className="py-1 pr-2">{object.state}</td>
                  <td className="py-1 pr-2">{object.attempts}</td>
                  <td className="py-1">
                    {object.state === "VERIFIED"
                      ? `confirmed gone${object.verifiedMissingAt ? ` ${object.verifiedMissingAt.toISOString()}` : ""}`
                      : (object.errorCategory ?? "pending")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {operation.state === "COMMITTED" && pendingCount > 0 ? (
          <div className="mt-4">
            <DeletionCleanupButton operationId={operation.operationId} remaining={pendingCount} />
          </div>
        ) : null}
      </section>

      <nav className="flex flex-wrap gap-3">
        {Object.entries(REGISTER_PATHS).map(([type, href]) => (
          <Link
            key={type}
            href={href}
            className="border border-ink px-3 py-1 font-heading text-[10px] font-bold uppercase tracking-wide hover:bg-cream"
          >
            {type.replace("_", " ")}
          </Link>
        ))}
      </nav>
    </div>
  );
}
