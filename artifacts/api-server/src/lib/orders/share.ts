import { and, eq } from "drizzle-orm";
import type { Request } from "express";
import { db, ordersTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { issueDeliveryCode, issueTrackingToken } from "../tracking";

// Zero-cost pilot (ADR 0024): no SMS, so the sender gets the recipient's tracking link
// and delivery code to forward them (WhatsApp or copy). Each call issues a new token and a
// new code in one transaction with its audit event; the code is returned once and stored
// only as its hash (lib/tracking). Never log the result.

/** Statuses before the parcel reaches the recipient (or comes back). */
export const SHAREABLE_STATUSES = new Set(["booked", "assigned", "picked_up", "in_transit", "failed_attempt"]);

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });

export async function shareOwnOrder(
  customerId: string,
  orderId: string,
  req?: Pick<Request, "id">,
): Promise<{ trackingToken: string; deliveryCode: string }> {
  return db.transaction(async (tx) => {
    // Lock the order: two concurrent shares end with one valid code, the later one.
    const [order] = await tx
      .select({ id: ordersTable.id, status: ordersTable.status, lockedAt: ordersTable.deliveryCodeLockedAt })
      .from(ordersTable)
      .where(and(eq(ordersTable.id, orderId), eq(ordersTable.customerId, customerId)))
      .for("update");
    if (!order) throw notFound();
    if (!SHAREABLE_STATUSES.has(order.status)) {
      throw conflict("not_shareable", "This order is finished: there is nothing to share.");
    }
    // The lock after 5 wrong codes at the door is lifted by ops only (#177).
    if (order.lockedAt) throw conflict("delivery_code_locked", "The delivery code is locked. Please call us.");
    const trackingToken = await issueTrackingToken(tx, order.id);
    const deliveryCode = await issueDeliveryCode(tx, order.id);
    await recordAuditEvent(
      tx,
      {
        actorId: customerId,
        actorRole: "customer",
        action: "order.share",
        entityType: "order",
        entityId: order.id,
        summary: { status: order.status },
      },
      req,
    );
    return { trackingToken, deliveryCode };
  });
}
