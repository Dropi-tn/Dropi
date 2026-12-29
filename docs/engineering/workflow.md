# Engineering workflow

## The backlog
- GitHub Issues are the source of truth for work and ownership. Each issue has one assignee, a milestone (phase), labels (`type:*`, `domain:*`, `priority:*`, `size:*`, escalations `E1`–`E4`) and "blocked by" links.
- Roadmap: #53. Open decisions: #52. Board: <https://github.com/orgs/Dropi-tn/projects/1>.
- Pick work whose blockers are all closed. Don't start an issue that belongs to someone else without agreeing in the issue.

## From issue to merged PR
1. **Read** the issue completely: scope, out of scope, acceptance criteria, dependencies, validation commands, rollback notes.
2. **Orient**: read [`CLAUDE.md`](../../CLAUDE.md), the relevant [architecture doc](../architecture/README.md) and ADRs, and the existing code in the area. Search for existing helpers, schemas and components before writing new ones.
3. **Plan** (post it in the issue or PR description for anything bigger than a small fix): files to change, what is reused, tests to add, risks, architectural impact.
4. **Branch**: `feat/<issue>-<slug>` or `fix/<issue>-<slug>` from an up-to-date `main`.
5. **Implement only the scope.** Note out-of-scope problems as new issues instead of fixing them on the side.
6. **Verify**: the issue's validation commands, `pnpm run typecheck`, `pnpm run test`, `pnpm run check:docs`, plus codegen/migration commands if you touched the spec or schema.
7. **Document**: update the docs your change made stale; record approved decisions as ADRs.
8. **PR**: title states the change; body has `Closes #N`, summary, files changed, decisions, test evidence, rollback plan, known limitations. CI must be green.
9. **Review, merge, release**: merging to `main` does **not** deploy; an allowed deployer (`PROD_DEPLOYERS`: Bouchiba43, firas-ben-said) runs *Deploy — production* to release `main`. `.github/CODEOWNERS` requests the owner's review automatically on infrastructure, CI, migrations, the API spec and governance files; the PR template carries the checklist. Follow the team's review rule (#90) and never merge red CI.

## Coordination between parallel agents and developers
- One issue → one branch → one PR. Never push to another person's branch or directly to `main`.
- **One assignee per issue.** Only the assignee works on it; before starting, check that the issue is assigned to you (or assign it to yourself if it has nobody). To hand an issue over, reassign it rather than adding a second person. Two people on one issue led to two PRs for the same change (#474 and #475).
- Keep PRs small and focused so they can merge quickly; long-lived branches cause conflicts.
- Hot spots: `lib/api-spec/openapi.yaml` + generated clients, `lib/db/src/schema` + migrations, `src/routes/index.ts`, `firebase.json`, `infra/bootstrap.sh`, CI workflows. Before changing a hot spot, check open PRs touching it (`gh pr list --search "<path>"`) and coordinate in the issue.
- After rebasing, **regenerate** generated code and migrations instead of hand-merging them; never renumber or edit a migration already on `main`.
- If your change requires another issue's unfinished work, stop and link it as a blocker rather than implementing it yourself.

## Architectural changes
An agent or developer who finds that the existing design cannot support a task must:
1. Explain why the current architecture is insufficient (with evidence from the code).
2. List the affected components.
3. Compare alternatives (including "keep the current design").
4. Write an ADR with status **Proposed** ([template](../adr/template.md)) and open a PR or comment on the issue.
5. Wait for approval before implementing. After approval, mark the ADR **Accepted**, update the architecture docs, then implement.

Never introduce a new framework, data store, API style, auth mechanism or cross-cutting pattern inside a feature PR.

## Definition of done
- [ ] Acceptance criteria of the issue met
- [ ] Relevant tests added/updated; `pnpm run typecheck` and `pnpm run test` pass; CI green
- [ ] Generated code and migrations committed when the spec/schema changed
- [ ] No unrelated changes; no secrets or personal data in code or logs
- [ ] Docs and ADRs updated; `pnpm run check:docs` passes
- [ ] PR summary lists files changed, decisions, technical debt and known limitations
