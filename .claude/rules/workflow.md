# Workflow rules (every task)

Full version: [docs/engineering/workflow.md](../../docs/engineering/workflow.md).

## Implementing a GitHub issue
1. Read the whole issue: scope, out of scope, acceptance criteria, dependencies ("blocked by"), validation commands, rollback notes.
2. If a blocking issue is still open, stop and say so — do not implement the blocker yourself.
3. Read `CLAUDE.md`, the architecture doc for the area, and the ADRs it references.
4. Inspect the existing code you will touch and what already exists for the same problem (search before writing).
5. Write a short plan: files to change, reused modules, tests, risks. Mention any architectural impact.
6. Implement **only** the issue's scope on a branch named `feat/<issue>-<slug>` or `fix/<issue>-<slug>`.
7. Run the issue's validation commands plus `pnpm run typecheck`, `pnpm run test`, `pnpm run check:docs`.
8. Update the docs you made stale; add an ADR only for an approved architectural decision.
9. Open a PR that references the issue (`Closes #N`), lists files changed, decisions, test evidence and the rollback plan.

## Coordination between agents and developers
- One issue = one branch = one PR. Never push to someone else's branch or to `main` directly.
- One assignee per issue: work only on issues assigned to you (or unassigned, after assigning yourself). Never add a second assignee; reassign instead.
- Rebase on `main` before opening the PR; resolve conflicts by keeping both intents, never by deleting the other change.
- Generated files (`lib/api-zod/src/generated`, `lib/api-client-react/src/generated`) and migrations are conflict hot spots: regenerate after rebasing instead of hand-merging; never edit or renumber a migration that is already on `main`.
- If two open PRs change the same contract (OpenAPI path, table, shared module), the second one waits or coordinates in the issue.
- Merging to `main` does **not** deploy: production deploys are run manually by an allowed deployer (`PROD_DEPLOYERS`, #90). Don't merge red CI; don't merge your own PR without the team's agreed review; tell the deployer what needs releasing.

## Definition of done
Tests and checks pass · acceptance criteria met · docs updated · no unrelated changes · summary of files, decisions, debt and limitations posted on the PR.
