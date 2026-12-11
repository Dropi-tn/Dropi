---
paths:
  - "artifacts/api-server/**"
  - "lib/api-spec/**"
  - "lib/api-zod/**"
  - "lib/api-client-react/**"
---
# API rules

Details: [docs/architecture/api-design.md](../../docs/architecture/api-design.md), [docs/architecture/backend.md](../../docs/architecture/backend.md).

1. **Contract first.** Change `lib/api-spec/openapi.yaml`, run `pnpm --filter @workspace/api-spec run codegen` and `pnpm run docs:api`, commit the generated output in the same PR, and add a line to `docs/api/CHANGELOG.md`. CI fails on drift. Never edit `src/generated/**` by hand. Keep the spec `info.title` as `Api` (import paths depend on it).
2. **Validate with generated schemas** from `@workspace/api-zod` (e.g. `CreateWaitlistSignupBody.safeParse`, `HealthCheckResponse.parse`) — the pattern in `artifacts/api-server/src/routes/waitlist/index.ts`.
3. **Conventions are fixed by [ADR 0006](../../docs/adr/0006-api-conventions.md):** new endpoints under `/v1`, errors as `ApiError` with an `ErrorCode` (`/v1` always sends `code`), `Idempotency-Key` for retried side effects, cursor pagination with the shared `Limit`/`Cursor` parameters, money as integer minor units without `format: int64`. Legacy routes keep their exact `{ "error" }` strings.
4. **Backward compatibility (E1).** Existing paths, status codes and response bodies are pinned by `artifacts/api-server/test/waitlist.test.ts`. Changes must be additive; a breaking change needs the `E1-breaking-api` label and explicit approval.
5. **Database access** goes through `@workspace/db` (`db`, tables from the schema). Do not open your own `pg` connections.
6. **The bundle must load without secrets** (the Firebase CLI imports it at deploy time). No import-time connections or throws; create clients lazily (see `lib/db/src/index.ts`). CI checks this.
7. **Tests:** every route change gets supertest tests in `artifacts/api-server/test/`; DB behaviour gets an integration test (`describe.skipIf(!process.env.DATABASE_URL)`).
8. Keep `src/index.ts` (local server) and `src/function.ts` (Cloud Function) as thin entry points around the shared `src/app.ts`.
9. Sensitive actions (role grants, reassignments, status changes on someone's behalf, personal-data reveals, cash) must call `recordAuditEvent()` from `src/lib/audit` in the same transaction; never update or delete audit rows.
