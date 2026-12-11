# ADR 0007: Authentication with Firebase Auth, users and roles in PostgreSQL

Status: Accepted (Identity Platform upgrade approved 2026-12-08 and applied 2026-12-09, #128)
Date: 2026-12-06 (accepted by the issue owner, Bouchiba43)
Issue: #94

## Context
Phase 2 introduces private data (addresses, orders) and staff tools (ops console). Customers in Tunisia are reached by phone; many have no email. The platform is Firebase (ADR 0001) and all application data is in PostgreSQL (ADR 0003). API conventions (ADR 0006) already fix `Authorization: Bearer`, 401/403 and 404-for-foreign-objects.

## Decision

### Identity provider
- **Firebase Authentication** issues identities. Customers and couriers sign in with **phone number + SMS code** (*amended by [ADR 0016](0016-google-and-email-sign-in.md): customers may also use Google or email/password, and verify their phone number once*); numbers are stored and compared in **E.164** (`+216` and 8 digits), normalised server-side.
- **Staff** (ops, support, admin) also sign in with their phone number. MFA for staff is required (Identity Platform is enabled; staff MFA is implemented with the ops console hardening, #104); staff accounts are limited to named people and every privileged action is audited (#98).
- Web clients attach the Firebase **ID token** through `setAuthTokenGetter` in `lib/api-client-react/src/custom-fetch.ts`; no cookies or server sessions (no CSRF surface).

### Verification and provisioning (API)
- A middleware in `artifacts/api-server/src/middlewares/` verifies the token with the Firebase Admin SDK (`verifyIdToken`), using `checkRevoked` on sensitive routes. The Admin SDK client is created lazily (the bundle must load without credentials, ADR 0001).
- **Postgres is the source of truth** for users and authorization: table `users` (keyed by `firebase_uid`, unique `phone_e164`) and `user_roles`. A user row is created **lazily** on the first verified call to `POST /api/v1/me` (idempotent on uid). No blocking functions or Auth triggers (they need Identity Platform and add moving parts).
- Roles: `customer` (default), `courier`, `ops`, `support`, `admin`, `shop_member` (with `shop_id`). Firebase custom claims may mirror the role **only as a UI hint**; the API always reads roles from Postgres.
- Endpoints are **private by default**; public endpoints are an explicit allow-list (#96). Ownership checks return 404 for other users' objects.

### Revocation and account lifecycle
- Banning a user, changing roles, changing the phone number or deleting the account calls `revokeRefreshTokens`; sensitive routes reject revoked tokens.
- *Implementation note (#97, 2026-12-09):* revocation is enforced in Postgres, the option #97 allows. `users.tokens_valid_after` is compared with the ID token's `auth_time` on **every** `/v1` request, inside the auth middleware that already loads the user. A refresh keeps the original `auth_time`, so a revoked session can't come back through its Firebase refresh token; the user has to sign in again. This is immediate, needs no `firebaseauth` IAM role on the runtime service account and no Firebase call per request, so `revokeRefreshTokens` is not called. Roles are read per request, so a grant applies at once; a role **removal**, a ban, a phone change (older sessions only) and deletion revoke. Bans (`users.banned_at`) answer 403 even after a new sign-in. Helpers: `src/lib/auth/sessions.ts`, each audited in the caller's transaction.
- Account deletion (#165) deletes the Firebase user and anonymises Postgres rows, keeping records that must be retained.
- Granting the first ops/admin role happens only through the audited `workflow_dispatch` seed (#160), never through an HTTP endpoint. *Implemented:* `grant-role.yml` (guarded like production deploys) runs `src/cli/grant-role.ts`, which reuses the audited `grantRole`/`removeRole` helpers.

### Abuse protection
- **App Check** (reCAPTCHA Enterprise) on web clients; per-phone and per-IP limits (Postgres-backed, #119) on sign-in-related endpoints; SMS budget alerts (#130).
- *Implementation note (#130, 2026-12-09):* the API verifies App Check on every `/api/v1` request in production (`src/middlewares/app-check.ts`), accepts only `+216` numbers, and the TN-only SMS region policy is set in Identity Platform. Enforcing App Check on Identity Toolkit itself (SMS sending) is a console switch, flipped once the web app sends App Check tokens. The budget alert is the bootstrap's opt-in `--budget`.

### Testing
- The Firebase **Auth emulator** with test phone numbers is used in CI and local runs; no real SMS in tests.

*Implementation note (#104, 2026-12-11):* staff MFA is TOTP (an authenticator app), enrolled from the ops console and asked for by `/app/sign-in` after the first factor. With the server-side flag `staff_mfa_required` on, `requireRole()` refuses `ops`/`support`/`admin` unless the ID token has `firebase.sign_in_second_factor` (`403 mfa_required`), and `GET /v1/me` reports `staffMfa`. Roles still come only from Postgres; customers are never asked. Staff screens show personal data **masked by default** (`lib/privacy/mask.ts`: initials, phone country code and last 3 digits, no street or landmark); the full contact details of an order come only from `POST /v1/ops/orders/{id}/contact-reveal`, which requires a reason code and writes an `order.contact_reveal` audit event in the same transaction.

## Identity Platform (resolved; decision in #52, item 17)
**Identity Platform upgrade** (paid): required for the SMS region policy (allow only Tunisia, the main SMS-pumping defence) and for TOTP MFA for staff. Approved on 2026-12-08 and applied on 2026-12-09 together with the phone provider, the TN-only SMS region policy, the authorized domains and a test phone number. The console settings are listed in [the deployment runbook](../firebase-deployment.md#d-firebase-authentication-console-only-128).

## Alternatives considered
- **Own SMS OTP implementation** — reimplements rate limiting, code storage and delivery security; Firebase Auth already does this.
- **Roles only in Firebase custom claims** — claims refresh up to an hour late and live outside the database that enforces ownership; rejected as source of truth.
- **Email/password** — most customers use phone numbers; adds password reset and verification flows. *Revisited in [ADR 0016](0016-google-and-email-sign-in.md): allowed for customers, with the phone verified once.*
- **Blocking functions for provisioning** — needs Identity Platform; lazy provisioning is simpler.

## Consequences
- Every private endpoint depends on the auth middleware (#96) and the `users` table (#95).
- Phone sign-in costs money per SMS; abuse controls are mandatory before launch (#130).
- Tests need the Auth emulator (`firebase emulators:exec --only auth,...`).

## Affected components
`artifacts/api-server/src/middlewares/` (auth), `lib/db/src/schema` (`users`, `user_roles`), `lib/api-client-react/src/custom-fetch.ts`, `lib/api-spec/openapi.yaml` (`/v1/me`, security scheme), `infra/bootstrap.sh` (Identity Toolkit / App Check APIs, #128), [security rules](../../.claude/rules/security.md).

## References
#94, #95, #96, #97, #128, #129, #130, #133, #160, #165, [ADR 0006](0006-api-conventions.md).
