// App Check for the tracking page (#162, ADR 0023). /v1 refuses requests without an App
// Check token in production (#130), public routes included. So /t loads only
// `firebase/app` + `firebase/app-check` (reCAPTCHA Enterprise), never Firebase Auth,
// and only when the site key is built in and the page is not on localhost.
// Loaded with a dynamic import so the first paint never waits for it.
import { initializeApp, type FirebaseOptions } from "firebase/app";
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";

export async function createAppCheckTokenGetter(siteKey: string, appId: string): Promise<() => Promise<string | null>> {
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error(`Firebase config unavailable (${res.status})`);
  const config = (await res.json()) as FirebaseOptions;
  const app = initializeApp({ ...config, appId: config.appId || appId || undefined });
  const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(siteKey),
    isTokenAutoRefreshEnabled: true,
  });
  return async () => (await getToken(appCheck, false)).token;
}
