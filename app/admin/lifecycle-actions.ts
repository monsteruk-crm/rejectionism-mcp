"use server";

import { revalidatePath } from "next/cache";
import { requireAdminAction } from "@/lib/auth/boundaries";
import {
  archiveEntity,
  restoreEntity,
  archiveEntities,
  restoreEntities,
  restoreMemory,
  type LifecycleTarget,
} from "@/lib/campaign";
import type { ActionResult } from "@/lib/admin/action-result";
import { actionSuccess, actionFailure } from "@/lib/admin/action-result";

const REGISTER_PATHS: Record<string, string> = {
  WORK_ITEM: "/admin/work-items",
  CANON_ENTRY: "/admin/canon",
  ASSET: "/admin/assets",
  WEBSITE: "/admin/websites",
  CONTENT_ITEM: "/admin/content",
  CONTACT: "/admin/contacts",
};

function revalidateLifecycle(entityType?: string, id?: string) {
  revalidatePath("/admin");
  revalidatePath("/admin/search");
  revalidatePath("/admin/memory");
  if (entityType && REGISTER_PATHS[entityType]) {
    revalidatePath(REGISTER_PATHS[entityType]);
    if (id) revalidatePath(`${REGISTER_PATHS[entityType]}/${id}`);
  }
  for (const path of Object.values(REGISTER_PATHS)) revalidatePath(path);
}

function readTarget(formData: FormData) {
  return {
    entityType: String(formData.get("entityType") || ""),
    id: String(formData.get("id") || "").trim(),
    expectedVersion: Number(formData.get("expectedVersion")),
  };
}

export async function archiveEntityAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdminAction();
  const target = readTarget(formData);
  const res = await archiveEntity(target, "admin");
  if (!res.ok) {
    return actionFailure(res.error.message, res.error.code, res.error.fieldErrors);
  }
  revalidateLifecycle(res.data.entityType, res.data.id);
  return actionSuccess(
    res.data,
    res.data.changed
      ? `Archived. Use Restore (version ${res.data.version}) to undo.`
      : "Already archived; nothing changed.",
  );
}

export async function restoreEntityAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdminAction();
  const target = readTarget(formData);
  const res = await restoreEntity(target, "admin");
  if (!res.ok) {
    return actionFailure(res.error.message, res.error.code, res.error.fieldErrors);
  }
  revalidateLifecycle(res.data.entityType, res.data.id);
  return actionSuccess(
    res.data,
    res.data.changed
      ? `Restored at version ${res.data.version}.`
      : "Already current; nothing changed.",
  );
}

function parseTargets(raw: FormDataEntryValue | null): LifecycleTarget[] | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed as LifecycleTarget[];
  } catch {
    return null;
  }
}

export async function archiveManyAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdminAction();
  const targets = parseTargets(formData.get("targets"));
  if (!targets) return actionFailure("The explicit reviewed selection was missing or invalid.");
  const res = await archiveEntities({ targets }, "admin");
  if (!res.ok) {
    return actionFailure(res.error.message, res.error.code, res.error.fieldErrors);
  }
  revalidateLifecycle();
  return actionSuccess(
    res.data,
    `Archived ${res.data.changedCount} of ${res.data.results.length} selected records.`,
  );
}

export async function restoreManyAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdminAction();
  const targets = parseTargets(formData.get("targets"));
  if (!targets) return actionFailure("The explicit reviewed selection was missing or invalid.");
  const res = await restoreEntities({ targets }, "admin");
  if (!res.ok) {
    return actionFailure(res.error.message, res.error.code, res.error.fieldErrors);
  }
  revalidateLifecycle();
  return actionSuccess(
    res.data,
    `Restored ${res.data.changedCount} of ${res.data.results.length} selected records.`,
  );
}

export async function restoreMemoryAction(
  _prevState: ActionResult | null,
  formData: FormData,
): Promise<ActionResult> {
  await requireAdminAction();
  const id = String(formData.get("id") || "").trim();
  const expectedVersion = Number(formData.get("expectedVersion"));
  const res = await restoreMemory({ id, expectedVersion }, "admin");
  if (!res.ok) {
    return actionFailure(res.error.message, res.error.code, res.error.fieldErrors);
  }
  revalidateLifecycle("CAMPAIGN_MEMORY", id);
  return actionSuccess(
    res.data,
    res.data.changed
      ? `Memory restored at version ${res.data.memory.version}.`
      : "Already ACTIVE; nothing changed.",
  );
}
