"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireDestructiveAdminAction } from "@/lib/auth/boundaries";
import {
  cancelDeletion,
  confirmDeletion,
  createDeletionPreview,
  getDeletionOperation,
  retryDeletionCleanup,
  type DeletionEntityType,
  type DeletionOperationResultDto,
  type DeletionPreviewDto,
} from "@/lib/campaign";
import type { ActionResult } from "@/lib/admin/action-result";
import { actionFailure, actionSuccess } from "@/lib/admin/action-result";

/**
 * Permanent-deletion Server Actions (ADR 0008).
 *
 * Every action starts with `requireDestructiveAdminAction`, which demands an
 * explicit trusted browser origin and returns the per-session digest that binds
 * the review to this session. There is no MCP, token, test or prefix path to
 * any of these actions. The submitted password is used once for verification
 * and is never logged, returned or retained in action state.
 */

const REGISTER_PATHS: Record<string, string> = {
  WORK_ITEM: "/admin/work-items",
  CANON_ENTRY: "/admin/canon",
  ASSET: "/admin/assets",
  WEBSITE: "/admin/websites",
  CONTENT_ITEM: "/admin/content",
  CONTACT: "/admin/contacts",
  CAMPAIGN_MEMORY: "/admin/memory",
};

interface SubmittedTarget {
  kind: "ENTITY";
  entityType: DeletionEntityType;
  id: string;
  expectedVersion: number;
}

function readTargets(formData: FormData): SubmittedTarget[] | null {
  const types = formData.getAll("entityType");
  const ids = formData.getAll("id");
  const versions = formData.getAll("expectedVersion");
  if (types.length === 0 || types.length !== ids.length || types.length !== versions.length) {
    return null;
  }
  const targets: SubmittedTarget[] = [];
  for (let index = 0; index < types.length; index += 1) {
    const entityType = String(types[index] ?? "");
    const id = String(ids[index] ?? "").trim();
    const expectedVersion = Number(versions[index]);
    if (id.length === 0 || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
      return null;
    }
    targets.push({
      kind: "ENTITY",
      entityType: entityType as DeletionEntityType,
      id,
      expectedVersion,
    });
  }
  return targets;
}

export async function previewDeletionAction(
  _prevState: ActionResult<DeletionPreviewDto> | null,
  formData: FormData,
): Promise<ActionResult<DeletionPreviewDto>> {
  const { sessionDigest } = await requireDestructiveAdminAction();
  const targets = readTargets(formData);
  if (!targets) {
    return actionFailure("The deletion request was missing its explicit typed targets.");
  }

  const result = await createDeletionPreview({ targets }, sessionDigest);
  if (!result.ok) {
    return actionFailure(result.error.message, result.error.code, result.error.fieldErrors);
  }
  return actionSuccess(result.data);
}

export async function confirmDeletionAction(
  _prevState: ActionResult<DeletionOperationResultDto> | null,
  formData: FormData,
): Promise<ActionResult<DeletionOperationResultDto>> {
  const { sessionDigest } = await requireDestructiveAdminAction();

  const rawPassword = formData.get("password");
  const password = typeof rawPassword === "string" ? rawPassword : "";

  const result = await confirmDeletion(
    {
      operationId: String(formData.get("operationId") ?? "").trim(),
      proof: String(formData.get("proof") ?? ""),
      phrase: String(formData.get("phrase") ?? ""),
      password,
      agreeToAllEffects: formData.get("agreeToAllEffects") === "on",
    },
    sessionDigest,
  );

  if (!result.ok) {
    const code = result.error.code;
    const message =
      code === "RATE_LIMITED"
        ? "Too many failed password attempts. Wait before trying again; nothing was deleted."
        : result.error.message;
    return actionFailure(message, code, result.error.fieldErrors);
  }

  for (const path of Object.values(REGISTER_PATHS)) revalidatePath(path);
  revalidatePath("/admin");
  revalidatePath("/admin/search");
  revalidatePath("/admin/memory");

  redirect(`/admin/deletions/${encodeURIComponent(result.data.operationId)}`);
}

export async function cancelDeletionAction(
  _prevState: ActionResult<{ operationId: string; state: "CANCELLED" | "COMMITTED" }> | null,
  formData: FormData,
): Promise<ActionResult<{ operationId: string; state: "CANCELLED" | "COMMITTED" }>> {
  const { sessionDigest } = await requireDestructiveAdminAction();
  const result = await cancelDeletion(
    { operationId: String(formData.get("operationId") ?? "").trim() },
    sessionDigest,
  );
  if (!result.ok) {
    return actionFailure(result.error.message, result.error.code, result.error.fieldErrors);
  }
  return actionSuccess(
    result.data,
    result.data.state === "COMMITTED"
      ? "This review was already committed; nothing was cancelled."
      : "Review cancelled. Nothing was deleted.",
  );
}

export async function retryDeletionCleanupAction(
  _prevState: ActionResult<{ remaining: number; processed: number }> | null,
  formData: FormData,
): Promise<ActionResult<{ remaining: number; processed: number }>> {
  const { sessionDigest } = await requireDestructiveAdminAction();
  const operationId = String(formData.get("operationId") ?? "").trim();

  // Scope the retry to the caller's own session before touching the provider.
  const status = await getDeletionOperation({ operationId }, sessionDigest);
  if (!status.ok) {
    return actionFailure(status.error.message, status.error.code);
  }

  const result = await retryDeletionCleanup({ operationId });
  if (!result.ok) {
    return actionFailure(result.error.message, result.error.code, result.error.fieldErrors);
  }
  return actionSuccess(
    { remaining: result.data.remaining, processed: result.data.processed },
    result.data.remaining === 0
      ? "All private files are confirmed removed."
      : `${result.data.remaining} private file(s) still pending; retry is safe.`,
  );
}
