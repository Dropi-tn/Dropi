import { backoffMs, classify, nextToSend, recover, type ActionPayload } from "./logic";
import type { QueueStore } from "./store";

// Sends queued actions in order (#174). One send at a time; the caller makes sure only one
// drain runs (useQueue). Each action is marked `sending` before the request, so a crash
// mid-request leaves it `sending` and `recoverQueue` resends it with the same key: the
// server answers from its stored response instead of acting twice (#145).

export type Send = (payload: ActionPayload, idempotencyKey: string) => Promise<unknown>;

export async function recoverQueue(store: QueueStore): Promise<void> {
  const before = await store.list();
  for (const a of recover(before)) {
    if (before.find((b) => b.key === a.key)?.state !== a.state) await store.update(a);
  }
}

/**
 * Sends until the queue is empty or must wait (offline, server error, backoff).
 * Returns how many actions the server accepted (the caller then refetches the jobs).
 */
export async function drain(store: QueueStore, send: Send, now: () => Date = () => new Date()): Promise<{ synced: number }> {
  let synced = 0;
  for (;;) {
    const next = nextToSend(await store.list(), now());
    if (!next) return { synced };
    const sending = { ...next, state: "sending" as const };
    await store.update(sending);
    let error: unknown = null;
    try {
      await send(next.payload, next.key);
    } catch (e) {
      error = e;
    }
    const outcome = classify(error);
    if (outcome.kind === "synced") {
      await store.remove(next.key);
      synced += 1;
    } else if (outcome.kind === "retry") {
      const attempts = next.attempts + 1;
      await store.update({
        ...sending,
        state: "queued",
        attempts,
        nextAttemptAt: new Date(now().getTime() + backoffMs(attempts)).toISOString(),
      });
      return { synced };
    } else {
      await store.update({
        ...sending,
        state: "conflict",
        error: { code: outcome.code, reason: outcome.reason, attemptsLeft: outcome.attemptsLeft },
      });
    }
  }
}
