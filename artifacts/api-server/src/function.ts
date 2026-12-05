// Cloud Functions (2nd gen) entry point. Firebase Hosting rewrites `/api/**`
// to this function (see firebase.json), so the Express app keeps its `/api`
// prefix and the frontend keeps calling same-origin `/api/...` URLs.
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import app from "./app";

// Neon connection string (pooled URL), stored in Google Secret Manager and
// exposed to the function as process.env.DATABASE_URL. Never shipped to clients.
const databaseUrl = defineSecret("DATABASE_URL");

// Keep in sync with the `region` of the `/api/**` rewrite in firebase.json.
const FUNCTION_REGION = "europe-west1";

setGlobalOptions({
  region: FUNCTION_REGION,
  // "<name>@" expands to <name>@<project-id>.iam.gserviceaccount.com, so the
  // project ID is never hardcoded. Created by infra/bootstrap.sh.
  serviceAccount: "dropi-api-runtime@",
  // Cost guard + Postgres connection budget (instances x PG_POOL_MAX).
  maxInstances: 5,
  memory: "256MiB",
  timeoutSeconds: 30,
});

export const api = onRequest({ invoker: "public", secrets: [databaseUrl] }, app);
