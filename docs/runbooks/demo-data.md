# Demo data (#441)

Before the pilot the production database is almost empty and every flag is off, so each role sees empty screens. `infra/seed-demo.sh` loads realistic, **tagged** demo data so the team can walk through the customer app, the ops console and the courier app, and takes it down again.

## What it creates
| What | Tag | Notes |
|---|---|---|
| 4 zones (Tunis, Ariana, Ben Arous, Manouba) | code `demo-…`, name "(démo)" | taken down = inactive |
| Slots, 10 days back to 5 days ahead, 4 a day per zone | in demo zones | deleted on take-down |
| A **draft** price table | name `DEMO …` | never active: pilot prices are decided in #142, nobody can book with it |
| 44 orders in every status, with valid timelines | `DEMO-…` | past days finished; today every active status; next days booked or assigned |
| 6 demo customers, 1 shop owner | `firebase_uid` `demo-…` | no Firebase account, except the **sign-in accounts** below |
| **Sign-in accounts**, one per role (`demo-login-customer`, `-shop`, `-courier`, `-support`, `-ops`, `-admin`) | `firebase_uid` `demo-login-…` | customer 1 (with orders), the shop owner, courier Sami (on shift, today's jobs), and the three staff roles. **Kept on take-down** (they may have acted, and history points at them); only their roles and demo rows go |
| 5 couriers (3 on shift) and the shop "Boutique Yasmine (démo)" | name "(démo)" | shop orders carry `YAS-…` references and cash on delivery |
| **Owner account** (`--owner-uid`) | | 11 orders as customer, 3 addresses "(démo)", a courier profile with today's jobs (`courier` role), `shop_member` of the demo shop |

Every phone number is `+216 00 …`. No Tunisian number starts with 0, so a WhatsApp share or an SMS can't reach a real person. Places are real Grand Tunis areas; names are invented.

Not written: payments, ledger or cash rows (they can never be deleted), tracking tokens, audit events.

## Signing in as each role (no SMS, no phone check)
`infra/demo-accounts.sh create` (project Owner, gcloud) creates the Firebase accounts with the same uids. Each has an email on the reserved `dropi.test` domain (no mail can ever be sent) and a `+216 00…` phone already on the account, so sign-in skips the phone check (ADR 0016). The data and roles come from the seed above: run both.

| Role | Website (`/app/sign-in` → email) | Where it lands |
|---|---|---|
| Customer | `customer@dropi.test` | `/app/orders`: 6 demo orders |
| Shop | `shop@dropi.test` | member of Boutique Yasmine (démo); the shop portal is #191 (not built yet), so today it signs in as a customer |
| Courier | `courier@dropi.test`, or in the **courier app** the number `00 200 001` with code `123456` (Firebase test number, no SMS) | today's jobs, on shift |
| Support | `support@dropi.test` | `/ops/support` |
| Ops | `ops@dropi.test` | `/ops` |
| Admin | `admin@dropi.test` | `/ops` (every area) |

- **One shared passphrase**, held by the project owner. It is a credential: never in the repo, an issue or a chat channel. It goes in with `DEMO_PASSWORD` or at the prompt; rerunning `create` sets it again (rotation).
- The support, ops and admin accounts see **real** customers' data once the pilot runs. Remove them (`infra/demo-accounts.sh remove`) before real customers arrive, or rotate the passphrase whenever someone who had it leaves.
- Until the seed has run with these accounts, they sign in with no roles. Their phones (`+216 00 100 000`, `00 300 000`, `00 200 001`, `00 500 001`…`003`) are numbers no earlier seed gave out, so they never collide with an older demo user (`409 conflict`).
- `infra/demo-accounts.sh status` lists the accounts and the test numbers. `remove` deletes the accounts and the courier's test number; take the data down with `--remove` as below.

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
