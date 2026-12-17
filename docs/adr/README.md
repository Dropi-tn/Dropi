# Architecture Decision Records

An ADR records one significant architectural decision: its context, the choice, the alternatives and the consequences. Agents and developers **must read the ADRs for an area before changing it**.

## When to write one
Write an ADR for decisions that are expensive to reverse or that every contributor must follow: a new framework, library category, data store, integration, cross-cutting convention (API shape, auth, error format), deployment or security model. Don't write ADRs for routine implementation choices.

## Process
1. Copy [template.md](template.md) to `NNNN-short-title.md` (next free number, never reused).
2. Status **Proposed**; open a PR that links the issue it serves.
3. Get approval from the team (PR review). Then set status **Accepted** and add it to the index below.
4. Implementation PRs reference the ADR.
5. To change a decision, write a new ADR and set the old one to **Superseded by NNNN** — never delete or rewrite history. Use **Deprecated** when a decision no longer applies and nothing replaces it.

## Index
| # | Title | Status |
|---|---|---|
| [0001](0001-firebase-hosting-functions-github-actions.md) | Firebase Hosting + Cloud Functions, deployed only from GitHub Actions | Accepted |
| [0002](0002-migrations-expand-contract.md) | Versioned migrations, expand then contract | Accepted |
| [0003](0003-neon-postgres.md) | PostgreSQL on Neon as the application database | Accepted |
| [0004](0004-openapi-first-contracts.md) | OpenAPI-first contracts with generated clients | Accepted |
| [0005](0005-pnpm-monorepo-boundaries.md) | pnpm monorepo layout and dependency boundaries | Accepted |
| [0006](0006-api-conventions.md) | HTTP API conventions: versioning, errors, idempotency, auth, pagination, money | Accepted |
| [0007](0007-authentication-and-roles.md) | Firebase Auth phone sign-in; users and roles in PostgreSQL | Accepted |
| [0008](0008-runtime-secrets-from-github.md) | GitHub Environment secrets are the source of truth for runtime secrets | Accepted |
| [0009](0009-stripe-online-payments.md) | Online payments with Stripe (US entity); cash on delivery stays the default | Accepted |
| [0011](0011-email-trigger-email-outbox-relay.md) | Email via Postgres outbox → Firestore `mail` queue → Trigger Email; migration off Extensions before 2027-03-31 | Accepted |
| [0012](0012-feature-flags-runtime-config.md) | Feature flags and pilot allow-lists in a Postgres `runtime_config` table | Accepted |
| [0013](0013-frontend-architecture.md) | Frontend: static landing, one multi-entry Vite React app (`artifacts/web`, ops at `/ops`), Hosting layout | Accepted |
| [0014](0014-courier-app-platform.md) | Courier app as a native Android app built with Expo (React Native) | Accepted |
| [0015](0015-map-provider.md) | Map provider: Leaflet with OSM-based raster tiles from a keyed provider, loaded on demand | Accepted |
| [0016](0016-google-and-email-sign-in.md) | Google and email/password sign-in, with a phone number verified once | Accepted |
| [0017](0017-sms-provider-and-sender-id.md) | SMS: Twilio, automatic in the pilot, sender ID registered via Twilio's Tunisia process | Accepted |
| [0018](0018-email-provider-and-sender-domain.md) | Email: Brevo SMTP relay (SES as scale-up path); sending domain to be bought later | Accepted |
| [0019](0019-file-uploads-through-the-api.md) | Proof photos and courier documents: uploaded through the API to private Cloud Storage buckets, deny-all Storage rules | Accepted |
| [0020](0020-shop-api-keys.md) | Shop API keys: hashed, scoped, on a separate `/api/shop-api/v1` router without App Check | Accepted |
| [0021](0021-shop-webhooks.md) | Shop webhooks: Standard Webhooks signatures, secrets derived from a Secret Manager key, delivered by the outbox relay | Accepted |
| [0022](0022-shop-order-import.md) | Shop orders: synchronous CSV import (≤ 100 rows until measured, dry run, per-row results, shop's own pickup address) and shop API booking, through the customer booking path | Proposed |
| [0023](0023-tracking-page-without-react.md) | The tracking page is a framework-free entry of `artifacts/web` (React alone measures 69 KB gzip against the 50 KB budget of #162) | Accepted |
| [0024](0024-zero-cost-pilot.md) | Zero-cost pilot: senders share link and code by WhatsApp (no SMS), courier app via Firebase App Distribution, Brevo free without a domain | Accepted |
| [0025](0025-product-decisions-2026-12.md) | Product decisions of 2026-12-13: individual senders first, sender or recipient pays (one amount), own addresses only, price by size × weight × route, 3 attempts then return with a fee of half the price, standard pickup slots, Grand Tunis, relay points later | Accepted |

Pending ADRs are tracked as issues: see [../architecture/README.md](../architecture/README.md#pending-decisions).
