# System design

## Components (implemented)
```mermaid
flowchart LR
  browser([Browser]) -->|https://dropi-tn.web.app| hosting[Firebase Hosting<br/>static landing page]
  hosting -->|"/api/** rewrite"| fn["Cloud Function `api` (2nd gen, europe-west1)<br/>Express app"]
  fn -->|"DATABASE_URL (Secret Manager), pooled, TLS"| pg[(Neon PostgreSQL 18<br/>eu-central-1)]
  gha[GitHub Actions] -->|"WIF, no keys"| gcp[Firebase / GCP]
  gha -->|"migrations (DATABASE_URL_DIRECT)"| pg
```

- **One backend**: the Express app in `artifacts/api-server/src/app.ts`, used by two thin entry points — `src/index.ts` (local Node server, needs `PORT`) and `src/function.ts` (Cloud Function `api`).
- **Same-origin API**: Hosting rewrites `/api/**` to the function, so browsers call relative `/api/...` URLs; no CORS or API base URL is needed in production.
- **One database**: Neon PostgreSQL, accessed only by the API through `@workspace/db`.
- **Contract**: `lib/api-spec/openapi.yaml` generates the server-side validation schemas and the browser client (ADR 0004).

## Request flow (waitlist signup)
1. The landing page script posts JSON to `/api/waitlist`.
2. Hosting forwards to the `api` function; `pino-http` logs method, path (no query) and status.
3. The route validates the body with `CreateWaitlistSignupBody` (api-zod), normalises the email, upserts into `waitlist_signups` on `(email, tag)`.
4. Response `201 {success, message}`, or `400/500 {error}`.

## Environments
| Environment | Firebase project | Database | Deployed from |
|---|---|---|---|
| production | `dropi-tn` | Neon main branch | `main` (automatic) |
| development | *planned* `dropi-tn-dev` (#66) | *planned* Neon `dev` branch (#67) | `develop` (workflow present, disabled) |
| CI | `demo-dropi` (emulators, offline) | Postgres 18 service container | every PR and push to `main` |

## Cross-cutting properties
- **Statelessness**: function instances keep no state besides a small lazy Postgres pool (`maxInstances: 5`, `PG_POOL_MAX` default 2).
- **Deploy-time loading**: the Firebase CLI imports the bundle without secrets, so modules must not connect or throw at import time.
- **Rollback**: redeploy an older commit; migrations are expand-only so old code works on the new schema (ADR 0002).

## Not built yet
Authentication, booking, ops console, courier app, payments, notifications — see [README.md](README.md#pending-decisions) and the roadmap #53.
