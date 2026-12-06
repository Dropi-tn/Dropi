import type { Request } from "express";
import { auditEventsTable, db, type InsertAuditEvent } from "@workspace/db";

/**
 * Record a sensitive action in the append-only audit log (#98).
 *
 * Call it inside the same transaction as the change it describes, so the event
 * exists if and only if the change committed:
 *
 *   await db.transaction(async (tx) => {
 *     await tx.update(...);
 *     await recordAuditEvent(tx, { actorId, actorRole: "ops", action: "order.reassign",
 *       entityType: "order", entityId: id, summary: { fromCourier, toCourier } }, req);
 *   });
 *
 * `summary` must not contain personal data (phone numbers, addresses, names):
 * store identifiers and the names of the fields that changed.
 */
type Executor = Pick<typeof db, "insert">;

export type AuditEventInput = Omit<InsertAuditEvent, "requestId" | "summary"> & {
  summary?: Record<string, unknown>;
};

export async function recordAuditEvent(executor: Executor, event: AuditEventInput, req?: Pick<Request, "id">): Promise<void> {
  await executor.insert(auditEventsTable).values({
    ...event,
    summary: event.summary ?? {},
    requestId: req?.id === undefined ? null : String(req.id),
  });
}
