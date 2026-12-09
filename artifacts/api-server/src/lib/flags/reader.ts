import { db, runtimeConfigTable } from "@workspace/db";
import { logger } from "../logger";
import { parseRuntimeConfig, type ConfigRow } from "./parse";
import { defaultFlags, type Flags } from "./registry";

// Cached reader (ADR 0012 §3–4): one small SELECT at most every 60 s per instance,
// so a change applies everywhere within the TTL (kill switch). Fail closed: on a
// failed refresh keep the last good snapshot; with none, use the defaults (off).

export const FLAGS_TTL_MS = 60_000;

export type FlagReaderOptions = {
  load?: () => Promise<ConfigRow[]>;
  now?: () => number;
  ttlMs?: number;
};

const loadFromDb = async (): Promise<ConfigRow[]> =>
  db.select({ key: runtimeConfigTable.key, value: runtimeConfigTable.value }).from(runtimeConfigTable);

export function createFlagReader({ load = loadFromDb, now = Date.now, ttlMs = FLAGS_TTL_MS }: FlagReaderOptions = {}) {
  let snapshot: Flags | null = null;
  let fetchedAt = -Infinity;
  let inFlight: Promise<Flags> | null = null;

  async function refresh(): Promise<Flags> {
    try {
      const { flags, warnings } = parseRuntimeConfig(await load());
      for (const w of warnings) logger.warn({ flagKey: w.key, reason: w.reason }, "runtime_config: ignored value");
      snapshot = flags;
    } catch (err) {
      logger.error({ err }, "runtime_config: refresh failed; keeping the last good flags (or defaults)");
    }
    // Retry after a TTL either way, so a database outage doesn't add a query per request.
    fetchedAt = now();
    return snapshot ?? defaultFlags();
  }

  return {
    /** Current flags; refreshes when older than the TTL. Never throws. */
    async get(): Promise<Flags> {
      if (now() - fetchedAt < ttlMs) return snapshot ?? defaultFlags();
      inFlight ??= refresh().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    /** Tests only: forget the cache. */
    reset() {
      snapshot = null;
      fetchedAt = -Infinity;
    },
  };
}

/** The process-wide reader used by routes. */
export const flags = createFlagReader();
