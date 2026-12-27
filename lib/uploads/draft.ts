/**
 * Session storage draft persistence for upload forms.
 *
 * Persists only non-secret metadata (item names, kinds, notes, labels, variants,
 * formats, and stable clientItemIds).
 * NEVER persists capability tokens, session cookies, Blob write tokens, or binary file bytes.
 */

export interface DraftItemMetadata {
  clientItemId: string;
  type: "FILE" | "EXTERNAL_URL";
  name: string;
  kind: string;
  notes: string;
  label: string;
  variant: string;
  format: string;
  externalUrl?: string;
  sourceFilename?: string;
}

export interface UploadDraftState {
  requestId: string;
  items: DraftItemMetadata[];
  frozenSubmissionKey?: string;
  frozenPayloadHash?: string;
  updatedAt: number;
}

const STORAGE_PREFIX = "campaignos_upload_draft_";

/**
 * Fields that participate in the frozen finalization payload hash. Editing any
 * of them during an unsubmitted request requires a new submissionKey; status
 * and progress fields are transport state and must never renew the key.
 */
export const SUBMISSION_PAYLOAD_FIELDS = [
  "clientItemId",
  "type",
  "name",
  "kind",
  "notes",
  "label",
  "variant",
  "format",
  "externalUrl",
] as const;

/**
 * Returns true when an edit changes the finalization payload, so a previously
 * frozen submissionKey must be discarded and regenerated on the next attempt.
 * Progress/status updates (uploadProgress, status, errorMessage, fileId, …)
 * return false.
 */
export function payloadEditRequiresNewSubmissionKey(
  updates: Record<string, unknown>,
): boolean {
  return SUBMISSION_PAYLOAD_FIELDS.some((field) => field in updates);
}

export function saveUploadDraft(requestId: string, draft: UploadDraftState): void {
  if (typeof window === "undefined" || !requestId) return;
  try {
    const key = `${STORAGE_PREFIX}${requestId}`;
    window.sessionStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Session storage full or disabled; quietly ignore
  }
}

export function loadUploadDraft(requestId: string): UploadDraftState | null {
  if (typeof window === "undefined" || !requestId) return null;
  try {
    const key = `${STORAGE_PREFIX}${requestId}`;
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.requestId === requestId && Array.isArray(parsed.items)) {
      return parsed as UploadDraftState;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearUploadDraft(requestId: string): void {
  if (typeof window === "undefined" || !requestId) return;
  try {
    const key = `${STORAGE_PREFIX}${requestId}`;
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore
  }
}
