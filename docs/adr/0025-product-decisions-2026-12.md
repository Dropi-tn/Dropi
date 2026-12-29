# ADR 0025: Product decisions of 2026-12-13: individual senders first, who pays, own addresses, size × weight × route price, three attempts and a return fee, standard pickup slots, Grand Tunis

Status: Accepted (2026-12-13: product decisions by the product owner @firas-ben-said; technical consequences approved by @Bouchiba43 in #472).
Date: 2026-12-13
Issue: #461
Amends: ADR 0022 §3 (Proposed in #401; shop pickup address as proposed there) (shop pickup address), the [pilot operations runbook](../runbooks/pilot-ops.md) (attempts, return fee, courier app), #9 / #138 (recipient details in the address book). Keeps [ADR 0024](0024-zero-cost-pilot.md) (cash only, no SMS) as it is.

## Context
Until now, three things were never decided:
- the order of priority between individual senders and shops;
- who pays the delivery;
- what happens after a failed delivery.

Some of the code built in the meantime makes choices of its own that no decision backs:
- every saved address is a recipient: `addresses.recipient_name` and `recipient_phone_e164` are required, and booking picks the delivery address from the address book;
- prices depend on the route and the size only;
- a failed delivery can be retried without limit, and there is no return fee;
- there is no payer on an order;
- slots exist, but nothing creates them except the load-test seed.

On 2026-12-13 the product owner set the rules below (issue #461). This ADR records them and says what each one changes in the system, so the implementation issues follow one written source.

## Decision

### 1. Who Dropi is for
Dropi is first for **people sending a parcel to friends or family**, with a guarantee that it arrives safely and quickly. **Business senders** (shops: #28, #189–#194) are a second audience. Everything built for shops stays. Product copy, the booking flow and the docs speak to individuals first.

### 2. Who pays, and one amount
- When booking, the sender chooses who pays the delivery: **`sender` or `recipient`**. This is stored as `orders.payer`. The price is the same either way.
- The sender may add the **value of what they send** (cash on delivery, `codMillimes`, capped by `max_cod_millimes`), as today.
- **One amount, never split.** The recipient pays the goods value (if any) plus the delivery price when `payer = recipient`. The API exposes that sum as `amountDueMillimes`, and the tracking page, the courier app and the order views show it as one total. No screen shown to the recipient or the courier lists "delivery" and "goods" as two lines.
- **When the cash is collected** (the pilot is cash only, ADR 0024):
  - `payer = sender`: the courier collects the delivery price from the sender **at pickup**;
  - `payer = recipient`: the courier collects the delivery price **at delivery**;
  - the goods value is always collected at delivery.
  - The cash recording (#169), the ledger (#107, #180) and the daily close use these amounts. They are computed on the server, never sent by the client (E2).

### 3. Saved addresses are the customer's own
- A customer's saved addresses are **their own addresses**, managed from their account (profile or settings).
- When booking, the sender picks the **pickup** from their saved addresses, or adds one, which is saved. They **type the recipient's address, name and phone** for that order.
- The recipient's details live only in the order's `dropoff` snapshot. They are never written to `addresses`.
- **Schema, expand only (ADR 0002):**
  - `addresses.recipient_name` and `recipient_phone_e164` become nullable and are no longer written;
  - dropping them is a later contract step (label `E4-contract-migration`).
- **API:** quotes and orders take `pickupAddressId` plus an inline `dropoff`:
  - address fields, with the landmark required and the pin optional;
  - an explicit `zoneCode`, because there is no geocoding (ADR 0015);
  - `recipientName`, and `recipientPhone` normalised to E.164;
  - `deliveryAddressId` stays accepted, deprecated, for one release.

### 4. Price = size × weight × route
- Prices are keyed by **pickup zone, delivery zone, parcel size and weight bracket**.
- The brackets are a code list checked in TypeScript, like `PARCEL_SIZES`: `w2` (up to 2 kg), `w5` (2–5 kg), `w10` (5–10 kg) and `w20` (10–20 kg). Parcels over 20 kg are not accepted in the pilot.
- Quotes and orders store the bracket. Existing prices and orders read as `w2`.
- The grid is data: the team signs it off on #142.
- **Starting grid** accepted by the product owner (for Grand Tunis, in TND):

  | | Small | Medium | Large |
  |---|---|---|---|
  | Within one governorate | 7 | 9 | 12 |
  | To another governorate of Grand Tunis | 8 | 10 | 13 |

  - Weight surcharge: +0 up to 2 kg, +1 for 2–5 kg, +3 for 5–10 kg, +6 for 10–20 kg.
  - The proposal in #437 has to add the weight dimension.

### 5. Three delivery attempts, then return with a fee of half the price
- Each `failed_attempt` increments `orders.delivery_attempts`.
- After the **third** failed attempt, `failed_attempt → in_transit` is refused with 409 `attempts_exhausted`, and only `returned` is possible. Ops may return earlier with a reason, for example a refused parcel.
- **On `returned`:**
  - the sender owes a **return fee of half the delivery price**, rounded up to the next 0.5 TND (500 millimes): 7 TND gives 3.5 TND, 13 TND gives 6.5 TND;
  - the percentage is a runtime setting, `return_fee_percent` (default 50, ADR 0012);
  - the fee is stored in `orders.return_fee_millimes`, collected in cash when the parcel is handed back (for shops, on the statement), posted to the ledger and audited;
  - if `payer = recipient`, nothing was collected: the sender pays **the return fee only**, and the delivery price is not charged;
  - if the sender paid at pickup, the delivery price is not refunded;
  - the goods value is never collected on a returned parcel.
- This is what parcel carriers usually do, Tunisian e-commerce couriers included: whoever ships bears the cost of bringing the parcel back as a fixed share of the price, and nobody pays for a delivery that never happened.

### 6. Standard pickup slots only
- The sender picks a pickup slot from a **fixed list of standard windows**. There is no typed time.
- Templates per zone: **Monday to Saturday, 09:00–12:00, 12:00–15:00 and 15:00–18:00** (Africa/Tunis), with a default capacity of 20.
- An idempotent generator creates the slots for the next 7 days. Ops can close a slot, reopen it or change its capacity, and these actions are audited.
- If the generator runs on a schedule, it must fit within the free Cloud Scheduler jobs (see #443); otherwise it runs on demand from the ops console.
- The cutoff and slot-full rules stay as they are.

> **Amendment (2026-12-15, #469, PR #479; decided by @firas-ben-said after review by @Bouchiba43).** For the pilot, the templates are **one set of runtime settings shared by every pilot zone** (`pickup_windows`, `pickup_days`, `pickup_slot_capacity`, ADR 0012), not a per-zone template table. There are no template endpoints: ops change the settings with `set-config.yml`, then run the generator. All Grand Tunis zones share the same windows, so this is enough for the pilot. Per-zone templates come when zones need different windows (follow-up #492).
>
> The generator also **brings future slots in line** after a settings change. Removed windows lose their slots: a slot is deleted if no order or quote ever used it, otherwise it is closed (`closed_at`, so a cancellation can't reopen it) with its bookings kept. Unbooked slots whose end moved get the new end. It runs on demand (ops) and can create up to 14 days ahead.

### 7. Pilot area: Grand Tunis
Grand Tunis (تونس الكبرى): the governorates of Tunis, Ariana, Ben Arous and Manouba are the pilot zones (`pilot_cities`, #142).

### 8. Relay points later
Senders dropping a parcel at a relay point, and recipients collecting from one, are wanted **later** (epic #470, priority P3). Nothing is built now. Current work must not make an order's pickup or delivery mode impossible to add later. A `door | relay` mode at each end is the expected shape.

### Also confirmed
Couriers use the courier app in the pilot (#173, #177). The runbook's "couriers have no app" no longer holds.

## Alternatives considered
- **Recipient details saved in the sender's address book** (as built for #138). Rejected by decision 3: the address book is personal, and recipients change with every order.
- **Separate delivery and goods amounts shown to the recipient.** Rejected by decision 2: one amount is clearer at the door and avoids disputes about the parts.
- **Charging the full delivery price plus a return fee on a failed delivery when the recipient was to pay.** Rejected: it punishes the sender twice for a recipient who wasn't there, and it is harder to explain at booking.
- **Price by route and size only** (current code). Rejected by decision 4: weight changes the courier's cost.
- **Unlimited retries, or two attempts** (current code; the runbook's proposal). Rejected by decision 5.

## Consequences
- **Schema changes, expand only:**
  - `orders`: `payer`, `weight_bracket`, `delivery_attempts`, `return_fee_millimes`;
  - `prices` and `quotes`: `weight_bracket`;
  - `addresses`: the recipient columns become nullable;
  - slot templates.
  - A later contract step drops the address recipient columns and `deliveryAddressId`.
- **API changes:** quotes and orders (inline `dropoff`, `payer`, `weightBracket`), tracking and courier jobs (`amountDueMillimes`), the price-table endpoints, and new slot-template endpoints. Old clients keep working for one release.
- Cash and ledger code gains a collection at pickup and a return fee. The daily close has to balance both.
- The web booking flow, the address screens, the tracking page, the courier app and the ops console change. The design is in #149.
- The pilot-ops runbook, the data model and the roadmap are updated (#471).

## Affected components
`lib/db/src/schema` (addresses, orders, prices, quotes, slots), `lib/api-spec/openapi.yaml`, `artifacts/api-server/src/lib/{quotes,orders,cash,ledger,courier,tracking}`, `artifacts/web/src/app/{book,addresses,account}`, the tracking entry `/t`, `artifacts/courier`, the ops console, `docs/runbooks/pilot-ops.md`, `docs/architecture/data-model.md`.

## References
Decision issue #461. Implementation:
- #462, #463: addresses;
- #464, #465: who pays;
- #466, #467: price;
- #468: attempts and return fee;
- #469: slots;
- #470: relay points;
- #471: docs.

Updated issues: #9, #11, #21, #49, #52, #53, #142, #149, #179, #198.
