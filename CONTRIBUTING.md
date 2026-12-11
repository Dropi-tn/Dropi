# Contributing to Dropi

The same rules apply to people and to coding agents. This page is the short version. The full rules are in [docs/engineering/workflow.md](docs/engineering/workflow.md), and agents load them from [CLAUDE.md](CLAUDE.md).

## Pick an issue
- GitHub Issues are the backlog. Each issue has one assignee, a phase milestone, labels and "blocked by" links. Roadmap: #53.
- Take an issue only when all its blockers are closed, and agree in the issue before you take one that belongs to someone else.
- Read the whole issue first: scope, out of scope, acceptance criteria, validation commands and rollback.

## Branches
- One issue, one branch, one PR. Branch from an up-to-date `main`: `feat/<issue>-<slug>` or `fix/<issue>-<slug>`.
- Never push to `main` or to someone else's branch.
- Rebase on `main` before opening the PR. After a rebase, **regenerate** the generated client and migrations instead of hand-merging them. Never edit or renumber a migration that is already on `main`.

## Before you open the PR
Run the issue's validation commands, then:

```bash
pnpm run typecheck
pnpm run test
pnpm run lint && pnpm run format:check   # `pnpm run format` fixes formatting
pnpm run check:docs
```

- **Changed `lib/api-spec/openapi.yaml`?** Run `pnpm --filter @workspace/api-spec run codegen` and `pnpm run docs:api`, commit the output, and add a line to [docs/api/CHANGELOG.md](docs/api/CHANGELOG.md).
- **Changed `lib/db/src/schema`?** Run `pnpm --filter @workspace/db run generate` and commit the migration (expand-only, see [ADR 0002](docs/adr/0002-migrations-expand-contract.md)).
- **Tests that write to a database** run only against a throwaway Postgres in Docker, never Neon. The [README quickstart](README.md#quickstart) starts one, and [testing.md](docs/engineering/testing.md#local-ci-recipe) has the full CI recipe, including the Firebase emulators (Auth, Hosting, Functions) and the end-to-end tests.

## The pull request
Fill in the [PR template](.github/pull_request_template.md):
- `Closes #N`, what changed and why;
- files changed and decisions taken;
- test evidence;
- **the rollback plan** (merging does not deploy, so say what to revert or redeploy);
- known limitations and follow-ups.

CI must be green, and the review rule must be followed: `.github/CODEOWNERS` requests the owner's review on infrastructure, CI, migrations, the API spec and governance files. Never merge red CI.

Merging to `main` does **not** deploy. An allowed deployer runs *Deploy — production* to release `main` ([deployment runbook](docs/firebase-deployment.md)).

## Escalation labels (E1–E4)
These changes need the label **and** explicit approval before merge:

| Label | When |
|---|---|
| `E1-breaking-api` | A breaking change to the public API: removed or renamed path or field, changed status code or body. On `/v1` it ships as `/v2` next to it ([API changelog policy](docs/api/CHANGELOG.md#compatibility-and-deprecation-policy)). |
| `E2-money` | Anything that moves money, or whose rollback is unclear. |
| `E3-app-version` | Forcing native app updates (raising `client_min_version`), only between shifts. |
| `E4-contract-migration` | A destructive (contract) schema change: drop, rename, type change, `SET NOT NULL` ([ADR 0002](docs/adr/0002-migrations-expand-contract.md)). Enforced by the migration lint. |

## Architecture changes
If the current design can't support your task, don't work around it inside a feature PR. Write an ADR with status *Proposed* ([template](docs/adr/template.md)) and wait for approval. See [workflow.md](docs/engineering/workflow.md#architectural-changes).

## Security
No secrets in the repo, logs, issues or client code. Never log personal data (phone numbers, emails, addresses, tokens). See [.claude/rules/security.md](.claude/rules/security.md). Report a suspected leak at once in the PR or issue, and follow the [secret rotation runbook](docs/runbooks/secret-rotation.md).
