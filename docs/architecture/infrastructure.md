# Infrastructure

The operational runbook (setup, IAM table, variables and secrets, rollback, troubleshooting) is [docs/firebase-deployment.md](../firebase-deployment.md). This page summarises the design; don't duplicate the runbook here.

## Platform (ADR 0001, ADR 0003)
- **Firebase project `dropi-tn`** (Blaze): Hosting serves `artifacts/dropi/dist/public`; `firebase.json` rewrites `/api/**` to function `api` in `europe-west1` and sets security headers.
- **Cloud Function `api`**: 2nd gen, Node 22, 256 MiB, `maxInstances: 5`, runs as `dropi-api-runtime@…`, reads secret `DATABASE_URL` (Secret Manager).
- **Neon PostgreSQL** (eu-central-1): pooled URL for the function, direct URL for migrations.

## CI/CD (`.github/`)
| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | PRs, push to `main` | shellcheck, codegen drift, migration drift + double apply on Postgres 18, tests, build, Firebase config validation, bundle loads without secrets, emulator full stack + landing browser check, docs link check |
| `deploy-production.yml` → `_deploy.yml` | **manual only**: run from `main` by a user in `PROD_DEPLOYERS`, typed confirmation | validate env → build/verify → WIF auth → enable APIs → migrate Neon → `firebase deploy --only hosting,functions` → smoke test |

Shared steps: `.github/actions/setup-workspace`, `build-and-verify`, `setup-firebase-cli`.

## Security headers (`firebase.json`, source `**`)
| Header | Value / purpose |
|---|---|
| `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Strict-Transport-Security` | baseline |
| `Content-Security-Policy-Report-Only` (#79) | `default-src 'self'`; the landing page's single inline `<script>` and `<style>` are allowed **by sha256 hash** (no `'unsafe-inline'`); `img-src 'self' data:` (inline favicon); `connect-src 'self'` (same-origin `/api`); `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, USB and motion sensors disabled |
| `Cross-Origin-Opener-Policy: same-origin` | isolates the browsing context from cross-origin popups/openers |

**The CSP hashes must match the built `index.html`.** Any edit to the inline script or style changes its hash: `infra/validate-firebase-config.mjs` (CI and every deploy) fails and prints the new `'sha256-…'` value to put in `firebase.json`, and the landing browser check fails on any CSP violation (Report-Only included). Hashes are computed on the LF checkout used by CI; a Windows checkout with `core.autocrlf` yields different hashes, so take the value from CI. The policy is **Report-Only** for now; switching to the enforcing `Content-Security-Policy` header is a follow-up once the landing script moves to a module (#7). Apps added under `/app`, `/t`, `/ops` (ADR 0013) need their own reviewed policy and may need to relax `Permissions-Policy` (e.g. `geolocation`).

## Supply chain
- pnpm workspace: `--frozen-lockfile`, `minimumReleaseAge` (1 day), `onlyBuiltDependencies`, security `overrides` in `pnpm-workspace.yaml`.
- CI gate: `pnpm audit --prod --audit-level high`; exceptions only in `auditConfig.ignoreGhsas` with reason + issue (none at the moment).
- Cloud Functions runtime: committed `artifacts/api-server/functions-runtime/{package.json,package-lock.json}` copied into the bundle by `build.mjs` (fails if versions drift from the workspace) and installed with `npm ci` in CI and Cloud Build.
- firebase-tools: committed `.github/actions/setup-firebase-cli/{package.json,package-lock.json}`, installed with `npm ci`.
- Dependabot (`.github/dependabot.yml`): GitHub Actions + the three npm lockfiles, weekly, with a cooldown.

## Identity and access
- GitHub → Google via **Workload Identity Federation**, restricted to repository id `1475773238` and `environment:production` on `refs/heads/main`. No service-account keys.
- Least-privilege service accounts and roles are created only by `infra/bootstrap.sh` (run by an Owner in Cloud Shell, idempotent).
- GitHub Environment `production`: variables `GCP_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`; secrets `DATABASE_URL_DIRECT` (owner/migrator, migrate step only) and `DATABASE_URL` (runtime role `dropi_app`, synced to Secret Manager before each function deploy — ADR 0008).

## Known risks (tracked)
| Risk | Issue |
|---|---|
| Anyone with write access can push to `main` (no branch protection on the current plan); mitigated: pushes no longer deploy, deploys are manual and restricted to `PROD_DEPLOYERS` | #90 |
| `--force` on deploy deletes functions missing from an older commit on rollback | #200 |
| No monitoring/alerts or backups yet | #61, #57 |
| Single environment by decision (no dev project): features ship dark behind flags; payments in Stripe test mode, sign-in with Firebase test numbers | #52 |
