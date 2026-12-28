"use client";

import { useActionState } from "react";
import type { ActionResult } from "@/lib/admin/action-result";
import { retryDeletionCleanupAction } from "@/app/admin/deletion-actions";

/**
 * Idempotent cleanup retry for a committed deletion. Each click claims the
 * next slice of pending private objects under a short lease; already-verified
 * objects are never reprocessed and repeated retries are safe.
 */
export function DeletionCleanupButton({
  operationId,
  remaining,
}: {
  operationId: string;
  remaining: number;
}) {
  const [state, formAction, pending] = useActionState(
    retryDeletionCleanupAction,
    null as ActionResult<{ remaining: number; processed: number }> | null,
  );

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="operationId" value={operationId} />
      <button
        type="submit"
        disabled={pending}
        className="border-2 border-ink bg-ink px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream hover:bg-rejection-red disabled:opacity-50"
      >
        {pending ? "Checking private files…" : `Retry private-file cleanup (${remaining} pending)`}
      </button>
      {state && !state.ok ? (
        <p role="alert" className="font-sans text-xs font-bold text-rejection-red">
          {state.error}
        </p>
      ) : null}
      {state && state.ok ? (
        <p role="status" className="font-sans text-xs text-ink/80">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
