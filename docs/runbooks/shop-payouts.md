# Runbook: shop statements and payouts (#192)

Shops are paid the cash collected for them by Dropi's couriers. The amount is what was collected, minus the delivery fee. The ledger (#107) is the record: each shop has one account, `payable:shop:<shopId>`, holding what Dropi owes the shop. The money moves **outside the app** (bank transfer or cash); this runbook covers reading the statement and recording a payout in the ledger.

> **Not live yet.** Recording payouts needs the `shop_payouts` setting, which stays **off** until the cash-handling sign-off (E2, decision #52). Until then the endpoint answers 503 `payouts_disabled`. Collections reach the ledger once #180 posts them.

## In the console
Ops use **Opérations → Boutiques** (`/ops/shops`, #605). It lists every shop with what is owed now, most owed first (from `GET /api/v1/ops/shops`). Open a shop to:
- read its statement for a period (this month by default), with the four totals and one line per movement;
- download it as CSV;
- **Enregistrer un paiement**: amount and reference. The console refuses an amount above what is owed, and a reference with anything other than letters, digits and `. _ / -`, before asking the API. It reuses one `Idempotency-Key` per dialog, so pressing again after an error never pays twice.

The API calls below do the same thing, for scripts or when the console is unavailable.

## Read a statement
- `GET /api/v1/ops/shop-statement?shopId=<uuid>&from=YYYY-MM-DD&to=YYYY-MM-DD` (roles `ops`, `admin`): the amount owed at the start of `from`, one line per ledger journal of the period and the amount owed at the end of `to`. Days are business days in Tunis; a period is at most 366 days.
- Line kinds: `cod_collected` (cash collected for the shop, net of the fee: owed more), `shop_payout` (paid: owed less), `reversal` (a correction, #107). The console also labels `fee_collected`, `return_fee` and `cod_remitted`, and shows any other kind by its code.
- `GET /api/v1/ops/shop-statement/export?…` gives the same statement as CSV for the shop or the accountant. Amounts are in dinars with 3 decimals.

## Pay a shop
1. Read the statement up to today: `closingMillimes` is what is owed now.
2. Pay the shop outside the app (bank transfer or cash against a signed receipt). Keep the transfer or receipt reference.
3. Record it: `POST /api/v1/ops/shops/<shopId>/payouts` with `{ "amountMillimes": …, "reference": "VIR-2026-0042" }` and a new `Idempotency-Key` (a UUID).
   - It posts a `shop_payout` journal on today's Tunis day: debit `payable:shop:<shopId>`, credit `cash:dropi`. The action is audited as `shop.payout_recorded`, with the reference.
   - It is **never more than what is owed** (409 `amount_above_balance`, with `owedMillimes`). Payouts of one shop are serialised, so two people can't both pay the same balance.
   - **Retrying is safe**: send the same request with the same `Idempotency-Key` and you get the same payout back, never a second one.
   - The reference holds letters, digits and `. _ / -` only. **Never put a name or a phone number in it.**
4. Check the statement again: the payout line is there and the closing amount went down.

## Mistakes
- A wrong payout is **never edited or deleted** (the ledger is append-only). Correct it with a reversal journal (`reverseJournal`, #107) and record the right payout. Both stay on the statement.
- A closed ledger day takes no new journal (409 `day_closed`): record the payout on the next open day.

## Who
Ops record payouts; an admin checks the statements against the bank account each week. Dual control of cash is part of #108.
