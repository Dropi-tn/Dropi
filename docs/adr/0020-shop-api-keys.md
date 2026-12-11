# ADR 0020: Shop API keys on a separate machine-to-machine router

Status: Proposed
Date: 2026-12-11
Issue: #193

## Context
Larger shops want to create and track orders from their own systems (#32, #193). Today the API has only one way in:
- **ADR 0007:** a Firebase ID token for a signed-in person;
- **#130:** App Check on **every** `/v1` request, so only our own web apps are served.

A shop's server has neither: it can't sign in as a person and can't produce App Check tokens. API keys therefore need a second authentication method and a route surface without App Check. Doing that silently would weaken #130 and ADR 0007, hence this ADR.

## Decision

### 1. Separate router
- Keys are accepted **only** on a separate router mounted at **`/api/shop-api/v1/*`**. Its operations live in `openapi.yaml` with their own `shopApiKey` security scheme.
- That router:
  - skips App Check;
  - **never** accepts Firebase ID tokens.
- The `/v1` routes never accept keys. A key sent to `/v1` fails App Check as today.

The two surfaces never mix, so a bug in one can't open the other.

### 2. Key format
- `dsk_live_` + 32 random bytes in base64url (256 bits).
- The first 12 characters after the prefix are stored as a non-secret **`key_prefix`**, used for display and log correlation.
- Only the **SHA-256** of the full key is stored, with a unique index; the key is looked up by its hash.
  - A slow hash isn't needed: the key is random, not a password.
- The key is returned **once**, in the create response, and never again.

### 3. Table `shop_api_keys`
Columns: `id`, `shop_id` (FK), `key_prefix`, `key_hash`, `scopes text[]`, `name`, `created_by`, `created_at`, `last_used_at`, `revoked_at`, `revoked_by`.
- Expand-only migration; `dropi_app` gets DML.
- At most **5 active keys** per shop.

### 4. Scopes
- To start: `orders:read` and `orders:write`. `webhooks:manage` arrives with #194.
- Each shop-API operation declares its scope; a missing scope answers **403**.

### 5. Authentication
- `Authorization: Bearer dsk_live_…` is checked by a middleware in `src/middlewares/shop-api-key.ts`.
- **401** (one generic error, no detail) for any of: unknown key, revoked key, inactive shop, malformed header.
- `last_used_at` is written at most once a minute per key.
- The key's shop is the **only** shop the request can see or act on: object checks reuse `assertOwns()` with the key's shop as owner. Another shop's object answers 404.

### 6. Issuing, rotating, revoking
Done by signed-in **shop members** of that shop, or by admins, on **`/v1`** (Firebase token + App Check, as now):
- `POST /v1/shops/{shopId}/api-keys` (name, scopes) creates a key and shows it once.
- `GET` lists the keys: prefix, name, scopes, created, last used. Never the hash.
- `DELETE …/{keyId}` revokes the key immediately.
- **Rotation** = create a new key, switch over, revoke the old one. Up to 5 keys can be live at once, so there is no downtime.
- Every create and revoke writes `audit_events` in the same transaction.

### 7. Abuse controls
- A rate limit per key on the shop router, using the existing Postgres counters (#119).
- A failed-authentication limit per IP.
- Keys are never logged: the logger already redacts `authorization`.

### 8. Scope of #193
- The table, the middleware, the key management routes, and **`GET /shop-api/v1/shop`** (who am I: shop id, name, scopes) to prove a key works.
- Order endpoints on the shop router come with #190 and #194.

## Alternatives considered
- **Accept keys on `/v1` and skip App Check when the bearer starts with `dsk_`:** rejected. Anyone could send a fake prefix to bypass App Check on routes that also accept Firebase tokens. One mistake in a route's guard would expose it.
- **Firebase custom tokens or service accounts per shop:** rejected. Shops would need Google credentials and a token exchange, and revocation and scopes would live outside Postgres, against ADR 0007's "roles from Postgres".
- **scrypt/argon2 for key hashes:** not needed for 256-bit random secrets, and it would cost CPU on every request of a 256 MiB function.
- **OAuth client credentials:** too heavy for the number of shops expected; it can come later on the same router.

## Consequences
- **A second public entry point.** It must keep its own rate limits and stay out of the browser: Hosting's CSP and CORS are unchanged, and the router answers no CORS.
- **Authorization matrix:** `authz-matrix.integration.test.ts` gains a "shop key" caller and rows for the shop router. An operation without a rule still fails.
- **Docs:** the public API docs (`docs/api/`) get a "Shop API" section. GitHub secret scanning can get a custom pattern for `dsk_live_` (with #360).
- **Later:** a `dsk_test_` mode, if shops need a sandbox, would be a separate decision.

## Affected components
- `lib/db/src/schema` with a new migration;
- `lib/api-spec/openapi.yaml`, then codegen;
- `artifacts/api-server/src/routes/shop-api/`, `src/routes/v1/shop-api-keys.ts`, `src/middlewares/shop-api-key.ts`, `src/routes/index.ts`;
- the authorization matrix;
- `docs/api/`, `docs/engineering/security-baseline.md`.

## References
#193, #194, #190, #32, ADR 0007, #130 (App Check), #119 (rate limits), #171 (authorization matrix).
