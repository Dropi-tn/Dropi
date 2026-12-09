import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import { db, idempotencyKeysTable } from "@workspace/db";
import { ApiHttpError } from "../lib/api-error";
import { logger } from "../lib/logger";
import { principalOf } from "./auth";

// Idempotency-Key (ADR 0006 §5, #145). Per route, after requireUser:
//
//   router.post("/orders", idempotent({ required: true }), createOrder);
//
// - The first request with a key claims it (INSERT … ON CONFLICT DO NOTHING), so
//   of N concurrent identical requests exactly one runs the handler.
// - Its response (status < 500) is stored *before* it is sent, then replayed for
//   48 h to any retry with the same body (`Idempotent-Replayed: true`).
// - Same key, different method/path/body -> 422 idempotency_mismatch.
// - Same key while the first is still running -> 409 idempotency_in_progress.
// - A 5xx (or a thrown error) releases the key, so the client can retry.
// Limitation: if the instance dies between the handler's side effect and storing
// the response, the claim is retaken after IN_PROGRESS_STALE_MS. Handlers that move
// money must also rely on their own unique constraints.

export const IDEMPOTENCY_TTL_MS = 48 * 60 * 60 * 1000;
export const IN_PROGRESS_STALE_MS = 2 * 60 * 1000; // > the function's request timeout
const KEY_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLEANUP_PROBABILITY = 0.02;

/** JSON with object keys sorted, so the hash ignores key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export function requestHash(req: Pick<Request, "method" | "baseUrl" | "path" | "body">): string {
  return createHash("sha256")
    .update(`${req.method} ${req.baseUrl}${req.path}\n${canonicalJson(req.body)}`)
    .digest("hex");
}

const mismatch = () =>
  new ApiHttpError(422, "idempotency_mismatch", "This Idempotency-Key was already used for a different request.");
const inProgress = () =>
  new ApiHttpError(409, "idempotency_in_progress", "A request with this Idempotency-Key is still running. Retry shortly.");

async function claim(userId: string, key: string, hash: string): Promise<boolean> {
  const inserted = await db
    .insert(idempotencyKeysTable)
    .values({ userId, key, requestHash: hash, status: "in_progress" })
    .onConflictDoNothing()
    .returning({ key: idempotencyKeysTable.key });
  return inserted.length === 1;
}

function cleanupSometimes(): void {
  if (Math.random() >= CLEANUP_PROBABILITY) return;
  // Bounded batch, so one request never deletes a huge backlog.
  db.execute(
    sql`delete from idempotency_keys where ctid in (select ctid from idempotency_keys where created_at < now() - ${`${IDEMPOTENCY_TTL_MS} milliseconds`}::interval limit 500)`,
  ).catch((err: unknown) => logger.warn({ err }, "idempotency: clean-up failed"));
}

export function idempotent({ required = false }: { required?: boolean } = {}): RequestHandler {
  return async (req, res, next) => {
    try {
      const key = req.get("Idempotency-Key");
      if (key === undefined) {
        if (required)
          throw new ApiHttpError(400, "validation_failed", "Idempotency-Key header is required.", {
            header: "Idempotency-Key",
          });
        next();
        return;
      }
      if (!KEY_FORMAT.test(key))
        throw new ApiHttpError(400, "validation_failed", "Idempotency-Key must be a UUID.", { header: "Idempotency-Key" });

      const { userId } = principalOf(req);
      const hash = requestHash(req);
      const mine = and(eq(idempotencyKeysTable.userId, userId), eq(idempotencyKeysTable.key, key));

      let claimed = await claim(userId, key, hash);
      if (!claimed) {
        const [row] = await db.select().from(idempotencyKeysTable).where(mine);
        const age = row ? Date.now() - row.createdAt.getTime() : Infinity;
        const expired = age >= IDEMPOTENCY_TTL_MS;
        const abandoned = row?.status === "in_progress" && age >= IN_PROGRESS_STALE_MS;
        if (!row || expired || abandoned) {
          // Delete only if still expired/abandoned in the database's own clock (another
          // retry may have taken it over meanwhile), then claim again.
          if (row)
            await db
              .delete(idempotencyKeysTable)
              .where(
                and(
                  mine,
                  sql`(${idempotencyKeysTable.createdAt} < now() - ${`${IDEMPOTENCY_TTL_MS} milliseconds`}::interval
                    or (${idempotencyKeysTable.status} = 'in_progress'
                        and ${idempotencyKeysTable.createdAt} < now() - ${`${IN_PROGRESS_STALE_MS} milliseconds`}::interval))`,
                ),
              );
          claimed = await claim(userId, key, hash);
          if (!claimed) throw inProgress();
        } else if (row.requestHash !== hash) {
          throw mismatch();
        } else if (row.status === "in_progress") {
          res.setHeader("Retry-After", "1");
          throw inProgress();
        } else {
          res.setHeader("Idempotent-Replayed", "true");
          res.status(row.responseCode ?? 200).json(row.responseBody);
          return;
        }
      }

      cleanupSometimes();
      captureResponse(res, async (status, body) => {
        if (status >= 500) {
          await db.delete(idempotencyKeysTable).where(mine);
        } else {
          await db
            .update(idempotencyKeysTable)
            .set({ status: "completed", responseCode: status, responseBody: body ?? null, completedAt: new Date() })
            .where(mine);
        }
      });
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** Runs `store` with the JSON response before it is sent. */
function captureResponse(res: Response, store: (status: number, body: unknown) => Promise<void>): void {
  const send = res.json.bind(res);
  let done = false;
  res.json = (body: unknown) => {
    if (done) return send(body);
    done = true;
    store(res.statusCode, body)
      .catch((err: unknown) => logger.error({ err }, "idempotency: storing the response failed"))
      .finally(() => send(body));
    return res;
  };
  // A response sent without res.json (res.end, res.send of a non-JSON body) is not
  // stored: release the key instead of leaving it in progress.
  res.on("finish", () => {
    if (!done) {
      done = true;
      void store(500, null).catch((err: unknown) => logger.error({ err }, "idempotency: release failed"));
    }
  });
}
