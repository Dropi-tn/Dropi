# Dropi — instructions for Claude Code and every coding agent

Dropi is a Tunisia-focused parcel pickup and delivery service (cash on delivery first). This file is the **entry point** for every Claude Code session in this repository, whoever starts it. It is committed and shared; personal settings must never override it.

## Non-negotiable rules
1. **The existing architecture is the source of truth.** Read [docs/architecture/README.md](docs/architecture/README.md) and the ADRs in [docs/adr/](docs/adr/README.md) that touch your area before changing anything. Do not introduce a competing pattern, library or layer.
2. **Reuse before you add.** Search for an existing module, helper, component or generated client first. Do not duplicate business logic, utilities or API clients.
3. **Stay in scope.** Implement only the assigned issue. Do not refactor or "improve" unrelated modules.
4. **Architectural change = ADR first.** If the existing design can't support your task, stop, explain why, propose an ADR (status *Proposed*) and get approval before implementing it. See [docs/engineering/workflow.md](docs/engineering/workflow.md#architectural-changes).
5. **Pending decisions are not yours to make silently.** A few areas (Editor roles on default service accounts, pilot price data, Stripe go-live) are still being decided in issues listed in [docs/architecture/README.md](docs/architecture/README.md#pending-decisions). Follow the issue; don't pre-empt it.
6. **Never** commit secrets, put connection strings or keys in client code, point tests at a real database, run `drizzle-kit push` against Neon, or bypass CI and reviews.

## Modular rules (loaded automatically from `.claude/rules/`)
| Rule file | Applies to |
|---|---|
| [.claude/rules/workflow.md](.claude/rules/workflow.md) | every task: issue → plan → PR, coordination, definition of done |
| [.claude/rules/architecture.md](.claude/rules/architecture.md) | every task: package boundaries, where code belongs |
| [.claude/rules/security.md](.claude/rules/security.md) | every task |
| [.claude/rules/api.md](.claude/rules/api.md) | `artifacts/api-server/**`, `lib/api-spec/**`, `lib/api-zod/**`, `lib/api-client-react/**` |
| [.claude/rules/database.md](.claude/rules/database.md) | `lib/db/**` |
| [.claude/rules/frontend.md](.claude/rules/frontend.md) | `artifacts/dropi/**`, `artifacts/mockup-sandbox/**` |
| [.claude/rules/infrastructure.md](.claude/rules/infrastructure.md) | `.github/**`, `infra/**`, `firebase.json` |

A read-only reviewer agent is available: [.claude/agents/architecture-reviewer.md](.claude/agents/architecture-reviewer.md) (checks a diff against these rules and the ADRs).

## Repository map
| Path | What it is |
|---|---|
| `artifacts/api-server` | Express 5 API (`/api/*`), deployed as Cloud Function `api` |
| `artifacts/dropi` | Landing page (static `index.html`, built by Vite) served by Firebase Hosting |
| `artifacts/mockup-sandbox` | Replit design canvas — not deployed |
| `lib/api-spec` | `openapi.yaml` — the API contract (source of truth) + Orval config |
| `lib/api-zod`, `lib/api-client-react` | **Generated** from the spec (never edit `src/generated/**` by hand) |
| `lib/db` | Drizzle schema, committed SQL migrations, lazy Postgres pool |
| `infra/` | Bootstrap (GCP/WIF/IAM), smoke, emulator and browser checks |
| `.github/` | CI and deploy workflows (deploys only from GitHub Actions) |
| `docs/` | Architecture, ADRs, engineering standards, deployment runbook, API reference and changelog (`docs/api/`) |

## Commands (all exist today)
```bash
pnpm install --frozen-lockfile
pnpm run typecheck                                   # all packages
pnpm run test                                        # unit; + Postgres integration when DATABASE_URL is set (throwaway DB only)
PORT=5173 BASE_PATH=/ pnpm run build                 # full build
pnpm --filter @workspace/api-spec run codegen        # after changing openapi.yaml; commit the generated output
pnpm --filter @workspace/db run generate             # after changing lib/db/src/schema; commit the migration
pnpm --filter @workspace/db run migrate              # apply migrations (local/CI database)
pnpm run check:docs                                  # documentation links
pnpm run lint && pnpm run format:check               # ESLint + Prettier (CI); `pnpm run format` fixes formatting
```
Full local CI recipe (emulators, browser check): [docs/engineering/testing.md](docs/engineering/testing.md).
Lint and formatting are enforced in CI (#68): ESLint (`eslint.config.mjs`, `no-floating-promises` in the API) and Prettier (`.prettierrc.json`, width 130; Markdown, HTML and YAML are not reformatted).

## Before you finish
Run the relevant commands above, update the docs you made stale, record decisions, and end with a summary of files changed, decisions taken and known limitations. Full checklist: [docs/engineering/workflow.md](docs/engineering/workflow.md#definition-of-done).
