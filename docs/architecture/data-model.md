# Data model

## Storage
- **PostgreSQL 18 on Neon** (eu-central-1) — the only application database (ADR 0003).
- Schema in TypeScript with Drizzle: `lib/db/src/schema/*.ts`, exported from `lib/db/src/schema/index.ts`.
- Migrations: committed SQL in `lib/db/migrations/` (drizzle-kit), tracked in `public.__drizzle_migrations`; applied by the deploy job before new code goes live (ADR 0002).
- Client: `lib/db/src/index.ts` exports `db` (Drizzle) and `pool` (node-postgres) as **lazy** proxies; the pool is created on first use (`PG_POOL_MAX`, default 2).

## Database roles
| Role | Used by | Privileges |
|---|---|---|
| owner (`neondb_owner` on Neon, `postgres` in CI) | migrations in the deploy job (`DATABASE_URL_DIRECT`) | owns the schema |
| `dropi_app` | the Cloud Function at runtime (`DATABASE_URL`) | `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE, SELECT` on sequences — no `CREATE`, `DROP`, `TRUNCATE`, no access to `__drizzle_migrations`. Created `NOLOGIN` by migration `0001_app_role.sql`; login/password set per environment out of band. Default privileges cover tables created by later migrations. |

## Tables (implemented)
### `waitlist_signups` — `lib/db/src/schema/waitlist-signups.ts`
| Column | Type | Notes |
|---|---|---|
| `id` | serial PK | |
| `first_name` | text, nullable | required by the API for tag `seller-guide` |
| `email` | text, not null | lower-cased and trimmed by the API |
| `tag` | text, not null | `waitlist` or `seller-guide` (API enum) |
| `monthly_orders` | text, nullable | `under-20`, `20-100`, `over-100` |
| `created_at`, `updated_at` | timestamptz | `updated_at` set on upsert |

Unique index `waitlist_signups_email_tag_unique (email, tag)` — one row per address and list. Owner: the waitlist routes in `artifacts/api-server/src/routes/waitlist/`. Contains personal data (email, first name).

### `audit_events` — `lib/db/src/schema/audit-events.ts` (append-only)
| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `occurred_at` | timestamptz | default `now()` |
| `actor_id`, `actor_role` | text | who acted (user id once #95 exists) and in which role |
| `action` | text | e.g. `order.reassign`, `role.grant`, `pii.reveal`, `cash.record` |
| `entity_type`, `entity_id` | text | what was acted on |
| `request_id` | text | correlates with logs |
| `summary` | jsonb | ids and changed field names only — **no personal data** |

Append-only: `dropi_app` has only `INSERT, SELECT`; triggers reject `UPDATE`, `DELETE` and `TRUNCATE` for every role (migration `0002_audit_events.sql`). Corrections are new events. Write it with `recordAuditEvent()` (`artifacts/api-server/src/lib/audit/`) inside the same transaction as the change. Retention to be set in the register (#85).

## Conventions
- One file per table; export the table, a `createInsertSchema` insert schema and inferred types.
- Integer minor units for money (millimes), never floats; `timestamptz` for time.
- Expand-only migrations per release; contract steps later with the `E4-contract-migration` label.
- Every personal-data column is listed in the retention register (#85).

## Planned (see the roadmap #53)
Users and roles (#95), addresses (#100), zones/prices/slots (#99), orders and order events (#101), idempotency keys (#145), outbox (#112), tracking tokens (#102), ledger (#107), payments (#110). A Firestore database exists in project `dropi-tn` but holds no application data; it is reserved for the planned email queue (#224).

## Known inconsistencies
- `lib/db` uses `drizzle-zod` with `zod/v4` imports, while the generated `lib/api-zod` uses zod 3 syntax (Orval `version: 3`, see `lib/api-spec/orval.config.ts`). Both come from the `zod` ^3.25 package; don't mix schemas from the two in one validation.
- Uniqueness on `(email, tag)` is case-sensitive at the database level (#59).
