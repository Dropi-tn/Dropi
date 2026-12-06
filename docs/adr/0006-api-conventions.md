# ADR 0006: HTTP API conventions (versioning, errors, idempotency, auth, pagination, money)

Status: Accepted
Date: 2026-12-06 (accepted by the issue owner, Bouchiba43)
Issue: #76

## Context
Phase 2 adds roughly thirty endpoints (identity, addresses, pricing, orders, ops, tracking) and phase 5 adds payments. Without shared conventions each endpoint would invent its own error format, auth handling, pagination and money representation, and aligning them later would be a breaking change (E1). The existing four endpoints (`/api/healthz`, `/api/readyz`, `/api/waitlist`, `/api/seller-guide.pdf`) are pinned by contract tests and used by the live landing page. Contracts are OpenAPI-first (ADR 0004).

## Decision

### 1. Versioning
- Existing unversioned routes are **frozen legacy v0**; they keep working unchanged.
- New business endpoints live under **`/api/v1/...`** (spec path `/v1/...`, server URL stays `/api`). Same spec, same codegen.
- A breaking change to a v1 endpoint ships as `/api/v2/...` alongside v1. Retiring an endpoint: mark `deprecated: true` in the spec, send a `Sunset` header, remove only after the announced date (E1 approval).

### 2. Naming and payloads
- JSON with **camelCase** fields; plural resource nouns (`/v1/orders`, `/v1/orders/{id}`); actions that are not CRUD are sub-resources (`POST /v1/orders/{id}/cancel`).
- Timestamps: ISO 8601 UTC strings (`format: date-time`).
- Unknown request fields are ignored (zod strips them); responses only ever gain fields within a version.

### 3. Errors
- Every error body is an **`ApiError`**: `{ "error": string, "code"?: ErrorCode, "details"?: object, "requestId"?: string }`.
  - `error`: human-readable, user-safe English message (clients translate via `code`).
  - `code`: stable machine code from the `ErrorCode` enum (see the spec): `validation_failed`, `invalid_json`, `unauthenticated`, `forbidden`, `not_found`, `conflict`, `idempotency_mismatch`, `idempotency_in_progress`, `rate_limited`, `payload_too_large`, `app_version_unsupported`, `internal`, `unavailable`.
  - `details`: optional structured information (e.g. field errors), never stack traces or SQL.
  - `requestId`: correlates with logs (`X-Request-Id`, #60).
- `/v1` endpoints always send `code`. Legacy routes keep their exact `error` strings and may *add* `code`/`requestId` (#77).
- Status mapping: 400 validation/invalid JSON · 401 missing/invalid credentials · 403 authenticated but not allowed · 404 not found **and** objects owned by someone else (no existence leak) · 409 state conflict / request in progress · 413 body too large · 422 idempotency key reused with a different body · 426 client version unsupported · 429 rate limited (with `Retry-After`) · 500 internal · 503 dependency unavailable.

### 4. Authentication and authorization
- `Authorization: Bearer <Firebase ID token>` on private endpoints; roles and ownership come from Postgres. Details (provisioning, roles, revocation) are decided in the auth ADR (#94).
- Endpoints are private by default; public ones are listed explicitly (#96).

### 5. Idempotency
- Mutations that may be retried and have side effects (create order, cancel/reschedule, state transitions, cash, payments, CSV import) accept an **`Idempotency-Key`** header (a client-generated UUID).
- The server stores key + principal + request hash + response for 48 h (#145): same key and same body → the stored response is replayed; same key with a different body → 422 `idempotency_mismatch`; first request still running → 409 `idempotency_in_progress`.
- The header is optional on endpoints released before #145 and required on every money-moving endpoint.

### 6. Pagination
- Cursor-based: query `limit` (default 20, max 100) and `cursor` (opaque string); response `{ "items": [...], "nextCursor": string | null }`. No offset pagination on growing collections.

### 7. Money
- Integer **minor units** only, never floats: amounts in TND are **millimes** (1 TND = 1000). Field names say so (`priceMillimes`, `codMillimes`); multi-currency payloads (Stripe, #109) use `amountMinor` + ISO 4217 `currency`.
- In the spec: `type: integer` with `minimum: 0` and `maximum: 9007199254740991` and **no** `format: int64`, so generated code uses JavaScript numbers (Orval's `useBigInt: true` would otherwise produce `bigint`, which JSON cannot carry).

### 8. Rate limiting
- 429 with `code: rate_limited` and a `Retry-After` header; limits are shared across function instances (Postgres-backed, #119).

## Alternatives considered
- **RFC 7807 problem+json** — changing the existing `{error}` bodies would break the live landing page and contract tests; the additive envelope reaches the same goal.
- **Header-based or date-based versioning** — harder to route through Hosting rewrites and to read in logs.
- **Offset pagination** — inconsistent results while data changes; cursors are cheap with indexed columns.
- **Decimal strings for money** — conversion bugs and float temptation in the UI; integers are exact and simple.

## Consequences
- New endpoints can be written and reviewed against one checklist; generated clients get typed error codes.
- Legacy routes stay byte-compatible; `/v1` becomes the place for all new work.
- Idempotency and rate limiting need Postgres tables (#145, #119) before money endpoints ship.

## Affected components
`lib/api-spec/openapi.yaml` (`ApiError`, `ErrorCode`, pagination and idempotency components), `lib/api-zod`, `lib/api-client-react`, `artifacts/api-server/src/routes/**`, `artifacts/api-server/src/middlewares/**`, [api-design.md](../architecture/api-design.md), `.claude/rules/api.md`.

## References
#76, #77, #94, #96, #119, #145, #109, [ADR 0004](0004-openapi-first-contracts.md).
