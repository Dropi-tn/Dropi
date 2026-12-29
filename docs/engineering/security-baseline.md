# Security baseline (pre-pilot review, #171)

What the pilot relies on, how each part is checked, and the findings of the slim pre-pilot review (2026-12-11). Re-run this review before each phase gate and after any change to authentication, roles, headers, secrets or IAM. Rules: [`.claude/rules/security.md`](../../.claude/rules/security.md); authentication and roles: [ADR 0007](../adr/0007-authentication-and-roles.md).

## Controls and how they are checked

| Area | Control | Automated check |
|---|---|---|
| Authorization | Private by default: `/v1` routes are mounted as `publicRoutes` (reviewed list), `signedInRoutes` (`/v1/me`) or `userRoutes`; roles only from Postgres; another user's object answers 404 | **Authorization matrix** `artifacts/api-server/test/authz-matrix.integration.test.ts`: every operation of `openapi.yaml` × anonymous, customer, courier, support, ops, admin. An operation without a reviewed rule fails the test. `auth.test.ts` pins the public routers. IDOR tests per resource (addresses, orders) |
| Shop API keys | Separate `/api/shop-api/v1` router (ADR 0020): keys only, no Firebase token, `/v1` never accepts keys; SHA-256 stored, shown once; scopes; one generic 401; limits per key and per failing IP; management by that shop's members and admins, audited | `shop-api-keys.integration.test.ts` (shown once, hash only, 404 for other shops, revocation at once, 5-key limit under concurrency, inactive shop, same 401 for every bad key, 429); the authorization matrix expects 401 from every Firebase caller on the shop API |
| Staff | TOTP MFA for ops/support/admin behind the `staff_mfa_required` flag; personal data masked by default, full contact only by an audited reveal (#104) | `auth.test.ts`, `staff-mfa.test.ts`, `contact-reveal.integration.test.ts`, `e2e/tests/ops-mfa.spec.ts` |
| Audit | Sensitive actions write `audit_events` in the same transaction; append-only (triggers, no UPDATE/DELETE for `dropi_app`) | `app-role.integration.test.ts` (append-only tables found from their triggers) |
| Tokens and codes | Tracking links: 128-bit random, SHA-256 stored, expire 7 days after the final status; delivery codes scrypt-salted, locked after 5 wrong tries (#103) | `tracking.test.ts`, `tracking.integration.test.ts` |
| Rate limits | Shared Postgres counters (#119): `POST /waitlist` (per IP and email), `POST /v1/me` (per IP), `POST /v1/quotes` (per user), `POST /v1/tracking` (per IP), contact reveal (per staff member); Firebase Auth SMS limits and the Tunisia-only SMS region policy (#130); App Check on every `/v1` request in production | `rate-limit.integration.test.ts`, route tests |
| Headers | HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP, CSP (**enforced** since #359); `/app` and `/ops` `no-store`, `/ops` `noindex`; API `private, no-store` | `infra/validate-firebase-config.mjs` (CI and every deploy; refuses a Report-Only CSP), post-deploy smoke test (CSP header on `/`, `/app`, `/ops`), Playwright fails on any CSP violation |
| Secrets | Only in Secret Manager and GitHub Environment secrets; none in the repository or client bundles | GitHub secret scanning and push protection (enabled 2026-12-12, #360); review scan of tree and history (2026-12-11: nothing found) |
| Database | Runtime role `dropi_app` with DML only; migrations as the owner from the deploy job | `app-role.integration.test.ts` |
| Logs | Method, path (no query) and status only; redaction of emails, phones, addresses, tokens and codes | `logger.app.test.ts`, `log-severity-request-id.test.ts` |

## Findings (2026-12-11)

No **high**-severity finding is open.

| # | Finding | Severity | Follow-up |
|---|---|---|---|
| F1 | The CSP was `Report-Only` on every path: violations were reported, nothing was blocked | medium, **fixed** | #359 (PR #362) |
| F2 | GitHub secret scanning and push protection can't be confirmed with the review token; CI has no secret scanner | medium, **fixed** | #360: both enabled 2026-12-12; the one alert was the public Standard Webhooks test vector (resolved as used in tests) |
| F3 | `POST /v1/orders`, `POST /v1/addresses` and `PATCH /v1/me` have no rate limit of their own: orders need a fresh quote (rate-limited per user), addresses are capped at 50 per user, `/me` changes only the caller's preferences | low, accepted | — |
| F4 | The deployer service account still has escalation paths | known | #92 |
| F5 | ASVS level-1 review and a ZAP baseline scan | **done** (below) | #183 |
| F6 | Email/password sign-up: the 8-character minimum is checked only in the browser; Firebase accepts 6 through its REST API, and common passwords aren't rejected (ASVS 6.2.1, 6.2.4) | medium, **fixed** (length) | #374: Firebase password policy *enforced, minimum 8*, applied 2026-12-12 (step and check in [firebase-deployment.md §3 D](../firebase-deployment.md#d-firebase-authentication-console-only-128)). **Accepted risk:** common passwords (6.2.4) aren't rejected, because Firebase has no built-in list; revisit with a blocking function or when email/password sign-up matters for the pilot (phone sign-in is the main path) |
| F7 | No `Cross-Origin-Resource-Policy` header (ZAP 90004) | low, **fixed** | #375: `same-origin` on every response, required by the validator |
| F8 | No `Cross-Origin-Embedder-Policy`; `/app` sends COOP `same-origin-allow-popups` (ZAP 90004) | low, **accepted** | COEP `require-corp` would block the Firebase Auth and Google sign-in frames; the popup value is needed for Google sign-in (ADR 0016) |

## OWASP ASVS 5.0 level 1 (2026-12-11, #183)

Reviewed against the code on `main`, chapter by chapter. ✅ met · ⚠️ gap (finding) · — not applicable.

| Chapter | Status | Evidence / note |
|---|---|---|
| V1 Encoding and sanitization | ✅ | SQL only through Drizzle with bound parameters (the one `sql.raw` builds a CHECK constraint from the constant role list); React escapes output; the landing page's single `innerHTML` takes only the fixed strings of `copy.ts`; enforced CSP |
| V2 Validation and business logic | ✅ | Every body and query parsed with the generated api-zod schemas; prices, fees and COD caps computed server-side (`max_cod_millimes`); no overbooking (`pricing.integration.test.ts`); Idempotency-Key on booking (#145); rate limits on the abusable flows (#119) |
| V3 Web frontend | ✅ | Enforced CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, COOP; same-origin API only; no auth cookies, so no CSRF surface (bearer ID token). F7, F8 |
| V4 API and web services | ✅ | JSON only, 32 kB body limit (`http-config.ts`), `private, no-store` on `/api`; content type checked by Express; errors as JSON without stack traces (`middlewares/errors.ts`) |
| V5 File handling | — | No uploads |
| V6 Authentication | ⚠️ | Firebase Authentication (phone, Google, email/password; ADR 0007, 0016), tokens verified server-side; SMS limits and Tunisia-only region (#130); staff TOTP MFA (#104). **F6** for passwords |
| V7 Session management | ✅ | Firebase ID tokens (1 h); revocation in Postgres (`tokens_valid_after` against `auth_time`, every request; ADR 0007 note); bans answer 403 |
| V8 Authorization | ✅ | Deny by default, roles and ownership from Postgres, 404 for others' objects; authorization matrix covers every operation |
| V9 Self-contained tokens | ✅ | Only Firebase ID tokens, verified by the Admin SDK (signature, audience, issuer, expiry) |
| V10 OAuth / OIDC | — | Google sign-in is delegated to Firebase Authentication; Dropi is neither client of its own nor provider |
| V11 Cryptography | ✅ | Platform TLS; SHA-256 for 128-bit random tracking tokens, scrypt with salt for delivery codes; no custom crypto |
| V12 Secure communication | ✅ | HTTPS only with HSTS (Firebase Hosting); outbound calls to shop-supplied URLs only through `safeDeliver()` (https, public addresses, pinned, no redirects); Neon requires TLS |
| V13 Configuration | ✅ | Secrets only in Secret Manager / GitHub Environments; `pnpm audit --prod --audit-level high` in CI; Dependabot; actions pinned by SHA; no debug output in production. Secret scanning: F2 |
| V14 Data protection | ✅ | No personal data in logs (redaction tests); staff see masked contact data, full only by an audited reveal; `/app` and `/ops` `no-store` |
| V15 Secure coding and architecture | ✅ | Lockfiles, `npm ci` from committed lockfiles, minimal runtime role `dropi_app` |
| V16 Logging and error handling | ✅ | Structured logs with request id, ERROR alerts (#61), append-only `audit_events` for sensitive actions |
| V17 WebRTC | — | Not used |

### ZAP baseline

`.github/workflows/zap-baseline.yml` runs the OWASP ZAP baseline (passive, 2.17.1 pinned by digest) on `/`, `/app/`, `/ops/` and `/terms` served by the Firebase emulators with the production `firebase.json` headers, against a throwaway Postgres. It runs every Monday, on demand, and on PRs that touch `firebase.json`. It **fails on any high-risk alert**; reports are attached to the run for 30 days. Never run it against production (decision of 2026-12-08 in #183). Locally:

```bash
firebase --config firebase.emulator.json emulators:exec --project demo-dropi --only auth,hosting,functions "bash infra/zap/scan.sh"
```

First run (2026-12-11): **0 high, 0 medium**, 63 rules passed. Low: F7, F8. Informational (no action): "suspicious comments" in the minified bundles, "sensitive information in URL" (the slot and zone query parameters), cacheability notes. A future false positive is silenced in `infra/zap/rules.tsv` with its reason, never by removing the scan.
