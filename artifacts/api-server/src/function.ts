// Cloud Functions (2nd gen) entry point. Firebase Hosting rewrites `/api/**`
// to this function (see firebase.json), so the Express app keeps its `/api`
// prefix and the frontend keeps calling same-origin `/api/...` URLs.
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import app from "./app";

// Neon connection string (pooled URL), stored in Google Secret Manager and
// exposed to the function as process.env.DATABASE_URL. Never shipped to clients.
const databaseUrl = defineSecret("DATABASE_URL");

const RUNTIME_SERVICE_ACCOUNT = process.env.GCLOUD_PROJECT
  ? `dropi-api-runtime@${process.env.GCLOUD_PROJECT}.iam.gserviceaccount.com`
  : "dropi-api-runtime@";

// Keep in sync with the `region` of the `/api/**` rewrite in firebase.json.
const FUNCTION_REGION = "europe-west1";

setGlobalOptions({
  region: FUNCTION_REGION,
  // Full email built from the project the CLI deploys to (GCLOUD_PROJECT is set
  // during deploy-time discovery and at runtime), so the project ID is never
  // hardcoded. The "<name>@" shorthand is NOT used: firebase-tools 15.38.1 passes
  // it unexpanded to the secret IAM check ("Invalid service account"). Created by
  // infra/bootstrap.sh.
  serviceAccount: RUNTIME_SERVICE_ACCOUNT,
  // Cost guard + Postgres connection budget (instances x PG_POOL_MAX).
  maxInstances: 5,
  memory: "256MiB",
  timeoutSeconds: 30,
});

export const api = onRequest({ invoker: "public", secrets: [databaseUrl] }, app);

// No-op scheduled function (#114): proves Cloud Scheduler is enabled and permitted
// for the deployer. Real jobs (outbox relay #226, retention #115) replace it and
// follow the same shape: region from the global options, timeZone, declared secrets
// (checked by infra/validate-firebase-config.mjs). It touches no data.
export const schedulerHeartbeat = onSchedule(
  { schedule: "every day 03:00", timeZone: "Africa/Tunis", secrets: [databaseUrl], retryCount: 0 },
  async () => {
    console.log(JSON.stringify({ severity: "INFO", message: "scheduler heartbeat" }));
  },
);
