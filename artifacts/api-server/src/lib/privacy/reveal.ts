import { eq } from "drizzle-orm";
import { db, ordersTable, type AddressSnapshot } from "@workspace/db";
import type { Request } from "express";
import { notFound } from "../api-error";
import { recordAuditEvent } from "../audit";

// Audited reveal of an order's contact details (#104). Staff see masked data by
// default (mask.ts); seeing the full name, phone and address of an order is a
// personal-data access, recorded in the same transaction as the read. The audit
// row holds the reason code only, never the revealed data.

export const REVEAL_REASONS = ["call_recipient", "call_sender", "failed_attempt", "customer_support", "dispute"] as const;
export type RevealReason = (typeof REVEAL_REASONS)[number];

export type RevealedContact = { pickup: AddressSnapshot; delivery: AddressSnapshot };

export async function revealOrderContact(
  orderId: string,
  reason: RevealReason,
  actor: { userId: string; role: string },
  req?: Pick<Request, "id">,
): Promise<RevealedContact> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({ pickup: ordersTable.pickup, dropoff: ordersTable.dropoff })
      .from(ordersTable)
      .where(eq(ordersTable.id, orderId));
    if (!order) throw notFound();
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.contact_reveal",
        entityType: "order",
        entityId: orderId,
        summary: { reason },
      },
      req,
    );
    return { pickup: order.pickup, delivery: order.dropoff };
  });
}
