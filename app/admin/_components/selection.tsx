"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ActionResult } from "@/lib/admin/action-result";
import { archiveManyAction, restoreManyAction } from "../lifecycle-actions";

export type SelectionEntityType =
  "WORK_ITEM" | "CANON_ENTRY" | "ASSET" | "WEBSITE" | "CONTENT_ITEM" | "CONTACT";

export interface SelectionTarget {
  entityType: SelectionEntityType;
  id: string;
  version: number;
  label: string;
  archived: boolean;
}

interface SelectionContextValue {
  selected: Record<string, SelectionTarget>;
  toggle: (target: SelectionTarget) => void;
  remove: (target: SelectionTarget) => void;
  clear: () => void;
  isSelected: (target: SelectionTarget) => boolean;
  setScopeKey: (key: string) => void;
}

const SelectionContext = createContext<SelectionContextValue | null>(null);

function targetKey(target: { entityType: string; id: string }): string {
  return `${target.entityType}:${target.id}`;
}

/**
 * One explicit selection owner for the whole Admin area. Living in the Admin
 * layout keeps the selection alive across pagination on the same register and
 * clears it whenever the register, query, filters or scope change. Nothing is
 * written to browser storage; only typed IDs, observed versions and labels are
 * kept in memory, and the server revalidates everything.
 */
export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<Record<string, SelectionTarget>>({});
  const [scopeKey, setScopeKeyState] = useState<string | null>(null);
  const previousScope = useRef<string | null>(null);

  useEffect(() => {
    if (previousScope.current !== null && previousScope.current !== scopeKey) {
      setSelected({});
    }
    previousScope.current = scopeKey;
  }, [scopeKey]);

  const value = useMemo<SelectionContextValue>(
    () => ({
      selected,
      toggle: (target) =>
        setSelected((current) => {
          const key = targetKey(target);
          if (current[key]) {
            const next = { ...current };
            delete next[key];
            return next;
          }
          return { ...current, [key]: target };
        }),
      remove: (target) =>
        setSelected((current) => {
          const next = { ...current };
          delete next[targetKey(target)];
          return next;
        }),
      clear: () => setSelected({}),
      isSelected: (target) => Boolean(selected[targetKey(target)]),
      setScopeKey: (key) => setScopeKeyState(key),
    }),
    [selected],
  );

  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

function useSelection(): SelectionContextValue {
  const ctx = useContext(SelectionContext);
  if (!ctx) {
    throw new Error("Selection components must be rendered inside SelectionProvider.");
  }
  return ctx;
}

/** Registers the current register/query/filter/scope key; page changes excluded. */
export function SelectionScope({ scopeKey }: { scopeKey: string }) {
  const { setScopeKey } = useSelection();
  useEffect(() => {
    setScopeKey(scopeKey);
  }, [scopeKey, setScopeKey]);
  return null;
}

export function RowSelect({ target }: { target: SelectionTarget }) {
  const { isSelected, toggle } = useSelection();
  return (
    <input
      type="checkbox"
      className="h-4 w-4 accent-ink"
      aria-label={`Select ${target.entityType.toLowerCase().replace(/_/g, " ")} ${target.label}`}
      checked={isSelected(target)}
      onChange={() => toggle(target)}
    />
  );
}

export function ClearSelectionButton() {
  const { selected, clear } = useSelection();
  const count = Object.keys(selected).length;
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={clear}
      className="border border-ink/40 bg-cream px-3 py-1 font-heading text-[10px] font-bold uppercase tracking-wide hover:border-ink"
    >
      Clear selection ({count})
    </button>
  );
}

function stateMessage(state: ActionResult | null): { error?: string; message?: string } {
  if (!state) return {};
  return state.ok ? { message: state.message } : { error: state.error };
}

/**
 * Sticky bulk bar. It submits only the explicit typed IDs shown here, never a
 * query, prefix, wildcard or tag. Archive and restore are offered separately
 * with an ineligibility reason; blocked items are removed explicitly, never
 * silently filtered.
 */
export function SelectionBar({ scope }: { scope: "current" | "archived" | "all" }) {
  const { selected, remove, clear } = useSelection();
  const [archiveState, archiveAction, archivePending] = useActionState(archiveManyAction, null);
  const [restoreState, restoreAction, restorePending] = useActionState(restoreManyAction, null);

  const targets = Object.values(selected).sort((a, b) => targetKey(a).localeCompare(targetKey(b)));
  const counts = new Map<SelectionEntityType, number>();
  for (const target of targets) {
    counts.set(target.entityType, (counts.get(target.entityType) ?? 0) + 1);
  }
  const anyCurrent = targets.some((t) => !t.archived);
  const anyArchived = targets.some((t) => t.archived);
  const payload = JSON.stringify(
    targets.map((t) => ({ entityType: t.entityType, id: t.id, expectedVersion: t.version })),
  );
  const archiveBlocked = scope === "archived" || anyArchived;
  const restoreBlocked = scope === "current" || anyCurrent;
  const archive = stateMessage(archiveState);
  const restore = stateMessage(restoreState);

  if (targets.length === 0) return null;

  return (
    <div className="sticky bottom-0 z-20 border-2 border-ink bg-paper p-4 shadow-[0_-4px_0px_0px_rgba(13,13,13,1)]">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-heading text-xs font-bold uppercase tracking-wide">
          Selected {targets.length}
        </p>
        <p className="font-sans text-[11px] text-ink/70">
          {[...counts.entries()]
            .map(([type, count]) => `${count} ${type.toLowerCase().replace(/_/g, " ")}`)
            .join(" · ")}
        </p>
        <button
          type="button"
          onClick={clear}
          className="border border-ink/40 bg-cream px-3 py-1 font-heading text-[10px] font-bold uppercase tracking-wide hover:border-ink"
        >
          Clear selection
        </button>
      </div>

      <ul className="mt-2 max-h-28 overflow-y-auto font-sans text-[11px]">
        {targets.map((target) => (
          <li
            key={targetKey(target)}
            className="flex items-center justify-between gap-2 border-b border-ink/10 py-1"
          >
            <span>
              {target.label}{" "}
              <span className="text-ink/50">
                ({target.entityType.toLowerCase().replace(/_/g, " ")} · v{target.version}
                {target.archived ? " · archived" : ""})
              </span>
            </span>
            <button
              type="button"
              onClick={() => remove(target)}
              className="text-[10px] font-bold uppercase text-rejection-red underline"
              aria-label={`Remove ${target.label} from selection`}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap gap-3">
        <form action={archiveAction}>
          <input type="hidden" name="targets" value={payload} />
          <button
            type="submit"
            disabled={archivePending || archiveBlocked}
            title={
              archiveBlocked
                ? "Archive needs current records only. Remove archived rows or switch scope."
                : "Archive every explicitly selected current record"
            }
            className="border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide hover:bg-cream disabled:cursor-not-allowed disabled:opacity-40"
          >
            {archivePending ? "Archiving…" : "Archive selection"}
          </button>
        </form>
        <form action={restoreAction}>
          <input type="hidden" name="targets" value={payload} />
          <button
            type="submit"
            disabled={restorePending || restoreBlocked}
            title={
              restoreBlocked
                ? "Restore needs archived records only. Remove current rows or switch scope."
                : "Restore every explicitly selected archived record"
            }
            className="border-2 border-ink bg-ink px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream hover:bg-ink/90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {restorePending ? "Restoring…" : "Restore selection"}
          </button>
        </form>
      </div>
      {archiveBlocked || restoreBlocked ? (
        <p className="mt-2 font-sans text-[11px] text-ink/60">
          Archive applies to current records only; Restore applies to archived records only. Remove
          the ineligible rows and review the new set — nothing is processed as a hidden subset.
        </p>
      ) : null}
      {archive.error ? (
        <p role="alert" className="mt-2 font-sans text-[11px] font-bold text-rejection-red">
          {archive.error}
        </p>
      ) : null}
      {archive.message ? <p className="mt-2 font-sans text-[11px]">{archive.message}</p> : null}
      {restore.error ? (
        <p role="alert" className="mt-2 font-sans text-[11px] font-bold text-rejection-red">
          {restore.error}
        </p>
      ) : null}
      {restore.message ? <p className="mt-2 font-sans text-[11px]">{restore.message}</p> : null}
    </div>
  );
}
