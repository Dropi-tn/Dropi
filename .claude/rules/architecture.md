# Architecture rules (every task)

Source of truth: [docs/architecture/](../../docs/architecture/README.md) and [docs/adr/](../../docs/adr/README.md).

## Fixed decisions (ADRs accepted — do not re-open without a new ADR)
- Firebase Hosting + one Cloud Function (2nd gen, `europe-west1`) running the Express app; deploys only from GitHub Actions with Workload Identity Federation (ADR 0001).
- PostgreSQL on Neon via `DATABASE_URL`, Drizzle ORM, committed expand-only migrations (ADR 0002, ADR 0003). Firestore is **not** an application database.
- OpenAPI-first contracts: `lib/api-spec/openapi.yaml` → Orval → `lib/api-zod` + `lib/api-client-react` (ADR 0004).
- pnpm monorepo with the package boundaries below (ADR 0005).

## Package boundaries
- `artifacts/*` are deployable apps; `lib/*` are shared libraries. Apps may depend on libs; libs never depend on apps.
- Only `artifacts/api-server` (and `lib/db` scripts) talk to the database. Frontends call the API through `lib/api-client-react`; they never import `@workspace/db`.
- API request/response validation uses the generated `@workspace/api-zod` schemas — do not hand-write duplicate zod schemas for API payloads.
- New shared code goes into an existing lib when it fits; a new `lib/*` package needs a reason in the PR (two or more consumers) and must be added to the root `tsconfig.json` references if it is a TS project library.

## Where code belongs in the API
- Route handlers: `artifacts/api-server/src/routes/<domain>/index.ts`, mounted in `src/routes/index.ts`. Keep them thin: parse with api-zod, call logic, map to HTTP.
- Domain logic that outgrows a handler: plain modules in `artifacts/api-server/src/lib/<domain>/` (same place as `logger.ts`). No extra "service/repository/controller" layers or DI frameworks.
- Cross-cutting Express middleware: `artifacts/api-server/src/middlewares/`.

## Avoid
Competing frameworks (NestJS, tRPC, GraphQL, other ORMs), a second database client, React on the landing page, state-management, router or i18n libraries other than those in ADR 0013, copying shadcn components into yet another package, speculative abstractions.
