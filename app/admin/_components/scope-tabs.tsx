import Link from "next/link";

export type LifecycleScope = "current" | "archived" | "all";

export interface ScopeTabsProps {
  basePath: string;
  scope: LifecycleScope;
  counts: { current: number; archived: number; all: number };
  /** Current filters other than scope and offset; values are preserved exactly. */
  filters?: Record<string, string | undefined>;
}

function buildHref(
  basePath: string,
  filters: Record<string, string | undefined>,
  scope: LifecycleScope,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === "scope" || key === "offset") continue;
    if (value !== undefined && value !== "") params.set(key, value);
  }
  if (scope !== "current") params.set("scope", scope);
  const qs = params.toString();
  return qs.length > 0 ? `${basePath}?${qs}` : basePath;
}

/**
 * Shareable Current / Archived / All filter for a register. Changing scope
 * resets pagination and preserves the other filters. Counts are computed by
 * the page with identical non-scope filters.
 */
export function ScopeTabs({ basePath, scope, counts, filters = {} }: ScopeTabsProps) {
  const tabs: Array<{ value: LifecycleScope; label: string; count: number }> = [
    { value: "current", label: "Current", count: counts.current },
    { value: "archived", label: "Archived", count: counts.archived },
    { value: "all", label: "All", count: counts.all },
  ];

  return (
    <nav
      aria-label="Record lifecycle scope"
      className="flex flex-wrap items-center gap-2 border-2 border-ink bg-paper p-3 font-heading text-xs uppercase"
    >
      <span className="font-bold">Lifecycle:</span>
      {tabs.map((tab) => {
        const active = scope === tab.value;
        return (
          <Link
            key={tab.value}
            href={buildHref(basePath, filters, tab.value)}
            aria-current={active ? "page" : undefined}
            className={`border px-3 py-1 font-bold ${
              active
                ? "border-ink bg-ink text-cream"
                : "border-ink/30 bg-cream text-ink hover:border-ink"
            }`}
          >
            {tab.label} ({tab.count})
          </Link>
        );
      })}
    </nav>
  );
}

export function ArchivedBanner({ recordLabel, href }: { recordLabel: string; href: string }) {
  return (
    <div
      role="status"
      className="border-2 border-rejection-red bg-paper p-4 text-xs font-bold uppercase tracking-wide text-rejection-red"
    >
      ARCHIVED — {recordLabel} is hidden from current lists, search and agent context. Restore it to
      edit again.{" "}
      <Link className="underline" href={href}>
        Back to the filtered list
      </Link>
    </div>
  );
}
