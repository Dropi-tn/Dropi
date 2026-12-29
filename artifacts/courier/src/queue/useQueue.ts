import NetInfo from "@react-native-community/netinfo";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { ActionPayload, QueuedAction } from "./logic";
import { drain, recoverQueue, type Send } from "./runner";
import type { QueueStore } from "./store";

// The queue as React state (#174). Drains when the network comes back (NetInfo), when the
// app returns to the foreground, when a backoff ends, after every new action, and on
// "Send now". One drain at a time.

export type Queue = {
  actions: QueuedAction[];
  sending: boolean;
  enqueue(payload: ActionPayload): Promise<void>;
  sendNow(): Promise<void>;
  dismiss(key: string): Promise<void>;
  clear(): Promise<void>;
};

export function useQueue(store: QueueStore, send: Send, onSynced: () => void, enabled: boolean): Queue {
  const [actions, setActions] = useState<QueuedAction[]>([]);
  const [sending, setSending] = useState(false);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ send, onSynced });
  latest.current = { send, onSynced };

  const reload = useCallback(async () => {
    const list = await store.list();
    setActions(list);
    return list;
  }, [store]);

  const run = useCallback((): Promise<void> => {
    if (running.current) return running.current;
    running.current = (async () => {
      setSending(true);
      try {
        const { synced } = await drain(store, (p, k) => latest.current.send(p, k));
        if (synced > 0) latest.current.onSynced();
      } finally {
        setSending(false);
        running.current = null;
        const list = await reload();
        // Wake up when the backoff ends.
        if (timer.current) clearTimeout(timer.current);
        const waitUntil = list.find((a) => a.state === "queued" && a.nextAttemptAt)?.nextAttemptAt;
        if (waitUntil) timer.current = setTimeout(() => void run(), Math.max(1_000, Date.parse(waitUntil) - Date.now()));
      }
    })();
    return running.current;
  }, [store, reload]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      await recoverQueue(store); // a send cut off by a crash or a kill goes again, same key
      if (alive) await run();
    })();
    const net = NetInfo.addEventListener((s) => {
      if (s.isConnected && s.isInternetReachable !== false) void run();
    });
    const app = AppState.addEventListener("change", (s) => {
      if (s === "active") void run();
    });
    return () => {
      alive = false;
      net();
      app.remove();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [enabled, store, run]);

  return {
    actions,
    sending,
    async enqueue(payload) {
      await store.enqueue(payload, new Date());
      await reload();
      void run();
    },
    async sendNow() {
      // Skip the backoff wait.
      for (const a of await store.list())
        if (a.state === "queued" && a.nextAttemptAt) await store.update({ ...a, nextAttemptAt: null });
      await run();
    },
    async dismiss(key) {
      await store.remove(key);
      await reload();
    },
    async clear() {
      await store.clear();
      await reload();
    },
  };
}
