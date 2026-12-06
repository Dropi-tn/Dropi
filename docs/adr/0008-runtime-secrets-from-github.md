# ADR 0008: GitHub Environment secrets are the source of truth for runtime secrets

Status: Accepted
Date: 2026-12-06 (accepted by the issue owner, Bouchiba43)
Issue: #63

## Context
The Cloud Function reads `DATABASE_URL` from Google Secret Manager (`defineSecret`, ADR 0001). Until now its value could only be changed by a project Owner in Cloud Shell, while the migration credential (`DATABASE_URL_DIRECT`) already lived in the GitHub `production` Environment. Credential rotation (#54) and the switch to a least-privilege database role (#63) therefore needed manual steps outside GitHub, contrary to the goal of operating everything from GitHub.

## Decision
- The runtime value is managed as the **GitHub Environment secret `DATABASE_URL`** (per environment).
- The deploy job (`.github/workflows/_deploy.yml`) copies it to Secret Manager **before** `firebase deploy`, adding a new secret version only when the value differs; the function deploy then pins the latest version. The value is passed to that single step and never printed.
- Secret Manager remains the runtime store (the function never sees GitHub). The Secret Manager secret and its IAM (runtime SA = accessor, deployer = admin on that secret only) are still created by `infra/bootstrap.sh`.
- Rotation = change the GitHub secret, then deploy (push to `main` or run the workflow manually).

## Alternatives considered
- **Keep Secret Manager as the only source, edited in Cloud Shell** — every rotation needs an Owner and a terminal; easy to forget the second copy.
- **Give the function access to GitHub secrets** — impossible/undesirable; the runtime must not depend on GitHub.
- **A separate "rotate secrets" workflow** — more moving parts than syncing in the deploy that must happen anyway.

## Consequences
- The deployer service account must keep `roles/secretmanager.admin` on the `DATABASE_URL` secret (already granted by the bootstrap) — it can read the value, as it already holds the migration credential.
- GitHub becomes the single place to set or rotate the database credentials; protect the `production` Environment accordingly (#90).
- Old Secret Manager versions stay enabled until disabled manually (`gcloud secrets versions disable N`); the runbook covers it.

## Affected components
`.github/workflows/_deploy.yml`, `infra/bootstrap.sh`, [docs/firebase-deployment.md](../firebase-deployment.md) (secrets table, rotation), [infrastructure.md](../architecture/infrastructure.md).

## References
#54, #63, [ADR 0001](0001-firebase-hosting-functions-github-actions.md), [ADR 0003](0003-neon-postgres.md).
