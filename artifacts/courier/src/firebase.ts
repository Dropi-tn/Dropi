import { getApp } from "@react-native-firebase/app";
import { getToken, initializeAppCheck, ReactNativeFirebaseAppCheckProvider } from "@react-native-firebase/app-check";
import { connectAuthEmulator, getAuth, getIdToken } from "@react-native-firebase/auth";
import { setAppCheckTokenGetter, setAuthTokenGetter } from "@workspace/api-client-react";

// Firebase phone sign-in and App Check (#128, ADR 0007). The ID token and the App Check
// token go to the API on every request through the shared client's getters.
// EXPO_PUBLIC_AUTH_EMULATOR=10.0.2.2:9099 (Android emulator → host) uses the Auth emulator
// and its test numbers; App Check then uses the debug provider.
// Pilot builds (ADR 0024): installed from Firebase App Distribution, not Play, so Play
// Integrity can't attest them. A release built with EXPO_PUBLIC_APP_CHECK_DEBUG_TOKEN (a
// token registered in App Check, from the courier-release secrets) uses the debug provider
// with it. The token is extractable from the APK: acceptable for a closed tester group,
// rotate it by registering a new one and rebuilding. Without it: Play Integrity.

export function setUpFirebase(env: { authEmulator?: string; dev: boolean; appCheckDebugToken?: string }): void {
  const auth = getAuth();
  if (env.authEmulator) connectAuthEmulator(auth, `http://${env.authEmulator}`);
  // Phone sign-in verifies the app with Play Integrity, which rejects builds not installed
  // from Google Play ("Invalid app info in play_integrity_token", 17028). Dev and pilot
  // builds (App Distribution, ADR 0024) verify with a reCAPTCHA page in the browser instead.
  // The modular AuthSettings type omits this Android-only setter; the runtime object has it.
  else if (!fromPlay(env))
    (auth.settings as unknown as { forceRecaptchaFlowForTesting: boolean }).forceRecaptchaFlowForTesting = true;

  const provider = new ReactNativeFirebaseAppCheckProvider();
  provider.configure({ android: appCheckProvider(env) });
  const appCheck = initializeAppCheck(getApp(), { provider, isTokenAutoRefreshEnabled: true });

  setAuthTokenGetter(async () => (auth.currentUser ? getIdToken(auth.currentUser) : null));
  setAppCheckTokenGetter(async () => {
    try {
      return (await getToken(appCheck)).token;
    } catch {
      return null; // the API answers 401 app_check_failed where it enforces App Check
    }
  });
}

/** Dev builds and pilot builds (a registered App Check debug token) are not installed from Play. */
export const fromPlay = (env: { dev: boolean; appCheckDebugToken?: string }): boolean => !env.dev && !env.appCheckDebugToken;

/** Debug in dev and with the emulator; a registered debug token for pilot builds; else Play Integrity. */
export function appCheckProvider(env: { authEmulator?: string; dev: boolean; appCheckDebugToken?: string }) {
  if (env.dev || env.authEmulator) return { provider: "debug" as const };
  if (env.appCheckDebugToken) return { provider: "debug" as const, debugToken: env.appCheckDebugToken };
  return { provider: "playIntegrity" as const };
}
