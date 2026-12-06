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
| `deploy-production.yml` → `_deploy.yml` | push to `main`, manual (typed confirmation) | validate env → build/verify → WIF auth → enable APIs → migrate Neon → `firebase deploy --only hosting,functions` → smoke test |
| `deploy-development.yml` | push to `develop` | same as production, disabled until #42 |

Shared steps: `.github/actions/setup-workspace`, `build-and-verify`, `setup-firebase-cli`.

## Supply chain
- pnpm workspace: `--frozen-lockfile`, `minimumReleaseAge` (1 day), `onlyBuiltDependencies`, security `overrides` in `pnpm-workspace.yaml`.
- CI gate: `pnpm audit --prod --audit-level high`; exceptions only in `auditConfig.ignoreGhsas` with reason + issue (currently GHSA-mrhx-c7xc-m3w5 → #246).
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
| Anyone with write access can push to `main` (no branch protection on the current GitHub plan) | #90 |
| `--force` on deploy deletes functions missing from an older commit on rollback | #200 |
| No monitoring/alerts or backups yet | #61, #57 |
| Single environment (no dev project) | #42 |
| Leaked database owner password must be rotated | #54 |
