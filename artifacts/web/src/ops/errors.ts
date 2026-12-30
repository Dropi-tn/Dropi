import { ApiRequestError } from "@workspace/api-client-react";
import { apiReason } from "../shared/api";
import type { OpsMessageId } from "../shared/i18n";

type OpsT = (id: OpsMessageId, values?: Record<string, string | number>) => string;

/** A short, translated message for an API error (ADR 0006 `code`, `details.invalid`). */
export function errorText(t: OpsT, error: unknown): string {
  const reason = apiReason(error);
  if (reason === "incomplete") return t("errorIncomplete"); // activation of a grid with gaps (#466)
  if (reason === "conflict" || reason === "not_found") return t("errorConflict");
  if (reason === "attempts_exhausted") return t("errorAttemptsExhausted"); // the last attempt was recorded meanwhile (#468)
  if (reason === "mfa_required") return t("errorMfaRequired"); // staff MFA turned on mid-session (#104)
  if (reason === "validation_failed" && error instanceof ApiRequestError) {
    const invalid = (error.data as { details?: { invalid?: unknown } } | null)?.details?.invalid;
    const fields = Array.isArray(invalid) ? invalid.filter((f): f is string => typeof f === "string").slice(0, 5) : [];
    if (fields.length > 0) return t("errorValidation", { fields: fields.join(", ") });
  }
  return t("errorGeneric");
}
