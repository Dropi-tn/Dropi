# ADR 0004: OpenAPI-first contracts with generated clients

Status: Accepted
Date: 2026-12-06 (recording the existing setup)
Issue: #239

## Context
The server and every frontend must agree on request and response shapes. Hand-written duplicates drift.

## Decision
- `lib/api-spec/openapi.yaml` is the single source of truth for the HTTP API.
- Orval (`lib/api-spec/orval.config.ts`) generates `lib/api-zod` (zod schemas, used by the server to validate requests and build responses) and `lib/api-client-react` (React Query hooks for frontends, with `custom-fetch.ts`).
- Generated code is committed; CI regenerates it and fails on any difference.
- Contract tests (`artifacts/api-server/test/waitlist.test.ts`) pin existing behaviour; breaking changes need explicit approval (E1).

## Alternatives considered
- **Code-first (types inferred from the server)** — couples frontends to server internals.
- **tRPC / GraphQL** — new paradigms for a small REST surface; rejected to avoid competing architectures.

## Consequences
- Every API change touches the spec first and regenerates code in the same PR.
- The spec's `info.title` must remain `Api` (generated import paths depend on it).
- Orval generates zod 4 code (`version: 4`, matching the workspace catalog since #246); money fields must not use `format: int64` because of `useBigInt: true` (ADR 0006).

## Affected components
`lib/api-spec/*`, `lib/api-zod/*`, `lib/api-client-react/*`, `artifacts/api-server/src/routes/*`, `.github/workflows/ci.yml` (drift check).

## References
#33, [api-design.md](../architecture/api-design.md).
