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
| `lang` | text, nullable | time-calculator signups: page language `fr`, `ar` or `en` (validated by the API, #122) |
| `send_report` | boolean, nullable | time-calculator signups: whether the visitor asked to receive the report by email |
| `report` | jsonb, nullable | time-calculator inputs and results; bounded shape validated by the API (#122). No personal data beyond the row's email |
| `report_sent_at` | timestamptz, nullable | set when the report email has been delivered |
| `created_at`, `updated_at` | timestamptz | `updated_at` set on upsert |

The four time-calculator columns (#121, migration `0004`) are nullable and NULL for the other forms, so older code keeps working (expand-only).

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

### `outbox` — `lib/db/src/schema/outbox.ts` (#112)
Generic transactional outbox for emails, SMS and outbound webhooks: the side effect is written in the same transaction as the business change and delivered later by a worker, so it is sent if and only if the change committed.
| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `kind` | text | `email`, `sms` or `webhook` (validated in TypeScript, not by a DB check, so new kinds need no contract migration) |
| `payload` | jsonb | message data; **may contain personal data** (recipient, text) — never log it |
| `status` | text | `pending` (default), `processing`, `sent`, `failed` |
| `attempts` | integer | delivery attempts so far, default 0 |
| `next_attempt_at` | timestamptz | earliest time a worker may (re)try; default `now()`; push forward to back off |
| `sent_at` | timestamptz, nullable | set when delivered |
| `last_error` | text, nullable | provider error code/message, no personal data |
| `dedupe_key` | text, **unique** | identifies the logical message (e.g. `order:<id>:booked`); enqueueing an existing key is a no-op |
| `created_at` | timestamptz | |

Index `outbox_due_idx (status, next_attempt_at)` serves the worker poll (`WHERE status = 'pending' AND next_attempt_at <= now() ... FOR UPDATE SKIP LOCKED`). Enqueue with `enqueueOutbox(tx, { kind, dedupeKey, payload })` (`artifacts/api-server/src/lib/outbox/`) inside the business transaction; a duplicate key returns `{ enqueued: false }` without aborting the transaction. Workers, retry policy and purge of sent rows belong to the consuming issues (#164 SMS, #194 webhooks, email relay #226) and to the retention job (#115).

## Conventions
- One file per table; export the table, a `createInsertSchema` insert schema and inferred types.
- Integer minor units for money (millimes), never floats; `timestamptz` for time.
- Expand-only migrations per release; contract steps later with the `E4-contract-migration` label.
- Every personal-data column is listed in the retention register (#85).

## Planned (see the roadmap #53)
Users and roles (#95), addresses (#100), zones/prices/slots (#99), orders and order events (#101), idempotency keys (#145), tracking tokens (#102), ledger (#107), payments (#110). A Firestore database exists in project `dropi-tn` but holds no application data; it is reserved for the planned email queue (#224).

## Known inconsistencies
- `lib/db` (drizzle-zod, `zod/v4` import) and the generated `lib/api-zod` (Orval `version: 4`) both use zod 4 (`catalog: zod ^4.6.7`). API payloads are validated with `lib/api-zod`; `lib/db` insert schemas are for database-level use.
- Uniqueness on `(email, tag)` is case-sensitive at the database level (#59).
