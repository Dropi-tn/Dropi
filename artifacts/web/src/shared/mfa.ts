import {
  getMultiFactorResolver,
  multiFactor,
  TotpMultiFactorGenerator,
  type Auth,
  type MultiFactorError,
  type MultiFactorResolver,
  type TotpSecret,
  type User,
} from "firebase/auth";

// Staff MFA with an authenticator app (TOTP, Identity Platform; #104, ADR 0007).
// Firebase keeps the enrolment; the API only reads the second factor from the ID
// token. Customers never see this: only enrolled (staff) accounts are challenged.

const TOTP = TotpMultiFactorGenerator.FACTOR_ID;
const codeOf = (err: unknown) => (typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined);

/** The TOTP challenge of a sign-in that needs a second factor, or null for any other error. */
export function totpChallenge(auth: Auth, err: unknown): MultiFactorResolver | null {
  if (codeOf(err) !== "auth/multi-factor-auth-required") return null;
  const resolver = getMultiFactorResolver(auth, err as MultiFactorError);
  return resolver.hints.some((hint) => hint.factorId === TOTP) ? resolver : null;
}

/** Finishes a challenged sign-in with the 6-digit code. */
export async function answerTotpChallenge(resolver: MultiFactorResolver, code: string): Promise<void> {
  const hint = resolver.hints.find((h) => h.factorId === TOTP);
  if (!hint) throw Object.assign(new Error("no TOTP factor"), { code: "auth/multi-factor-info-not-found" });
  await resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code));
}

export const hasTotp = (user: User): boolean => multiFactor(user).enrolledFactors.some((f) => f.factorId === TOTP);

/** Step 1 of enrolment: a new secret to add to the authenticator app (needs a recent sign-in). */
export async function startTotpEnrolment(user: User): Promise<TotpSecret> {
  return TotpMultiFactorGenerator.generateSecret(await multiFactor(user).getSession());
}

/** Step 2: the first code from the app proves it holds the secret. */
export async function finishTotpEnrolment(user: User, secret: TotpSecret, code: string, displayName: string): Promise<void> {
  await multiFactor(user).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code), displayName);
}

/** Six digits (spaces allowed while typing). */
export const normaliseTotpCode = (text: string): string | null => {
  const digits = text.replace(/\s+/g, "");
  return /^\d{6}$/.test(digits) ? digits : null;
};
