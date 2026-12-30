# Infrastructure

The operational runbook (setup, IAM table, variables and secrets, rollback, troubleshooting) is [docs/firebase-deployment.md](../firebase-deployment.md). This page summarises the design; don't duplicate the runbook here.

## Platform (ADR 0001, ADR 0003)
- **Firebase project `dropi-tn`** (Blaze): Hosting serves `dist/hosting` (landing page + `artifacts/web` entries, assembled by `scripts/assemble-hosting.mjs`); `firebase.json` rewrites `/api/**` to function `api` in `europe-west1` and sets security headers.
- **Cloud Function `api`**: 2nd gen, Node 22, 256 MiB, `maxInstances: 5`, runs as `dropi-api-runtime@…`, reads secret `DATABASE_URL` (Secret Manager).
- **Neon PostgreSQL** (eu-central-1): pooled URL for the function, direct URL for migrations.
- **Firestore `(default)`** (eur3): only the email queue (`mail`, `mail_templates`; ADR 0011, #224). `firestore.rules` denies all client access (tested in the emulator; the validator rejects any rule other than `if false`); the runtime SA writes with `roles/datastore.user`; a TTL policy on `delivery.expireAt` (created by the bootstrap) deletes queued mail after 7 days.

## CI/CD (`.github/`)
| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | PRs, push to `main` | shellcheck, codegen drift, migration drift + double apply on Postgres 18, tests, build, Firebase config validation, bundle loads without secrets, emulator full stack + landing browser check, Firestore rules test (emulator), docs link check |
| `deploy-production.yml` → `_deploy.yml` | **manual only**: run from `main` by a user in `PROD_DEPLOYERS`, typed confirmation | validate env → build/verify → WIF auth → enable APIs → migrate Neon → `firebase deploy --only hosting,functions,firestore:rules` (plus `extensions` when `EMAIL_EXTENSION=on`: Trigger Email, #225) → smoke test → on smoke failure, a separate job (`issues: write` only) opens or updates an issue (#70) |

| `backup.yml` | nightly (01:17 UTC) and manual | `pg_dump` of Neon as the read-only `dropi_backup` role → private bucket `gs://<project>-db-backups` (30-day lifecycle) via WIF as `dropi-db-backup` (create-only); on failure, a separate job (`issues: write`) opens or updates an issue (#57, [runbook](../runbooks/backup.md)) |
| `restore-check.yml` | weekly (Sundays 03:47 UTC) and manual | downloads the newest dump via WIF as `dropi-db-restore-check` (read-only on the bucket), fails if it is older than 48 h, restores it into a throwaway Postgres 18 service container with `infra/restore-check.sh` (row counts and restore time in the summary); on failure, opens or updates an issue (#62, [runbook](../runbooks/backup.md#weekly-restore-check)). CI runs the same script on a dump of the test database and on empty and corrupted dumps |
| `restore-drill.yml` | manual, once a quarter and after a major Postgres upgrade | restores production into two new Neon branches (`restore-drill-*`): at a point in time and from the newest dump, then checks them and records RTO/RPO in the summary with `infra/restore-drill.sh`; always deletes both branches. Environment `restore-drill` (main only): a project-scoped Neon API key and WIF as the read-only `dropi-db-restore-check` (#184, [runbook](../runbooks/backup.md#quarterly-restore-drill)) |
| `zap-baseline.yml` | weekly (Mon 04:23 UTC), manual, and PRs touching `firebase.json` or `infra/zap/**` | OWASP ZAP baseline (#183, passive) of `/`, `/app/`, `/ops/`, `/terms` served by the Firebase emulators with a throwaway Postgres; fails on any high-risk alert; HTML reports attached; no secrets |
| `load-test.yml` | manual, and PRs touching `infra/load/**` | k6 load test (#182) against one local API instance and the Auth emulator, on a seeded throwaway Postgres service; no secrets, no cloud access; summary with requests, p95, failures and the runtime role's peak connections |
| `property-tests.yml` | nightly (02:43 UTC) and manual | order lifecycle property tests (#144) with 10,000 runs, and 300 random orders through `applyTransition()` on a throwaway Postgres service; no secrets; on a scheduled failure a separate job (`issues: write`) opens or updates an issue |

Shared steps: `.github/actions/setup-workspace`, `build-and-verify`, `setup-firebase-cli`.

## Security headers (`firebase.json`, source `**`)
| Header | Value / purpose |
|---|---|
| `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Strict-Transport-Security` | baseline |
| `Content-Security-Policy` (#79, enforced since #359) | `default-src 'self'`; the landing page's inline `<style>` is allowed **by sha256 hash**, and its script is a same-origin module (`script-src 'self'`, #124) (no `'unsafe-inline'`); `img-src 'self' data:` (inline favicon); `connect-src 'self'` (same-origin `/api`); `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, USB and motion sensors disabled |
| `Cross-Origin-Opener-Policy: same-origin` | isolates the browsing context from cross-origin popups/openers |

**The CSP hash must match the built `index.html`.** Any edit to the inline style changes its hash: `infra/validate-firebase-config.mjs` (CI and every deploy) fails and prints the new `'sha256-…'` value to put in `firebase.json`, and the Playwright suite fails on any CSP violation. Hashes are computed on the LF checkout used by CI; a Windows checkout with `core.autocrlf` yields different hashes, so take the value from CI. The policy is **enforced** (`Content-Security-Policy`, #359); `infra/validate-firebase-config.mjs` refuses a Report-Only fallback and the smoke test checks the header on `/`, `/app` and `/ops`. The emulator tests use `firebase.emulator.json`, generated by `infra/emulator-firebase-config.mjs`, which only adds the Auth emulator's local origin to `connect-src` of the sign-in policies. The `t` and `ops` apps (ADR 0013) will need their own reviewed policy and may need to relax `Permissions-Policy` (for example `geolocation`).

**Ops console `/ops{,/**}`** (#141) sends the same CSP as `/app`, plus `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow` (ADR 0013); it keeps the stricter `Cross-Origin-Opener-Policy: same-origin` of `**` (no sign-in pop-ups there). The validator checks these three.

**Customer app `/app{,/**}`** has its own policy. It is a later header source than `**`, and the later source wins for the same header name; this was checked in the Hosting emulator.
- `Content-Security-Policy` allows no inline code (the Vite build has none) and only the origins that sign-in and App Check use:
  - `script-src`: reCAPTCHA (`www.google.com/recaptcha/`, `www.gstatic.com/recaptcha/`) and `apis.google.com` (Google popup);
  - `connect-src`: `identitytoolkit`, `securetoken` and `content-firebaseappcheck.googleapis.com`;
  - `frame-src`: reCAPTCHA and `dropi-tn.firebaseapp.com` (auth handler).
- `Cross-Origin-Opener-Policy: same-origin-allow-popups`, so the Google sign-in popup (ADR 0016) can report back to the page.
- `infra/app-browser-check.mjs` fails on any CSP violation during the whole sign-in flow, except for the emulators' local origins.

## Supply chain
- pnpm workspace: `--frozen-lockfile`, `minimumReleaseAge` (1 day), `onlyBuiltDependencies`, security `overrides` in `pnpm-workspace.yaml`.
- CI gate: `pnpm audit --prod --audit-level high`; exceptions only in `auditConfig.ignoreGhsas` with reason + issue (none at the moment).
- Cloud Functions runtime: committed `artifacts/api-server/functions-runtime/{package.json,package-lock.json}` copied into the bundle by `build.mjs` (fails if versions drift from the workspace) and installed with `npm ci` in CI and Cloud Build.
- firebase-tools: committed `.github/actions/setup-firebase-cli/{package.json,package-lock.json}`, installed with `npm ci`.
- Firestore rules test: committed `infra/firestore-rules-test/{package.json,package-lock.json}` (CI only), installed with `npm ci`.
- Dependabot (`.github/dependabot.yml`): GitHub Actions + the four npm lockfiles, weekly, with a cooldown.

## Identity and access
- GitHub → Google via **Workload Identity Federation**, restricted to repository id `1475773238` and `environment:production` on `refs/heads/main`. No service-account keys.
- Least-privilege service accounts and roles are created only by `infra/bootstrap.sh` (run by an Owner in Cloud Shell, idempotent).
- GitHub Environment `production`: variables `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`; secrets `DATABASE_URL_DIRECT` (owner/migrator, migrate step only) and `DATABASE_URL` (runtime role `dropi_app`, synced to Secret Manager before each function deploy — ADR 0008).

## Logs and personal data (#91)
- Application logs (pino, `artifacts/api-server/src/lib/logger.ts`) go to Cloud Logging. Retention is the Cloud Logging `_Default` bucket setting (30 days by default); do not extend it or export logs without updating the retention register (#85).
- Never log request bodies, emails, phone numbers, addresses, tokens or codes. The logger enforces it as a safety net: the `err` serializer drops PostgreSQL `detail`, `parameters`, `where` and `internalQuery` (they can hold row values such as an email on a unique violation), and `redact` masks `email`, `phone`, `address`, `token`, `password` (up to three levels deep) and `code` (top level, `body`, `payload`).
- Log the error object under `err` (`req.log.error({ err }, "message")`) so the serializer applies; the error code, constraint and table name stay available for diagnosis.

## Known risks (tracked)
| Risk | Issue |
|---|---|
| Anyone with write access can push to `main` (no branch protection on the current plan); mitigated: pushes no longer deploy, deploys are manual and restricted to `PROD_DEPLOYERS` | #90 |
| Monitoring alerts are scripted (`bootstrap.sh --alert-email`, `--budget`) but only active once an Owner has run them; the restore drill needs its Environment and Neon key | #61, #184 |
| Single environment by decision (no dev project): features ship dark behind flags; payments in Stripe test mode, sign-in with Firebase test numbers | #52 |
