# ADR 0001: Firebase Hosting + Cloud Functions, deployed only from GitHub Actions

Status: Accepted
Date: 2026-12-06 (recording a decision implemented in #35, #201–#203)
Issue: #239

## Context
The app was prototyped on Replit. The team wanted a managed platform for a low-traffic product in Tunisia, with everything (configuration, credentials, deployments) controlled from GitHub and no manual deploys from laptops.

## Decision
- Firebase Hosting serves the static frontend; `/api/**` is rewritten to a single 2nd-gen Cloud Function `api` (Node 22, `europe-west1`) that runs the existing Express app.
- Deployments run only in GitHub Actions (`.github/workflows/_deploy.yml`) to production project `dropi-tn`, from `main`. Since 2026-12-08 (#90) they are **manual** (*Deploy — production*, users in `PROD_DEPLOYERS`), not on every push. No development project (decision 2026-12-08).
- GitHub authenticates to Google with Workload Identity Federation bound to the repository id and the `production` environment on `main`; no service-account keys.
- GCP resources and IAM are created by the idempotent `infra/bootstrap.sh`, run once by a project Owner.

## Alternatives considered
- **Stay on Replit** — no reproducible infrastructure, single-vendor dev/prod coupling.
- **Cloud Run directly** — more configuration for no current benefit; Functions 2nd gen already runs on Cloud Run.
- **Service-account JSON key in GitHub** — long-lived credential; rejected in favour of WIF.

## Consequences
- Same-origin API, no CORS needs in production.
- The bundle is imported by the Firebase CLI at deploy time without secrets: modules must not connect or throw at import time.
- `firebase deploy --force` deletes functions not present in the deployed commit (rollback caveat, #200).
- Firebase Extensions (used for email, #222) shut down on 2027-03-31; anything built on them needs a migration plan.

## Affected components
`firebase.json`, `artifacts/api-server/src/function.ts`, `artifacts/api-server/build.mjs`, `.github/workflows/*`, `.github/actions/*`, `infra/*`, `docs/firebase-deployment.md`.

## References
#35, #201, #202, #203, [docs/firebase-deployment.md](../firebase-deployment.md).
