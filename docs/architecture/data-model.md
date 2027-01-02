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
| `dropi_backup` | the nightly backup job (`backup.yml`, `DATABASE_URL_BACKUP`, #57) | `SELECT` on every table (including `__drizzle_migrations`, needed to restore) and sequence — nothing else. Created `NOLOGIN` by migration `0013_backup_role.sql`; login set out of band ([runbooks/backup.md](../runbooks/backup.md)). Default privileges cover later tables. |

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
| `report` | jsonb, nullable | time-calculator answers `{ method, parcelsPerYear, senderTripMinutes, waitingMinutes, recipientMoves, recipientTripMinutes?, city?, hoursPerYear }`; the shape is validated by the API, which also computes `hoursPerYear` (#122). No personal data beyond the row's email, except the free-text `city` |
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

Append-only: `dropi_app` has only `INSERT, SELECT`; triggers reject `UPDATE`, `DELETE` and `TRUNCATE` for every role (migration `0002_audit_events.sql`). Corrections are new events. Write it with `recordAuditEvent()` (`artifacts/api-server/src/lib/audit/`) inside the same transaction as the change. Retention: 3 years ([retention register](../privacy/retention.md)).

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
| `dedupe_key` | text, **unique** | identifies the logical message (e.g. `order:<id>:booked:customer`, #164); enqueueing an existing key is a no-op |
| `created_at` | timestamptz | |

Index `outbox_due_idx (status, next_attempt_at)` serves the worker poll (`WHERE status = 'pending' AND next_attempt_at <= now() ... FOR UPDATE SKIP LOCKED`). Enqueue with `enqueueOutbox(tx, { kind, dedupeKey, payload })` (`artifacts/api-server/src/lib/outbox/`) inside the business transaction; a duplicate key returns `{ enqueued: false }` without aborting the transaction. Workers, retry policy and purge of sent rows belong to the consuming issues (#164 SMS, #194 webhooks, email relay #226) and to the retention job (#115). SMS rows (#164): payload `{orderId, event, audience}` (no phone or text), plus `providerMessageId` once sent; `processing` rows older than 15 minutes end `failed` (`unknown_outcome`), never resent.

### `email_deliveries` — `lib/db/src/schema/email-deliveries.ts` (#228, ADR 0011 §1)
What Trigger Email did with each email the relay handed to the Firestore `mail` queue (`outbox.status = 'sent'` only means handed over). One row per email outbox row: `outbox_id` (primary key, FK to `outbox` **ON DELETE CASCADE**, so it follows the outbox's retention), `state` (`pending`, `retrying`, `delivered`, `failed`, `unknown`), `smtp_attempts` (`delivery.attempts`), `retries_requested`, `error_class` (`transient`, `recipient`, `rejected`, `lease_expired`, `missing`, `unknown`), `smtp_code` (`5.1.1` or `550`), `message_id` (the provider's), `checked_at`, `final_at` (set once the outcome is final; partial index `email_deliveries_open_idx` on open rows). **No error text**: the extension's can quote the address. Written by `runEmailDeliverySync()` in the 30-minute `outboxSweep`, which also writes `RETRY` on the mail document for transient failures (at most 5 sends) and never retries a lease expiry.

### `email_suppressions` — `lib/db/src/schema/email-suppressions.ts` (#228)
Addresses not to send to again: `address_sha256` (primary key, SHA-256 of the trimmed, lower-cased address, CHECK 64 hex characters), `reason` (`bounce`), `smtp_code`, `outbox_id` (the failed email, no FK), `created_at`. Added on a permanent recipient failure (SMTP 5.1.1, 5.1.2, 5.1.3, 5.1.6, 5.1.10, 5.2.1, or all recipients rejected; never 5.1.7/5.1.8, which are sender errors); the relay checks every recipient against it and fails a match with `last_error = suppressed` without handing it over. Never the address itself (retention register).

### `email_unsubscribe_tokens` — `lib/db/src/schema/email-unsubscribe-tokens.ts` (#229)
One row per **optional** email: `token_sha256` (primary key, CHECK 64 hex characters; the email carries the random 256-bit token itself, never stored), `waitlist_signup_id` (FK **ON DELETE SET NULL**: unsubscribing deletes the signup and the row stays to answer "already unsubscribed"), `outbox_id` (no FK), `created_at`, `used_at`. Written by `enqueueEmail()` in the producer's transaction; read by `/api/email/unsubscribe`. Users join with a new nullable column once they have verified addresses (#233).

### `users` — `lib/db/src/schema/users.ts` (#95, ADR 0007)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()`; the id used everywhere for ownership (no sequential ids to guess) |
| `firebase_uid` | text, **unique**, not null | Firebase Auth uid (the token's `sub`) |
| `phone_e164` | text, **unique**, nullable | from the verified token, never from a request body; CHECK E.164 format; NULL once anonymised |
| `lang` | text, nullable | `fr`, `ar` or `en` (CHECK) |
| `name` | text, nullable | the account holder's name, given once (#496, migration `0031_user_name`); CHECK 1–120 characters after trim; copied into each new order's `pickup.recipientName` (the label when null); NULL once anonymised |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz, nullable | set by account deletion (#165); a deleted user is refused by the API |
| `tokens_valid_after` | timestamptz, nullable | session revocation (#97): ID tokens with `auth_time` at or before it are refused (401 `session_revoked`); whole seconds, never moved backwards |
| `banned_at` | timestamptz, nullable | ban (#97): refused with 403 `account_suspended` even after a new sign-in |

Created lazily by `POST /api/v1/me` (#129). Contains personal data (phone number); see the [retention register](../privacy/retention.md).

### `user_roles` — `lib/db/src/schema/user-roles.ts` (#95, ADR 0007)
| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `user_id` | uuid, FK → `users.id` | |
| `role` | text | CHECK: `customer`, `courier`, `ops`, `support`, `admin`, `shop_member` |
| `shop_id` | uuid, nullable | required exactly for `shop_member` (CHECK); the `shops` table exists (#189); its FK comes as a later contract migration (E4), since old code and tests may hold ids without a shop row |
| `created_at` | timestamptz | |

Unique `(user_id, role, shop_id)` with `NULLS NOT DISTINCT`: a global role is held at most once, `shop_member` once per shop. **The API reads roles from this table on every request**; Firebase custom claims are only a UI hint. Staff roles (`ops`, `support`, `admin`) are never granted over HTTP (#160) and every grant or removal is audited.

### `runtime_config` — `lib/db/src/schema/runtime-config.ts` (#75, ADR 0012)
| Column | Type | Notes |
|---|---|---|
| `key` | text PK | a key of the registry in `artifacts/api-server/src/lib/flags/registry.ts`; other keys are ignored |
| `value` | jsonb | validated by the registry's schema on read; an invalid value falls back to the default |
| `updated_at` | timestamptz | |
| `updated_by` | text, nullable | `github:<login>` of the operator |

No row = default (every flag off). Written only by `set-config.yml` (audited); read through a 60 s cache. No personal data.

### `idempotency_keys` — `lib/db/src/schema/idempotency-keys.ts` (#145, ADR 0006 §5)
| Column | Type | Notes |
|---|---|---|
| `user_id`, `key` | uuid FK → `users.id` (cascade), text | primary key: keys are per user |
| `request_hash` | text | SHA-256 of method, path and canonical JSON body (not the body) |
| `status` | text | `in_progress` or `completed` (CHECK); completed rows have `response_code` and `completed_at` |
| `response_code`, `response_body` | integer, jsonb | the stored response, replayed to retries; **may contain personal data** |
| `created_at`, `completed_at` | timestamptz | index on `created_at` for the 48 h clean-up |

Used by the `idempotent()` middleware (`artifacts/api-server/src/middlewares/idempotency.ts`). Rows older than 48 h are ignored and deleted in small batches by the API; see the [retention register](../privacy/retention.md).

### Pricing and slots — `zones`, `price_tables`, `prices`, `slots` (#99, epic #10)
Reference data, no personal data. The tables ship empty; the reviewed pilot zones and prices are loaded by #142.

| Table | Columns | Rules |
|---|---|---|
| `zones` (`zones.ts`) | `id` uuid PK, `code`, `name_fr`, `name_ar`, `name_en`, `active`, `sort_order`, `governorates` text[] (default empty, migration `0029`, #490), `created_at` | `code` unique, `^[a-z0-9-]{1,40}$` (the same codes as the `pilot_cities` setting). `governorates`: the governorates the zone covers, by the French name addresses store; a typed recipient must be in one of them; empty = not checked. Check `zones_governorates_known`: only the 24 exact names (`TUNISIA_GOVERNORATES`, the same list as the web address form, checked by `test/governorates.test.ts`) |
| `price_tables` (`price-tables.ts`) | `id` uuid PK, `name`, `status`, `activated_at`, `created_at`, `created_by` | `status` ∈ `draft`, `active`, `archived`; partial unique index `price_tables_one_active`, so **at most one active table**. Activation (`POST /v1/ops/price-tables/{id}/activate`, #140) archives the old one and activates the new one in one transaction, serialized by an advisory lock; only drafts are editable |
| `prices` (`prices.ts`) | PK (`price_table_id` FK cascade, `from_zone_id` FK, `to_zone_id` FK, `size`, `weight_bracket`), `amount_millimes` integer | `amount_millimes >= 0`; `size` from `PARCEL_SIZES` (`small`, `medium`, `large`) and `weight_bracket` from `WEIGHT_BRACKETS` (`w2` up to 2 kg, `w5`, `w10`, `w20` up to 20 kg; #466) checked in TypeScript, and only their format in SQL, so a new size or bracket needs no contract migration. `weight_bracket` defaults to `w2` (rows from before #466). A table can be activated only when every route it prices has every size × weight bracket |
| `slots` (`slots.ts`) | `id` bigserial PK, `zone_id` FK, `starts_at`, `ends_at`, `capacity`, `booked`, `closed_at` (nullable, migration `0030_slot_closed_at`, #469), `created_at` | `ends_at > starts_at`; unique (`zone_id`, `starts_at`); `0 <= booked <= capacity`, so **overbooking is impossible**. Book with `UPDATE slots SET booked = booked + 1 WHERE id = $1 AND booked < capacity AND closed_at IS NULL` (0 rows = full or closed). `closed_at` set = closed by ops or by the generator: no new booking, even after a cancellation frees a place |

Orders (#101) store a snapshot of their price, so archiving or editing a price table never changes an existing order.

### `rate_limits` — `lib/db/src/schema/rate-limits.ts` (#119)
| Column | Type | Notes |
|---|---|---|
| `key`, `window_start` | text, timestamptz | primary key; `key` is a SHA-256 of `<limit name>:<value>`, so no IP or email is stored |
| `count` | integer | requests counted in the window, never above the limit |
| `expires_at` | timestamptz | end of the window; indexed for the clean-up |

Written by `consume()` in `artifacts/api-server/src/lib/rate-limit` with one `INSERT … ON CONFLICT DO UPDATE … WHERE count < limit`, so the limit holds across all function instances.

### `addresses` — `lib/db/src/schema/addresses.ts` (#100, epic #9)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid, not null, FK `users` | owner; no cascade (account deletion anonymises, it does not delete users) |
| `label` | text, nullable | the user's own name for it ("Home", "Shop") |
| `governorate` | text, not null | 1–60 characters after trim |
| `delegation`, `area`, `street` | text, nullable | Tunisian addresses are often informal |
| `landmark` | text, not null | **mandatory**, 1–200 characters after trim ("near the Total station") |
| `lat`, `lng` | double precision, nullable | optional map pin: both or neither, within ±90 / ±180 |
| `zone_id` | uuid, nullable, FK `zones` | served zone, set by the server; null = not served yet |
| `recipient_name` | text, nullable | **no longer written** (ADR 0025 §3, migration `0028` made it nullable): set only on addresses saved before, when an address named its recipient; dropped in a later contract step |
| `recipient_phone_e164` | text, nullable | E.164 (`+216…`), same check as `users.phone_e164`; **no longer written**, like `recipient_name` |
| `created_at`, `updated_at` | timestamptz | |
| `deleted_at` | timestamptz, nullable | **soft delete**: hidden from the user, row kept |

Index `addresses_user_id_live_idx` on `user_id` where `deleted_at is null` (the user's address list). The API (`/v1/addresses`, #136) scopes every query to the owner and sets `zone_id` from the `zoneCode` the client picked in `GET /v1/zones` (active zones only). Orders (#101) must **copy** the address into their own snapshot at booking, so a later edit or deletion never changes a past order.

### `couriers` — `lib/db/src/schema/couriers.ts` (#157, epic #18)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `user_id` | uuid, nullable, unique, FK `users` | linked once the courier signs in; null during the ops-assisted pilot |
| `name` | text, not null | 1–120 characters after trim |
| `phone_e164` | text, not null, **unique** | E.164, same check as `users.phone_e164` |
| `zone_id` | uuid, nullable, FK `zones` | home zone, used to suggest assignments; null = any |
| `active` | boolean, default true | `false` takes the courier out of assignment; rows are never deleted, so past orders keep their courier |
| `deactivated_at` | timestamptz, nullable | set by the offboarding (#402); the courier's documents are purged 90 days later (#176, migration 0036 backfilled it for couriers already inactive) |
| `created_at`, `updated_at` | timestamptz | |

The assignment endpoint (#158) must refuse inactive couriers.

### `quotes` — `lib/db/src/schema/quotes.ts` (#146, epic #11)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | returned to the client, sent back at booking (#147) |
| `user_id` | uuid, FK `users` **on delete cascade** | owner; only they can book it |
| `price_table_id` | uuid, FK `price_tables` | the table the price came from |
| `from_zone_id`, `to_zone_id` | uuid, FK `zones` | resolved from the addresses or zone codes |
| `pickup_address_id`, `delivery_address_id` | uuid, nullable, FK `addresses` **on delete set null** | set when the client quoted from saved addresses; never blocks the address purge |
| `slot_id` | bigint, nullable, FK `slots` | checked, not reserved |
| `size` | text | `ParcelSize` |
| `weight_bracket` | text, default `w2` | `WeightBracket` (#466); priced with the size and the route |
| `delivery_fee_millimes`, `total_millimes` | integer, ≥ 0 | computed server-side; today the total is the delivery fee |
| `expires_at` | timestamptz | `created_at` + 30 minutes (check `expires_at > created_at`) |
| `created_at` | timestamptz | |

Index `quotes_expires_at_idx` for the purge of expired quotes (#115). No personal data of its own.

### `orders` — `lib/db/src/schema/orders.ts` (#101, epic #12)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `public_code` | text, **unique** | short code read on the phone and printed on the parcel, `^[A-Z0-9-]{6,20}$`; made by the app (#147) |
| `status` | text, default `booked` | `ORDER_STATUSES`: `booked`, `assigned`, `picked_up`, `in_transit`, `delivered`, `failed_attempt`, `returned`, `cancelled`; validated in code. Changed **only** through `applyTransition()` (`artifacts/api-server/src/lib/orders`, #143), which follows the transition map |
| `version` | integer ≥ 0, default 0 | optimistic locking: every change is `UPDATE … WHERE id = $1 AND version = $v` and bumps it (409 when no row matches) |
| `customer_id` | uuid, FK `users` | the sender; blocks deleting the user (accounts are anonymised, #165) |
| `shop_id` | uuid, nullable, FK `shops` | the sending shop (#189) |
| `external_ref` | text, nullable | the shop's own order id, `^[A-Za-z0-9._:/#-]{1,64}$`; only with a shop; **unique per shop** (`orders_shop_external_ref_unique`, #189) |
| `courier_id` | uuid, nullable, FK `couriers` | assigned courier (#158) |
| `pickup_zone_id`, `dropoff_zone_id` | uuid, FK `zones` | for ops filters and pricing |
| `pickup`, `dropoff` | jsonb objects | `AddressSnapshot` **copied** at booking: `pickup` from the sender's own saved address (contact: the account holder's phone; an address saved before ADR 0025 keeps its old contact), `dropoff` from the recipient typed for this order (ADR 0025, #462) |
| `slot_id` | bigint, nullable, FK `slots` | booked pickup slot |
| `size` | text | `ParcelSize` |
| `weight_bracket` | text, default `w2` | `WeightBracket`, copied from the quote (#466); `w2` for orders booked before it |
| `quote_id` | uuid, nullable, FK `quotes` **on delete set null** | the accepted quote; **unique** when set (a quote books one order); the quote purge never blocks |
| `price_table_id` | uuid, FK `price_tables` | where the price came from |
| `price_millimes` | integer ≥ 0 | the delivery price, copied from the quote |
| `cod_millimes` | integer 0–10 000 000, default 0 | cash to collect from the recipient |
| `payer` | text, default `sender` | who pays the delivery (ADR 0025, #464): `sender` (at pickup) or `recipient` (at delivery, with the goods value, as one amount); migration `0027` |
| `fee_collected_at`, `fee_collected_by` | timestamptz / uuid FK `users`, nullable | the delivery price recorded as paid by the sender at pickup (audited `order.fee_collected`, ledger journal `fee_collected`). Null = not collected at pickup: the fee is kept from the delivery cash, as before ADR 0025 |
| `delivery_attempts` | integer ≥ 0, default 0 | failed delivery attempts (#468, ADR 0025 §5): `applyTransition()` adds one on each `failed_attempt`; after `MAX_DELIVERY_ATTEMPTS` (3), `failed_attempt → in_transit` is refused (409 `attempts_exhausted`) and only `returned` is left. The migration backfills it from `order_events` |
| `return_fee_millimes` | integer 0–10 000 000, nullable | set once, on `returned` (#468): `return_fee_percent` (default 50) of the price, rounded up to the next 500 millimes; `null` for every other order |
| `legacy_fee_rule` | boolean, default `false` | true for every order that existed when migration `0032` ran (#465): booked before the payer choice, so nothing is collected at pickup and the fee is kept from the delivery cash |
| `cash_collected_millimes`, `cash_collected_at`, `cash_collected_by` | integer 0–10 000 000, timestamptz, FK `users`; all nullable | pilot cash on delivery (#169): what the courier actually collected, set by ops through `lib/cash`, every change audited; amount and time are set together (CHECK). Index on `cash_collected_at` (daily report) |
| `cash_remitted_at`, `cash_remitted_by`, `cash_remittance_ref` | timestamptz, FK `users`, text `^[A-Za-z0-9._/-]{1,64}$`; nullable | Dropi paid the sender (collected minus the delivery fee); only after a collection; time and reference set together |
| `terms_version` | text `YYYY-MM-DD`, nullable | the terms of service version the customer accepted when booking (#150, [docs/legal/terms.md](../legal/terms.md)); set by every booking since migration `0020`, null only for older orders |
| `delivery_code_hash` | text, nullable, length 20–255 | the recipient's delivery code as a **salted slow hash** (the code is short, so a plain digest would be reversible); never stored in clear (#102, #103) |
| `delivery_code_attempts` | integer ≥ 0, default 0 | wrong codes entered; the limit is enforced by #103 |
| `delivery_code_locked_at` | timestamptz, nullable | set when the attempt limit is reached; ops unlocks |
| `created_at`, `updated_at` | timestamptz | `updated_at` drives the ops polling cursor (#156) |

Indexes: unique `quote_id` (where set), `(customer_id, created_at)`, `(status, updated_at)`, `(updated_at)`, `(courier_id, status)` where a courier is set, and the snapshot phones `(pickup ->> 'recipientPhoneE164')`, `(dropoff ->> 'recipientPhoneE164')` for the support search (#185, migration `0025`).

### `order_events` — same file (#101)
| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `order_id` | uuid, FK `orders` | |
| `seq` | integer ≥ 1 | 1, 2, 3… per order; `(order_id, seq)` **unique**, so two concurrent writers cannot both append the same step |
| `from_status` | text, nullable | null exactly for `seq = 1` (the booking) |
| `to_status` | text | |
| `actor_id` | uuid, nullable, FK `users` **on delete set null** | null for system jobs |
| `actor_role` | text | e.g. `customer`, `ops`, `courier`, `system` |
| `reason` | text, nullable | a code, `^[a-z0-9_]{1,40}$` (e.g. `recipient_absent`); never free text |
| `at` | timestamptz | |

**Append-only**, as `audit_events`: `dropi_app` has INSERT and SELECT only, and triggers reject UPDATE, DELETE and TRUNCATE for every role (migration `0015_orders.sql`). An order with events therefore cannot be deleted: retention anonymises its snapshots instead (#115, #165).

### `order_notes` — `lib/db/src/schema/order-notes.ts` (#185)
| Column | Type | Notes |
|---|---|---|
| `id` | bigserial PK | |
| `order_id` | uuid, FK `orders` | |
| `author_id` | uuid, nullable, FK `users` **on delete set null** | |
| `author_role` | text `^[a-z_]{1,30}$` | the staff role the note was written with; shown instead of the author's identity |
| `body` | text, 1–1 000 characters after trimming | free text by support staff: **personal data possible** (retention register) |
| `created_at` | timestamptz | |

Index `(order_id, created_at)`. The API only adds notes (no edit or delete); the retention job removes them with the order's anonymisation (#115).

### `tracking_tokens` — `lib/db/src/schema/tracking.ts` (#102, epic #16)
| Column | Type | Notes |
|---|---|---|
| `token_hash` | text PK, `^[0-9a-f]{64}$` | SHA-256 (hex) of the random token in the recipient's link (128 bits, #103); the token itself is never stored |
| `order_id` | uuid, FK `orders` | an order may have several tokens (e.g. re-sent link) |
| `created_at` | timestamptz | |
| `expires_at` | timestamptz, nullable | null while the order is live; set when it reaches a final status (#103). An expired token answers like an unknown one |

Indexes: `order_id`; `expires_at` where set (purge). Migration `0016_tracking_tokens.sql`.

## Conventions
- One file per table; export the table, a `createInsertSchema` insert schema and inferred types.
- Integer minor units for money (millimes), never floats; `timestamptz` for time.
- Expand-only migrations per release; contract steps later with the `E4-contract-migration` label.
- Every personal-data column is listed in the [retention register](../privacy/retention.md).

### Courier onboarding — `courier_applications`, `courier_documents`, `shifts` (#175, epics #18/#19)
`lib/db/src/schema/courier-applications.ts`, `courier-documents.ts`, `shifts.ts`; migration `0017_courier_onboarding.sql`.

| Table | Columns | Rules |
|---|---|---|
| `courier_applications` | `id`, `user_id` (FK `users`), `name`, `phone_e164`, `zone_id` (FK `zones`, nullable), `vehicle` (code), `status` (`submitted` · `approved` · `rejected` · `withdrawn`), `reviewed_by` (FK `users`), `reviewed_at`, `rejection_reason` (code), `courier_id` (FK `couriers`, set on approval), `created_at`, `updated_at` | one `submitted` application per user (partial unique); a reviewed application names reviewer and time; `approved` requires `courier_id`; review queue index `(status, created_at)` |
| `courier_documents` | `id`, `application_id` (FK), `courier_id` (FK), `type` (`national_id` · `driving_licence` only, #52 item 16), `storage_path` (unique), `content_type` (`image/jpeg` · `image/webp`), `size_bytes` (1 B–2 MB), `sha256` (hex, of the stored metadata-stripped bytes), `status` (`pending` · `accepted` · `rejected`), `reviewed_by`, `reviewed_at`, `created_at`, `replaced_at`, `deleted_at` | owned by an application or a courier; the path is relative, safe characters only, no `..`, at most 300 characters; the file lives in the private bucket (#105), never in Postgres. One current document (`replaced_at` null) per application and type (partial unique, #176, migration 0036). Written only by the upload route (#176), behind the `courier_applications` setting |
| `shifts` | `id` bigserial, `courier_id` (FK `couriers`), `started_at`, `ended_at` | at most one open shift per courier (partial unique where `ended_at` is null); `ended_at > started_at` |

Personal data: applications (`name`, `phone_e164`) and the documents. Statuses and codes are validated in code, as for orders.
### `shops` — `lib/db/src/schema/shops.ts` (#189, epic #28)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `name` | text | 1–120 characters |
| `contact_phone_e164` | text, nullable | E.164 |
| `active` | boolean, default true | shops are deactivated, never deleted (orders reference them) |
| `created_at`, `updated_at` | timestamptz | |

**Membership is not a separate table:** a shop's members are `user_roles` rows with `role = shop_member` and its `shop_id` (ADR 0007), read by the API on each request. The FK from `user_roles.shop_id` to `shops` comes later as a contract migration (E4), because it tightens an existing column.

### `shop_api_keys` — `lib/db/src/schema/shop-api-keys.ts` (#193, ADR 0020)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `shop_id` | uuid, FK `shops` | the only shop the key can act for |
| `name` | text | 1–60 characters, the shop's own label |
| `key_prefix` | text | `dsk_live_` + 12 characters, for display; not secret |
| `key_hash` | text, unique | SHA-256 (hex) of the whole key; the key itself is never stored |
| `scopes` | text[] | non-empty subset of `orders:read`, `orders:write`, `webhooks:manage` (CHECK; `webhooks:manage` added in 0022, #194) |
| `created_by` | uuid, FK `users` | |
| `created_at` | timestamptz | |
| `last_used_at` | timestamptz, nullable | updated at most once a minute |
| `revoked_at`, `revoked_by` | timestamptz / uuid FK `users`, nullable | both or neither (CHECK); rows are never deleted |

At most 5 active (unrevoked) keys per shop, enforced by the API under a lock on the shop row. Partial index on `shop_id` for active keys.

### `webhook_subscriptions` — `lib/db/src/schema/webhooks.ts` (#194, ADR 0021)
| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `shop_id` | uuid, FK `shops` | |
| `url` | text | https, at most 2048 characters (CHECK); public address checked by the API |
| `events` | text[] | non-empty subset of `order.status_changed` (CHECK) |
| `secret_version` | integer ≥ 1 | the secret is derived from `WEBHOOK_SIGNING_KEY`, this id and this version; never stored |
| `previous_secret_valid_until` | timestamptz, nullable | end of the 24-hour rotation overlap |
| `active` | boolean | false after deletion or when the worker disabled it |
| `disabled_reason` | text, nullable | `gone` or `failing` (CHECK) |
| `failing_since` | timestamptz, nullable | first failure of the current run of failures |
| `created_by_key` | uuid, FK `shop_api_keys` | |
| `created_at`, `deleted_at` | timestamptz | soft delete; at most 5 undeleted per shop, enforced by the API under a lock on the shop row |

### `webhook_deliveries` — same file
One row per delivery attempt: `subscription_id` (FK), `event_id` (`evt_<order event id>`), `attempt`, `status_code` or `error` (`timeout`, `unsafe_destination`, `network`), `duration_ms`, `outbox_id`, `created_at`. No request or response bodies. Kept 30 days (retention register).

### Cash ledger — `lib/db/src/schema/ledger.ts` (#107, E2)
Append-only double-entry bookkeeping in integer millimes. Logic in `artifacts/api-server/src/lib/ledger`; posting the business events (cash collections #180, shop payouts #192, Stripe #210) is done by those issues.

| Table | Columns | Notes |
|---|---|---|
| `ledger_accounts` | `id` uuid, `code` (unique, e.g. `cash:courier:<uuid>`), `kind` (`asset`, `liability`, `revenue`, `expense`, `equity`), `created_at` | created on first use; a code keeps its kind |
| `ledger_journals` | `id` bigserial, `idem_key` (unique), `business_date` (Tunis day), `kind` (short code), `order_id` (nullable FK), `reversal_of` (nullable FK, unique), `created_by` (nullable FK `users`, set null on purge), `created_at` | one business event |
| `ledger_entries` | `id`, `journal_id` FK, `account_id` FK, `amount_millimes` bigint (debit positive, credit negative; non-zero, at most 10¹² in absolute value) | |
| `ledger_closed_days` | `business_date` PK, `closed_at`, `closed_by` | a closed day takes no new journal |

Enforced by Postgres (migration 0023), for every role:
- each journal has entries summing to **zero**, checked at **COMMIT** (deferred constraint triggers);
- **no UPDATE, DELETE or TRUNCATE** (not granted to `dropi_app`, and rejected by triggers). The only exception is the foreign keys' own `SET NULL` of `created_by`/`closed_by` when a user is purged;
- entries can only be inserted in the transaction that created their journal (`created_at = now()`, forced on insert);
- no journal on a closed day;
- a correction is a **reversal**: `reversal_of` points to the original, the entries must be its exact mirror, each journal is reversed at most once, and a reversal is never reversed (post a new journal instead).

Account codes in use:
- `cash:courier:<courierId>` (asset): cash a courier holds. Debited by each collection, credited by the daily handover (#180).
- `cash:dropi` (asset): Dropi's own cash and bank. It receives the handovers and pays shops.
- `revenue:delivery` (revenue): the delivery fee kept from collected cash (#180).
- `payable:shop:<shopId>` (liability): what Dropi owes a shop. Credited by cash collected for it net of the fee (#180), debited by payouts (#192).
- `payable:sender:<userId>` (liability): the same for an individual sender (#180). Paid per order through the pilot remittance (#169) until payouts cover individuals.

Journal kinds: `cod_collected` (one per recorded collection, key `cod_collected:<orderId>:<revision>`), `reversal`, `cash_handover` (key `cash_handover:<courierId>:<date>`), `cod_remitted` (the per-order payment to the sender, #169, key `cod_remitted:<orderId>`), `shop_payout` and `return_fee` (#468, key `return_fee:<orderId>`: an individual sender pays the courier in cash, so `cash:courier:<id>` (or `cash:dropi`) is debited and the daily close expects it; a shop's payable account is debited, so the fee appears on its statement; `revenue:return` is credited). Shop statements are read from the shop's account (`src/lib/payouts`, [runbook](../runbooks/shop-payouts.md)).

### `courier_cash_closes` — `lib/db/src/schema/courier-cash-closes.ts` (#180, E2)
One row per courier and Tunis day (primary key):
- `declared_millimes`, `declared_by`, `declared_at`: the counted handover. It can be declared again until it is confirmed.
- `expected_millimes`, `discrepancy_millimes` (expected minus counted), `confirmed_by`, `confirmed_at` and `handover_journal_id`: set together at confirmation.

Postgres enforces:
- the confirmer is never the declarer;
- the discrepancy arithmetic;
- a confirmed close never changes, and no row is deleted or truncated, for every role (trigger, migration 0026). The only exception is the foreign keys' `SET NULL` when a user is purged.

### Online payments — `lib/db/src/schema/payments.ts` (#110, ADR 0009)
Stripe ids, amounts and statuses only: card data never reaches Dropi (Payment Element, PCI SAQ A). Writing to these tables (checkout #207, webhooks and reconciliation #208, retries #209, ledger postings #210) is done by those issues.

| Table | Columns | Notes |
|---|---|---|
| `payments` | `id` uuid, `order_id` FK, `attempt` (≥ 1, unique per order), `provider` (`stripe`), `provider_ref` (PaymentIntent id, unique per provider, null until created), `amount_millimes` (the TND price), `amount_minor` + `currency` (ISO 4217, what the card is charged), `status` (`pending`, `processing`, `succeeded`, `failed`, `canceled`), `failure_code` (Stripe's code, never a message), `created_at`, `updated_at` | one row per payment attempt; a retry is a new attempt (#209) |
| `payment_events` | `id` bigserial, `provider`, `provider_event_id` (unique per provider), `type` (e.g. `payment_intent.succeeded`), `payment_id` (nullable FK), `payload` jsonb, `received_at`, `processed_at` | webhook events stored once (idempotent ingest, replay); the payload is never logged |
| `payment_customers` | `user_id` FK (cascade on purge) + `provider` (PK), `provider_customer_id` (unique per provider), `created_at` | a user's Stripe customer |

Enforced by Postgres (migration 0024): **at most one attempt in flight** (`pending`/`processing`) and **at most one `succeeded` payment per order** (partial unique indexes); rows of `payments` and `payment_events` are **never deleted**: DELETE and TRUNCATE are rejected by triggers for every role (a refund is a compensating Stripe refund plus ledger entries, #212, #210).

## Planned (see the roadmap #53)
The Firestore `(default)` database (eur3) in project `dropi-tn` holds no application data: it is only the email delivery queue (`mail`, `mail_templates`; ADR 0011, #224), deny-all for clients, with a 7-day TTL on queued mail.

## Known inconsistencies
- `lib/db` (drizzle-zod, `zod/v4` import) and the generated `lib/api-zod` (Orval `version: 4`) both use zod 4 (`catalog: zod ^4.6.7`). API payloads are validated with `lib/api-zod`; `lib/db` insert schemas are for database-level use.
- Uniqueness on `(email, tag)` is case-sensitive at the database level (#59).
