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
