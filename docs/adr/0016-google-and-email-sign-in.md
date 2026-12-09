# ADR 0016: Google and email/password sign-in, with a phone number verified once

Status: Accepted
Date: 2026-12-09; decided by Bouchiba43
Issue: #303 (epic #8; amends [ADR 0007](0007-authentication-and-roles.md))

## Context
ADR 0007 made phone + SMS code the only way to sign in, and rejected email/password ("most customers use phone numbers"). Once the phone sign-in went live (#133), customers found an SMS code at every sign-in tedious. Google and email/password are now enabled in the Firebase project.

The phone number itself remains essential: couriers call it, cash on delivery depends on it, and the API keys accounts on a verified `+216` number (`users.phone_e164`; `POST /api/v1/me` answers `403 phone_required` without one). SMS cost and abuse controls (TN-only region policy, App Check, #130) must keep working.

## Decision
- Customers can sign in with **Google** (popup), **email and password**, or **phone + SMS code**, all through Firebase Authentication.
- **Every Dropi account still has a verified Tunisian phone number.** A Google or email account without one verifies its `+216` number **once**, with one SMS code. The web app links it to the same Firebase user (`linkWithPhoneNumber`), refreshes the ID token, then calls `POST /api/v1/me`. Later sign-ins with Google or email need no code.
- **The API doesn't change.** It still trusts only the verified `phone_number` claim of the ID token, whatever the provider. It still answers `phone_required` without one, and it stores no email address (data minimisation; Firebase holds the email).
- A number already linked to another Firebase user is refused (`auth/credential-already-in-use`). The person is told to sign in with that number. Accounts are not merged.
- Firebase keeps **one account per email address** (the console default). Email/password sign-up sends a verification email, but doesn't block on it: the phone is the verified identity.
- Staff sign-in and staff MFA stay as in ADR 0007 (#104). Roles still come only from Postgres.

## Alternatives considered
- **Phone only when ordering** (Google/email accounts exist without a phone until the first booking): it changes `users`, `/v1/me` and every abuse control for little gain at the pilot stage. Rejected.
- **Phone optional and never verified** (typed at booking): fake numbers would reach couriers and raise cash-on-delivery fraud. Rejected.
- **Phone only (status quo)**: an SMS at every sign-in after a sign-out, and an SMS cost per sign-in. Rejected by the product owner.

## Consequences
- Fewer SMS: one per account instead of one per sign-in from a new device, which lowers cost and the SMS-pumping surface.
- The web app gains the Google popup (Firebase `browserPopupRedirectResolver`, loaded with the sign-in page) and email flows (reset, verification). Firebase sends those emails from its templates (console). Their branding and language are a console task.
- Sign-in surfaces more error cases (popup blocked or closed, email already in use, wrong password, number already used).
- Identity Platform's per-IP limits and email enumeration protection apply to email sign-in. The API-side rate limits (#119) are unchanged.

## Affected components
`artifacts/web` (sign-in and verify-phone pages), Firebase console (Google and Email/Password providers, email templates), [ADR 0007](0007-authentication-and-roles.md), [frontend](../architecture/frontend.md), [testing](../engineering/testing.md).
