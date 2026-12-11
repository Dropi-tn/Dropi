# ADR 0017: SMS provider and sender ID for Tunisia

Status: Accepted
Date: 2026-12-08 (decision taken, recorded in #52 and #163; research 2026-12-07)
Issue: #163 (decisions: #52; consumer: #164; outbox: #112)

## Decision
- Provider: **Twilio** (option A below), behind a thin adapter so a later move to B or C is a one-file change.
- SMS is **automatic** in the pilot (option D is rejected).
- Sender ID registration follows **Twilio's Tunisia process**.
- Still open, tracked as follow-ups: legal entity and documents for the sender ID, expected volume and monthly budget cap, sender ID wording (see "Follow-ups").

## Context
Booking and delivery notifications (#15, worker #164) need SMS to Tunisian numbers (Ooredoo, Orange, Tunisie Telecom). Firebase Auth phone sign-in sends its own SMS and is unrelated (ADR 0007).

Constraints from the existing architecture:
- Server-side only, key in Secret Manager via `FUNCTION_SECRETS`, lazy client with timeouts (`docs/architecture/integrations.md`).
- Sent through the Postgres outbox (#112, `kind = 'sms'`, one `dedupe_key` per order and step). The provider is therefore an adapter behind the worker; switching later must not touch producers.
- Delivery reports (webhook or polling) must be logged without personal data.
- Open product question in #52 (item 14): SMS may not be needed at all in the pilot (ops could send tracking links by hand).
- Messages in French and Arabic (Arabic is limited to ~70 characters per segment because of UCS-2 encoding; see #164).

Facts gathered on 2026-12-07 from public pages. They come mostly from vendor and third-party guides, **disagree in places and must be confirmed with the provider before committing**:
- Twilio's Tunisia article says alphanumeric sender ID pre-registration applies to domestic entities, with a local trade/company registration document, and is not required below roughly 30,000 SMS per month; international senders may use sender IDs dynamically. Provisioning is quoted at about 18 days. Telnyx says unregistered sender IDs are rejected. Long-code preservation is not supported (the number is replaced by a generic sender ID).
- Cequens lists pre-registration for each of the three operators (sender ID, company name, URL, sample content).
- One comparison quotes about 0.20 USD per SMS to Tunisia for Infobip; prices elsewhere were not found in a reliable source. Treat all prices as unknown until a quote is requested.

## Options considered

### A. Global CPaaS with a self-service API (Twilio, or Infobip / Vonage / Sinch equivalent)
- Pros: documented REST API and delivery-status webhooks, one contract and one invoice in a foreign currency, sender ID registration handled by the vendor, fast to integrate and test.
- Cons: highest price per SMS to Tunisia (about 0.20 USD quoted for one vendor), payment in USD/EUR with a card or invoice (check the foreign-currency payment constraints of the Tunisian company), registration may need a Tunisian company document and takes weeks.
- Fit: best for a pilot of a few hundred SMS per day.

### B. Aggregator specialised in the region (for example a Maghreb or MEA SMS aggregator)
- Pros: usually cheaper routes and local operator connections, experience with the three operators' sender ID rules, sometimes local-currency invoicing.
- Cons: API quality and delivery reports vary, smaller vendor risk, quotes must be requested, contract minimums are possible.
- Fit: better unit economics once volume grows; needs a quote and a test account first.

### C. Direct operator or Tunisian business-SMS provider
- Pros: local currency (TND), possibly the lowest price, local support, no foreign payment.
- Cons: possibly one contract per operator or a gateway protocol (SMPP/HTTP) rather than a modern REST API, slower onboarding, unknown delivery-report quality, coverage of the other operators' subscribers must be checked.
- Fit: only if the team already has a contact there or the pilot volume is negligible.

### D. No SMS in the pilot (ops share tracking links manually)
- Pros: zero cost and zero integration; matches decision item 14 if answered "no".
- Cons: manual work for ops per order; no automatic delivery events.

## Follow-ups (still open)
1. Legal entity that owns the Twilio account and the Tunisian company registration document needed for the sender ID (registration can take weeks, critical path): to be tracked in #163.
2. Expected volume (SMS per order times orders per day) and the monthly budget cap: #164.
3. Sender ID wording (brand name `Dropi`, 3-11 characters) and any operator restriction: #163.
4. Foreign-currency payment of the Twilio account by the company: #163.

## Consequences
- Whatever is chosen, #164 implements one adapter interface (`send`, `parseDeliveryReport`) and stores only the provider message id and status in the outbox, never message text or phone numbers in logs.
- The provider key is added to `FUNCTION_SECRETS` in `infra/bootstrap.sh` (a project Owner must run it) and to the GitHub Environment secrets (ADR 0008).
- A daily cap and a per-order dedupe key protect the budget (#164).

*Implementation note (#164, 2026-12-11):* adapter, templates and worker in `artifacts/api-server/src/lib/sms`; scheduled function `outboxRelay` (every 2 minutes, Africa/Tunis, one instance, no platform retry); secrets `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SENDER` in `FUNCTION_SECRETS` and synced from GitHub by the deploy. Settings `sms` (off) and `sms_daily_cap`. Delivery reports use **polling** (`fetchDeliveryReport`, run by `outboxRelay` for SMS sent 2 min to 24 h ago without a final status): a webhook would need a public route outside App Check, which every `/v1` route requires.

## Affected components
`infra/bootstrap.sh` (`FUNCTION_SECRETS`), `artifacts/api-server/src/lib/` (future SMS adapter, #164), `docs/architecture/integrations.md` (move SMS from Planned to Live when implemented).

## References
#163, #164, #15, #52, #112, [ADR 0007](0007-authentication-and-roles.md), [ADR 0011](0011-email-trigger-email-outbox-relay.md) (outbox pattern), [ADR 0008](0008-runtime-secrets-from-github.md).
Sources (public pages, to be re-verified): [Twilio: Tunisia sender ID registration](https://support.twilio.com/hc/en-us/articles/4416872358043-Documents-Required-and-Instructions-to-Register-Your-Alphanumeric-Sender-ID-in-Tunisia), [Twilio: Tunisia SMS guidelines](https://www.twilio.com/en-us/guidelines/tn/sms), [Telnyx: Tunisia SMS guidelines](https://support.telnyx.com/en/articles/6683385-tunisia-sms-guidelines), [Cequens: sender ID registration](https://support.cequens.com/support/solutions/articles/44002303448-how-can-i-register-a-sender-id-).
