# API design

## Contract-first workflow (ADR 0004)
1. Edit `lib/api-spec/openapi.yaml` (OpenAPI 3.1, server URL `/api`, `info.title` must stay `Api`).
2. `pnpm --filter @workspace/api-spec run codegen` regenerates:
   - `lib/api-zod/src/generated/**` — zod schemas used by the server (e.g. `CreateWaitlistSignupBody`, `HealthCheckResponse`);
   - `lib/api-client-react/src/generated/**` — React Query hooks and types for frontends.
3. Commit spec and generated code together. CI regenerates and fails on any diff.

## Current endpoints
| Method | Path | Purpose | Responses |
|---|---|---|---|
| GET | `/api/healthz` | liveness (never touches the DB) | 200 `{status:"ok"}` |
| GET | `/api/readyz` | readiness (`SELECT 1`) | 200 `{status:"ok"}`, 503 `{error}` |
| POST | `/api/waitlist` | waitlist / seller-guide / time-calculator signup (upsert on email+tag). `time-calculator` (#122) requires `firstName` and a `report` with exactly the `CalculatorReport` fields (unknown keys or out-of-range values → 400), plus optional `lang` and `sendReport`. The server recomputes `report.hoursPerYear` from the answers. Limits (#120): 10/hour per IP, 5/day per email. Honeypot field `website`: if it is filled, the server answers 201 but stores nothing | 201 `{success,message}`, 400/500 `{error}`, 429 `{error, code: rate_limited}` + `Retry-After` |
| POST | `/api/client-errors` | uncaught browser errors from the landing page, `/app` and `/ops` (#197): `{kind, message, source?, line?, column?, surface, lang?}`, unknown fields → 400. **Log-only**: errors not thrown by our own scripts (other origins, extensions, "Script error.") are dropped; emails, 6+ digit numbers and token-like strings are removed from `message`; the rest is logged at ERROR (`event: client_error`, coarse `browser`, never the User-Agent), which fires the error alert (#61). 30/hour per IP. **Outside `/v1` by decision (2026-12-11, #197)**, an exception to ADR 0006: the landing page has no App Check, and App Check stays complete on `/v1` | 204 (also for a dropped report), 400 `validation_failed`, 429 `rate_limited` + `Retry-After` |
| POST | `/api/email/unsubscribe` | unsubscribe from optional emails (#229), **no sign-in**: the random 256-bit token from the email is the credential (stored as a SHA-256). Token in the JSON body `{token}` (the page `/u/<token>`) or in `?t=` (the `List-Unsubscribe` one-click POST of RFC 8058, form body `List-Unsubscribe=One-Click` ignored); both at once → 400. The app's logs keep the path only; Cloud Run's and Hosting's request logs keep the full URL. Postgres keeps the token's SHA-256; the token itself only until the email is handed to the mail queue. A waitlist signup: every waitlist row of the address is deleted. Idempotent. 30 per 10 minutes per IP (shared with `/status`). **Outside `/v1` by decision (proposed in the #229 PR)**, like `/api/client-errors`: mail providers send the one-click POST and can't carry an App Check token | 200 `{status: "unsubscribed"}`, 400 `validation_failed`, 404 `not_found`, 429 `rate_limited` |
| POST | `/api/email/unsubscribe/status` | the link's status for the page, `{token}` in the body (#229); never unsubscribes, so a link scanner opening the page changes nothing. Same exception to ADR 0006 | 200 `{status: "active"\|"unsubscribed"}`, 400, 404, 429 |
| GET | `/api/email/unsubscribe?t=` | for mail clients that open the `List-Unsubscribe` URL with GET (no one-click): 303 to `/u/<token>`, which asks before unsubscribing; a missing or malformed token goes to `/u/`. Changes nothing (#229) | 303 |
| GET | `/api/seller-guide.pdf` | PDF download. **Deprecated** (#126, `deprecated: true` in the spec, as is the `seller-guide` signup tag); still served | 200 `application/pdf` |

**Measuring remaining use of the seller guide (#126).** Each PDF download and each `seller-guide` signup logs one line without personal data. Count them in Cloud Logging (Logs Explorer, project `dropi-tn`) with `jsonPayload.event="deprecated_use" AND jsonPayload.feature="seller_guide"`, grouped by `jsonPayload.via` (`pdf` or `signup`). Removing the endpoint and the tag is a later E1 step, once the count stays at zero.

## Conventions in force
- JSON bodies; validation errors → `400 {error}` with a generic, user-safe message; unexpected → `500 {error}`; dependencies down → `503 {error}`.
- **Reference and changelog (#195):** [docs/api/reference.md](../api/reference.md) is generated from the spec (`pnpm run docs:api`; CI fails when it is stale). Every contract change adds a line to [docs/api/CHANGELOG.md](../api/CHANGELOG.md), which also holds the deprecation policy.
- Contract tests in `artifacts/api-server/test/waitlist.test.ts` pin paths, codes and bodies. **Breaking changes (E1)** — removing/renaming fields or paths, changing status codes or required fields — need the `E1-breaking-api` label and approval; prefer additive changes.
- Enums in the spec are closed: adding a value is additive, removing one is breaking.

## `/api/v1` endpoints (implemented)
| Endpoint | Auth | Notes |
|---|---|---|
| `POST /v1/me` | token (user may not exist) | For an existing user whose Firebase phone number changed, stores the new number and ends the older sessions (#97). Creates the user on first sign-in: phone from the verified token (never the body), role `customer`, optional `lang`. 201 created, 200 already existed (idempotent, also under concurrency), 403 `phone_required` without a phone identity, 403 `phone_country_not_supported` for a non-Tunisian number, 409 when the number still belongs to another account, 429 `rate_limited` above 30 calls per hour per IP address (#130). |
| `GET /v1/me` | user | `{ id, phoneE164, lang, roles: [{ role, shopId }], createdAt }`; roles from Postgres. |
| `PATCH /v1/me` | user | `{ lang }` (`fr`, `ar`, `en`). |
| `GET /v1/config` | public (App Check) | Client-visible flags and settings (ADR 0012, #75); values up to 60 s old. |
| `GET /v1/zones` | public (App Check) | Active zones `{ items: [{ code, name: { fr, ar, en } }] }`, display order, not paginated (small reference list). `Cache-Control: public, max-age=300` (#139). |
| `GET /v1/slots?zone=&date=` | public (App Check) | Upcoming slots of an active zone on a day in Africa/Tunis time (today to +60 days): `{ items: [{ id, startsAt, endsAt, remaining }] }`, full ones with `remaining: 0`. 400 bad zone/date, 404 unknown zone. `Cache-Control: public, max-age=30`; booking re-checks capacity (#139). |
| `POST /v1/tracking` | public (App Check) | `{ token }` from the recipient's SMS link, in the body so request logs never hold it (#103): status, zones, slot, timeline, courier first name while carrying, recipient initials (#161). 404 unknown/expired, 429 rate limit. Answers carry a weak `ETag`; `If-None-Match` (list, `*`, `W/` accepted) answers **304 without a body**. The generated client throws `ApiError` on 304 (`customFetch` treats every non-`ok` status as an error), so the tracking page (#162) must catch `ApiError` with `status === 304` and keep its current data. |
| `GET /v1/addresses` | user | The user's own addresses, newest first, `{ items, nextCursor }` (`limit`, `cursor`); deleted ones never listed (#136). |
| `POST /v1/addresses` | user | `{ governorate, landmark, recipientName, recipientPhone, label?, delegation?, area?, street?, pin?: { lat, lng }, zoneCode? }` → 201. Text is trimmed (blank optional text becomes `null`); `recipientPhone` accepts the usual Tunisian forms and is returned as `recipientPhoneE164`; a non-Tunisian number, or one not starting with 2–9, → 400. `zoneCode` must be an active zone from `GET /v1/zones` (else 400); without it `zoneCode: null` (not served yet). At most 50 live addresses → 409 `conflict` (`address_limit_reached`). `Idempotency-Key` optional. |
| `GET /v1/addresses/{id}` | user (owner) | One address. Another user's, a deleted or an unknown id → 404. |
| `PATCH /v1/addresses/{id}` | user (owner) | Only the fields sent change; `null` clears optional fields, required fields cannot be cleared (400). Past orders keep their own copy. |
| `DELETE /v1/addresses/{id}` | user (owner) | Soft delete (`deleted_at`) → 204; again → 404. Not audited: users manage their own data. |
| `POST /v1/quotes` | user | `{ pickupAddressId \| pickupZoneCode, deliveryAddressId \| deliveryZoneCode, size, slotId? }` → 201 `{ id, pickupZoneCode, deliveryZoneCode, pickupAddressId, deliveryAddressId, size, slotId, lines: [{ kind, amountMillimes }], totalMillimes, expiresAt, createdAt }` (#146). Price from the active price table, never from the client; stored in `quotes`, valid 30 minutes (booking #147 checks it with `getValidQuote`: expired → 409 `conflict`, `quote_expired`). Addresses must be the caller's own (else 404). Needs the `booking` flag (403 `forbidden`, `booking_disabled`). A zone not active or not in `pilot_cities`, an address without a zone, or a route/size without a price → 400 `out_of_area` with `details.side` (`pickup`, `delivery`, `route`). `slotId` only checked (pickup zone, future → else 400; full → 409 `slot_full`), not reserved. No active price table → 503 `unavailable`. 60 per user per 10 minutes. |
| `GET /v1/ops/price-tables` | ops, admin | Price tables newest first, `{ items, nextCursor }` (`limit`, `cursor`); each with `status`, `activatedAt`, `cellCount` (#140). |
| `POST /v1/ops/price-tables` | ops, admin | `{ name, copyFrom? }` → 201 draft (cells copied from `copyFrom`). `Idempotency-Key` optional. |
| `GET /v1/ops/price-tables/{id}` | ops, admin | The table and its cells `{ from, to, size, amountMillimes }` (zone codes). |
| `PUT /v1/ops/price-tables/{id}/prices` | ops, admin | Replaces all cells of a **draft** (≤ 5000; body limit 512 kB on this path only). Active/archived → 409 `conflict`; unknown zone or duplicate cell → 400 `details.invalid`. |
| `POST /v1/ops/price-tables/{id}/activate` | ops, admin | One transaction, serialized by an advisory lock: the active table → `archived`, this draft → `active`. Already active → 200 no-op; archived or empty → 409. Every change above is audited (`price_table.create` / `update` / `activate`, counts and ids only). |
| `GET /v1/shops/{shopId}/api-keys` | shop member of that shop, admin | The shop's API keys newest first, revoked ones included: `{ items: [{ id, name, prefix, scopes, createdAt, lastUsedAt, revokedAt }] }`. Never the key or its hash. Others: 404 (members of another shop) or 403 (no shop role) (#193, ADR 0020). |
| `POST /v1/shops/{shopId}/api-keys` | shop member of that shop, admin | `{ name, scopes }` (`orders:read`, `orders:write`, unique) → 201 `{ key, secret }`: the `dsk_live_…` key is shown **only here** (stored as SHA-256). 409 `conflict` with `details.reason` `key_limit` (5 active keys) or `shop_inactive`. Audited (`shop_api_key.create`). |
| `DELETE /v1/shops/{shopId}/api-keys/{keyId}` | shop member of that shop, admin | Revokes at once → 204 (again → 204); unknown or another shop's key → 404. Audited (`shop_api_key.revoke`). Rotation: create a new key, switch, revoke the old one. |

## Shop API `/api/shop-api/v1` (ADR 0020)
Machine-to-machine API for shops' own systems. Authentication **only** with a shop API key, `Authorization: Bearer dsk_live_…`; no Firebase token, no App Check, no CORS, `Cache-Control: private, no-store`. `/api/v1` never accepts keys. A key only ever sees its own shop; each operation that needs a scope checks it with `requireScope()` (403 otherwise).

- Every bad credential (missing, malformed, unknown, revoked key, inactive shop) is the same 401 `unauthenticated`. More than 20 failures in 10 minutes from one IP → 429; more than 120 requests a minute per key → 429 (shared counters, #119).
- `last_used_at` is updated at most once a minute per key.

| Endpoint | Scope | Notes |
|---|---|---|
| `GET /shop-api/v1/shop` | any key | `{ shopId, shopName, scopes }`: proves the key works (#193). Order endpoints come with #190. |
| `GET`, `POST /shop-api/v1/webhooks` | `webhooks:manage` | list; subscribe an https URL on a public address to `order.status_changed`; at most 5 per shop (409). The signing secret is in the 201 only (#194). |
| `DELETE /shop-api/v1/webhooks/{webhookId}` | `webhooks:manage` | remove; pending deliveries are dropped |
| `POST /shop-api/v1/webhooks/{webhookId}/rotate-secret` | `webhooks:manage` | new secret, shown once; the previous one also signs for 24 hours |
| `POST /shop-api/v1/webhooks/{webhookId}/enable` | `webhooks:manage` | after the worker disabled it (`410 Gone`, or 3 days of failures) |
| `GET /shop-api/v1/webhooks/{webhookId}/deliveries` | `webhooks:manage` | the last 100 attempts within 30 days: status or error class, duration; no bodies |

### Shop webhooks (ADR 0021, #194)
- Logic in `src/lib/webhooks`. Every management call answers 503 `unavailable` while the deployment has no `WEBHOOK_SIGNING_KEY`.
- **Secrets** are derived, never stored: `whsec_` + base64(HMAC-SHA256(`WEBHOOK_SIGNING_KEY`, `<subscription id>.<secret version>`)).
- **Signatures** follow [Standard Webhooks](https://www.standardwebhooks.com/): `webhook-id` (the event id, the same on every retry; receivers dedupe on it), `webhook-timestamp`, `webhook-signature: v1,<sig>` (two signatures during a rotation). Checked against the specification's test vector in `test/webhooks.test.ts`.
- **Enqueue:** `applyTransition()` writes one outbox row (kind `webhook`, dedupe key `webhook:<subscription>:<order event id>`) per active subscription of the order's shop, in the same transaction, only while the `webhooks` flag is on. The payload holds ids, codes and statuses: no names, phones, addresses or amounts.
- **Delivery:** `runWebhookBatch()` sends through `safeDeliver()` (10 s timeout, 64 kB cap, URL and DNS checked again each time). 2xx = sent. Anything else is retried after 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h (8 attempts), then `failed`. `410` disables the subscription at once; 3 days of failures disable it too. Every attempt is logged in `webhook_deliveries`.
- **Not running yet:** the scheduled `outboxRelay` that calls `runWebhookBatch()`, and binding `WEBHOOK_SIGNING_KEY` to the functions, ship with #368 after the Owner bootstrap run creates the secret; binding it earlier would make every deploy fail.

Clients call `POST /v1/me` right after every sign-in, then use the returned roles and language.

## Conventions for new endpoints ([ADR 0006](../adr/0006-api-conventions.md))
- New business endpoints under `/api/v1/...`; legacy routes above stay frozen.
- Errors: `ApiError` (`error`, `code` from `ErrorCode`, optional `details`, `requestId`). Every `/api` error sends `code` and `requestId` (#77), including legacy routes, which keep their exact `error` strings: waitlist 400 `validation_failed`, 500 `internal`; `/readyz` 503 `unavailable`; unknown path 404 `not_found`; bad JSON 400 `invalid_json` and body too large 413 `payload_too_large` (locally and in the emulator only: in production the Cloud Functions framework parses the body and answers these itself); anything unexpected 500 `internal` with no stack. `requestId` equals the `X-Request-Id` header and the logs (#60). Throw `ApiHttpError` (or call `sendApiError`) instead of `res.status(…).json({ error })`. `out_of_area` (#146) was added to the ADR's list: the place is not served (yet). Status mapping in the ADR (404 also for other users' objects).
- Rate limits (#119): stack `rateLimit({ name, limit, windowMs, key })` on a route. Counters are shared in Postgres across instances; over the limit → 429 `rate_limited` with `Retry-After` and `details.retryAfterSeconds`; `RateLimit-Policy` on every limited response. If the counter can't be read the request is allowed (logged).
- Retried side-effecting mutations accept `Idempotency-Key` (`#/components/parameters/IdempotencyKey`, a UUID); required for money. Use the middleware after `requireUser`: `router.post("/orders", idempotent({ required: true }), handler)` (`src/middlewares/idempotency.ts`, #145):
  - keys are per user and kept 48 h; the first request claims the key, so of N concurrent identical requests exactly one runs the handler;
  - same key and body (any key order) → the stored response, with `Idempotent-Replayed: true`; different method, path or body → 422 `idempotency_mismatch`; still running → 409 `idempotency_in_progress` with `Retry-After: 1`;
  - a 5xx or thrown error releases the key, so the client can retry; only `res.json` responses are stored;
  - limitation: if the instance dies after the side effect but before the response is stored, the key is retaken after 2 minutes. Money endpoints also rely on their own unique constraints.
- Lists: `limit` + `cursor` parameters (`#/components/parameters/Limit`, `Cursor`), response `{ items, nextCursor }`.
- Money: integer minor units (`priceMillimes`; `amountMinor` + `currency` for Stripe), `type: integer` with `maximum: 9007199254740991`, never `format: int64`.
- Auth ([ADR 0007](../adr/0007-authentication-and-roles.md)): `Authorization: Bearer <Firebase ID token>`. Every `/v1` route is private unless it is in the public allow-list of `src/routes/v1/index.ts`. 401 `unauthenticated` = no App Check token in production (`app_check_required` / `app_check_failed`: send `X-Firebase-AppCheck`), no, invalid or expired token, a deleted account, or a revoked session (`details.reason = "session_revoked"`: sign in again). 403 `forbidden` = signed in but not allowed (wrong role, suspended: `account_suspended`, or not provisioned yet: `details.reason = "not_provisioned"`, call `POST /v1/me`). 404 = missing **or** someone else's object. In the spec, private operations declare `security: [{ bearerAuth: [] }]`.
- Native app version (#181, ADR 0014 §9): apps send `X-Dropi-Client: <app>/<major.minor.patch>[+build]` (e.g. `courier/1.4.2+57`). Below the runtime setting `client_min_version[app]`, every `/v1` route answers **426 `app_version_unsupported`** (`details: { app, minVersion }`), except `GET /v1/config` (which returns `minVersion` and `latestVersion`), requests without the header (web) and replays carrying an `Idempotency-Key` (queued offline actions, E3). Implemented in `src/middlewares/client-version.ts`; a compatibility gate, not a security control.
