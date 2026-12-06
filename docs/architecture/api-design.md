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
| POST | `/api/waitlist` | waitlist / seller-guide signup (upsert on email+tag) | 201 `{success,message}`, 400/500 `{error}` |
| GET | `/api/seller-guide.pdf` | PDF download (deprecation planned, #126) | 200 `application/pdf` |

## Conventions in force
- JSON bodies; validation errors → `400 {error}` with a generic, user-safe message; unexpected → `500 {error}`; dependencies down → `503 {error}`.
- Contract tests in `artifacts/api-server/test/waitlist.test.ts` pin paths, codes and bodies. **Breaking changes (E1)** — removing/renaming fields or paths, changing status codes or required fields — need the `E1-breaking-api` label and approval; prefer additive changes.
- Enums in the spec are closed: adding a value is additive, removing one is breaking.

## Conventions for new endpoints ([ADR 0006](../adr/0006-api-conventions.md))
- New business endpoints under `/api/v1/...`; legacy routes above stay frozen.
- Errors: `ApiError` (`error`, `code` from `ErrorCode`, optional `details`, `requestId`); `/v1` always sends `code`. Status mapping in the ADR (404 also for other users' objects).
- Retried side-effecting mutations accept `Idempotency-Key` (`#/components/parameters/IdempotencyKey`); required for money; storage in #145.
- Lists: `limit` + `cursor` parameters (`#/components/parameters/Limit`, `Cursor`), response `{ items, nextCursor }`.
- Money: integer minor units (`priceMillimes`; `amountMinor` + `currency` for Stripe), `type: integer` with `maximum: 9007199254740991`, never `format: int64`.
- Auth: `Authorization: Bearer <Firebase ID token>`, 401 vs 403 — details in the auth ADR (#94).
