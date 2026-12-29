import { getApps, initializeApp, type App } from "firebase-admin/app";
import { getAppCheck, type VerifyAppCheckTokenResponse } from "firebase-admin/app-check";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";

// Firebase Admin SDK, created lazily on the first verification: the bundle must
// load without credentials (the Firebase CLI imports it at deploy time, ADR 0001).
//
// Project and credentials come from the environment: in Cloud Functions the
// runtime service account and GCLOUD_PROJECT; under `firebase emulators:exec` the
// Auth emulator (FIREBASE_AUTH_EMULATOR_HOST, which the SDK honours by itself).
// Verifying ID tokens needs no IAM role: the SDK checks the signature against
// Google's public keys and the audience/issuer against the project id.

let app: App | undefined;

/** The shared Admin SDK app (also used by the email relay for Firestore, #226). */
export function adminApp(): App {
  app ??= getApps()[0] ?? initializeApp();
  return app;
}

export type { DecodedIdToken };

/** Verify a Firebase ID token (signature, expiry, audience, issuer). */
export function verifyIdToken(idToken: string): Promise<DecodedIdToken> {
  return getAuth(adminApp()).verifyIdToken(idToken);
}

/**
 * Account deletion (#165): stop the Firebase sign-in at once (disable), then delete
 * the Firebase user when the account is anonymised. Both need the Firebase
 * Authentication admin permission on the runtime service account.
 */
export async function disableFirebaseUser(uid: string): Promise<void> {
  await getAuth(adminApp()).updateUser(uid, { disabled: true });
}

/** Delete the Firebase user; one that is already gone counts as done. */
export async function deleteFirebaseUser(uid: string): Promise<void> {
  try {
    await getAuth(adminApp()).deleteUser(uid);
  } catch (err) {
    if ((err as { code?: unknown })?.code !== "auth/user-not-found") throw err;
  }
}

/**
 * True for errors that mean "this token is not acceptable" (malformed, expired,
 * wrong project, revoked, bad signature), as opposed to configuration or network
 * failures, which must surface as 500 rather than masquerade as 401.
 */
export function isTokenError(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return (
    typeof code === "string" &&
    (code === "auth/argument-error" ||
      code === "auth/id-token-expired" ||
      code === "auth/id-token-revoked" ||
      code === "auth/invalid-id-token" ||
      code === "auth/user-disabled" ||
      code === "auth/user-not-found")
  );
}

/**
 * Verify a Firebase App Check token (#130): proves the request comes from our
 * registered app (reCAPTCHA Enterprise on the web, Play Integrity on Android).
 * Checked locally against the public App Check keys; no IAM role needed.
 */
export function verifyAppCheckToken(token: string): Promise<VerifyAppCheckTokenResponse> {
  return getAppCheck(adminApp()).verifyToken(token);
}

/** True for App Check errors caused by the token itself (malformed, expired, wrong project). */
export function isAppCheckTokenError(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === "app-check/invalid-argument" || code === "app-check/app-check-token-expired";
}
