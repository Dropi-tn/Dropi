import { initializeApp, type FirebaseOptions } from "firebase/app";
import {
  browserLocalPersistence,
  connectAuthEmulator,
  indexedDBLocalPersistence,
  initializeAuth,
  type Auth,
} from "firebase/auth";
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from "firebase/app-check";

// Firebase Web SDK for the entries that sign in (app, later ops), never the landing
// page or /t (ADR 0013). The public web config comes from Firebase Hosting's
// reserved /__/firebase/init.json, so nothing project-specific is built in.
// On localhost (Vite dev server, Hosting emulator) the app talks to the Auth
// emulator of the offline "demo-dropi" project instead: no SMS, no real accounts.

export const isLocal = ["localhost", "127.0.0.1"].includes(window.location.hostname);

const EMULATOR_CONFIG: FirebaseOptions = {
  apiKey: "demo-key",
  authDomain: "demo-dropi.firebaseapp.com",
  projectId: "demo-dropi",
  appId: "demo-app",
};
const AUTH_EMULATOR_URL = "http://127.0.0.1:9099";

/** reCAPTCHA Enterprise site key registered in App Check (public; GitHub variable APP_CHECK_SITE_KEY). */
const APP_CHECK_SITE_KEY: string = import.meta.env.VITE_APP_CHECK_SITE_KEY ?? "";
/** Firebase web app ID (public; GitHub variable FIREBASE_APP_ID). App Check needs it, and
 *  /__/firebase/init.json only includes it when a web app is linked to the Hosting site. */
const FIREBASE_APP_ID: string = import.meta.env.VITE_FIREBASE_APP_ID ?? "";

export type FirebaseClients = { auth: Auth; appCheck: AppCheck | null };

async function loadConfig(): Promise<FirebaseOptions> {
  if (isLocal) return EMULATOR_CONFIG;
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error(`Firebase config unavailable (${res.status})`);
  const config = (await res.json()) as FirebaseOptions;
  return { ...config, appId: config.appId || FIREBASE_APP_ID || undefined };
}

let clients: Promise<FirebaseClients> | null = null;

export function firebaseClients(): Promise<FirebaseClients> {
  clients ??= (async () => {
    const app = initializeApp(await loadConfig());
    // initializeAuth (not getAuth) keeps popup/redirect code out of the bundle.
    const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
    if (isLocal) {
      connectAuthEmulator(auth, AUTH_EMULATOR_URL, { disableWarnings: true });
      // The emulator does not check reCAPTCHA; the SDK must not load it either.
      auth.settings.appVerificationDisabledForTesting = true;
    }
    const appCheck =
      !isLocal && APP_CHECK_SITE_KEY
        ? initializeAppCheck(app, {
            provider: new ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY),
            isTokenAutoRefreshEnabled: true,
          })
        : null;
    return { auth, appCheck };
  })();
  return clients;
}

/** Current ID token of the signed-in user, or null. */
export async function idToken(): Promise<string | null> {
  const { auth } = await firebaseClients();
  return auth.currentUser ? auth.currentUser.getIdToken() : null;
}

/** App Check token for the API, or null when App Check is not configured (local). */
export async function appCheckToken(): Promise<string | null> {
  const { appCheck } = await firebaseClients();
  if (!appCheck) return null;
  return (await getToken(appCheck, false)).token;
}
