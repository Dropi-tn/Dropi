# ADR 0024: Zero-cost pilot: share links instead of SMS, App Distribution, Brevo without a domain

Status: Accepted (2026-12-12, @Bouchiba43: "do everything for free"; choices made in the session that wrote this ADR)
Date: 2026-12-12
Amends: [ADR 0014](0014-courier-app-platform.md) §3 (distribution), [ADR 0017](0017-sms-provider-and-sender-id.md) (SMS in the pilot), [ADR 0018](0018-email-provider-and-sender-domain.md) (sender). Keeps [ADR 0016](0016-google-and-email-sign-in.md) and [ADR 0009](0009-stripe-online-payments.md) as they are.
Issues: #163, #164 (SMS), #173 (courier app), #117, #199 (email), #204, #220 (payments)

## Context
The pilot must run with **no recurring or upfront spend beyond the free tiers already in use**: Firebase Hosting and Functions on `dropi-tn.web.app`, Neon's free plan, Cloud Monitoring alerts, and GitHub Actions. Four planned items cost money:
- automatic SMS through Twilio (ADR 0017), billed per message to Tunisia;
- the Google Play developer account (one-time fee) for courier app distribution and Play Integrity (ADR 0014);
- a sending domain for email (ADR 0018), plus the domain itself (#199);
- Stripe, which needs a foreign entity (ADR 0009).

Sign-in costs are already small. ADR 0016 gives Google and email/password sign-in, with **one** SMS per account to verify the phone number. That SMS stays: couriers call the number, and cash on delivery depends on it being real.

## Decision
1. **No automatic SMS in the pilot; the sender shares the parcel link.** The `sms` flag stays **off**, and the SMS worker (#164) stays built for later.
   - After booking, the customer's order page offers **"Share by WhatsApp"**: a `https://wa.me/<recipient>?text=…` link with the tracking link (`/t/<token>`) and the **delivery code** for the recipient. WhatsApp opens on the customer's own phone, so Dropi sends nothing and pays nothing. A **copy** button covers other apps.
   - New endpoint **`POST /api/v1/orders/{id}/share`**, owner only (404 for other users' orders, ADR 0007):
     - It issues a fresh tracking token and a fresh delivery code. The previous code stops working, and the attempt counter is reset. There is **no `Idempotency-Key`**: the idempotency store replays response bodies, which would keep the code in clear text. A retry issues a newer code.
     - It answers them once, in plain text (`Cache-Control: no-store`). The client composes the message in the user's language from the catalogs and builds the link on its own origin.
     - Allowed only before delivery (`booked`, `assigned`, `picked_up`, `in_transit`, `failed_attempt`). A code locked after 5 wrong tries is reset only by ops. Rate limit: 5 per order per day. An audit event (`order.share`) records it, with no code in the event.
     - The code is never logged and is stored only as its hash, as today.
   - This supersedes ADR 0017's "SMS is automatic in the pilot". Twilio remains the provider when SMS is turned on later.
2. **Courier app through Firebase App Distribution, not Google Play.**
   - The release workflow builds the signed APK and uploads it to App Distribution for the `couriers` tester group. This is free, and testers install from the invite email.
   - App Check uses the **debug provider with a per-build debug token** from the `courier-release` Environment secret, registered in App Check. The token is extractable from the APK, which is acceptable for a closed group of pilot couriers: App Check is an abuse control, not authentication. Rotate it by registering a new token and rebuilding. Play and Play Integrity come back when the app goes public.
   - The upload key and the signing flow of #173 are unchanged.
3. **Email through Brevo's free plan from one verified sender address, without our own domain.** Brevo verifies one team mailbox as the sender, and the SMTP key goes to Secret Manager (ADR 0011 pipeline unchanged). The free plan's daily cap is enough for the pilot. Deliverability is lower without SPF and DKIM for a Dropi domain, so the `email` flag is turned on only for low-stakes mail. Messages that matter (codes, delivery) are shown in the app. Moving to a bought domain later is a DNS and sender change only (ADR 0018).
4. **Payments: cash on delivery only** in the pilot (recorded 2026-12-12 on #204 and #220). Stripe stays parked.

## Alternatives considered
- **WhatsApp Cloud API** for notifications: needs a Meta Business account, and business-initiated messages are billed. Rejected for the pilot.
- **Ops share links by hand** (ADR 0017 option D): free, but every order needs manual work by ops, and ops never see the delivery code. Rejected for self-service sharing by the sender.
- **Unverified typed phone numbers** to drop the last SMS: reopens the fraud risk ADR 0016 rejected. Rejected.
- **Pay the Play fee**: small, but not zero. Deferred to a public launch.

## Consequences
- Recipients get their link and code only if the sender shares them. The order page and the booking confirmation make sharing the obvious next step, and the audit log shows when a sender shared.
- Delivery without a code stays allowed when none was issued (decision on #177).
- The courier app can't be installed by anyone outside the App Distribution group. App Check on the courier app is weaker until Play Integrity.
- Email may land in spam until the domain is bought.
- Cost is limited to one SMS per new account (ADR 0016), capped by the Tunisia-only region policy and the budget alert (#61).

## Affected components
`lib/api-spec/openapi.yaml` (share endpoint), `artifacts/api-server` (orders: share, audit, limiter), `artifacts/web` (order page and booking confirmation: share button), `artifacts/courier` and `.github/workflows/courier-android.yml` (App Distribution, App Check debug token), `infra/bootstrap.sh` (App Distribution role for the deployer, if needed), docs: firebase-deployment.md, frontend.md, ADR README.
