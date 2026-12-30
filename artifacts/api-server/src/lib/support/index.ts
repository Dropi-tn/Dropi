import type { Request } from "express";
import { asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, orderEventsTable, orderNotesTable, ordersTable, usersTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { isE164, normalizeTunisianPhone } from "../auth/phone";
import { flags } from "../flags";
import { enqueueOutbox } from "../outbox";
import { selectMaskedOrders, toOpsOrder } from "../orders/ops-list";
import { SMS_EVENTS, smsOutbox, type SmsEvent } from "../sms";

// Support tools (#185): find an order by phone number or code (contacts masked,
// #104), read its timeline and internal notes, add a note, and send the current
// status SMS again. Full contact details only through the audited contact reveal.

export type SupportActor = { userId: string; role: "support" | "admin" };
export const SEARCH_LIMIT = 50;

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

/** Exactly one of `phone` (Tunisian in any usual form, or E.164) or `code`. */
export async function searchOrders(query: { phone?: string; code?: string }, actor: SupportActor, req?: Pick<Request, "id">) {
  if ((query.phone === undefined) === (query.code === undefined)) throw invalid(["phone", "code"]);
  const { query: base } = selectMaskedOrders();
  let where;
  if (query.phone !== undefined) {
    const phone = normalizeTunisianPhone(query.phone) ?? (isE164(query.phone) ? query.phone : null);
    if (!phone) throw invalid(["phone"]);
    // The customer's account, the sender and the recipient (expression indexes, migration 0025).
    where = or(
      inArray(ordersTable.customerId, db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.phoneE164, phone))),
      sql`(${ordersTable.pickup} ->> 'recipientPhoneE164') = ${phone}`,
      sql`(${ordersTable.dropoff} ->> 'recipientPhoneE164') = ${phone}`,
    );
  } else {
    where = eq(ordersTable.publicCode, query.code!.toUpperCase());
  }
  const rows = await base.where(where).orderBy(desc(ordersTable.createdAt), desc(ordersTable.id)).limit(SEARCH_LIMIT);
  // Every lookup is recorded (who, how, how many), never the number or code searched.
  await recordAuditEvent(
    db,
    {
      actorId: actor.userId,
      actorRole: actor.role,
      action: "support.order_search",
      entityType: "support",
      entityId: actor.userId,
      summary: { by: query.phone !== undefined ? "phone" : "code", results: rows.length },
    },
    req,
  );
  return { items: rows.map(toOpsOrder((await flags.get()).return_fee_percent)) };
}

async function assertOrder(orderId: string) {
  const [order] = await db
    .select({ id: ordersTable.id, status: ordersTable.status })
    .from(ordersTable)
    .where(eq(ordersTable.id, orderId));
  if (!order) throw notFound();
  return order;
}

export async function orderTimeline(orderId: string) {
  await assertOrder(orderId);
  const items = await db
    .select({
      seq: orderEventsTable.seq,
      fromStatus: orderEventsTable.fromStatus,
      toStatus: orderEventsTable.toStatus,
      actorRole: orderEventsTable.actorRole,
      reason: orderEventsTable.reason,
      at: orderEventsTable.at,
    })
    .from(orderEventsTable)
    .where(eq(orderEventsTable.orderId, orderId))
    .orderBy(asc(orderEventsTable.seq));
  return { items };
}

const toNote = (n: { id: number; body: string; authorRole: string; createdAt: Date }) => ({
  id: String(n.id),
  body: n.body,
  authorRole: n.authorRole,
  createdAt: n.createdAt,
});

export async function listNotes(orderId: string) {
  await assertOrder(orderId);
  const notes = await db
    .select()
    .from(orderNotesTable)
    .where(eq(orderNotesTable.orderId, orderId))
    .orderBy(asc(orderNotesTable.createdAt), asc(orderNotesTable.id));
  return { items: notes.map(toNote) };
}

export async function addNote(orderId: string, body: string, actor: SupportActor) {
  const text = body.trim();
  if (text.length === 0 || text.length > 1000) throw invalid(["body"]);
  await assertOrder(orderId);
  const [note] = await db
    .insert(orderNotesTable)
    .values({ orderId, authorId: actor.userId, authorRole: actor.role, body: text })
    .returning();
  return toNote(note);
}

/** Queue the SMS of the order's current status again for one audience, audited. */
export async function resendSms(
  orderId: string,
  audience: "customer" | "recipient",
  actor: SupportActor,
  req?: Pick<Request, "id">,
) {
  const order = await assertOrder(orderId);
  if (!SMS_EVENTS.includes(order.status as SmsEvent)) {
    throw new ApiHttpError(409, "conflict", "There is no message for this status.", { reason: "no_sms_for_status" });
  }
  const event = order.status as SmsEvent;
  const message = smsOutbox(orderId, event).find((m) => (m.payload as { audience: string }).audience === audience);
  if (!message) {
    throw new ApiHttpError(409, "conflict", "This person gets no message for this status.", { reason: "no_sms_for_status" });
  }
  await db.transaction(async (tx) => {
    // A fresh dedupe key: the original message was already sent once.
    await enqueueOutbox(tx, { ...message, dedupeKey: `${message.dedupeKey}:resend:${crypto.randomUUID()}` });
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "order.sms_resend",
        entityType: "order",
        entityId: orderId,
        summary: { event, audience },
      },
      req,
    );
  });
  return { event, audience };
}
