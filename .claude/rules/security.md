# Security rules (every task)

- Secrets live only in Google Secret Manager (function runtime, created by `infra/bootstrap.sh` `FUNCTION_SECRETS`) and GitHub Environment secrets (deploy job). Never in the repo, `.env` files that get committed, logs, issues or client bundles.
- The browser only calls same-origin `/api/*`. No database URLs, Stripe secret keys or SMTP credentials in frontend code.
- Tests that write to a database run only against a throwaway Postgres (CI service or local Docker). The integration tests **truncate tables**; never set `DATABASE_URL` to Neon when running them.
- Never log request bodies, emails, phone numbers, addresses, tokens or card data. `artifacts/api-server/src/app.ts` keeps only method, path (no query) and status.
- Requests to **user- or shop-supplied URLs** (webhooks, callbacks) must go through `safeDeliver()` / `validateOutboundUrl()` in `artifacts/api-server/src/lib/outbound-http` (https only, public addresses only, connection pinned against DNS rebinding, no redirects, timeout, size cap). Never `fetch` such URLs directly.
- Validate every input with the generated api-zod schemas; compute amounts and prices server-side, never trust client values.
- Authentication follows [ADR 0007](../../docs/adr/0007-authentication-and-roles.md): Firebase ID token verified server-side, roles and ownership from Postgres (never from client claims), private by default, 404 for other users' objects. Implemented in `src/middlewares/auth.ts` and `src/routes/v1/index.ts`: put new routes in `userRoutes` (or `signedInRoutes` for `/v1/me` only), never in `publicRoutes` without a reviewed reason, and use `requireRole()` / `assertOwns()` for every role or object check.
- Changes to `infra/bootstrap.sh`, IAM, `firebase.json` headers or CI permissions need a reviewer and a note in the PR about least privilege.
- Report a suspected secret leak immediately in the PR/issue and follow [the rotation runbook](../../docs/runbooks/secret-rotation.md).
