import type { Request } from "express";
import { and, count, eq, inArray } from "drizzle-orm";
import { couriersTable, db, ordersTable } from "@workspace/db";
import { notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import { removeRole, revokeSessions, type Actor } from "../auth/sessions";
import { ACTIVE_JOB_STATUSES } from "./index";

// Courier offboarding (#402, follow-up of #108): one audited transaction that takes a
// courier off duty at once.
// - The profile becomes inactive: no new assignment (#158), and courierOf() refuses
//   the courier app with 403.
// - The `courier` role is removed, and the account's sessions are revoked (ADR 0007),
//   so an existing ID token answers 401 on its next request.
// Open jobs are not moved here: ops reassign them and settle the cash (runbook §7).
// The audit holds a reason code and counts only, never personal data.

export type OffboardingReason = "left" | "suspected_fraud" | "other";

export type CourierDeactivation = {
  courierId: string;
  active: false;
  alreadyInactive: boolean;
  roleRemoved: boolean;
  sessionsRevoked: boolean;
  openJobs: number;
};

export async function deactivateCourier(
  courierId: string,
  reason: OffboardingReason,
  actor: Actor & { userId: string },
  req?: Pick<Request, "id">,
): Promise<CourierDeactivation> {
  return db.transaction(async (tx) => {
    // Lock the profile so two concurrent calls can't both offboard it.
    const [courier] = await tx
      .select({ id: couriersTable.id, userId: couriersTable.userId, active: couriersTable.active })
      .from(couriersTable)
      .where(eq(couriersTable.id, courierId))
      .for("update");
    if (!courier) throw notFound();

    const [{ openJobs }] = await tx
      .select({ openJobs: count() })
      .from(ordersTable)
      .where(and(eq(ordersTable.courierId, courierId), inArray(ordersTable.status, ACTIVE_JOB_STATUSES)));

    if (!courier.active) {
      return { courierId, active: false, alreadyInactive: true, roleRemoved: false, sessionsRevoked: false, openJobs };
    }

    // `deactivated_at` starts the 90-day clock of the courier's documents (#176, lib/retention).
    const now = new Date();
    await tx
      .update(couriersTable)
      .set({ active: false, deactivatedAt: now, updatedAt: now })
      .where(eq(couriersTable.id, courierId));

    let roleRemoved = false;
    let sessionsRevoked = false;
    if (courier.userId) {
      // removeRole() revokes the sessions when the role was held; revoke anyway when it
      // wasn't, so offboarding always ends the courier's open sessions.
      roleRemoved = await removeRole(tx, courier.userId, "courier", actor, { req });
      if (!roleRemoved) await revokeSessions(tx, courier.userId, actor, "manual", { req });
      sessionsRevoked = true;
    }

    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "courier.deactivate",
        entityType: "courier",
        entityId: courierId,
        summary: { reason, openJobs, roleRemoved, sessionsRevoked },
      },
      req,
    );

    return { courierId, active: false, alreadyInactive: false, roleRemoved, sessionsRevoked, openJobs };
  });
}
