# ADR 0018: Email provider and sender domain (SPF, DKIM, DMARC)

Status: Accepted; **amended by [ADR 0024](0024-zero-cost-pilot.md)** (2026-12-12): Brevo free plan from one verified sender address until a domain is bought
Date: 2026-12-08 (decision taken, recorded in #52 and #117; research 2026-12-07)
Issue: #117 (decisions: #52 item 28; architecture: #223; extension: #225)

## Decision
- Provider: **Brevo** SMTP relay (option A below). **Amazon SES** is the documented scale-up path (same SMTP contract, only credentials and DNS change).
- The team will **buy a domain later**. Until then the "Sending domain" section is a plan, and SPF/DKIM/DMARC acceptance (mail-tester 9/10) waits for #199.
- The delivery chain (outbox, Firestore `mail`, Trigger Email, SMTP) is defined by [ADR 0011](0011-email-trigger-email-outbox-relay.md) and is not repeated here.

## Context
The calculator report (#127) and confirmation emails follow the pipeline of [ADR 0011](0011-email-trigger-email-outbox-relay.md). That pipeline ends in **SMTP**, so the provider must offer an SMTP relay (credentials stored as the extension's secret parameter in Secret Manager, never in the repo). Firebase Extensions shut down on 2027-03-31 (#232): the same SMTP provider and the same `mail` document contract must survive the migration of the sender.

Without a verified sending domain (SPF, DKIM, DMARC) mail lands in spam. Acceptance (#117): a test email passes SPF, DKIM and DMARC (mail-tester 9/10 or more).

Facts gathered on 2026-12-07 from public pages (secondary sources; **verify on each provider's pricing page before deciding**):
- Brevo: free plan about 300 emails per day; SMTP relay `smtp-relay.brevo.com:587`; paid plans from about 9 USD per month.
- Resend: free tier 3,000 emails per month and 100 per day, then about 20 USD per month for 50,000; built on Amazon SES.
- Amazon SES: pay-as-you-go about 0.10 USD per 1,000 emails; sources disagree on the free tier and mention a pricing change in July 2026.
- Not verified: SMTP availability and limits per plan for Resend, DKIM key rotation details, dedicated-IP needs (not needed at pilot volume).

## Options considered

### A. Brevo (SMTP relay)
- Pros: generous daily free tier, SMTP relay on standard ports, EU-based company, simple domain authentication (DKIM and SPF records), dashboard with delivery logs.
- Cons: daily cap of the free plan, shared IPs (reputation shared at the free level), marketing-oriented product with extra features not needed.

### B. Amazon SES (SMTP interface)
- Pros: lowest cost at scale, strong deliverability tooling, easy DKIM (three CNAME records) and custom MAIL FROM, production access to be requested.
- Cons: sandbox exit requires a request, heavier AWS account setup and IAM (a second cloud next to GCP), SMTP credentials are IAM-derived and must be rotated, limited built-in analytics.

### C. Resend
- Pros: developer-friendly, good docs, fast domain verification, SMTP and API, runs on SES infrastructure.
- Cons: small free monthly cap (3,000 per month, 100 per day), younger vendor, paid plan sooner than the alternatives.

### D. Other SMTP relays (Mailgun, Postmark, SendGrid)
- Pros: mature transactional focus (Postmark known for deliverability).
- Cons: free tiers are small or absent, higher price at pilot volume; evaluate only if A to C are rejected.

## Sending domain
- Use a **subdomain** dedicated to transactional mail (for example `mail.<domain>`) so that its reputation is isolated from the main domain and the apex domain's own records stay untouched.
- Records: SPF (include of the provider), DKIM (provider-supplied selector records), DMARC at `_dmarc` starting with `p=none` and an aggregate report address, moving to `quarantine` then `reject` after a few weeks of clean reports. Add a MAIL FROM / return-path subdomain if the provider supports it, so SPF aligns for DMARC.
- A product domain must exist and be controlled by the team. The repository only references `dropi-tn.web.app`; `dropi.tn` appears in documentation but ownership is not confirmed.

## Follow-ups (still open)
1. Domain: buy and register it, choose the DNS host, then add the SPF, DKIM and DMARC records and run the mail-tester check: #199 and #117.
2. `From` name and address (for example `no-reply@mail.<domain>`) and a monitored `Reply-To`: #117.
3. Owner of the Brevo account and of the DMARC report mailbox: #117.
4. Expected volume (emails per day) to confirm the free plan is enough, and the Firestore `mail` retention (#223): #117.

## Consequences
- The SMTP credential becomes the extension's secret parameter (Secret Manager); the Owner of the Google Cloud project must create it (same constraint as #55).
- DNS changes are external work (registrar) and must be recorded in an email runbook with the exact records and the mail-tester result.
- The migration of the sender in 2027 (#232) keeps the same SMTP provider.

## Affected components
Trigger Email extension configuration (#225), outbox relay (#226), `docs/runbooks/` (new email runbook), `docs/architecture/integrations.md`.

## References
#117, #223, #225, #226, #232, #52, [ADR 0008](0008-runtime-secrets-from-github.md).
Sources (public pages, to be re-verified): [Brevo: Amazon SES alternatives and pricing](https://www.brevo.com/blog/amazon-ses-alternatives/), [Brevo: free SMTP servers](https://www.brevo.com/blog/free-smtp-servers/), [Resend review (pricing, limits)](https://wpmailsmtp.com/resend-review/), [Free email sending tiers 2026](https://freetier.co/articles/free-email-sending-tiers-2026).
