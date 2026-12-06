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

## Pending conventions (#76)
Versioned `/api/v1` paths for new business endpoints, additive error envelope (`code`, `requestId`), `Idempotency-Key` header for retried mutations, cursor pagination, money as integer minor units, authentication responses (401/403). Until #76 is accepted, new endpoints must not invent alternatives — wait or follow the draft in the issue.
