# Runbook: email delivery outcomes, retries and suppression (#228)

Emails go through the Postgres outbox, the Firestore `mail` queue and Trigger Email ([ADR 0011](../adr/0011-email-trigger-email-outbox-relay.md)). This runbook covers what happens **after** an email is handed to the queue. Monitoring, the provider and go-live are #231, which extends this page.

## How an outcome is recorded
The scheduled `outboxSweep` (every 30 minutes, only with the `email` setting on) relays what is pending, then reads back what Trigger Email did with each email handed over in the last 8 days, into `email_deliveries`:

| `state` | Meaning | What the sweep does |
|---|---|---|
| `pending` | not sent yet, or sending | reads it again next run |
| `retrying` | a transient failure (connection error, SMTP 4xx) | wrote `RETRY` on the mail document; Trigger Email sends again at the next sweep (fixed 30 minutes apart, no backoff). At most **5 sends** in all |
| `delivered` | the provider accepted it | nothing (final) |
| `failed` | see `error_class`: `recipient` (address refused for good, now suppressed), `rejected` (authentication or policy, not the address), `transient` (5 sends failed) | nothing (final); logged at ERROR unless `recipient` |
| `unknown` | `lease_expired` (the sender died mid-send; the provider may have sent it) or `missing` (the document is gone) | never retried (final) |

**Time budget and read order.** The function has 60 s. The sync reads at most 200 rows per run, never-checked rows first, then the least recently checked, so a backlog of emails stuck in `pending` (Trigger Email down) doesn't hold newer outcomes back. Its budget counts from the start of the sweep (50 s, relay included): it checks it before each chunk and each row, and only starts a Firestore call when a whole 10 s deadline still fits. After one `RETRY` request times out, it asks for no more retries in that run (those rows stay `pending` and are decided again next run). Whatever a run doesn't reach waits for the next sweep; nothing is lost. At pilot volume 200 rows per run is far more than a sweep sees; if a backlog of `pending` rows ever exceeds it, newer outcomes can still wait a few sweeps behind it.

`smtp_code` holds the SMTP status code; the error text itself is never stored or logged (it can quote the address). `message_id` finds the message in the provider's logs.

## Checking an email
Look up the outbox id (from the producer's logs or the dedupe key, which names the logical message), then:

```sql
select o.id, o.status, o.last_error, d.state, d.error_class, d.smtp_code, d.smtp_attempts, d.retries_requested, d.message_id
from outbox o left join email_deliveries d on d.outbox_id = o.id
where o.dedupe_key = '<dedupe key>';
```

`outbox.last_error = suppressed` means the relay never handed it over because the address is suppressed.

## An ERROR alert from `outboxsweep`
- **"email delivery: emails failed"**: the listed outbox ids failed for a reason other than the address. Look at their `error_class` and `smtp_code`. A `rejected` with `5.7.x` usually means credentials, the sender domain (SPF/DKIM/DMARC) or the provider's policy: fix that first (#117, #231). Then re-send what matters by enqueueing it again under a new dedupe key; the sweep never resends a final failure.
- **"email delivery: error rate high"**: 20% or more of a run's final outcomes failed. Same checks, before more mail goes out.

## Removing a suppression
When someone confirms their address works again (support, or a corrected typo), delete its row. The address itself is not stored, so hash it the same way the API does (trimmed, lower-case, SHA-256):

```sql
delete from email_suppressions
where address_sha256 = encode(sha256(convert_to(lower(btrim('<address>')), 'UTF8')), 'hex');
```

Run it through the usual audited support path, never with the address in a ticket or log.
