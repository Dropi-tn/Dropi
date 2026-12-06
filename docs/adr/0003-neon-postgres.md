# ADR 0003: PostgreSQL on Neon as the application database

Status: Accepted
Date: 2026-12-06 (recording the team decision of 2026-12-05)
Issue: #239

## Context
The API was written with Drizzle ORM for PostgreSQL, and the team had invested in versioned migrations (ADR 0002) and Postgres-backed tests (#33). A migration to Firestore was prototyped and rejected by the team.

## Decision
- The application database is **PostgreSQL 18 on Neon** (AWS eu-central-1, close to `europe-west1`).
- The Cloud Function uses Neon's **pooled** connection string from Secret Manager (`DATABASE_URL`); migrations use the **direct** string (`DATABASE_URL_DIRECT`, GitHub Environment secret) in the deploy job.
- `lib/db` creates its pool lazily (default `PG_POOL_MAX=2`) so that `maxInstances × pool` stays within Neon's limits.
- Firestore is **not** used for application data. (It may only serve as the transport queue for the planned email extension, #224.)

## Alternatives considered
- **Firestore** — would have discarded the Drizzle schema, migrations and tests; weaker fit for relational data (orders, ledger). Rejected.
- **Cloud SQL** — higher fixed cost for a pilot.
- **Self-hosted Postgres** — operational burden.

## Consequences
- Neon may scale to zero: the first request after idle can take ~1 s (timeouts allow for it).
- Point-in-time recovery depends on the Neon plan; independent backups are planned (#57).
- Two copies of the credential (Secret Manager and GitHub) must be rotated together (#54).

## Affected components
`lib/db/*`, `artifacts/api-server/src/routes/*`, `artifacts/api-server/src/function.ts`, `.github/workflows/_deploy.yml`, `infra/bootstrap.sh`.

## References
[ADR 0002](0002-migrations-expand-contract.md), #33, #34, #35, #54, #57.
