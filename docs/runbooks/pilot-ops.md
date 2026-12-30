# Runbook: pilot operations (ops-assisted)

The pilot is **ops-assisted** (decision #52 item 1): ops assign every order in the ops console (`/ops`), and couriers use the **courier app** (#173, #177; ADR 0025) for their jobs, status changes, the delivery code and their cash. When a courier can't use the app, ops record the step by phone on the courier's behalf. This runbook is the daily procedure. For outages use [firebase-deployment.md §8](../firebase-deployment.md#8-manual-deployments-and-rollback); for anything touching security or personal data use [incident.md](incident.md).

> **Status (2026-12-12).** The order lifecycle, cash recording (#169) and tracking are in the API. Assignment and status changes on the courier's behalf (#158) are in the API **and in the console** at `/ops/orders` (#159): the day's orders by pickup slot, filters, live updates, and an *Actions* dialog per order to assign or reassign a courier and record each step with a reason code. Shift start and end (§3) have no console action yet: they wait for the courier endpoints (#177). Do not work around a missing screen by editing the database by hand: it skips the audit trail (E2).
>
> Items marked **(proposed)** are policy choices this runbook suggests; the team confirms them in #198 before go-live.

## Principles
- **Every action goes through the console or the API, never through SQL.** Status changes, assignments, contact reveals and cash are audited (`audit_events`).
- **Personal data stays masked.** Reveal a contact only when you are about to call, with the right reason (`call_recipient`, `call_sender`, `failed_attempt`, `customer_support`, `dispute`); each reveal is audited and limited to 60 per hour.
- **Never share personal data in chat groups** (WhatsApp, Slack). Use the order's public code (`DRP-…`) to talk about an order.
- **Write down anything unusual** in the daily log (below), with the time and the order code.

## 1. Daily routine

| When | Who | What |
|---|---|---|
| Every Monday morning (and after changing the pickup settings) | ops lead | Create the standard pickup slots for the next two weeks: in the console, **Créneaux** (`/ops/slots`, #492) → *Générer les 14 prochains jours* (API: `POST /api/v1/ops/slots/generate` with `{ "days": 14 }`, ADR 0025, #469). Two weeks leaves a margin if a Monday is missed. It is safe to repeat. After a settings change it also takes the slots of windows that no longer exist out of booking: *removed* were never used; *closed* still hold bookings, so call the senders of those orders. Unbooked slots whose end changed are *adjusted*. Going back to the old windows recreates the removed slots, but a closed one stays closed: reopen it yourself. Senders can only book these slots. Close a slot (no driver, holiday) with **Fermer** on its row: it takes no new booking, even if an order in it is cancelled. **Rouvrir** reopens it. Change a slot's capacity on its row (never below the places booked). (API: `PATCH /api/v1/ops/slots/{id}` with `{ "closed": true/false }` or `{ "capacity": n }`.) |
| Before the first pickup window | ops lead | Check `/api/healthz` and the console load. Check the couriers on shift today (§3) and their phones. The console opens on **Today** (`/ops/`): today's pickups by what is left to do (waiting for a courier, assigned, on the road, failed attempts, delivered), today's slots booked, cash still to record, and the first orders waiting for a courier. Each figure opens its page already filtered: *Waiting for a courier* opens **`/ops/orders`** with *Status: Booked*. |
| Through the day, every 15 min | ops | Keep *Live updates* on (the table refreshes every 20 s, changed rows highlighted, never reordered). Assign new `booked` orders (§2). Watch `assigned`, `picked_up` and `in_transit` orders; couriers record their own steps in the app. For a courier who can't use the app, follow their orders by phone and update the status as they report it. |
| Each courier call | ops | Record the step **at the time it happens** (pickup, in transit, delivered, failed attempt). A late status misleads the tracking page and the SMS. |
| End of day | ops lead + each courier | Cash handover and counting (§5), then the daily cash report (§6). |
| End of day | ops lead | Daily log: orders delivered / failed / returned, incidents, cash differences. Hand open orders over to tomorrow. |

## 2. Assignment rules
1. Assign by **zone first**: a courier works one or two neighbouring zones per window. Avoid crossing the city for one parcel.
2. Then by **pickup window**: orders sharing a pickup address and window go to the same courier.
3. **Load cap (proposed):** at most 12 parcels per courier per half day, and at most **1 000 TND of cash on delivery** in a courier's hands at once (cap per order: 500 TND, setting `max_cod_millimes`).
4. Call the courier before assigning; assign only once they confirm. Reassign (*Actions* → *Change the courier*, reason *Courier unavailable*; the order stays `assigned`, audited as `order.reassign`) if they cannot make the window, and tell the sender if the window moves.
5. A courier must have a **vetted, active profile** (§7) and an open shift.

## 3. Courier shifts
- The courier calls ops when starting and ending the shift; ops open and close the shift (`shifts`, #175; the console action follows the courier endpoints of #177).
- A courier who has not checked in 30 minutes before their first window is replaced.

## 3a. At pickup: size and weight check
The sender chose the size and the weight bracket at booking, and the price follows them (ADR 0025 §4). The limits are on the cards (#508): small up to 30 × 20 × 10 cm, medium 40 × 30 × 20 cm, large 60 × 40 × 40 cm; weight up to 20 kg.
1. Before taking the parcel, the courier checks it roughly against the booked size and weight bracket shown in the job (courier app, since #540; the console's order list shows them too). If in doubt, the sender's order page in the Dropi app shows the same booking.
2. **It fits:** pick it up as usual.
3. **Bigger or heavier than booked, still within `large` and 20 kg:** the courier doesn't pick it up and calls ops. Ops call the sender. The sender cancels and books again at the right size and weight (the price changes). Ops can also cancel before pickup from the console (*Actions*, with a reason). The courier waits only if the new booking is for the same window; otherwise the order goes to its new slot.
4. **Above `large` or over 20 kg:** not accepted in the pilot. The courier doesn't pick it up; ops cancel the order with a reason and tell the sender.
5. Never pick up a parcel "for now" at the booked price: a wrong size changes the price, and the courier's cash at the daily close follows the booked price.

## 4. Failed attempts and returns

Lifecycle: `in_transit` → `failed_attempt` → `in_transit` (retry) or `returned` (final).

1. **The courier calls ops from the door** before leaving. Ops reveal the recipient's phone (reason `call_recipient`) and call once more.
2. If still no answer, refused or wrong address: record **`failed_attempt`** with the matching reason code (*Recipient absent*, *Parcel refused*, *Wrong address*, *Recipient unreachable*) and add any detail to the daily log.
3. Call the sender the same day to agree on another attempt (new slot) or a return.
4. **Attempts (ADR 0025 §5, #468):** at most **3 delivery attempts**. The sender's order page and the tracking page show "attempt n of 3"; the console offers *back in transit* only while attempts are left. After the third failure, going back in transit is refused (*attempts exhausted*): the parcel is returned. Ops may return earlier with a reason (for example a refused parcel).
5. Return: the courier brings the parcel back to the sender (or to the hub, if one exists) and ops record **`returned`** (reason *Returned to sender*). The sender signs or confirms by phone; note who received it.
6. **Return fee (ADR 0025 §5, #468):** recording `returned` sets the return fee: half the delivery price (setting `return_fee_percent`), rounded up to the next 0.5 TND (7 TND → 3.5 TND, 13 TND → 6.5 TND). It shows on the order. An individual sender pays it **in cash to the courier** when the parcel is handed back, and with `courier_cash` on it is part of that courier's expected cash at the daily close. A shop finds it on its statement. The goods value is never collected on a returned parcel. If the recipient was to pay the delivery (`payer = recipient`), the sender pays the return fee only; a fee the sender already paid at pickup is not refunded. While the order is in `failed_attempt`, the courier app shows the amount to collect at hand-back (`CourierJob.collectAtReturnMillimes`): "If returned, collect from the sender" while a retry is still possible, "At hand-back, collect from the sender" once the return is the only move left. An app job without the attempt fields (an API without #468, or a list cached offline by an older app version) counts 0 attempts and keeps offering the retry; the API still refuses a 4th attempt; `OpsOrder` returns the same amount, but the console page doesn't show it yet, so ops reading it for a courier without the app take it from the order (half the price, rounded up to 0.5 TND).
7. A parcel refused because it is damaged: photograph it, record `failed_attempt` (daily log: damaged), call the sender, and follow the sender's decision.

## 4b. In the console (`/ops/orders`, #159)
Each order row has an **Actions** button (keyboard: Tab to it, Enter). The dialog offers only what the order's status allows, and every change is audited with a reason code (never free text):

| Order is | You can | Reason codes offered |
|---|---|---|
| `booked` | assign a courier; cancel | assignment: *Dispatch* · cancel: *Customer request*, *Ops correction* |
| `assigned` | change the courier; record picked up; remove the courier (back to `booked`); cancel | assignment: *Courier unavailable*, *Rebalancing rounds* · picked up: *Courier called* · remove: *Courier unavailable*, *Ops correction* |
| `picked_up` | record in transit | *Courier called* |
| `in_transit` | record delivered; record a failed attempt | delivered: *Courier called*, *Recipient confirmed* · failed: see §4 |
| `failed_attempt` | back in transit (another attempt, only while fewer than 3 failed); record returned | *Courier called*, *Second attempt* · *Returned to sender* |
| `delivered`, `returned`, `cancelled` | nothing (final) | — |

- *Delivered* is recorded without the recipient's code: only after the courier confirmed the handover by phone (the dialog repeats this).
- If someone else changed the order meanwhile, the dialog says so and the table refreshes: check the new status, then act again. Nothing was changed.
- Contacts in the table are masked; reveal one only through the audited contact reveal (§4 step 1).

## 4c. Support calls (#185, console page #186)
For `support` (and `admin`) staff answering a customer, sender or recipient on the phone. In the console: a support-only account opens on **Today** with the search box first (ops pages are hidden for it); a search there opens **`/ops/support`** with its results. The number is passed in the browser's history, never in the address. The sidebar's *Customer care* → **Support** opens the page directly.
1. **Find the order** by the caller's phone number or the order code: type it as the caller says it (`98 765 432`, `+216…`, or the code in any case) and press Enter; a code opens the order at once (`POST /api/v1/support/orders/search`). Results are masked; at most 50, newest first. Searches are limited to 60 per hour per person and each one is audited (never the number), so search only for the caller on the line.
2. **Read the timeline** to see where the parcel is, and the **internal notes** left by colleagues. Add a note for anything promised or agreed; notes cannot be edited, so correct with a new note, and write the minimum personal data.
3. **Lost tracking link or delivery code:** there are no notification SMS in the pilot (ADR 0024), so ask the **sender** to tap **Share with recipient** again in their order; that sends a new link and a new code by WhatsApp. (The API's SMS resend exists for later and only queues messages while the `sms` setting is on; the console does not offer it.)
4. **Full contact details** only when you are about to call: **Show full contact details**, pick the reason, then call by tapping the number. Every reveal is logged with your name and the reason.

## 5. Cash on delivery: collection, handover and counting
Rules (decision #52 item 7, ADR 0025): the sender chose who pays the delivery when booking.
- **Sender pays:** the courier collects the delivery price from the sender **at pickup**.
- **Recipient pays:** the recipient pays **one amount** at delivery: the goods value (if any) plus the delivery price.
- Dropi keeps the delivery fee (from the delivery cash unless it was paid at pickup) and pays the rest to the sender.

0. **At pickup (sender pays):** the courier collects the delivery price and records it in the app once #465 adds the button (the endpoint `POST /api/v1/courier/jobs/{id}/pickup-fee` exists). Until then, and for a courier who can't use the app, ops record it on the call through the API (`POST /api/v1/ops/orders/{id}/pickup-fee`). Only once the parcel is picked up. A fee recorded by mistake is reversed by ops with a reason code (`POST /api/v1/ops/orders/{id}/pickup-fee/reversal`); it is audited and refused once the sender is paid.

1. **At the door:** the courier collects **exactly** the amount the courier app shows (`collectAtDeliveryMillimes`, shown in the app with #465). Ops give the amount by phone only when the courier can't use the app. No partial payment, no change of amount without calling ops first.
2. **Delivery confirmation (ops marking `delivered` on a courier's behalf):** ops may record `delivered` only (a) when the courier can't use the app, (b) on a call with the courier who has the parcel, and (c) once the courier confirms the recipient read them the **delivery code** the sender shared with them by WhatsApp (ADR 0024). The ops status action (`POST /api/v1/ops/orders/{id}/status`, #158) does **not** check the code: it is stored hashed, so ops cannot verify it. Every such change is **audited** (`order.status` with the ops user, the reason code and the time), so use the reason `courier_confirmed_code`; a delivery recorded without that confirmation is a policy breach reviewed in the weekly fraud review (§6 step 5). Once couriers use the app, delivery goes through it, which checks the code and locks the order after five wrong codes (#177, PR #396); a locked code goes to the ops lead.
3. **End-of-day handover:** each courier hands over all the cash to the ops lead, **counted together**, order by order, against the courier's delivered orders **plus the pickup fees collected that day** (fees paid at pickup are in the same cash, sometimes for orders not delivered yet).
4. **Recording:** for each order, record the amount actually handed over. In the console: **Cash** (`/ops/cash`), pick the delivery day, then **Record** on each order (API: `POST /api/v1/ops/orders/{id}/cash-collection`; setting `pilot_cash` must be on).
5. **Differences:** if the cash does not match the amount due at delivery (`amountDueMillimes`: goods value plus the fee when the recipient pays it), record what was actually handed over, note the difference in the daily log and ask the courier for an explanation. A later fix is a **correction** with a reason code (`courier_miscounted`, `recipient_paid_less`, …); it is audited with the previous amount.
6. **Safekeeping:** cash is kept in the locked box at the end of the day and banked the next working day; two people count it when it leaves the box.
7. Repeated shortfalls from the same courier go to the ops lead; the courier is paused until it is explained.

## 5a. Daily close per courier (#180)
With the `courier_cash` setting on, every recorded collection also goes into the ledger, and each courier's day is closed by **two people**.

1. **During the day:**
   - A courier with the app records the cash of each delivered order when confirming the delivery: the amount due is prefilled and they change it if the recipient paid something else (`POST /api/v1/courier/jobs/{id}/cash-collection`, sent through the offline queue).
   - Otherwise, ops record it as in §5 step 4.
   - Corrections stay with ops (§5 step 5). In the ledger, a correction reverses the first record and posts the new one.
2. **Declare:** at the handover, the courier counts the cash and declares it in the app (**Today's cash** → **Declare the handover**; `POST /api/v1/courier/cash/close`). Declare it once connected: the server files it under the day it is received. Without the app, the ops lead declares it for them in the console: **Cash** page, **Daily close** section, **Declare** on the courier (API: `POST /api/v1/ops/cash/closes/{courierId}/{date}/declaration`).
3. **Confirm:** a **second person** (ops or admin, never the one who declared) counts again, without looking at the declaration, and confirms with the same amount: **Confirm** on the courier in the same section (API: `…/confirmation`).
   - If the two counts differ, the API refuses (`counts_differ`): count again together.
   - Confirming posts the handover in the ledger. The close is then **final**; repeating the same confirmation changes nothing.
4. **Discrepancy:** the confirmed close shows what the ledger expected and the difference (positive = cash missing).
   - A difference is audited (`cash.close_discrepancy`) and raises the error alert by e-mail.
   - The missing amount stays on the courier's account until it is explained. Settle it as in §5 step 7.
5. **Check the day:** `GET /api/v1/ops/cash/closes?date=YYYY-MM-DD` lists every courier holding cash and their close.
   - At 21:30 the evening check fails (alert) if a courier still holds cash without a confirmed close.
   - Close them the same evening, or the next morning with the past date.

## 6. Daily report and paying senders
1. The **Day report** at the bottom of the console's **Cash** page (API: `GET /api/v1/ops/cash-report?date=YYYY-MM-DD`, Tunis day): totals, per courier (compare with the handover count of §5) and per sender (collected, fees, due, already paid).
2. **The total collected must equal the cash counted in the box.** If not, stop and reconcile before paying anyone.
3. **Paying senders (proposed):** once a week per sender, by bank transfer, for the orders collected and not yet paid. Record each paid order with the transfer reference: **Pay sender** on the order in the console's **Cash** page (API: `POST /api/v1/ops/orders/{id}/cash-remittance`). A paid order cannot be changed any more.
4. A **negative** amount due (the fee is more than the cash, e.g. after a partial payment) is netted against the sender's next payment.
5. **Weekly fraud review (#108):** `GET /api/v1/ops/anomalies?from=YYYY-MM-DD&to=YYYY-MM-DD` (up to 31 Tunis days) lists cash recorded below the amount to collect, delivered cash-on-delivery orders with no cash recorded after 24 h, couriers with at least 3 failed attempts making up at least 30 % of their attempts, orders with 2 or more failed attempts, and sender-paid orders (delivered or returned) whose delivery fee nobody paid (#476). Cash is compared with the amount due at delivery (`amountDueMillimes`). These are **signals to check with the courier and the recipient, never a sanction by themselves**; note the outcome in the escalation log (§8). The thresholds are proposals for the pilot, to tune with real data.

## 7. Courier vetting checklist (decision #52 item 16)
**Applications (#176).** With the `courier_applications` setting on, a candidate signs in, applies (`POST /api/v1/courier-applications`: name, phone, vehicle, zone) and uploads a photo of the CIN and of the driving licence (`PUT /api/v1/courier-applications/me/documents/national_id` and `…/driving_licence`; JPEG or WebP, at most 2 MB, metadata removed by the API). Ops (ops or admin role) review:
1. The queue: `GET /api/v1/ops/courier-applications` (oldest first, names and phones masked, the document types received).
2. One application: `GET /api/v1/ops/courier-applications/{id}` shows the full name and phone, for the test call. Each opening is audited.
3. Each document: `GET /api/v1/ops/courier-applications/{id}/documents/{documentId}` shows the image in the browser. It is never saved by the browser (`no-store`) and each view is audited; don't screenshot or forward it.
4. Decide: `POST /api/v1/ops/courier-applications/{id}/decision` with `{ "decision": "approve" }` (needs both documents; creates the active courier profile and gives the `courier` role at once) or `{ "decision": "reject", "reason": "documents_unreadable" | "documents_invalid" | "documents_missing" | "not_eligible" | "unreachable" | "other" }` (no free text). Nobody decides their own application. Ask the candidate to upload again rather than approving an unreadable document.

Approving is the profile activation of the checklist below: one person checks the documents and makes the test call, another approves (both appear in the audit log). The ops console has no screen for this yet; until it does, the API is the only way in (generated client hooks exist), never the database.

Before a courier's first shift:
- [ ] National ID card (CIN) checked against the person, copy stored through the courier application (#175, #176); not sent by WhatsApp.
- [ ] Driving licence valid for the vehicle used.
- [ ] Phone number checked by a test call; it is the number in the courier profile.
- [ ] Briefed on this runbook: delivery code, cash rules (§5), no sharing of customer data, no photos of recipients.
- [ ] Profile activated in the console by an ops lead (two people: one checks, the other activates).

Removing a courier (#402), the same day, and at once if fraud is suspected:
1. `POST /api/v1/ops/couriers/{courierId}/deactivation` with `{ "reason": "left" | "suspected_fraud" | "other" }` (ops or admin; no free text, it goes to the audit log). In one step the profile becomes inactive, the `courier` role is removed and the courier's sessions end: the courier app is refused on its next request, and signing in again doesn't help. Calling it twice changes nothing.
2. The answer's `openJobs` counts the orders still assigned to them: reassign each one in the console (or take the parcel back), they aren't moved automatically.
3. Collect any cash they hold and close their day (§5a).
4. Their ID documents are deleted 90 days after offboarding (decision on #176): the retention job counts them from the offboarding date and deletes them once `retention_apply` is on and it has the delete permission ([retention runbook](retention.md)).

## 8. Escalation
| Situation | First | Then |
|---|---|---|
| Courier unreachable for 30 min with parcels or cash | ops lead | the team; if theft is suspected, the police and the senders concerned |
| Accident, assault, threat | emergency services (197 police, 198 civil protection) | ops lead, then the team |
| Customer complaint | ops on duty | ops lead the same day |
| The console or API down | ops lead | a production operator: [firebase-deployment.md §8](../firebase-deployment.md#8-manual-deployments-and-rollback) |
| Personal data exposed, account misused | ops lead | [incident.md](incident.md) |
| Stop taking new orders now | a production operator | set `booking` to `false` (set-config workflow); orders already booked are still delivered |

Phone numbers of the ops lead, the team and the production operators are kept **outside the repository**, in the team's private contact list. The number customers see is the `support_phone` setting.

## 9. Walkthrough before go-live (acceptance of #198)
On dev, with a test order for each path, recorded in #198 with the order codes:
- [ ] delivered, with cash collected, a correction and a remittance; the daily report matches;
- [ ] failed attempt then delivered on the second attempt;
- [ ] failed three times then returned, with the return fee;
- [ ] sender pays: delivery price collected at pickup, nothing extra at the door;
- [ ] recipient pays: one amount (goods value plus delivery price) collected at delivery;
- [ ] cancelled before pickup by the customer, and by ops;
- [ ] reassigned to another courier;
- [ ] contact reveal (check the audit row);
- [ ] booking switched off and on again.
