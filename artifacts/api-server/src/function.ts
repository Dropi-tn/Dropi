// Cloud Functions (2nd gen) entry point. Firebase Hosting rewrites `/api/**`
// to this function (see firebase.json), so the Express app keeps its `/api`
// prefix and the frontend keeps calling same-origin `/api/...` URLs.
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { eveningCloseCheck } from "./lib/cash/closes";
import { firestoreMailQueue, runEmailDeliverySync, runEmailRelay } from "./lib/email";
import { flags } from "./lib/flags";
import { runRetention } from "./lib/retention";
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

// Retention job (#115). Dry run unless the runtime flag `retention_apply` is on (ADR 0012,
// default off): the first production runs only log what WOULD be deleted. Enabling deletion
// is a decision for the owner after reading those reports (docs/runbooks/retention.md).
// A flag rather than a Firebase param: a param with no value stops non-interactive deploys.

export const retentionPurge = onSchedule(
  { schedule: "every day 03:30", timeZone: "Africa/Tunis", secrets: [databaseUrl], retryCount: 0, timeoutSeconds: 300 },
  async () => {
    const report = await runRetention({ apply: (await flags.get()).retention_apply });
    // A failed rule must turn the run red so the error alert (#61) fires.
    if (report.failed.length > 0) throw new Error(`retention rules failed: ${report.failed.join(", ")}`);
  },
);

// Evening cash check (#180): couriers still holding cash with no confirmed close for the
// day. A missing close turns the run red, so the error alert (#61) fires. Only with the
// `courier_cash` setting on.
export const cashCloseCheck = onSchedule(
  { schedule: "every day 21:30", timeZone: "Africa/Tunis", secrets: [databaseUrl], retryCount: 0, timeoutSeconds: 120 },
  async () => {
    if (!(await flags.get()).courier_cash) return;
    const report = await eveningCloseCheck();
    if (report.unclosed.length > 0) throw new Error(`cash not closed for ${report.unclosed.length} courier(s)`);
  },
);

// Outbox sweep (#226, ADR 0011 amendment of 2026-12-15): every 30 minutes, retries the outbox
// rows not handed over right after their transaction (producers relay at once with
// `relayEnqueuedEmails`). One job for every outbox kind, so the outbox stays within the
// three free Cloud Scheduler jobs; the SMS relay (#368) joins it here. Not every minute: each
// run reads the settings in Postgres, and Neon only suspends after ~5 idle minutes, so a
// per-minute job would keep the compute awake all month (ADR 0024, zero-cost pilot).
// It also reads delivery outcomes back (#228). Does nothing unless `email` is on. Needs
// roles/datastore.user on the runtime account (#224).
export const outboxSweep = onSchedule(
  { schedule: "every 30 minutes", timeZone: "Africa/Tunis", secrets: [databaseUrl], retryCount: 0, timeoutSeconds: 60 },
  async () => {
    // The sync's time budget counts from here, so the whole sweep stays inside 60 s.
    const startedAt = Date.now();
    const settings = await flags.get();
    if (!settings.email) return;
    const queue = firestoreMailQueue();
    await runEmailRelay({ queue, flags: settings });
    // Then read back what Trigger Email did with what was handed over: retries transient
    // failures, suppresses hard bounces (#228).
    await runEmailDeliverySync({ reader: queue, flags: settings, startedAt });
  },
);
