// Cloud Functions (2nd gen) entry point. Firebase Hosting rewrites `/api/**`
// to this function (see firebase.json), so the Express app keeps its `/api`
// prefix and the frontend keeps calling same-origin `/api/...` URLs.
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret } from "firebase-functions/params";
import { onRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import app from "./app";
import { flags } from "./lib/flags";
import { pollDeliveryReports, runSmsBatch, twilioProvider } from "./lib/sms";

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

// SMS sender (#164, ADR 0017): sends the outbox SMS rows every 2 minutes while the
// `sms` setting is on. One instance, so two runs never overlap; the worker's claim
// (SKIP LOCKED) protects against it anyway. Twilio credentials: Secret Manager,
// created by infra/bootstrap.sh and synced from GitHub by the deploy (ADR 0008).
const twilioAccountSid = defineSecret("TWILIO_ACCOUNT_SID");
const twilioAuthToken = defineSecret("TWILIO_AUTH_TOKEN");
// Messaging Service SID (MG…) or the registered alphanumeric sender ID.
const twilioSender = defineSecret("TWILIO_SENDER");

export const smsRelay = onSchedule(
  {
    schedule: "every 2 minutes",
    timeZone: "Africa/Tunis",
    secrets: [databaseUrl, twilioAccountSid, twilioAuthToken, twilioSender],
    maxInstances: 1,
    timeoutSeconds: 120,
    retryCount: 0, // the next run picks up what is left; a platform retry could double-send
  },
  async () => {
    const current = await flags.get();
    if (!current.sms) return;
    const provider = twilioProvider({
      accountSid: twilioAccountSid.value(),
      authToken: twilioAuthToken.value(),
      sender: twilioSender.value(),
    });
    await runSmsBatch({
      provider,
      flags: current,
      // Tracking page origin; the custom domain (#199) will replace it.
      linkBase: `https://${process.env.GCLOUD_PROJECT}.web.app`,
    });
    // Delivery reports by polling (no public webhook: App Check guards /v1).
    await pollDeliveryReports({ provider });
  },
);
