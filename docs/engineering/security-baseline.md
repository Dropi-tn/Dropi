# Security baseline (pre-pilot review, #171)

What the pilot relies on, how each part is checked, and the findings of the slim pre-pilot review (2026-12-11). Re-run this review before each phase gate and after any change to authentication, roles, headers, secrets or IAM. Rules: [`.claude/rules/security.md`](../../.claude/rules/security.md); authentication and roles: [ADR 0007](../adr/0007-authentication-and-roles.md).

## Controls and how they are checked

| Area | Control | Automated check |
|---|---|---|
| Authorization | Private by default: `/v1` routes are mounted as `publicRoutes` (reviewed list), `signedInRoutes` (`/v1/me`) or `userRoutes`; roles only from Postgres; another user's object answers 404 | **Authorization matrix** `artifacts/api-server/test/authz-matrix.integration.test.ts`: every operation of `openapi.yaml` × anonymous, customer, courier, support, ops, admin. An operation without a reviewed rule fails the test. `auth.test.ts` pins the public routers. IDOR tests per resource (addresses, orders) |
| Staff | TOTP MFA for ops/support/admin behind the `staff_mfa_required` flag; personal data masked by default, full contact only by an audited reveal (#104) | `auth.test.ts`, `staff-mfa.test.ts`, `contact-reveal.integration.test.ts`, `e2e/tests/ops-mfa.spec.ts` |
| Audit | Sensitive actions write `audit_events` in the same transaction; append-only (triggers, no UPDATE/DELETE for `dropi_app`) | `app-role.integration.test.ts` (append-only tables found from their triggers) |
| Tokens and codes | Tracking links: 128-bit random, SHA-256 stored, expire 7 days after the final status; delivery codes scrypt-salted, locked after 5 wrong tries (#103) | `tracking.test.ts`, `tracking.integration.test.ts` |
| Rate limits | Shared Postgres counters (#119): `POST /waitlist` (per IP and email), `POST /v1/me` (per IP), `POST /v1/quotes` (per user), `POST /v1/tracking` (per IP), contact reveal (per staff member); Firebase Auth SMS limits and the Tunisia-only SMS region policy (#130); App Check on every `/v1` request in production | `rate-limit.integration.test.ts`, route tests |
| Headers | HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP, CSP (**enforced** since #359); `/app` and `/ops` `no-store`, `/ops` `noindex`; API `private, no-store` | `infra/validate-firebase-config.mjs` (CI and every deploy; refuses a Report-Only CSP), post-deploy smoke test (CSP header on `/`, `/app`, `/ops`), Playwright fails on any CSP violation |
| Secrets | Only in Secret Manager and GitHub Environment secrets; none in the repository or client bundles | Review scan of tree and history (2026-12-11: nothing found); see F2 |
| Database | Runtime role `dropi_app` with DML only; migrations as the owner from the deploy job | `app-role.integration.test.ts` |
| Logs | Method, path (no query) and status only; redaction of emails, phones, addresses, tokens and codes | `logger.app.test.ts`, `log-severity-request-id.test.ts` |

## Findings (2026-12-11)

No **high**-severity finding is open.

| # | Finding | Severity | Follow-up |
|---|---|---|---|
| F1 | The CSP was `Report-Only` on every path: violations were reported, nothing was blocked | medium, **fixed** | #359 (PR #362) |
| F2 | GitHub secret scanning and push protection can't be confirmed with the review token; CI has no secret scanner | medium until confirmed | #360 |
| F3 | `POST /v1/orders`, `POST /v1/addresses` and `PATCH /v1/me` have no rate limit of their own: orders need a fresh quote (rate-limited per user), addresses are capped at 50 per user, `/me` changes only the caller's preferences | low, accepted | — |
| F4 | The deployer service account still has escalation paths | known | #92 |
| F5 | ASVS level-1 review and a ZAP baseline scan need a deployed environment | known | #183 |
