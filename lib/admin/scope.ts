export type UiScope = "current" | "archived" | "all";

export function parseUiScope(value: string | undefined): UiScope {
  return value === "archived" || value === "all" ? value : "current";
}

/**
 * Selection identity excludes pagination: moving between pages of the same
 * register, query, filters and scope keeps the explicit selection. Any other
 * change clears it.
 */
export function selectionScopeKey(
  register: string,
  params: Record<string, string | undefined>,
): string {
  const entries = Object.entries(params)
    .filter(([key, value]) => key !== "offset" && value !== undefined && value !== "")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`);
  return [register, ...entries].join("&");
}
