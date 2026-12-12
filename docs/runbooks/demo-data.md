# Demo data (#441)

Before the pilot the production database is almost empty and every flag is off, so each role sees empty screens. `infra/seed-demo.sh` loads realistic, **tagged** demo data so the team can walk through the customer app, the ops console and the courier app, and takes it down again.

## What it creates
| What | Tag | Notes |
|---|---|---|
| 4 zones (Tunis, Ariana, Ben Arous, Manouba) | code `demo-…`, name "(démo)" | taken down = inactive |
| Slots, 10 days back to 5 days ahead, 4 a day per zone | in demo zones | deleted on take-down |
| A **draft** price table | name `DEMO …` | never active: pilot prices are decided in #142, nobody can book with it |
| 44 orders in every status, with valid timelines | `DEMO-…` | past days finished; today every active status; next days booked or assigned |
| 6 demo customers, 1 shop owner | `firebase_uid` `demo-…` | no Firebase account: they can't sign in |
| 5 couriers (3 on shift) and the shop "Boutique Yasmine (démo)" | name "(démo)" | shop orders carry `YAS-…` references and cash on delivery |
| **Owner account** (`--owner-uid`) | | 11 orders as customer, 3 addresses "(démo)", a courier profile with today's jobs (`courier` role), `shop_member` of the demo shop |

Every phone number is `+216 00 …`. No Tunisian number starts with 0, so a WhatsApp share or an SMS can't reach a real person. Places are real Grand Tunis areas; names are invented.

Not written: payments, ledger or cash rows (they can never be deleted), tracking tokens, audit events.

## Taking it down: orders are retired, not deleted
Order timelines (`order_events`) are append-only: a trigger rejects deletes from every role, and this runbook does **not** bypass it. `--remove` therefore:
- **retires** the `DEMO-` orders: they move to the hidden account `demo-archive` and lose their courier, shop, slot and delivery code. They leave every customer, courier and shop view, and stay visible only on the ops board's past days;
- deletes the slots, couriers, shifts, shop, addresses, demo users and the roles given to the owner account (courier, shop_member of the demo shop), and quotes on demo zones;
- deactivates the demo zones and keeps the draft `DEMO` price table (the retired orders point at both);
- refuses, and changes nothing, if money (payments or ledger) was recorded on a demo order.

`--apply` takes down the previous copy the same way, then adds a fresh one dated from now: each refresh adds 44 retired orders.

## Running it
From Cloud Shell or a laptop with `psql` 16+, with the **direct** Neon URL of the owner role (never printed, never committed):
```bash
export DATABASE_URL_DIRECT='…'                              # paste; not in shell history files you keep
infra/seed-demo.sh --owner-uid <firebase uid>               # dry run: rolled back, prints the summary
infra/seed-demo.sh --apply --owner-uid <firebase uid>       # write (or refresh the dates)
infra/seed-demo.sh --remove                                 # take down
unset DATABASE_URL_DIRECT
```
The owner's Firebase uid is `users.firebase_uid` of an account that signed in once.

Then turn on what the screens need with **Set runtime config** ([firebase-deployment.md §8](../firebase-deployment.md#turning-a-feature-flag-on-or-off-75)): `booking` (customer orders, addresses and booking screens) and `courier_app` (courier app). Leave `pilot_cities` empty: visitors who try to book are told the area isn't open yet, and demo zones are never bookable. Turn the flags off again after the walkthrough if the pilot isn't open.

## Checked
On a throwaway Postgres: dry run, two applies, take-down. Each order's status equals its last timeline event and its version equals the event count − 1; no event is in the future or out of order; no event names a demo user; after take-down the owner account is back to its own roles with no demo address, courier profile or order.
