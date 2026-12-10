# Testing

## Layers (implemented)
| Layer | Where | Runs in CI |
|---|---|---|
| Unit + contract (vitest + supertest, DB mocked) | `artifacts/api-server/test/*.test.ts` | yes |
| Postgres integration (`describe.skipIf(!process.env.DATABASE_URL)`) | `artifacts/api-server/test/waitlist.integration.test.ts` | yes, against a Postgres 18 service |
| Restricted runtime role (`dropi_app`, #64) | `artifacts/api-server/test/app-role.integration.test.ts`; the API tests run a second time connected as `dropi_app` | yes, CI fails if a table or sequence is not usable by the app role |
| Auth: authorization matrix (mocked tokens) | `artifacts/api-server/test/auth.test.ts` | yes |
| Role changes by workflow CLI (#160) | `artifacts/api-server/test/grant-role.integration.test.ts` | yes (Postgres) |
| Feature flags: parser, TTL cache, fail closed (#75) | `artifacts/api-server/test/flags.test.ts` | no |
| Flag flip within the TTL, audited CLI (#75) | `artifacts/api-server/test/flags.integration.test.ts` | yes (Postgres) |
| Idempotency-Key: replay, 10 concurrent → 1 side effect, mismatch, expiry (#145) | `artifacts/api-server/test/idempotency.integration.test.ts` | yes (Postgres) |
| Zones, one active price table, prices, no overbooking (#99) | `artifacts/api-server/test/pricing.integration.test.ts` | yes (Postgres) |
| Public zones and slots: validation, cache headers (#139) | `artifacts/api-server/test/catalog.test.ts` | no |
| Zones and slots from Postgres: order, Tunis day boundaries, remaining (#139) | `artifacts/api-server/test/catalog.integration.test.ts` | yes (Postgres) |
| Rate limits: 50 concurrent → exactly the limit, windows, hashing, clean-up, 429 (#119) | `artifacts/api-server/test/rate-limit.integration.test.ts` | yes (Postgres) |
| App Check enforcement and Tunisia-only numbers (#130) | `artifacts/api-server/test/app-check.test.ts` | yes |
| Auth: real ID tokens from the Auth emulator + Postgres (#96) | `artifacts/api-server/test/*.emulator.test.ts` under `firebase emulators:exec --only auth` | yes (CI step *Auth emulator tests*) |
| Codegen drift | `pnpm --filter @workspace/api-spec run codegen` + `git diff --exit-code` | yes |
| Migration drift + double apply | `lib/db`: `check`, `generate --name ci-drift-check`, `migrate` ×2 | yes |
| Migration safety lint (E4 label, `lock_timeout`) | `scripts/check-migrations.mjs`, unit tests in `scripts/test/` | yes (`migration-lint.yml`; unit tests in `pnpm run test`) |
| Firebase config validation (incl. CSP hashes of the built landing page, #79) | `node infra/validate-firebase-config.mjs` | yes |
| Full stack (Hosting → function → Postgres) | `infra/emulator-test.sh` under `firebase emulators:exec` | yes |
| Landing page in headless Chrome (no JS errors, form POSTs, no CSP violations) | `infra/landing-browser-check.mjs` | yes |
| Customer app sign-in (phone, email + one-time phone verification), end to end in headless Chrome (#133, #303) | `infra/app-browser-check.mjs` | yes (Auth/Hosting/Functions emulators) |
| Customer app units: API headers, phone parsing, error messages, fr/ar/en completeness | `artifacts/web/src/**/*.test.ts` | yes |
| Post-deploy smoke (read-only) | `infra/smoke-test.sh <url>` | in the deploy job |
| Documentation links | `pnpm run check:docs` | yes |

The contract tests pin today's public API. Change their expectations only for an approved breaking change (E1).

## Local CI recipe
```bash
docker run -d --name dropi-pg -p 55432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=dropi_test postgres:18
until docker exec dropi-pg pg_isready -U postgres; do sleep 1; done
export DATABASE_URL=postgres://postgres:postgres@localhost:55432/dropi_test   # throwaway DB only — tests truncate tables
pnpm install --frozen-lockfile
pnpm --filter @workspace/db run migrate
pnpm run typecheck && pnpm run test
# As the production runtime role (what CI does; the migration creates it NOLOGIN):
psql "$DATABASE_URL" -c "ALTER ROLE dropi_app LOGIN PASSWORD 'ci-throwaway'"
DATABASE_URL=postgres://dropi_app:ci-throwaway@localhost:55432/dropi_test pnpm --filter @workspace/api-server run test
PORT=5173 BASE_PATH=/ NODE_ENV=production pnpm run build
pnpm --filter @workspace/api-server run build:firebase
npm install --omit=dev --prefix artifacts/api-server/dist-firebase
node infra/validate-firebase-config.mjs
printf 'DATABASE_URL=%s\n' "$DATABASE_URL" > artifacts/api-server/dist-firebase/.secret.local
firebase emulators:exec --project demo-dropi --only auth,hosting,functions \
  "bash infra/emulator-test.sh && node infra/landing-browser-check.mjs http://127.0.0.1:5000/ && node infra/app-browser-check.mjs http://127.0.0.1:5000"
rm -f artifacts/api-server/dist-firebase/.secret.local
pnpm run check:docs
```

## Expectations for new work
- Every route change: supertest tests for success and each error path.
- Every schema change: migration applies twice cleanly; integration test for the new behaviour.
- Every UI change to the landing page: the browser check stays green; add assertions there or in the planned Playwright suite (#71).
- Money, state machines and idempotency get property or concurrency tests (see the related issues).
- Never point tests at Neon or any shared database.
