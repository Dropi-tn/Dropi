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
| Authorization matrix (#171): every operation of `openapi.yaml` × anonymous, customer, courier, support, ops, admin against the reviewed rule table; an operation without a rule fails | `artifacts/api-server/test/authz-matrix.integration.test.ts` | yes (Postgres) |
| Order lifecycle properties (fast-check, #144): only allowed transitions, final statuses absorbing, gap-free chained history, nothing delivered or returned without pickup; plus random sequences through the real `applyTransition()` | `artifacts/api-server/test/order-transitions.property.test.ts`, `order-transitions.property.integration.test.ts` | yes, quick (300 / 15 runs); nightly `property-tests.yml` runs 10,000 / 300 and opens an issue on failure. Reproduce: `PROPERTY_RUNS=10000 pnpm --filter @workspace/api-server exec vitest run order-transitions.property` |
| App Check enforcement and Tunisia-only numbers (#130) | `artifacts/api-server/test/app-check.test.ts` | yes |
| Load (k6, #182): waitlist, quote + book, tracking and public reference data at about 10 requests/s for 2 min against one API instance (the built Express app, `PG_POOL_MAX=2`) and the Auth emulator, on a seeded throwaway Postgres (`infra/load/seed.sql`); p95 < 800 ms, < 1 % failures, `dropi_app` within one instance's pool (2). Locally: `firebase emulators:exec --project demo-dropi --only auth "bash infra/load/run.sh"` | `infra/load/pilot.js`, `run.sh`, `.github/workflows/load-test.yml` | on PRs touching `infra/load/**` and on demand (*Actions → Load test → Run workflow*); never against production or Neon. Times on a shared runner are a trend, not a production figure |
| Auth: real ID tokens from the Auth emulator + Postgres (#96) | `artifacts/api-server/test/*.emulator.test.ts` under `firebase emulators:exec --only auth` | yes (CI step *Auth emulator tests*) |
| Codegen drift | `pnpm --filter @workspace/api-spec run codegen` + `git diff --exit-code` | yes |
| Migration drift + double apply | `lib/db`: `check`, `generate --name ci-drift-check`, `migrate` ×2 | yes |
| Migration safety lint (E4 label, `lock_timeout`) | `scripts/check-migrations.mjs`, unit tests in `scripts/test/` | yes (`migration-lint.yml`; unit tests in `pnpm run test`) |
| Rollback compatibility: this PR's migrations applied to an empty database, then the **base commit's** API tests (contract + Postgres integration, as `dropi_app`) run against it, proving that redeploying the previous SHA still works (#43) | `migration-lint.yml` job `rollback-compat` | yes (PRs changing `lib/db/migrations/**`) |
| Firebase config validation (incl. CSP hashes of the built landing page, #79) | `node infra/validate-firebase-config.mjs` | yes |
| Full stack (Hosting → function → Postgres) | `infra/emulator-test.sh` under `firebase emulators:exec` | yes |
| Landing page with Playwright, in fr/ar/en and on a phone: no JS errors or CSP violations, waitlist form POSTs, stored-data copy, no inert control, no-JS markup (#71) | `e2e/tests/landing.spec.ts` (`@workspace/e2e`) | yes (Hosting/Functions emulators) |
| Accessibility: axe (WCAG 2.1 A/AA) on the landing page and the app sign-in screen, fr/ar/en and a phone; serious or critical violations fail (#72) | `e2e/tests/a11y.spec.ts` | yes (Hosting/Functions emulators) |
| Visual baselines of the landing page, 360 px and 1280 px in fr/ar/en (#73) | `e2e/tests/visual.spec.ts` + `visual.spec.ts-snapshots/` | yes (CI only: rendered on the ubuntu-24.04 runner) |
| Lighthouse budgets of the landing page on a phone profile (simulated slow 4G): accessibility ≥ 95, performance ≥ 85, median of 3 runs (#45) | `e2e/lighthouserc.cjs` (`pnpm --filter @workspace/e2e run lighthouse`) | yes (Hosting emulator) |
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
node infra/emulator-firebase-config.mjs   # firebase.emulator.json: enforcing CSP + Auth emulator origin (#359)
firebase --config firebase.emulator.json emulators:exec --project demo-dropi --only auth,hosting,functions \
  "bash infra/emulator-test.sh && pnpm --filter @workspace/e2e exec playwright test && node infra/app-browser-check.mjs http://127.0.0.1:5000 && pnpm --filter @workspace/e2e run lighthouse"
rm -f artifacts/api-server/dist-firebase/.secret.local
pnpm run check:docs
```

## End-to-end tests (Playwright, #71)
`e2e/` (`@workspace/e2e`) holds the Playwright suite. It always runs against the emulators, never production, using the installed Google Chrome (`channel: "chrome"`), so no browser is downloaded.
- Projects: `fr`, `ar`, `en` (desktop) and `mobile-fr` (Pixel 7). A test reads its language from the `lang` fixture.
- The fixtures in `e2e/tests/fixtures.ts` fail a test on any uncaught page error. Each test gets its own `X-Forwarded-For` address, so the waitlist's per-IP limit doesn't couple tests together. `cspViolations(page)` returns the CSP violations seen so far.
- Run it with `node infra/emulator-firebase-config.mjs && firebase --config firebase.emulator.json emulators:exec --project demo-dropi --only auth,hosting,functions "pnpm --filter @workspace/e2e exec playwright test"` (after the build steps above). `E2E_BASE_URL` overrides `http://127.0.0.1:5000`.
- On failure, CI uploads `playwright-report/` and `test-results/` (traces and screenshots) as the `playwright-report` artifact for 7 days.
- Accessibility (#72): `a11y.spec.ts` runs axe on each public screen. Serious and critical violations fail unless they are listed in `BASELINE` with a tracking issue; the baseline was empty on 2026-12-10. Each report is attached to the test (`axe-<screen>-<lang>.json`).
- Visual baselines (#73): `visual.spec.ts` compares full-page screenshots with the committed PNGs (at most 0.2 % of pixels may differ). They are rendered by the CI runner, so the test is skipped elsewhere unless `E2E_VISUAL=1`. **An intentional visual change updates them in the same PR:** run CI, download the `playwright-report` artifact, and copy each `test-results/**/*-actual.png` over `visual.spec.ts-snapshots/landing-<width>-<lang>-linux.png`.
- Booking journey (#155): `booking-journey.spec.ts` books a real order with nothing stubbed (sign-in, two addresses, quote, slot, cash on delivery, terms, my orders, then another slot and cancelling, #154). It needs `DATABASE_URL` (skipped otherwise). `seedBooking()` in `e2e/tests/staff.ts` turns `booking` on **for the whole run** (throwaway database), opens the E2E zones and adds a small-parcel price and pickup slots; the test then waits 60 s, the API's settings cache. Tests about the "booking off" state stub it with `setBookingFlag(page, false)` (`fixtures.ts`) instead of relying on the default.
- `infra/app-browser-check.mjs` (customer-app sign-in) moves to Playwright later.
- Lighthouse budgets (#45): `pnpm --filter @workspace/e2e run lighthouse` runs Lighthouse CI three times on the landing page with Lighthouse's phone profile and fails if the median run scores below 95 in accessibility or 85 in performance. It needs only the Hosting emulator; `E2E_BASE_URL` and `CHROME_PATH` (default `google-chrome`) override the defaults. Reports are written to `e2e/lighthouse-report/` (part of the CI failure artifact), never to Lighthouse's public storage. The emulator serves files uncompressed over HTTP, so the compression and HTTPS audits are skipped; the performance score is therefore a pessimistic estimate of production.

## Expectations for new work
- Every route change: supertest tests for success and each error path.
- Every schema change: migration applies twice cleanly; integration test for the new behaviour.
- Every UI change to the landing page: the browser check stays green; add assertions there or in the planned Playwright suite (#71).
- Money, state machines and idempotency get property or concurrency tests (see the related issues).
- Never point tests at Neon or any shared database.
