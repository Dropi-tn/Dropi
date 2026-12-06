# ADR 0005: pnpm monorepo layout and dependency boundaries

Status: Accepted
Date: 2026-12-06 (recording the existing structure)
Issue: #239

## Context
Several apps share the API contract, database schema and UI kit. Without explicit boundaries, code gets duplicated or apps reach into each other.

## Decision
- One pnpm workspace (`pnpm-workspace.yaml`): deployable apps in `artifacts/*`, shared libraries in `lib/*`, tooling in `scripts/`.
- Dependency direction: `artifacts/*` → `lib/*`. Libraries never import apps; apps never import other apps.
- Only the API (`artifacts/api-server`) uses `@workspace/db`; frontends reach data only through the API and `@workspace/api-client-react`.
- Library packages that are TypeScript project references are listed in the root `tsconfig.json`; `pnpm run typecheck` builds them first.
- Shared versions come from the `catalog:` in `pnpm-workspace.yaml`; supply-chain settings there (`minimumReleaseAge`, `onlyBuiltDependencies`) must not be weakened.
- pnpm is the only package manager (enforced by the root `preinstall` script); installs use `--frozen-lockfile` in CI.

## Alternatives considered
- **Separate repositories** — would duplicate the contract and schema and complicate atomic changes.
- **Nx/Turborepo** — extra tooling without a current need.

## Consequences
- A change to the spec or schema and its consumers lands in one PR.
- New packages need a justification (at least two consumers) in the PR.

## Affected components
`pnpm-workspace.yaml`, root `package.json`, root `tsconfig.json`, every package.

## References
[backend.md](../architecture/backend.md), [frontend.md](../architecture/frontend.md).
