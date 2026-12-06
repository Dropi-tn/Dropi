// HTTP-level configuration shared by the Express app.

/**
 * Proxies whose X-Forwarded-For entries we trust (Express `trust proxy`).
 *
 * Measured on production (2026-12-06, #78):
 * - via Firebase Hosting: socket 169.254.x (Google front end), X-Forwarded-For
 *   "<client>, <Google proxy>" (e.g. 142.250.32.161, 66.249.93.32); a
 *   client-supplied X-Forwarded-For is dropped by Hosting;
 * - via the direct function URL: socket 169.254.x, X-Forwarded-For "<client>"
 *   (a client-supplied value is kept *before* the real client).
 * Trusting link-local + Google's proxy ranges makes `req.ip` the real client on
 * both paths. Google Cloud customer ranges (34.x/35.x) are deliberately NOT
 * trusted so a VM cannot impersonate a proxy. Loopback is trusted for local runs.
 */
export const TRUSTED_PROXIES = ["loopback", "linklocal", "uniquelocal", "142.250.0.0/15", "66.249.64.0/19"];

/** Browser origins allowed to call the API cross-origin (production is same-origin). */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const fromEnv = env["CORS_ALLOWED_ORIGINS"];
  if (fromEnv) {
    return fromEnv.split(",").map((o) => o.trim()).filter(Boolean);
  }
  const project = env["GCLOUD_PROJECT"];
  return [
    ...(project ? [`https://${project}.web.app`, `https://${project}.firebaseapp.com`] : []),
    "http://localhost:5173",
    "http://127.0.0.1:5000",
  ];
}

/** Maximum JSON body size accepted by the Express parser. */
export const JSON_BODY_LIMIT = "32kb";
