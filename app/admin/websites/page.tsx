import { requireAdminPage } from "@/lib/auth/boundaries";
import Link from "next/link";
import { AdminServiceError } from "../_components/service-error";
import { listWebsites } from "@/lib/campaign";
import { StatusBadge } from "../_components/badge";
import { CreateWebsiteForm } from "../_components/forms/website-form";
import { Pagination } from "../_components/pagination";
import { ScopeTabs } from "../_components/scope-tabs";
import { SelectionScope, RowSelect, SelectionBar } from "../_components/selection";
import { LifecycleButton } from "../_components/lifecycle-button";
import { archiveEntityAction, restoreEntityAction } from "../lifecycle-actions";
import { parseUiScope, selectionScopeKey } from "@/lib/admin/scope";

export const dynamic = "force-dynamic";

export default async function WebsitesListPage(props: {
  searchParams: Promise<{ offset?: string; scope?: string }>;
}) {
  await requireAdminPage();
  const searchParams = await props.searchParams;
  const offset = searchParams.offset ? Math.max(0, parseInt(searchParams.offset, 10) || 0) : 0;
  const scope = parseUiScope(searchParams.scope);

  const [result, currentTab, archivedTab, allTab] = await Promise.all([
    listWebsites({ scope, limit: 25, offset }),
    listWebsites({ scope: "current", limit: 1, offset: 0 }),
    listWebsites({ scope: "archived", limit: 1, offset: 0 }),
    listWebsites({ scope: "all", limit: 1, offset: 0 }),
  ]);
  const counts = {
    current: currentTab.ok ? currentTab.data.total : 0,
    archived: archivedTab.ok ? archivedTab.data.total : 0,
    all: allTab.ok ? allTab.data.total : 0,
  };
  const websites = result.ok ? result.data.items : [];
  const total = result.ok ? result.data.total : 0;

  return (
    <div className="space-y-8">
      <SelectionScope scopeKey={selectionScopeKey("websites", { scope })} />
      <div className="flex flex-col gap-2 border-b-2 border-ink pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-heading text-xs font-bold uppercase tracking-wider text-rejection-red">
            Domain Infrastructure
          </p>
          <h1 className="font-heading text-4xl font-black uppercase tracking-tight">
            Websites & Domains ({result.ok ? websites.length : "Unavailable"})
          </h1>
        </div>
        <Link
          href="/admin"
          className="text-xs font-bold uppercase tracking-wider text-ink/70 hover:text-ink"
        >
          &larr; Back to Dashboard
        </Link>
      </div>

      {!result.ok && <AdminServiceError error={result.error} />}

      <ScopeTabs basePath="/admin/websites" scope={scope} counts={counts} />

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Websites List */}
        <div className="border-2 border-ink bg-paper p-6 shadow-[4px_4px_0px_0px_rgba(13,13,13,1)] lg:col-span-2">
          {!result.ok ? (
            <p className="text-xs font-bold text-rejection-red">Register unavailable.</p>
          ) : websites.length === 0 ? (
            <p className="text-xs italic text-ink/70">No websites registered yet.</p>
          ) : (
            <ul className="divide-y divide-ink/15">
              {websites.map((site) => (
                <li key={site.id} className="py-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-2">
                      <span className="pt-1">
                        <RowSelect
                          target={{
                            entityType: "WEBSITE",
                            id: site.id,
                            version: site.version,
                            label: site.domain,
                            archived: site.archivedAt !== null,
                          }}
                        />
                      </span>
                      <div>
                        <div className="flex items-center gap-2">
                          <Link
                            href={`/admin/websites/${site.id}`}
                            className="font-mono text-base font-bold text-ink hover:text-rejection-red"
                          >
                            {site.domain}
                          </Link>
                          <StatusBadge status={site.status} />
                        </div>
                        <p className="mt-1 font-heading text-sm font-bold text-ink/90">
                          {site.name}
                        </p>
                        <p className="mt-1 text-xs text-ink/80">{site.purpose}</p>
                        {site.notes && (
                          <p className="mt-1 font-mono text-[11px] text-rejection-red">
                            {site.notes}
                          </p>
                        )}
                        {(site.deploymentUrl || site.repositoryUrl) && (
                          <div className="mt-2 flex flex-wrap gap-4 text-xs font-mono">
                            {site.deploymentUrl && (
                              <a
                                href={site.deploymentUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-rejection-red underline"
                              >
                                Deployment: {site.deploymentUrl}
                              </a>
                            )}
                            {site.repositoryUrl && (
                              <a
                                href={site.repositoryUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-ink/80 underline"
                              >
                                Repo: {site.repositoryUrl}
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-start gap-2 self-start">
                      {site.archivedAt === null ? (
                        <Link
                          href={`/admin/websites/${site.id}`}
                          className="border border-ink bg-cream px-3 py-1 font-heading text-xs font-bold uppercase hover:bg-ink hover:text-cream"
                        >
                          Edit Configuration
                        </Link>
                      ) : null}
                      <LifecycleButton
                        action={
                          site.archivedAt === null ? archiveEntityAction : restoreEntityAction
                        }
                        entityType="WEBSITE"
                        id={site.id}
                        expectedVersion={site.version}
                        mode={site.archivedAt === null ? "archive" : "restore"}
                        recordLabel={site.domain}
                        compact
                      />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {result.ok && (
            <div className="mt-4 border-t border-ink/20 pt-4">
              <Pagination
                total={total}
                limit={25}
                offset={offset}
                basePath="/admin/websites"
                searchParams={searchParams}
              />
            </div>
          )}
        </div>

        {/* Register Website Form */}
        <CreateWebsiteForm />
      </div>

      <SelectionBar scope={scope} />
    </div>
  );
}
