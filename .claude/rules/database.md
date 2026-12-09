---
paths:
  - "lib/db/**"
---
# Database rules

Details: [docs/architecture/data-model.md](../../docs/architecture/data-model.md), [ADR 0002](../../docs/adr/0002-migrations-expand-contract.md), [ADR 0003](../../docs/adr/0003-neon-postgres.md).

1. Schema lives in `lib/db/src/schema/<table>.ts`, one file per table, exported from `lib/db/src/schema/index.ts` (table, insert schema via `drizzle-zod`, types).
2. Every schema change ships a committed migration: `pnpm --filter @workspace/db run generate`. CI fails when the schema changes without one. Never edit a migration already on `main`.
3. **Expand then contract.** A release may only add tables, nullable columns, indexes and backfills. Drops, renames, type changes and `SET NOT NULL` ship in a later release with the `E4-contract-migration` label (enforced by `migration-lint.yml`). Every new migration starts with `SET lock_timeout = '5s';`. Rollback = redeploying older code, so old code must work on the new schema.
4. Migrations run in the deploy job against Neon's **direct** URL before the new code goes live. Never run `drizzle-kit push` (or `push-force`) against Neon; `push` is for throwaway local databases only.
5. Money is integer minor units (millimes); never floats. Timestamps are `timestamptz`.
6. The pool in `lib/db/src/index.ts` is lazy and small (Cloud Functions × `PG_POOL_MAX`). Do not create other pools or connect at import time.
7. Personal data columns must be added to the [retention register](../../docs/privacy/retention.md) in the same PR.
8. The API runs as `dropi_app` (DML only). Migrations must not depend on the app role having more rights; tables created by migrations get its grants through default privileges (`0001_app_role.sql`). Never grant DDL to `dropi_app`.
