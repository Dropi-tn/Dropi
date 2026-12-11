// Phone numbers accepted for Dropi accounts (#130). Dropi serves Tunisia only:
// Firebase's SMS region policy (Identity Platform, allow-list TN) refuses to send
// codes elsewhere, and the API refuses to provision or move an account to a
// number outside this list (defence in depth, e.g. if the console policy changes).
export const ALLOWED_PHONE_PREFIXES = ["+216"] as const;

const E164 = /^\+[1-9][0-9]{6,14}$/;

export function isE164(phone: unknown): phone is string {
  return typeof phone === "string" && E164.test(phone);
}

/** Tunisian numbers: `+216` followed by exactly 8 digits. */
export function isAllowedPhone(phone: string): boolean {
  return ALLOWED_PHONE_PREFIXES.some((prefix) => phone.startsWith(prefix)) && /^\+216[0-9]{8}$/.test(phone);
}

/**
 * A Tunisian phone number typed by a person, as E.164, or null if it is not one.
 * Accepts the usual forms: `20 123 456`, `20.123.456`, `+216 20 123 456`,
 * `00216 20123456`, `(+216) 20-123-456`. Used for recipient phones (#136), which,
 * unlike the account phone, are typed rather than verified by SMS.
 */
export function normalizeTunisianPhone(input: string): string | null {
  const compact = input.trim().replace(/[\s.\-()]/g, "");
  if (!/^\+?[0-9]+$/.test(compact)) return null;
  let digits: string;
  if (compact.startsWith("+216")) digits = compact.slice(4);
  else if (compact.startsWith("00216")) digits = compact.slice(5);
  else if (compact.startsWith("216") && compact.length === 11) digits = compact.slice(3);
  else if (compact.startsWith("+"))
    return null; // another country
  else digits = compact;
  const e164 = `+216${digits}`;
  // Tunisian numbers start with 2-9 (as the support_phone setting checks); a typed
  // 0 or 1 is a typo that should be fixed now, not discovered by the courier.
  return isAllowedPhone(e164) && /^[2-9]/.test(digits) ? e164 : null;
}
