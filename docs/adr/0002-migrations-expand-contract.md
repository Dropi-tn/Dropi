# ADR 0002: Versioned migrations, expand then contract

Status: accepted (2026-12-05)

## Context

The schema was applied with `drizzle-kit push`, which changes the database to match the code with no history and no review. A rollback to the previous app version could then meet a database it no longer understands.

## Decision

- Schema changes ship as committed SQL migrations in `lib/db/migrations`, created with `pnpm --filter @workspace/db run generate` and applied with `pnpm --filter @workspace/db run migrate`.
- Replit's post-merge hook runs `migrate` instead of `push`. `push` stays for local experiments only.
- **Expand then contract.** A release may only add things (tables, nullable columns, indexes) and backfill them. Removing or renaming a column happens in a later release, once no running version reads it. This keeps the previous version working if we roll back.
- The baseline migration uses `IF NOT EXISTS`, so databases created earlier with `push` adopt migrations without losing data.
- CI fails when the schema changes without a matching migration.

## Consequences

- Every schema change is reviewed as SQL in the pull request.
- Destructive changes take two releases.
- Rolling back the app never needs a down migration.

## Enforcement (#69)

`.github/workflows/migration-lint.yml` runs `scripts/check-migrations.mjs` on every pull request that touches `lib/db/migrations/`. For each new or changed `.sql` file:

- Contract statements fail the check unless the PR has the `E4-contract-migration` label: `DROP` (except `DROP NOT NULL`), `RENAME`, `ALTER TYPE` (except `ADD VALUE`), `ALTER COLUMN ... TYPE`, `SET NOT NULL`, `ADD COLUMN ... NOT NULL` without a default, `TRUNCATE`, `DELETE FROM`. Comments and string literals are ignored.
- The first statement must be `SET lock_timeout = '...'` (`SET LOCAL` and `SET SESSION` also accepted). The label never excuses a missing `lock_timeout`.
- Adding or removing the label re-runs the check. Migrations already on `main` are not re-scanned.
- Known limits: it is a text scan, so a keyword inside a function body may need the label, and constraints added to existing tables (`ADD CONSTRAINT`) are not flagged.
