"use client";

import { useActionState } from "react";
import type { ActionResult } from "@/lib/admin/action-result";

type LifecycleAction = (
  prevState: ActionResult | null,
  formData: FormData,
) => Promise<ActionResult>;

export interface LifecycleButtonProps {
  action: LifecycleAction;
  entityType: string;
  id: string;
  expectedVersion: number;
  mode: "archive" | "restore";
  recordLabel: string;
  returnPath?: string;
  compact?: boolean;
}

/**
 * One accessible Archive/Restore control shared by lists and detail pages.
 * Archive sits away from Save, never nests inside another form, shows a
 * confirmation naming the record and its effects, disables while pending, and
 * surfaces conflicts without discarding the page's draft state.
 */
export function LifecycleButton({
  action,
  entityType,
  id,
  expectedVersion,
  mode,
  recordLabel,
  returnPath,
  compact = false,
}: LifecycleButtonProps) {
  const [state, formAction, pending] = useActionState(action, null);
  const isArchive = mode === "archive";

  return (
    <form
      action={formAction}
      className={compact ? "inline-block" : "space-y-2"}
      onSubmit={(event) => {
        const message = isArchive
          ? `Archive "${recordLabel}"?\n\nIt will disappear from current lists, search and agent context. Its workflow status, keys, links and files stay unchanged. You can Restore it later.`
          : `Restore "${recordLabel}" to the current registers?`;
        if (!window.confirm(message)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="entityType" value={entityType} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="expectedVersion" value={expectedVersion} />
      {returnPath ? <input type="hidden" name="returnPath" value={returnPath} /> : null}
      <button
        type="submit"
        disabled={pending}
        className={
          compact
            ? "border border-ink/40 bg-cream px-2 py-1 font-heading text-[10px] font-bold uppercase tracking-wide hover:border-ink disabled:opacity-50"
            : isArchive
              ? "border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide hover:bg-cream disabled:opacity-50"
              : "border-2 border-ink bg-ink px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream hover:bg-ink/90 disabled:opacity-50"
        }
      >
        {pending ? "Working…" : isArchive ? "Archive" : "Restore"}
      </button>
      {state && !state.ok ? (
        <p role="alert" className="font-sans text-[11px] font-bold text-rejection-red">
          {state.error}
        </p>
      ) : null}
      {state && state.ok && !compact ? (
        <p role="status" className="font-sans text-[11px] text-ink/70">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
