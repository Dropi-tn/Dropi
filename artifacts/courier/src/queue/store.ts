import { randomUUID } from "expo-crypto";
import { openDb } from "../db";
import type { ActionPayload, QueuedAction } from "./logic";

// The queue on the phone (#174): survives restarts and app updates. A row leaves only when
// the server accepted it, when the courier dismisses a conflict, or at sign-out (after the
// courier confirmed losing unsent actions).

export type QueueStore = {
  list(): Promise<QueuedAction[]>;
  enqueue(payload: ActionPayload, now: Date): Promise<QueuedAction>;
  update(action: QueuedAction): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
};

type Row = {
  key: string;
  seq: number;
  payload: string;
  created_at: string;
  state: QueuedAction["state"];
  attempts: number;
  next_attempt_at: string | null;
  error: string | null;
};

const fromRow = (r: Row): QueuedAction => ({
  key: r.key,
  seq: r.seq,
  payload: JSON.parse(r.payload) as ActionPayload,
  createdAt: r.created_at,
  state: r.state,
  attempts: r.attempts,
  nextAttemptAt: r.next_attempt_at,
  error: r.error ? (JSON.parse(r.error) as QueuedAction["error"]) : null,
});

export const sqliteQueue: QueueStore = {
  async list() {
    const d = await openDb();
    return (await d.getAllAsync<Row>("select * from action_queue order by seq")).map(fromRow);
  },
  async enqueue(payload, now) {
    const d = await openDb();
    const key = randomUUID();
    await d.runAsync(
      "insert into action_queue (key, seq, payload, created_at, state) values (?, (select coalesce(max(seq), 0) + 1 from action_queue), ?, ?, 'queued')",
      key,
      JSON.stringify(payload),
      now.toISOString(),
    );
    const row = await d.getFirstAsync<Row>("select * from action_queue where key = ?", key);
    return fromRow(row!);
  },
  async update(a) {
    const d = await openDb();
    await d.runAsync(
      "update action_queue set state = ?, attempts = ?, next_attempt_at = ?, error = ? where key = ?",
      a.state,
      a.attempts,
      a.nextAttemptAt,
      a.error ? JSON.stringify(a.error) : null,
      a.key,
    );
  },
  async remove(key) {
    const d = await openDb();
    await d.runAsync("delete from action_queue where key = ?", key);
  },
  async clear() {
    const d = await openDb();
    await d.runAsync("delete from action_queue");
  },
};

/** In memory, for tests. */
export function memoryQueue(newKey: () => string): QueueStore {
  let rows: QueuedAction[] = [];
  return {
    async list() {
      return rows.map((r) => ({ ...r })).sort((a, b) => a.seq - b.seq);
    },
    async enqueue(payload, now) {
      const a: QueuedAction = {
        key: newKey(),
        seq: Math.max(0, ...rows.map((r) => r.seq)) + 1,
        payload,
        createdAt: now.toISOString(),
        state: "queued",
        attempts: 0,
        nextAttemptAt: null,
        error: null,
      };
      rows.push(a);
      return { ...a };
    },
    async update(a) {
      rows = rows.map((r) => (r.key === a.key ? { ...a } : r));
    },
    async remove(key) {
      rows = rows.filter((r) => r.key !== key);
    },
    async clear() {
      rows = [];
    },
  };
}
