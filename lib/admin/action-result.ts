type ActionFailure = {
  ok: false;
  error: string;
  code?: string;
  fieldErrors?: Record<string, string[]>;
  currentVersion?: number;
};

export type ActionResult<T = unknown> = { ok: true; data: T; message?: string } | ActionFailure;

export function actionSuccess<T>(data: T, message?: string): ActionResult<T> {
  return { ok: true, data, message };
}

export function actionFailure(
  error: string,
  code?: string,
  fieldErrors?: Record<string, string[]>,
): ActionFailure {
  return { ok: false, error, code, fieldErrors };
}
