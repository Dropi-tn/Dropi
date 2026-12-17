# Dropi

Dropi is a parcel pickup and delivery service for Tunisia (cash on delivery first). This repository holds the whole product: the API, the landing page, the customer web app, the shared libraries, the infrastructure scripts and the documentation.

Production runs on Firebase: Hosting serves the sites, and one Cloud Function in `europe-west1` runs the Express API against PostgreSQL on Neon. Deploys only come from GitHub Actions.

## Stack
| Part | Technology | Decision |
|---|---|---|
| Hosting, API runtime, deploys | Firebase Hosting + one Cloud Function (2nd gen), GitHub Actions with Workload Identity Federation, no keys | [ADR 0001](docs/adr/0001-firebase-hosting-functions-github-actions.md) |
| Database | PostgreSQL 18 on Neon, Drizzle ORM, committed expand-only migrations | [ADR 0003](docs/adr/0003-neon-postgres.md), [ADR 0002](docs/adr/0002-migrations-expand-contract.md) |
| API | Express 5, OpenAPI-first contract, generated zod schemas and React Query client | [ADR 0004](docs/adr/0004-openapi-first-contracts.md), [ADR 0006](docs/adr/0006-api-conventions.md) |
| Auth | Firebase Authentication (phone; Google and email for customers), roles in Postgres | [ADR 0007](docs/adr/0007-authentication-and-roles.md), [ADR 0016](docs/adr/0016-google-and-email-sign-in.md) |
| Monorepo | pnpm workspaces, TypeScript | [ADR 0005](docs/adr/0005-pnpm-monorepo-boundaries.md) |
| Frontend | React app, static landing page built by Vite | [ADR 0013](docs/adr/0013-frontend-architecture.md) |

All decisions: [docs/adr/](docs/adr/README.md).

## Repository map
| Path | What it is |
|---|---|
| `artifacts/api-server` | Express API (`/api/*`), deployed as the Cloud Function `api` |
| `artifacts/dropi` | Landing page served by Firebase Hosting |
| `artifacts/web` | Customer web app |
| `lib/api-spec` | `openapi.yaml`, the API contract |
| `lib/api-zod`, `lib/api-client-react` | Generated from the contract (never edit `src/generated/**` by hand) |
| `lib/db` | Drizzle schema, SQL migrations, Postgres pool |
| `lib/i18n` | fr / ar / en catalogs: every UI string goes here |
| `lib/ui` | Shared UI components and theme |
| `e2e` | Playwright tests (run against the emulators) |
| `infra/` | GCP bootstrap, smoke, emulator and browser checks |
| `docs/` | Architecture, ADRs, engineering standards, runbooks, API reference |

## Quickstart
You need **Node.js 22** (the Cloud Function runtime), **pnpm 10** and **Docker** for a throwaway Postgres. The Auth emulator tests also need **Java 21** and the Firebase CLI.

```bash
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run test                      # unit and contract tests, no database needed
```

To also run the Postgres integration tests, use a throwaway database. **Never Neon: the tests truncate tables.**

```bash
docker run -d --name dropi-pg -p 55432:5432 -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=dropi_test postgres:18
until docker exec dropi-pg pg_isready -U postgres; do sleep 1; done
export DATABASE_URL=postgres://postgres:postgres@localhost:55432/dropi_test
pnpm --filter @workspace/db run migrate
pnpm run test
```

Run the API locally against that database:

```bash
PORT=8080 pnpm --filter @workspace/api-server run dev
curl http://localhost:8080/api/healthz
```

The full CI recipe (as the runtime role `dropi_app`, the Auth emulator suite, the build, and the end-to-end and browser checks) is in [docs/engineering/testing.md](docs/engineering/testing.md#local-ci-recipe).

Other checks CI runs: `pnpm run lint`, `pnpm run format:check` and `pnpm run check:docs`.

## Documentation
- [Architecture](docs/architecture/README.md): system design, backend, frontend, data model, API design, infrastructure
- [Engineering](docs/engineering/README.md): workflow, coding standards, testing
- [API reference](docs/api/reference.md) and [API changelog](docs/api/CHANGELOG.md)
- [Deployment runbook](docs/firebase-deployment.md), plus the [backup](docs/runbooks/backup.md), [incident](docs/runbooks/incident.md) and [secret rotation](docs/runbooks/secret-rotation.md) runbooks
- [Data retention register](docs/privacy/retention.md)

## Contributing
Read [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents start from [CLAUDE.md](CLAUDE.md) (or [AGENTS.md](AGENTS.md)), which links the same rules.
