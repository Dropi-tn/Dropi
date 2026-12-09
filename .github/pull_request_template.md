<!-- See docs/engineering/workflow.md. Merging to main does not deploy; an allowed deployer runs "Deploy — production" manually. -->
Closes #

## What and why

## Files changed / decisions
<!-- Note reused modules and any ADR. Architectural changes need an approved ADR first. -->

## Validation
- [ ] `pnpm run typecheck` and `pnpm run test` pass (Postgres integration via CI)
- [ ] Spec changed → `pnpm --filter @workspace/api-spec run codegen` output committed
- [ ] Schema changed → migration generated, expand-only (contract steps need the `E4-contract-migration` label)
- [ ] No breaking API change, or labelled `E1-breaking-api` and approved
- [ ] Docs/ADRs updated; `pnpm run check:docs` passes
- [ ] No secrets or personal data in code, logs or this PR
- [ ] New or changed personal data (columns, files, log fields, third parties) recorded in `docs/privacy/retention.md`

## Rollback

## Known limitations / follow-ups
