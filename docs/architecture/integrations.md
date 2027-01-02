# External integrations

## Live
| Service | Used for | Where configured |
|---|---|---|
| Firebase Hosting / Cloud Functions | serving the site and API | `firebase.json`, `artifacts/api-server/src/function.ts` |
| Google Secret Manager | `DATABASE_URL` for the function | `infra/bootstrap.sh` (`FUNCTION_SECRETS`) |
| Google Workload Identity Federation | GitHub Actions → GCP without keys | `infra/bootstrap.sh`, `.github/workflows/_deploy.yml` |
| Neon PostgreSQL | application database | `DATABASE_URL` (Secret Manager), `DATABASE_URL_DIRECT` (GitHub Environment secret) |
| GitHub Actions | CI and deployments | `.github/` |

## Planned (not implemented — follow the issue)
| Integration | Status | Issue |
|---|---|---|
| Stripe (online payments; cash on delivery stays default) | decided (ADR 0009): US entity, TND else EUR; implementation after the pilot | epic #27 |
| Firebase Trigger Email + SMTP provider (Firestore `mail` queue fed from a Postgres outbox) | design decided in [ADR 0011](../adr/0011-email-trigger-email-outbox-relay.md); provider: Brevo SMTP relay ([ADR 0018](../adr/0018-email-provider-and-sender-domain.md)), domain and SPF/DKIM/DMARC pending (#117, #199); `enqueueEmail()` and the relay to `mail` in `src/lib/email` (#226: relayed right after the producer's commit, plus the scheduled `outboxSweep` every 30 minutes, which also reads delivery outcomes back into `email_deliveries`, retries transient SMTP failures (at most 5 sends) and suppresses hard bounces (#228); behind the `email` flag, **which stays off until Trigger Email is installed (#225: installed as code from `firebase.json`, deployed once `EMAIL_EXTENSION=on`, [runbook](../firebase-deployment.md#trigger-email-225))**, because without the extension nothing writes `delivery.expireAt` and the 7-day TTL of the retention register isn't enforced); Extensions shut down on 2027-03-31 → migration by 2027-02-28 | epic #222, #224–#232 |
| SMS provider (booking/delivery notifications) | Twilio, automatic in the pilot, sender ID via Twilio's Tunisia process ([ADR 0017](../adr/0017-sms-provider-and-sender-id.md)); adapter, templates and outbox worker in `src/lib/sms` (#164), behind the `sms` flag; the scheduled function, Twilio secrets and delivery reports are not wired yet | #163, #164 |
| Firebase Authentication (phone sign-in) + App Check | Identity Platform enabled, phone provider, TN-only SMS region, test number (console, [runbook §3 D](../firebase-deployment.md#d-firebase-authentication-console-only-128)); ID tokens verified by the API (`/api/v1` private by default), App Check required on `/api/v1` in production, `+216` numbers only ([ADR 0007](../adr/0007-authentication-and-roles.md)); App Check registration and enforcement on Identity Toolkit when the web app ships | #96, #130, #133 |
| Maps (address pins) | Leaflet + OSM-based tiles from a keyed provider, provider account to choose on price ([ADR 0015](../adr/0015-map-provider.md)) | #137, #138 |
| Cloud Storage (proof photos, courier documents) | planned | #105 |

## Rules for adding an integration
- Server-side only; credentials in Secret Manager via `FUNCTION_SECRETS` and `defineSecret`, never in the repo or client code.
- Calls to URLs that users or shops supply (webhooks) use `safeDeliver()` from `artifacts/api-server/src/lib/outbound-http` (SSRF protection, #113).
- Create clients lazily (no import-time connections), with timeouts and idempotency for retried calls.
- Side effects that must happen exactly once after a database change go through the planned outbox (#112), not inline in the request.
- Document the integration here and, for a new kind of dependency, in an ADR.
