---
paths:
  - ".github/**"
  - "infra/**"
  - "firebase.json"
---
# Infrastructure rules

Details: [docs/architecture/infrastructure.md](../../docs/architecture/infrastructure.md) and the runbook [docs/firebase-deployment.md](../../docs/firebase-deployment.md).

1. **Only GitHub Actions deploys.** Production = the manual *Deploy — production* workflow from `main`, run by a user listed in the repository variable `PROD_DEPLOYERS` (#90). There is no development project. No `firebase deploy` from laptops.
2. Deploy logic lives once in `.github/workflows/_deploy.yml`; shared steps in `.github/actions/*`. Don't duplicate them in new workflows.
3. Pin every third-party action to a commit SHA with a version comment; keep `permissions` minimal per job; pass inputs through `env:` (never interpolate untrusted values into `run:`).
4. GCP resources, APIs and IAM change only through `infra/bootstrap.sh` (idempotent; run by a project Owner in Cloud Shell). Document new roles in `docs/firebase-deployment.md` §4.
5. Keep `firebase.json`, `artifacts/api-server/src/function.ts` and `infra/validate-firebase-config.mjs` consistent (region, runtime, rewrites, `functions.ignore` with `*.local` and `.env*`). The validator runs in CI.
6. `firebase deploy` uses `--force`: rolling back to an older commit deletes functions it doesn't define. `_deploy.yml` stops such a deploy unless the operator confirms the names in `delete_functions` (#200); keep that guard inline in the workflow (on a rollback the checked-out scripts are the old commit's). Note the rollback impact in any PR adding a function.
7. Shell scripts must pass `shellcheck --severity=warning` (CI).
8. Dependencies installed outside pnpm come from committed lockfiles with `npm ci` (`artifacts/api-server/functions-runtime`, `.github/actions/setup-firebase-cli`); never `npm install` unpinned packages in workflows.
