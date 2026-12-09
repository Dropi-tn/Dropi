# ADR 0009: Online payments with Stripe (US entity), cash on delivery stays the default

Status: Accepted
Date: 2026-12-08 (decisions by the issue owner, Bouchiba43; see #52)
Issue: #109

## Context
Dropi's pilot is cash on delivery (#169). Online payment is planned after the pilot (Phase 5, epic #27). Stripe only onboards businesses registered in supported countries; Tunisia is not known to be one. Money movements cannot be rolled back (E2), and amounts are integer minor units (ADR 0006).

## Decision
- **Account holder:** a business entity registered in the **United States** owns the Stripe account; payouts settle in **USD** to that entity's bank account.
- **Charging currency:** charge in **TND** if Stripe supports TND presentment for this account (verify when the account is set up, #204); otherwise charge in **EUR**, converting the TND price at a rate fixed at quote time and showing both amounts. Prices stay stored in millimes; payments store `amountMinor` + ISO 4217 `currency` (ADR 0006).
- **Payment methods:** cards through Stripe's **Payment Element** (card data never touches our servers; PCI scope SAQ A); 3-D Secure as required by the issuer/Stripe.
- **Cash on delivery remains the default**; online payment is an option behind the `online_payment` flag.
- **Refunds:** full refund when cancelled **before the slot cutoff**; after the cutoff a **cancellation fee** (configured by ops) is kept; **always a full refund when Dropi caused the failure**. Refunds are compensating Stripe refunds + ledger entries, never deletions (#212).
- **Fees:** **Dropi absorbs** Stripe fees (price shown = price paid); fees are recorded separately in the ledger (#210).
- **Receipts:** Stripe's automatic email receipts (no own receipt email for payments; #215 shows payment history in the app).
- **No subscriptions** — per-order billing only (#221).
- **Payouts to Tunisian shops** stay outside Stripe: cash-on-delivery remittances through the ledger (#192).

## Alternatives considered
- **Tunisian gateway (Konnect, Flouci, Paymee, …)** — domestic cards and TND settlement in Tunisia; rejected for now in favour of the existing foreign entity, can be added later as a second provider behind the same payment abstraction.
- **No online payment** — COD only; kept as the default path.
- **Charge in USD** — the entity's settlement currency, but unfamiliar to Tunisian customers.

## Consequences
- **Card acceptance risk:** many Tunisian cards are restricted to domestic payments or capped for foreign merchants; a share of customers will not be able to pay online. COD stays available; the go-live (#220) must measure decline rates by reason before promoting online payment.
- Currency conversion (TND/EUR → USD) adds Stripe FX fees, absorbed by Dropi.
- Legal and tax obligations of the US entity selling to Tunisian customers are outside this ADR and must be confirmed by the entity's owners before go-live (#220).
- Refund policy values (cutoff, fee amount) are configuration, not code.

## Affected components
Epic #27 and sub-issues #204–#220, `lib/api-spec/openapi.yaml` (payment endpoints), `lib/db` (payments tables #110), ledger (#107, #210), `infra/bootstrap.sh` (`STRIPE_*` secrets, #204), docs (integrations, runbook #219).

## References
#27, #52 (items 21–24), #109, #204, #212, #215, #220, #221, [ADR 0006](0006-api-conventions.md).
