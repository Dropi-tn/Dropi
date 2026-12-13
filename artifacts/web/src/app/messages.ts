import type { WeightBracket } from "@workspace/api-client-react";
import type { MessageId } from "../shared/i18n";

// The customer app's strings live in the shared catalogs (lib/i18n/catalogs,
// ids `app.*`, #134). This file maps error codes to message ids.
export type { MessageId };

/** Label of each parcel weight bracket (#466), for booking and the order page. */
export const WEIGHT_LABEL: Record<WeightBracket, MessageId> = {
  w2: "orderWeightW2",
  w5: "orderWeightW5",
  w10: "orderWeightW10",
  w20: "orderWeightW20",
};

/** Message for a Firebase Auth error code or an API reason (`details.reason`). */
export function errorMessageId(code: string | null | undefined): MessageId {
  switch (code) {
    case "auth/credential-already-in-use": // linking a number that belongs to another account
      return "phoneInUse";
    case "auth/user-mismatch": // re-authenticating with another account's number (#166)
      return "reauthOtherNumber";
    case "auth/invalid-email":
      return "emailInvalid";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-login-credentials":
      return "wrongCredentials";
    case "auth/email-already-in-use":
      return "emailInUse";
    case "auth/weak-password":
      return "weakPassword";
    case "auth/popup-blocked":
      return "popupBlocked";
    case "auth/account-exists-with-different-credential":
      return "otherProvider";
    case "auth/invalid-phone-number":
    case "auth/missing-phone-number":
      return "phoneInvalid";
    case "auth/operation-not-allowed": // SMS region policy: Tunisia only (#128)
    case "phone_country_not_supported":
      return "phoneNotSupported";
    case "auth/too-many-requests":
    case "auth/quota-exceeded":
      return "tooManyRequests";
    case "auth/captcha-check-failed":
    case "auth/invalid-app-credential":
      return "captchaFailed";
    case "auth/network-request-failed":
    case "auth/timeout": // no answer from reCAPTCHA / Identity Toolkit
      return "network";
    case "auth/invalid-verification-code":
    case "auth/missing-verification-code":
      return "codeInvalid";
    case "auth/code-expired":
    case "auth/session-expired":
      return "codeExpired";
    case "app_check_required":
    case "app_check_failed":
      return "appCheck";
    case "account_suspended":
      return "suspended";
    case "session_revoked":
      return "sessionEnded";
    default:
      return "genericError";
  }
}

/** Firebase error code of an error, if any. */
export const firebaseCode = (err: unknown): string | null =>
  typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : null;
