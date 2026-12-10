import { db, outboxTable, type OutboxKind } from "@workspace/db";

/**
 * Enqueue a side effect (email, SMS, webhook) in the generic outbox (#112).
 *
 * Call it inside the same transaction as the business change, so the message
 * exists if and only if the change committed:
 *
 *   await db.transaction(async (tx) => {
 *     await tx.insert(ordersTable).values(...);
 *     await enqueueOutbox(tx, { kind: "sms", dedupeKey: `order:${id}:booked`, payload: { ... } });
 *   });
 *
 * `dedupeKey` identifies the logical message (for example `order:<id>:booked`).
 * Enqueueing an existing key is a no-op that does not abort the transaction and
 * keeps the first payload. `payload` may hold personal data: never log it.
 */
type Executor = Pick<typeof db, "insert">;

export type EnqueueOutboxInput = {
  kind: OutboxKind;
  dedupeKey: string;
  payload: Record<string, unknown>;
  /** Earliest time a worker may send it (default: now). */
  nextAttemptAt?: Date;
};

export type EnqueueOutboxResult = { enqueued: true; id: number } | { enqueued: false };

export async function enqueueOutbox(executor: Executor, input: EnqueueOutboxInput): Promise<EnqueueOutboxResult> {
  if (input.dedupeKey.trim() === "") {
    throw new Error("enqueueOutbox: dedupeKey must not be blank");
  }
  const rows = await executor
    .insert(outboxTable)
    .values(input)
    .onConflictDoNothing({ target: outboxTable.dedupeKey })
    .returning({ id: outboxTable.id });
  const row = rows[0];
  return row ? { enqueued: true, id: row.id } : { enqueued: false };
}
