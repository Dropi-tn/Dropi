# Coding standards

These describe the conventions already used in the code. When in doubt, copy the nearest existing example.

## TypeScript
- Strictness comes from `tsconfig.base.json` (`noImplicitAny`, `strictNullChecks`, `noImplicitReturns`, …); don't weaken it per package.
- ES modules everywhere (`"type": "module"`); the API is bundled by esbuild.
- Prefer explicit types at module boundaries (exported functions, route handlers returning `Promise<void>`).
- No `any` to silence errors; narrow `unknown` instead.

## Naming and structure
- Files: kebab-case (`seller-guide-pdf.ts`, `waitlist-signups.ts`); one domain per route folder (`src/routes/<domain>/index.ts`).
- Database: snake_case tables/columns in SQL, camelCase properties in Drizzle (`firstName: text("first_name")`).
- Packages: `@workspace/<name>`.
- Put code where [the architecture rules](../../.claude/rules/architecture.md) say; don't create new top-level folders or layers.

## Errors and validation
- Validate input with generated api-zod schemas; reject with `400` and a generic, user-safe message.
- Catch unexpected errors at the route, log with `req.log.error({ err }, "<what failed>")`, respond `500` with a generic message. Never leak stack traces or SQL errors to clients.

## Logging
- pino via `req.log` / `logger`; JSON in production. Log events and identifiers, not personal data or request bodies.

## Dependencies
- Add a dependency only when the standard library or an existing dependency can't do the job; justify it in the PR.
- Shared versions go through the `catalog:` in `pnpm-workspace.yaml`; respect `minimumReleaseAge` (packages younger than one day can't be installed).
- CI fails on high/critical `pnpm audit` findings. Fix with an upgrade or a scoped `overrides` entry; an `auditConfig.ignoreGhsas` exception needs a reason, a mitigation and an issue.
- Bumping `firebase-admin`/`firebase-functions` also means updating `artifacts/api-server/functions-runtime/package.json` and running `npm install --package-lock-only` there (the build checks they match).
- Never edit generated code (`lib/*/src/generated/**`).

## Formatting
Enforced in CI (#68): `pnpm run lint` (ESLint flat config `eslint.config.mjs`: `@eslint/js` and `typescript-eslint` recommended, React hooks rules in the apps, type-aware `no-floating-promises` / `no-misused-promises` in `artifacts/api-server`) and `pnpm run format:check` (Prettier, `.prettierrc.json`: width 130, defaults otherwise). Run `pnpm run format` before committing. Generated code, `dist*`, `artifacts/mockup-sandbox` and Markdown/HTML/YAML are excluded (`.prettierignore`, ESLint `ignores`). Disable a rule only on one line, with a comment saying why (`// eslint-disable-next-line <rule>`). The one-off formatting of the repository is a separate commit in #68: add it to `.git-blame-ignore-revs` locally if `git blame` lands on it.
