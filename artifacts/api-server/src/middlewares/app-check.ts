import type { RequestHandler } from "express";
import { unauthenticated } from "../lib/api-error";
import { isAppCheckTokenError, verifyAppCheckToken } from "../lib/auth/firebase";

// App Check for /api/v1 (#130): every request must carry a valid
// `X-Firebase-AppCheck` token from one of the project's registered apps, so
// scripts that never ran our app (SMS pumping, scraping) are refused before
// authentication. Firebase enforces App Check separately for phone sign-in itself
// (console setting, see the deployment runbook §3 D).
//
// Enforced by default in the deployed function (Cloud Run sets K_SERVICE) and off
// elsewhere: tests, the local server and the Functions emulator (which also sets
// K_SERVICE, plus FUNCTIONS_EMULATOR=true). APP_CHECK_ENFORCE=true|false overrides.

export function appCheckEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.APP_CHECK_ENFORCE === "true") return true;
  if (env.APP_CHECK_ENFORCE === "false") return false;
  if (env.FUNCTIONS_EMULATOR === "true") return false;
  return Boolean(env.K_SERVICE);
}

export const APP_CHECK_HEADER = "x-firebase-appcheck";

export const requireAppCheck: RequestHandler = async (req, _res, next) => {
  if (!appCheckEnforced()) {
    next();
    return;
  }
  const token = req.headers[APP_CHECK_HEADER];
  if (typeof token !== "string" || token.length === 0) {
    next(unauthenticated("This app could not be verified. Update the app and try again.", { reason: "app_check_required" }));
    return;
  }
  try {
    await verifyAppCheckToken(token);
  } catch (err) {
    next(
      isAppCheckTokenError(err)
        ? unauthenticated("This app could not be verified. Update the app and try again.", { reason: "app_check_failed" })
        : err,
    );
    return;
  }
  next();
};
