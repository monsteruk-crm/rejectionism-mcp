"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import type { ActionResult } from "@/lib/admin/action-result";

export function useVersionedEdit(
  save: (previous: ActionResult | null, form: FormData) => Promise<ActionResult>,
  initialVersion: number,
) {
  const [version, setVersion] = useState(initialVersion);
  const [acceptedConflict, setAcceptedConflict] = useState<ActionResult | null>(null);
  const [state, dispatch, isPending] = useActionState(
    async (previous: ActionResult | null, data: FormData) => {
      const result = await save(previous, data);
      if (result.ok) {
        const saved = result.data as { version: number };
        setVersion(saved.version);
      }
      return result;
    },
    null,
  );
  const conflict =
    state && !state.ok && state.code === "VERSION_CONFLICT" && state !== acceptedConflict
      ? state
      : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || conflict) return;
    const data = new FormData(event.currentTarget);
    data.set("expectedVersion", String(version));
    // Dispatch manually so React doesn't reset uncontrolled fields after a returned error.
    startTransition(() => dispatch(data));
  }

  function useDraftAgainstVersion(currentVersion: number) {
    setVersion(currentVersion);
    setAcceptedConflict(state);
  }

  return {
    state: state === acceptedConflict ? null : state,
    submit,
    isPending,
    conflict,
    useDraftAgainstVersion,
  };
}
