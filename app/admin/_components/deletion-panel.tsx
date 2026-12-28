"use client";

import { useActionState, useEffect, useState } from "react";
import type { ActionResult } from "@/lib/admin/action-result";
import type {
  DeletionEntityType,
  DeletionOperationResultDto,
  DeletionPreviewDto,
} from "@/lib/campaign/deletion-schemas";
import {
  cancelDeletionAction,
  confirmDeletionAction,
  previewDeletionAction,
} from "@/app/admin/deletion-actions";

export interface DeletionPanelProps {
  entityType: DeletionEntityType;
  id: string;
  expectedVersion: number;
  recordLabel: string;
  returnHref: string;
  available: boolean;
  unavailableReason?: string;
}

/**
 * Human-only permanent deletion (ADR 0008).
 *
 * Three explicit stages: request -> review -> committed result. The review is
 * server-derived and read-only; confirmation requires the exact phrase, the
 * Admin password, an agreement to every listed effect, and a single-use proof
 * bound to this session and expiring in five minutes. There is no Undo, no MCP
 * route, and no shortcut that bypasses this panel.
 */
export function DeletionPanel({
  entityType,
  id,
  expectedVersion,
  recordLabel,
  returnHref,
  available,
  unavailableReason,
}: DeletionPanelProps) {
  const [previewState, previewAction, previewPending] = useActionState(
    previewDeletionAction,
    null as ActionResult<DeletionPreviewDto> | null,
  );

  const [dismissed, setDismissed] = useState<DeletionPreviewDto | null>(null);
  if (!available) {
    return (
      <section aria-labelledby="deletion-heading" className="border-2 border-ink/30 bg-paper p-6">
        <h2
          id="deletion-heading"
          className="font-heading text-sm font-black uppercase tracking-wider text-ink/70"
        >
          Permanent deletion
        </h2>
        <p className="mt-2 font-sans text-xs text-ink/70">
          {unavailableReason ??
            "Permanent deletion is only available for archived records. Archive this record first; nothing is deleted by archiving."}
        </p>
      </section>
    );
  }

  if (previewState?.ok && previewState.data !== dismissed) {
    return (
      <DeletionReview
        onDismiss={() => setDismissed(previewState.data)}
        preview={previewState.data}
        recordLabel={recordLabel}
        returnHref={returnHref}
      />
    );
  }

  return (
    <section
      aria-labelledby="deletion-heading"
      className="border-2 border-rejection-red bg-paper p-6 shadow-[4px_4px_0px_0px_rgba(200,16,46,1)]"
    >
      <h2
        id="deletion-heading"
        className="font-heading text-sm font-black uppercase tracking-wider text-rejection-red"
      >
        Danger zone // permanent deletion
      </h2>
      <p className="mt-2 max-w-prose font-sans text-sm text-ink">
        Permanently deleting <strong>{recordLabel}</strong> removes the record, its revisions, its
        representations and its private stored files. Activity history, tags and deletion markers
        are retained. There is no Undo.
      </p>
      <p className="mt-2 max-w-prose font-sans text-xs text-ink/70">
        This next step only prepares a review. Nothing is deleted until you confirm with the exact
        phrase and the Admin password.
      </p>

      <form action={previewAction} className="mt-4">
        <input type="hidden" name="entityType" value={entityType} />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="expectedVersion" value={expectedVersion} />
        <button
          type="submit"
          disabled={previewPending}
          className="border-2 border-rejection-red bg-rejection-red px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream hover:bg-blood-red disabled:opacity-50"
        >
          {previewPending ? "Preparing review…" : "Review permanent deletion…"}
        </button>
      </form>

      {previewState && !previewState.ok ? (
        <p role="alert" className="mt-3 font-sans text-xs font-bold text-rejection-red">
          {previewState.error}
        </p>
      ) : null}
    </section>
  );
}

function DeletionReview({
  onDismiss,
  preview,
  recordLabel,
  returnHref,
}: {
  onDismiss: () => void;
  preview: DeletionPreviewDto;
  recordLabel: string;
  returnHref: string;
}) {
  const [confirmState, confirmAction, confirmPending] = useActionState(
    confirmDeletionAction,
    null as ActionResult<DeletionOperationResultDto> | null,
  );
  const [cancelState, cancelAction, cancelPending] = useActionState(
    cancelDeletionAction,
    null as ActionResult<{ operationId: string; state: "CANCELLED" | "COMMITTED" }> | null,
  );

  if (confirmState?.ok) {
    return <DeletionResult result={confirmState.data} returnHref={returnHref} />;
  }

  if (cancelState?.ok) {
    return (
      <section role="status" className="space-y-3 border-2 border-ink bg-paper p-6">
        <h2 className="font-heading text-sm font-black uppercase tracking-wider">
          Review cancelled
        </h2>
        <p className="font-sans text-xs">{cancelState.message}</p>
        <a
          href={returnHref}
          className="inline-block border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide hover:bg-cream"
        >
          Back to register
        </a>
      </section>
    );
  }

  const targetCount = preview.targets.length;
  const phrase = targetCount === 1 ? "DELETE" : `DELETE ${targetCount}`;

  return (
    <section
      aria-labelledby="deletion-review-heading"
      className="space-y-4 border-2 border-rejection-red bg-paper p-6 shadow-[4px_4px_0px_0px_rgba(200,16,46,1)]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-rejection-red/30 pb-3">
        <h2
          id="deletion-review-heading"
          className="font-heading text-sm font-black uppercase tracking-wider text-rejection-red"
        >
          Review // irreversible deletion of {recordLabel}
        </h2>
        <ExpiryClock expiresAt={preview.expiresAt} />
      </div>

      <p className="font-sans text-xs text-ink/70">
        Environment store identity:{" "}
        <span className="font-mono">{preview.environment.storeIdentity}</span>. {preview.retained}
      </p>

      <div className="grid gap-2 sm:grid-cols-4">
        <Stat label="Records" value={String(preview.totals.targets)} />
        <Stat label="Revisions/files" value={String(preview.totals.files)} />
        <Stat label="Private objects" value={String(preview.totals.privateObjects)} />
        <Stat label="Private bytes" value={preview.totals.privateBytes} />
      </div>

      <div>
        <h3 className="font-heading text-xs font-bold uppercase tracking-wider">
          Records to remove
        </h3>
        <ul className="mt-1 space-y-1 font-sans text-xs">
          {preview.targets.map((target) => (
            <li key={`${target.entityType}:${target.id}`} className="font-mono">
              {target.entityType} · {target.label} · v{target.version} · {target.fileCount} file(s)
            </li>
          ))}
        </ul>
      </div>

      {preview.files.length > 0 ? (
        <div>
          <h3 className="font-heading text-xs font-bold uppercase tracking-wider">
            Private files scheduled for removal
          </h3>
          <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto font-mono text-[11px]">
            {preview.files.map((file) => (
              <li key={file.representationId}>
                {file.role} · {file.fileName} · {file.format ?? "unknown"} ·{" "}
                {file.privateObject ? `${file.bytes} bytes` : "external reference only"}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="font-sans text-xs text-ink/80">
        <h3 className="font-heading text-xs font-bold uppercase tracking-wider">Also removed</h3>
        <ul className="mt-1 list-disc pl-5">
          <li>{preview.removals.internalRelationships.length} internal relationship(s)</li>
          <li>{preview.removals.tagMemberships} tag membership(s)</li>
          <li>
            {preview.removals.detachedUploadRequests.length} completed upload request(s) detached
            from their historical target
          </li>
        </ul>
      </div>

      {preview.blockers.length > 0 ? (
        <div role="alert" className="border-2 border-rejection-red bg-rejection-red/10 p-3">
          <h3 className="font-heading text-xs font-black uppercase tracking-wider text-rejection-red">
            Cannot delete yet
          </h3>
          <ul className="mt-1 list-disc pl-5 font-sans text-xs">
            {preview.blockers.map((blocker, index) => (
              <li key={`${blocker.code}:${blocker.entityId ?? index}`}>
                {blocker.message}
                {blocker.href ? (
                  <>
                    {" "}
                    <a className="underline" href={blocker.href}>
                      Open record
                    </a>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <form action={confirmAction} className="space-y-3 border-t border-rejection-red/30 pt-4">
        <input type="hidden" name="operationId" value={preview.operationId} />
        <input type="hidden" name="proof" value={preview.proof} />

        {preview.canConfirm ? (
          <>
            <label className="block font-sans text-xs">
              <span className="font-bold uppercase tracking-wide">
                Type <span className="font-mono">{phrase}</span> to confirm
              </span>
              <input
                type="text"
                name="phrase"
                autoComplete="off"
                spellCheck={false}
                required
                className="mt-1 w-full max-w-xs border-2 border-ink bg-cream px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="block font-sans text-xs">
              <span className="font-bold uppercase tracking-wide">Admin password</span>
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                className="mt-1 w-full max-w-xs border-2 border-ink bg-cream px-3 py-2 font-mono text-sm"
              />
            </label>
            <label className="flex items-start gap-2 font-sans text-xs">
              <input type="checkbox" name="agreeToAllEffects" required className="mt-0.5" />
              <span>
                I understand every effect listed above is permanent, cannot be undone from the
                application, and that retained backups age out on their own schedule.
              </span>
            </label>
            <button
              type="submit"
              disabled={confirmPending}
              className="border-2 border-rejection-red bg-rejection-red px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream hover:bg-blood-red disabled:opacity-50"
            >
              {confirmPending ? "Deleting…" : `Permanently delete ${targetCount} record(s)`}
            </button>
          </>
        ) : (
          <p className="font-sans text-xs font-bold text-rejection-red">
            Resolve every blocker above; confirmation is disabled until a fresh review has none.
          </p>
        )}

        {confirmState && !confirmState.ok ? (
          <p role="alert" className="font-sans text-xs font-bold text-rejection-red">
            {confirmState.error}
          </p>
        ) : null}
      </form>

      {!preview.operationId ? (
        <button
          type="button"
          onClick={onDismiss}
          className="border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase"
        >
          Dismiss review
        </button>
      ) : (
        <form action={cancelAction} className="border-t border-ink/20 pt-3">
          <input type="hidden" name="operationId" value={preview.operationId} />
          <button
            type="submit"
            autoFocus
            disabled={cancelPending}
            className="border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide hover:bg-cream disabled:opacity-50"
          >
            {cancelPending ? "Cancelling…" : "Cancel review (recommended)"}
          </button>
          {cancelState && !cancelState.ok ? (
            <p role="alert" className="mt-2 font-sans text-xs font-bold text-rejection-red">
              {cancelState.error}
            </p>
          ) : null}
        </form>
      )}
    </section>
  );
}

function DeletionResult({
  result,
  returnHref,
}: {
  result: DeletionOperationResultDto;
  returnHref: string;
}) {
  return (
    <section
      aria-labelledby="deletion-result-heading"
      role="status"
      className="space-y-3 border-2 border-ink bg-paper p-6"
    >
      <h2
        id="deletion-result-heading"
        className="font-heading text-sm font-black uppercase tracking-wider"
      >
        Permanent deletion committed
      </h2>
      <ul className="font-sans text-xs">
        <li>Records removed: {result.removedTargets}</li>
        <li>Records and files removed from the database: {result.removedFiles}</li>
        <li>Private files awaiting provider cleanup: {result.pendingCleanup}</li>
        <li>Private bytes pending removal: {result.bytesPending}</li>
      </ul>
      <p className="font-sans text-xs text-ink/70">
        Cleanup is retryable and idempotent. Open the operation status to confirm every private file
        is gone.
      </p>
      <div className="flex flex-wrap gap-3">
        <a
          href={`/admin/deletions/${result.operationId}`}
          className="border-2 border-ink bg-ink px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide text-cream"
        >
          Operation status
        </a>
        <a
          href={returnHref}
          className="border-2 border-ink bg-paper px-4 py-2 font-heading text-xs font-bold uppercase tracking-wide hover:bg-cream"
        >
          Back to register
        </a>
      </div>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-ink/20 bg-cream px-2 py-1">
      <p className="font-heading text-[10px] font-bold uppercase tracking-wide text-ink/60">
        {label}
      </p>
      <p className="font-mono text-sm">{value}</p>
    </div>
  );
}

function ExpiryClock({ expiresAt }: { expiresAt: string }) {
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)),
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRemaining(Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;

  return (
    <p className="font-mono text-[11px] text-ink/70" aria-live="polite">
      {remaining === 0
        ? "Review expired — start a fresh review"
        : `Review expires in ${minutes}:${String(seconds).padStart(2, "0")}`}
    </p>
  );
}
