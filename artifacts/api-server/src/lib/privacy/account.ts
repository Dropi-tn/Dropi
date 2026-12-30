import type { Request } from "express";
import { and, asc, eq, inArray, isNotNull, lt, not, sql } from "drizzle-orm";
import {
  addressesTable,
  courierApplicationsTable,
  courierDocumentsTable,
  db,
  ordersTable,
  paymentCustomersTable,
  quotesTable,
  userRolesTable,
  usersTable,
  zonesTable,
} from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { recordAuditEvent } from "../audit";
import { deleteFirebaseUser, disableFirebaseUser } from "../auth/firebase";
import { revokeSessions } from "../auth/sessions";
import { logger } from "../logger";
import { FINAL_STATUSES } from "../orders/transitions";
import { listOrderEvents, listOrders } from "../orders/read";

// Data-subject rights (#165, epic #48; retention register docs/privacy/retention.md).
//
// Export: everything stored about the user, as JSON.
// Deletion, in two steps:
//   1. requestAccountDeletion(): `deleted_at` is set and every session ends, in one
//      transaction (the API refuses the account from then on); the Firebase sign-in
//      is disabled right after.
//   2. purgeDeletedAccounts(), after ACCOUNT_DELETION_GRACE_DAYS (support can undo
//      step 1 until then): the Firebase user is deleted, then the phone number, lang
//      and Firebase uid are cleared and the addresses, quotes, roles and payment
//      customer mapping removed, in one transaction per user. Orders and cash records
//      stay, as the register requires (anonymised after 12 months by the retention job
//      #115). Courier applications and their documents follow their own register rule.

export const ACCOUNT_DELETION_GRACE_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Firebase uid of an anonymised account: unique, and never a real uid (those have no colon). */
const anonymisedUid = (userId: string) => `deleted:${userId}`;

export async function exportAccountData(userId: string, now = new Date()) {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) throw new Error("exportAccountData: unknown user");
  const [roles, addresses, quotes, paymentCustomers, applications] = await Promise.all([
    db.select({ role: userRolesTable.role }).from(userRolesTable).where(eq(userRolesTable.userId, userId)),
    db.select().from(addressesTable).where(eq(addressesTable.userId, userId)).orderBy(asc(addressesTable.createdAt)),
    db.select().from(quotesTable).where(eq(quotesTable.userId, userId)).orderBy(asc(quotesTable.createdAt)),
    db
      .select({
        provider: paymentCustomersTable.provider,
        customerId: paymentCustomersTable.providerCustomerId,
        createdAt: paymentCustomersTable.createdAt,
      })
      .from(paymentCustomersTable)
      .where(eq(paymentCustomersTable.userId, userId)),
    db
      .select({ application: courierApplicationsTable, zoneCode: zonesTable.code })
      .from(courierApplicationsTable)
      .leftJoin(zonesTable, eq(zonesTable.id, courierApplicationsTable.zoneId))
      .where(eq(courierApplicationsTable.userId, userId))
      .orderBy(asc(courierApplicationsTable.createdAt)),
  ]);
  // Document metadata only: never the file, its storage path or a signed URL.
  const documents =
    applications.length === 0
      ? []
      : await db
          .select({
            id: courierDocumentsTable.id,
            applicationId: courierDocumentsTable.applicationId,
            type: courierDocumentsTable.type,
            status: courierDocumentsTable.status,
            createdAt: courierDocumentsTable.createdAt,
            reviewedAt: courierDocumentsTable.reviewedAt,
            deletedAt: courierDocumentsTable.deletedAt,
          })
          .from(courierDocumentsTable)
          .where(
            inArray(
              courierDocumentsTable.applicationId,
              applications.map((a) => a.application.id),
            ),
          )
          .orderBy(asc(courierDocumentsTable.createdAt));
  // Every order, through the customer's own reads (same shape as GET /v1/orders).
  const orders = [];
  let cursor: string | undefined;
  do {
    const page = await listOrders(userId, 100, cursor);
    for (const order of page.items) orders.push({ order, events: (await listOrderEvents(userId, order.id)).items });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);

  return {
    exportedAt: now,
    account: {
      id: user.id,
      phoneE164: user.phoneE164,
      lang: user.lang,
      name: user.name,
      roles: roles.map((r) => r.role).sort(),
      createdAt: user.createdAt,
    },
    addresses: addresses.map((a) => ({
      id: a.id,
      label: a.label,
      governorate: a.governorate,
      delegation: a.delegation,
      area: a.area,
      landmark: a.landmark,
      street: a.street,
      lat: a.lat,
      lng: a.lng,
      recipientName: a.recipientName,
      recipientPhoneE164: a.recipientPhoneE164,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      deletedAt: a.deletedAt,
    })),
    quotes: quotes.map((q) => ({
      id: q.id,
      size: q.size,
      weightBracket: q.weightBracket,
      totalMillimes: q.totalMillimes,
      expiresAt: q.expiresAt,
      createdAt: q.createdAt,
    })),
    orders,
    paymentCustomers,
    courierApplications: applications.map(({ application: a, zoneCode }) => ({
      id: a.id,
      name: a.name,
      phoneE164: a.phoneE164,
      zoneCode,
      vehicle: a.vehicle,
      status: a.status,
      rejectionReason: a.rejectionReason,
      reviewedAt: a.reviewedAt,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      documents: documents
        .filter((d) => d.applicationId === a.id)
        .map((d) => ({
          id: d.id,
          type: d.type,
          status: d.status,
          createdAt: d.createdAt,
          reviewedAt: d.reviewedAt,
          deletedAt: d.deletedAt,
        })),
    })),
  };
}

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });

/** Close the account now; personal data is anonymised after the grace period. */
export async function requestAccountDeletion(
  user: { userId: string; firebaseUid: string; roles: readonly string[] },
  req?: Pick<Request, "id">,
  now = new Date(),
) {
  if (user.roles.some((role) => role !== "customer")) {
    throw conflict("staff_account", "Staff and courier accounts are closed by an administrator.");
  }
  const [open] = await db
    .select({ id: ordersTable.id })
    .from(ordersTable)
    .where(and(eq(ordersTable.customerId, user.userId), not(inArray(ordersTable.status, [...FINAL_STATUSES]))))
    .limit(1);
  if (open) throw conflict("orders_in_progress", "Cancel your orders or wait until they are delivered first.");

  await db.transaction(async (tx) => {
    await tx.update(usersTable).set({ deletedAt: now, updatedAt: now }).where(eq(usersTable.id, user.userId));
    const actor = { userId: user.userId, role: "customer" as const };
    await revokeSessions(tx, user.userId, actor, "account_deleted", { req });
    await recordAuditEvent(
      tx,
      { actorId: user.userId, actorRole: "customer", action: "user.delete_requested", entityType: "user", entityId: user.userId },
      req,
    );
  });
  // After the commit: the API already refuses the account; a failure here only
  // leaves the Firebase sign-in usable (it gets 401), and the purge deletes it anyway.
  try {
    await disableFirebaseUser(user.firebaseUid);
  } catch (err) {
    logger.warn(
      { err: { code: (err as { code?: unknown })?.code }, userId: user.userId },
      "account deletion: Firebase disable failed",
    );
  }
  return { deletedAt: now, anonymiseAfter: new Date(now.getTime() + ACCOUNT_DELETION_GRACE_DAYS * DAY_MS) };
}

/**
 * Anonymise every account deleted more than the grace period ago and not yet
 * anonymised. Idempotent; returns the number of accounts anonymised. Run by the
 * retention job (#115) or `src/cli/purge-deleted-accounts.ts`.
 */
export async function purgeDeletedAccounts(now = new Date()): Promise<number> {
  const due = await db
    .select({ id: usersTable.id, firebaseUid: usersTable.firebaseUid })
    .from(usersTable)
    .where(
      and(
        isNotNull(usersTable.deletedAt),
        lt(usersTable.deletedAt, new Date(now.getTime() - ACCOUNT_DELETION_GRACE_DAYS * DAY_MS)),
        sql`${usersTable.firebaseUid} not like 'deleted:%'`,
      ),
    );
  let done = 0;
  for (const user of due) {
    // Firebase first: if it fails, the row is untouched and the next run retries.
    await deleteFirebaseUser(user.firebaseUid);
    await db.transaction(async (tx) => {
      // Quotes reference addresses (set null) and orders reference quotes (set null).
      await tx.delete(quotesTable).where(eq(quotesTable.userId, user.id));
      await tx.delete(addressesTable).where(eq(addressesTable.userId, user.id));
      await tx.delete(userRolesTable).where(eq(userRolesTable.userId, user.id));
      // The Stripe customer mapping (#110). The users row is anonymised, not deleted, so
      // its `on delete cascade` never fires. Deleting the customer at Stripe is #206.
      await tx.delete(paymentCustomersTable).where(eq(paymentCustomersTable.userId, user.id));
      await tx
        .update(usersTable)
        .set({ phoneE164: null, lang: null, name: null, firebaseUid: anonymisedUid(user.id), updatedAt: now })
        .where(eq(usersTable.id, user.id));
      await recordAuditEvent(tx, {
        actorId: null,
        actorRole: "system",
        action: "user.anonymised",
        entityType: "user",
        entityId: user.id,
      });
    });
    done += 1;
  }
  return done;
}
