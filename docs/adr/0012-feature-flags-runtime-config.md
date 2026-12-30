# ADR 0012: Feature flags and pilot allow-lists in a Postgres `runtime_config` table

Status: Accepted
Date: 2026-12-07; accepted 2026-12-08 by the issue owner, firas-ben-said
Issue: #74 (epic #3; implementation #75; decision #52 item 3)

## Context
Every risky feature (booking, online payment, dispatch, email, SMS) needs a **kill switch** before it ships, and the pilot needs a **city allow-list**. Epic #3 first planned environment flags (`FLAG_<NAME>`). On our platform (ADR 0001), changing an environment value means a commit and a GitHub Actions deploy of about 5–10 minutes, which is too slow to switch off a misbehaving feature.

The constraints:
- PostgreSQL is the only application database (ADR 0003). Neon is already reached on every request, and the `db` pool is lazy.
- Schema changes are expand-only migrations (ADR 0002). Sensitive actions go to the append-only audit log (#98, `recordAuditEvent()`).
- The function scales to several instances, each with its own memory.
- Implemented in #75: `runtime_config` (migration 0006), `artifacts/api-server/src/lib/flags/`, `GET /api/v1/config`, and the `set-config.yml` workflow (`src/cli/set-config.ts`).

## Decision
1. **Storage.** A Postgres table `runtime_config` (`lib/db/src/schema/runtime-config.ts`, expand-only migration):
   | Column | Type | Notes |
   |---|---|---|
   | `key` | text PK | flag or setting name, for example `booking` or `pilot_cities` |
   | `value` | jsonb | `true`/`false` for flags; typed values for settings (array of city codes, version string) |
   | `updated_at` | timestamptz | default `now()` |
   | `updated_by` | text, nullable | actor id (user id once #95 exists, or the workflow run) |

   It holds no personal data.
2. **Registry in code.** `artifacts/api-server/src/lib/flags/` declares every key with a zod schema, a **default** and a `clientVisible` boolean. Defaults: every flag is **off**, and `pilot_cities` is `[]` (no city open). Parsing is a pure function (`parseRuntimeConfig(rows) → Flags`) and is unit-tested. Unknown keys are ignored. A value that fails its schema falls back to the default, and the reader logs a warning with the key name only.
3. **Reading.** An in-process cache with a **60 s TTL**, refreshed by one `SELECT key, value FROM runtime_config` (a handful of rows). A change therefore applies on every instance within about 60 s, which is the kill-switch guarantee.
4. **Fail closed.** If the refresh fails, the reader keeps the last good snapshot. If there is none (cold start with the database down), it uses the defaults, so every feature is off. A failed config read never turns a feature on.
5. **Writing.** There is no HTTP write endpoint until the ops console and its auth exist (#96, #104). Until then a flag changes only through a `workflow_dispatch` job (same pattern as the admin seed, #160). The job runs one `UPDATE`/`INSERT … ON CONFLICT` and `recordAuditEvent()` (`action: "config.set"`, `summary: { key, from, to }`) in one transaction, against the environment chosen in the job. A later ops endpoint must do the same: audited, `admin` role only.
6. **Client-visible flags.** Only keys marked `clientVisible` are returned by `GET /api/v1/config` (#75, additive and public). Everything else stays server-side. The client treats flags as UI hints, and the API checks the flag again on every guarded route.
7. **Tests** seed `runtime_config` rows in the throwaway Postgres. The pure parser is tested without a database. Tests never read environment flags.

### Initial keys (all off or empty by default)
| Key | Type | Client-visible | Guards |
|---|---|---|---|
| `booking` | boolean | yes | quotes and order creation (#146, #147) |
| `online_payment` | boolean | yes | Stripe checkout (epic #27) |
| `shop_cod` | boolean | yes | shop cash-on-delivery flows (#189–#192) |
| `auto_dispatch` | boolean | no | automatic courier assignment |
| `live_map` | boolean | yes | live courier position on tracking |
| `courier_app` | boolean | yes | the courier Android app lets couriers in (#173, added later) |
| `email` | boolean | no | outbox email relay (ADR 0011, #226). **Turn on only after Trigger Email is installed (#225)**: without the extension nothing writes `delivery.expireAt`, so the 7-day TTL of `mail` documents in the retention register is not enforced |
| `sms` | boolean | no | the SMS worker sends booking and delivery messages (ADR 0017, #164, added later); off = they wait in the outbox |
| `webhooks` | boolean | no | enqueue shop webhook events on order status changes (#194, ADR 0021) |
| `shop_payouts` | boolean | no | ops may record payouts to shops in the ledger (#192); off until the E2 sign-off (#52) |
| `retention_apply` | boolean | no | the retention job deletes expired rows instead of only reporting them (#115, added later) |
| `sms_daily_cap` | integer 0–100 000, default 200 | no | at most this many SMS per Tunis day (budget guard, #164) |
| `pilot_cities` | string[] | yes | cities open for booking (zone or city codes from #99) |
| `support_phone` | string (+216 E.164) or null | yes | support contact shown by the apps (#167, added later) |
| `support_whatsapp` | boolean | yes | the support number also answers on WhatsApp (#167, added later) |
| `staff_mfa_required` | boolean | no | staff roles need a sign-in with a second factor (TOTP) (#104, added later) |
| `pilot_cash` | boolean | no | ops record cash collections and remittances and read the daily cash report (#169, added later) |
| `courier_applications` | boolean | yes (`courierApplications`) | applying to become a courier and uploading the CIN and driving licence are open (#176, added later); off until the document purge runs (retention register) |
| `courier_cash` | boolean | yes (since #451, so the courier app shows its cash steps) | recorded collections post their ledger journal, couriers record their own collections, and each courier's day is closed by two people (#180, added later); off until the E2 sign-off (#52) |
| `max_cod_millimes` | integer 0–10 000 000, default 500 000 | yes (`maxCodMillimes`) | largest cash-on-delivery amount per order; booking above it answers 400 `cod_too_high` (#169, decision #52 item 7) |
| `return_fee_percent` | integer 0–100, default 50 | no | share of the delivery price owed as a return fee when a parcel is returned, rounded up to 500 millimes (#468, ADR 0025 §5; added later) |
| `pickup_windows` | array of `{ start, end }` (`HH:MM`, Africa/Tunis), 1–12, default 09:00–12:00, 12:00–15:00, 15:00–18:00 | no | the standard daily pickup windows (ADR 0025, #469); ops create the slots from them with `POST /v1/ops/slots/generate` |
| `pickup_days` | array of ISO weekdays 1–7, default `[1, 2, 3, 4, 5, 6]` (Monday to Saturday) | no | the days the standard windows run (#469) |
| `pickup_slot_capacity` | integer 1–10 000, default 20 | no | places per generated slot (#469); ops change one slot with `PATCH /v1/ops/slots/{slotId}` |
| `change_cutoff_minutes` | integer 0–2 880, default 120 (proposed) | yes (`changeCutoffMinutes`) | customers can cancel or reschedule until this many minutes before the pickup slot starts; later answers 409 `cutoff_passed` (#153; ADR 0009: the cutoff is configuration) |
| `client_min_version` | object app → `x.y.z` | yes (`minVersion`) | below it, `/v1` answers 426 (#181, ADR 0014 §9; added later) |
| `client_latest_version` | object app → `x.y.z` | yes (`latestVersion`) | the app suggests an update (#181; added later) |

`min_app_version` (epic #23) and further keys are added to the registry by the issues that need them. Adding a key needs no migration.

## Alternatives considered
- **Environment params (`FLAG_*` via `defineString` or env vars).** Simple and needs no database read, but every change is a commit plus a 5–10 minute deploy. That is not a kill switch, and a deploy can carry unrelated changes. Rejected.
- **Hybrid (environment default with a table override).** Two sources of truth to reason about during an incident. Code defaults already play the role of a safe baseline. Rejected.
- **Firebase Remote Config.** Built for client SDKs. Server reads need the Admin SDK and a second store outside Postgres, with no audit trail in our audit log, and it puts an extra dependency on the request path. Rejected.
- **A third-party flag service** (LaunchDarkly, Unleash, and similar). Cost, another vendor holding configuration, overkill for about 7 flags. Rejected for now. The registry interface would let us switch later.
- **No cache (read on every request).** One extra query per request on Neon for little benefit. 60 s is fast enough for a kill switch.

## Consequences
- A kill switch takes effect within about 60 s without a deploy. Every flag change is audited.
- Each instance makes one small query a minute. If the database is down, features are already unavailable, and the flags fail closed.
- Turning something **on** is just as quick, so the `workflow_dispatch` job must use the GitHub Environment protection for production (#90).
- Flags that are never cleaned up become debt. Each flag's issue records when it will be removed (the flag is deleted from the registry, and the row left or removed).

## Affected components
`lib/db/src/schema/runtime-config.ts` plus a migration, `artifacts/api-server/src/lib/flags/` (registry, parser, cache), `lib/api-spec/openapi.yaml` (`GET /v1/config`), a `.github/workflows/` dispatch job to set a flag, [data model](../architecture/data-model.md), [backend](../architecture/backend.md).

## References
Epic #3, #52 (item 3), #75, #23, #27, #90, #95, #96, #98, #104, #160; ADR 0001, 0002, 0003, 0011 (proposed, `email` flag).
