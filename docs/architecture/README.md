# Dropi architecture

Single source of truth for how Dropi is built. It describes the **implemented** system; anything planned is marked *planned* and links to its issue. When code and docs disagree, fix whichever is wrong in the same PR.

| Document | Covers |
|---|---|
| [system-design.md](system-design.md) | Components, request flow, environments |
| [backend.md](backend.md) | API server structure and implementation patterns |
| [frontend.md](frontend.md) | Landing page, generated client, planned apps |
| [data-model.md](data-model.md) | Tables, migrations, data ownership |
| [analytics-events.md](analytics-events.md) | Analytics event dictionary: own events in Postgres, no personal data, no cookies (#187) |
| [api-design.md](api-design.md) | API contract workflow and conventions |
| [infrastructure.md](infrastructure.md) | Firebase, Neon, CI/CD, IAM, environments |
| [integrations.md](integrations.md) | External services (live and planned) |
| [../adr/README.md](../adr/README.md) | Architecture Decision Records |
| [../engineering/README.md](../engineering/README.md) | Workflow, coding standards, testing |
| [../firebase-deployment.md](../firebase-deployment.md) | Deployment runbook (setup, rollback, troubleshooting) |
| [../runbooks/secret-rotation.md](../runbooks/secret-rotation.md) | Rotating the database credentials |
| [../runbooks/backup.md](../runbooks/backup.md) | Nightly database backup: setup, failures, restore |
| [../runbooks/pilot-ops.md](../runbooks/pilot-ops.md) | Pilot operations: daily routine, assignment, failed attempts and returns, cash handover, courier vetting, escalation |
| [../runbooks/shop-payouts.md](../runbooks/shop-payouts.md) | Shop cash-on-delivery statements and recording payouts in the ledger (#192) |
| [../runbooks/go-live.md](../runbooks/go-live.md) | Pilot go-live checklist, evidence and sign-off (#172) |
| [../runbooks/incident.md](../runbooks/incident.md) | Security incidents and personal-data breaches: severity, containment, notification, drills |
| [../runbooks/demo-data.md](../runbooks/demo-data.md) | Demo data for walking through every role: seed, refresh, take down (#441) |
| [../privacy/retention.md](../privacy/retention.md) | Data retention register (personal data, purpose, retention, removal) |

## Accepted decisions
| ADR | Decision |
|---|---|
| [0001](../adr/0001-firebase-hosting-functions-github-actions.md) | Firebase Hosting + one Cloud Function; deploys only via GitHub Actions + WIF |
| [0002](../adr/0002-migrations-expand-contract.md) | Versioned SQL migrations, expand then contract |
| [0003](../adr/0003-neon-postgres.md) | PostgreSQL on Neon via `DATABASE_URL`; Firestore is not the app database |
| [0004](../adr/0004-openapi-first-contracts.md) | OpenAPI spec → Orval-generated zod schemas and React Query client |
| [0005](../adr/0005-pnpm-monorepo-boundaries.md) | pnpm monorepo: `artifacts/*` apps, `lib/*` libraries, dependency direction |
| [0006](../adr/0006-api-conventions.md) | API conventions: `/api/v1`, `ApiError` + `ErrorCode`, `Idempotency-Key`, cursor pagination, money in minor units |
| [0007](../adr/0007-authentication-and-roles.md) | Firebase Auth (phone) for identity; users, roles and ownership in PostgreSQL; lazy provisioning |
| [0008](../adr/0008-runtime-secrets-from-github.md) | Runtime secrets managed as GitHub Environment secrets, synced to Secret Manager on deploy |
| [0009](../adr/0009-stripe-online-payments.md) | Stripe for online payments (US entity, TND else EUR, refund/fee policy); COD remains default |
| [0011](../adr/0011-email-trigger-email-outbox-relay.md) | Email: Postgres outbox → relay → Firestore `mail` queue → Trigger Email → SMTP; migration to a self-managed function by 2027-02-28 |
| [0012](../adr/0012-feature-flags-runtime-config.md) | Feature flags and pilot allow-lists in a Postgres `runtime_config` table, 60 s cache, fail closed, audited writes |
| [0013](../adr/0013-frontend-architecture.md) | Frontend: static landing; one multi-entry Vite React app `artifacts/web` (`/app`, `/t`, `/ops` on one Hosting site); wouter, generated hooks, react-hook-form + api-zod, Lingui |
| [0014](../adr/0014-courier-app-platform.md) | Courier app: native Android app with Expo (React Native) in `artifacts/courier`; React pin follows the Expo SDK |
| [0015](../adr/0015-map-provider.md) | Maps: Leaflet loaded on demand with OSM-based raster tiles from a referrer-keyed provider; no geocoding |
| [0017](../adr/0017-sms-provider-and-sender-id.md) | SMS: Twilio behind an adapter, automatic in the pilot; sender ID via Twilio's Tunisia process |
| [0018](../adr/0018-email-provider-and-sender-domain.md) | Email: Brevo SMTP relay (SES as scale-up path); domain bought later, SPF/DKIM/DMARC waits for #199 |
| [0025](../adr/0025-product-decisions-2026-12.md) | Product rules: individual senders first; the sender chooses who pays (one amount for the recipient); saved addresses are the sender's own; price by size × weight × route; 3 delivery attempts then return with a fee of half the price; standard pickup slots; pilot in Grand Tunis; relay points later |
| [0023](../adr/0023-tracking-page-without-react.md) | Tracking page `/t` is a framework-free TypeScript entry of `artifacts/web` (50 KB gzip budget); API via a React-free export of the generated client |

## Pending decisions
These areas are **not decided yet**. Agents must follow the linked issue and must not introduce their own solution meanwhile.

| Area | Issue |
|---|---|
| Removing `roles/editor` from the default service accounts (deferred 2026-12-08) | #92 |
| Pilot zones and prices (data from the team) | #142 |
| Stripe go-live sign-off (after the pilot). **Decided 2026-12-12: the pilot is cash on delivery only**; Stripe accounts (#204) and the Stripe build (#188, #205–#219) wait until after the pilot, so don't start them meanwhile | #220 |
| How proof photos and courier documents are uploaded and stored (Proposed [ADR 0019](../adr/0019-file-uploads-through-the-api.md)); blocks the Storage setup | #105 |
| The email sender after Firebase Extensions shut down on 2027-03-31 (Proposed [ADR 0026](../adr/0026-email-sender-after-extensions.md)); keep `EMAIL_EXTENSION` off meanwhile | #232 |

**Who Dropi is for (ADR 0025):** first, people sending a parcel to friends or family, with a guarantee that it arrives safely and quickly; business senders (shops) second. The pilot covers **Grand Tunis** (Tunis, Ariana, Ben Arous, Manouba).

**Terms used in these docs:**
- **pilot:** the first, limited launch (Grand Tunis, a few couriers, zero running cost), not a person;
- **shop:** a business that sends parcels (an online seller), one more kind of sender; *not* a pickup point;
- **shop member:** a user account acting for a shop (owner or employee), role `shop_member`;
- **relay point:** a place where senders drop parcels or recipients collect them; planned for later (#470), nothing built.

Zero-cost pilot (2026-12-12, [ADR 0024](../adr/0024-zero-cost-pilot.md)): no automatic SMS (senders share link and code by WhatsApp), courier app via Firebase App Distribution, Brevo free from one sender address, cash on delivery only.

Decided on 2026-12-08 (see #52): Identity Platform upgrade (#128), SMS provider **Twilio** (#163), email provider **Brevo** with the sending domain once a domain is bought (#117, #199), manual-only production deploys (#90), Stripe (ADR 0009).

Open questions for the whole team are collected in #52; the phased roadmap is #53.
