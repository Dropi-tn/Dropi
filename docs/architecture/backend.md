# Backend (`artifacts/api-server`)

Express 5 + TypeScript, bundled by esbuild into ES modules (`build.mjs`), Node 22 runtime in production.

## Layout (implemented)
```
artifacts/api-server/
  build.mjs                 esbuild: target `server` → dist/, target `firebase` → dist-firebase/ (+ generated package.json)
  src/app.ts                Express app: pino-http logging, cors, JSON body, mounts router at /api
  src/index.ts              local server entry (requires PORT)
  src/function.ts           Cloud Function entry (region, runtime SA, secrets, maxInstances)
  src/routes/index.ts       mounts domain routers
  src/routes/health.ts      GET /healthz (no DB) and GET /readyz (SELECT 1)
  src/routes/waitlist/      POST /waitlist, GET /seller-guide.pdf
  src/lib/logger.ts         pino logger (JSON in production)
  src/lib/seller-guide-pdf.ts  PDF generated in code
  src/middlewares/          empty: place for Express middleware
  test/                     vitest + supertest (contract + Postgres integration)
```

## Approved patterns
- **Route module per domain**: `src/routes/<domain>/index.ts` exports an `IRouter`; register it in `src/routes/index.ts`.
- **Validation**: parse request bodies with generated api-zod schemas (`safeParse` → `400`), build responses with the generated response schema (`.parse`). See `routes/waitlist/index.ts`.
- **Database**: import `db` and tables from `@workspace/db`; use Drizzle query builders; upserts with `onConflictDoUpdate` on a unique index.
- **Errors (current)**: `res.status(4xx|5xx).json({ error })`; unexpected errors are logged with `req.log.error({ err }, "…")` and return a generic message. The standard envelope is pending (#76, #77); a JSON error handler is tracked in #88.
- **Domain logic** that outgrows a handler goes into `src/lib/<domain>/` as plain functions (no service/repository/controller layers, no DI container).
- **Configuration and secrets**: read from `process.env` lazily; production secrets come from `defineSecret` in `src/function.ts` and `FUNCTION_SECRETS` in `infra/bootstrap.sh`.
- **Logging**: use `req.log` inside requests and `logger` elsewhere; never log bodies or personal data.

## Known gaps (tracked)
| Gap | Issue |
|---|---|
| `app.use(cors())` allows any origin; no `trust proxy`; `express.urlencoded` unused | #78 |
| No JSON error handler (malformed JSON returns Express' default page) | #88 |
| No authentication middleware | #96 |
| No rate limiting | #119, #120 |
| No request IDs / Cloud Logging severity mapping | #60 |
