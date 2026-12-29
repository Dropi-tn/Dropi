import type { Request } from "express";
import { and, asc, eq, gt, gte, inArray, lt, notExists } from "drizzle-orm";
import { db, ordersTable, quotesTable, slotsTable, zonesTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import type { Flags } from "../flags";
import { addDays, tunisToday } from "../tunis-day";

// Standard pickup slots (ADR 0025, #469). The sender only picks one of the fixed daily
// windows (settings `pickup_windows`, `pickup_days`, `pickup_slot_capacity`); nothing
// else creates slots. Generation is idempotent: the unique (zone, start) key makes a
// repeat a no-op, and an existing standard slot (capacity changed by ops, places booked)
// is kept as it is. After the settings change, generation also brings the future slots in
// line: a slot whose window is no longer standard is removed when no order or quote ever
// used it (so going back to the old settings recreates it fresh), else closed (`closed_at`,
// its bookings stay; a later cancellation doesn't reopen it); one whose start is still
// standard but whose end moved gets the new end while nobody has booked it. A closed slot is
// reopened only by ops (`closed: false`). Tunis is UTC+1, no daylight saving.

export type SlotActor = { userId: string; role: "ops" | "admin" };
type SlotFlags = Pick<Flags, "pilot_cities" | "pickup_windows" | "pickup_days" | "pickup_slot_capacity">;

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_GENERATE_DAYS = 14;

/** The instant of `HH:MM` on a Tunis calendar day. */
const tunisInstant = (day: string, hhmm: string): Date => new Date(Date.parse(`${day}T${hhmm}:00+01:00`));

/** ISO weekday (1 = Monday … 7 = Sunday) of a calendar day. */
const isoWeekday = (day: string): number => {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

/** The standard windows from today (Tunis) for `days` days, future ones only. */
export function standardWindows(flags: SlotFlags, days: number, now: Date): { startsAt: Date; endsAt: Date }[] {
  const today = tunisToday(now);
  const out: { startsAt: Date; endsAt: Date }[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(today, i)!;
    if (!flags.pickup_days.includes(isoWeekday(day))) continue;
    for (const w of flags.pickup_windows) {
      const startsAt = tunisInstant(day, w.start);
      if (startsAt > now) out.push({ startsAt, endsAt: tunisInstant(day, w.end) });
    }
  }
  return out;
}

export type GenerateResult = { created: number; closed: number; removed: number; adjusted: number; zones: number; days: number };

/**
 * Creates the missing standard slots of every open pilot zone for the next `days` days,
 * and brings their future slots in line with the settings: closes the ones that are no
 * longer standard and moves the end of unbooked ones whose end changed. Returns the
 * counts (all 0 on a repeat). Audited when called by staff.
 */
export async function generateSlots(
  flags: SlotFlags,
  options: { days: number; now?: Date; actor?: SlotActor; req?: Pick<Request, "id"> },
): Promise<GenerateResult> {
  const now = options.now ?? new Date();
  const zones = flags.pilot_cities.length
    ? await db
        .select({ id: zonesTable.id })
        .from(zonesTable)
        .where(and(inArray(zonesTable.code, flags.pilot_cities), eq(zonesTable.active, true)))
    : [];
  const windows = standardWindows(flags, options.days, now);
  const rows = zones.flatMap((z) =>
    windows.map((w) => ({ zoneId: z.id, startsAt: w.startsAt, endsAt: w.endsAt, capacity: flags.pickup_slot_capacity })),
  );
  // Every standard window up to the furthest day a slot can have been generated for.
  const endOf = new Map(
    standardWindows(flags, MAX_GENERATE_DAYS + 1, now).map((w) => [w.startsAt.getTime(), w.endsAt.getTime()]),
  );
  return db.transaction(async (tx) => {
    let closed = 0;
    let removed = 0;
    let adjusted = 0;
    if (zones.length) {
      const future = await tx
        .select({
          id: slotsTable.id,
          startsAt: slotsTable.startsAt,
          endsAt: slotsTable.endsAt,
          booked: slotsTable.booked,
          closedAt: slotsTable.closedAt,
        })
        .from(slotsTable)
        .where(
          and(
            inArray(
              slotsTable.zoneId,
              zones.map((z) => z.id),
            ),
            gt(slotsTable.startsAt, now),
          ),
        )
        .for("update");
      for (const slot of future) {
        const end = endOf.get(slot.startsAt.getTime());
        if (end === slot.endsAt.getTime()) continue;
        if (end !== undefined && slot.booked === 0) {
          // Same start, new end, nobody booked yet: the slot simply follows the settings.
          await tx
            .update(slotsTable)
            .set({ endsAt: new Date(end) })
            .where(eq(slotsTable.id, slot.id));
          adjusted++;
        } else {
          // Not standard any more (or booked with the old end): no new bookings. Removed
          // when nothing ever referenced it, otherwise closed.
          const deleted = await tx
            .delete(slotsTable)
            .where(
              and(
                eq(slotsTable.id, slot.id),
                eq(slotsTable.booked, 0),
                notExists(tx.select({ one: ordersTable.id }).from(ordersTable).where(eq(ordersTable.slotId, slot.id))),
                notExists(tx.select({ one: quotesTable.id }).from(quotesTable).where(eq(quotesTable.slotId, slot.id))),
              ),
            )
            .returning({ id: slotsTable.id });
          if (deleted.length) {
            removed++;
            continue;
          }
          // Closed, not shrunk: a later cancellation (booked - 1) must not reopen it.
          if (slot.closedAt === null) {
            await tx.update(slotsTable).set({ closedAt: now }).where(eq(slotsTable.id, slot.id));
            closed++;
          }
        }
      }
    }
    let created = 0;
    for (let i = 0; i < rows.length; i += 500) {
      const inserted = await tx
        .insert(slotsTable)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing({ target: [slotsTable.zoneId, slotsTable.startsAt] })
        .returning({ id: slotsTable.id });
      created += inserted.length;
    }
    if (options.actor) {
      await recordAuditEvent(
        tx,
        {
          actorId: options.actor.userId,
          actorRole: options.actor.role,
          action: "slots.generate",
          entityType: "slots",
          entityId: tunisToday(now),
          summary: { days: options.days, zones: zones.length, created, closed, removed, adjusted },
        },
        options.req,
      );
    }
    return { created, closed, removed, adjusted, zones: zones.length, days: options.days };
  });
}

const opsColumns = () => ({
  id: slotsTable.id,
  zoneCode: zonesTable.code,
  startsAt: slotsTable.startsAt,
  endsAt: slotsTable.endsAt,
  capacity: slotsTable.capacity,
  booked: slotsTable.booked,
  closedAt: slotsTable.closedAt,
});
type OpsSlotRow = {
  id: number;
  zoneCode: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  booked: number;
  closedAt: Date | null;
};
const toOpsSlot = (r: OpsSlotRow) => ({
  ...r,
  id: String(r.id),
  closed: r.closedAt !== null,
  full: r.booked >= r.capacity,
});

/** One Tunis day of slots for ops, every zone or one; null when `date` is not a real day. */
export async function listOpsSlots(date: string, zone?: string) {
  if (addDays(date, 0) === null) return null;
  const start = tunisInstant(date, "00:00");
  const rows = await db
    .select(opsColumns())
    .from(slotsTable)
    .innerJoin(zonesTable, eq(zonesTable.id, slotsTable.zoneId))
    .where(
      and(
        gte(slotsTable.startsAt, start),
        lt(slotsTable.startsAt, new Date(start.getTime() + DAY_MS)),
        zone ? eq(zonesTable.code, zone) : undefined,
      ),
    )
    .orderBy(asc(zonesTable.code), asc(slotsTable.startsAt));
  return { items: rows.map(toOpsSlot) };
}

/**
 * Changes a slot (ops): its capacity (never below the places already booked) and/or
 * whether it is closed. A closed slot takes no new booking whatever its capacity, and a
 * cancellation doesn't reopen it; `closed: false` reopens it.
 */
export async function updateSlot(
  id: string,
  change: { capacity?: number; closed?: boolean },
  actor: SlotActor,
  req?: Pick<Request, "id">,
) {
  return db.transaction(async (tx) => {
    const [slot] = await tx
      .select({ capacity: slotsTable.capacity, booked: slotsTable.booked, closedAt: slotsTable.closedAt })
      .from(slotsTable)
      .where(eq(slotsTable.id, Number(id)))
      .for("update");
    if (!slot) throw notFound();
    const capacity = change.capacity ?? slot.capacity;
    if (capacity < slot.booked) {
      throw new ApiHttpError(409, "conflict", "The capacity cannot be below the places already booked.", {
        reason: "capacity_below_booked",
        booked: slot.booked,
      });
    }
    const closedAt = change.closed === undefined ? slot.closedAt : change.closed ? (slot.closedAt ?? new Date()) : null;
    await tx
      .update(slotsTable)
      .set({ capacity, closedAt })
      .where(eq(slotsTable.id, Number(id)));
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "slot.update",
        entityType: "slot",
        entityId: id,
        summary: {
          capacityBefore: slot.capacity,
          capacityAfter: capacity,
          booked: slot.booked,
          closedBefore: slot.closedAt !== null,
          closedAfter: closedAt !== null,
        },
      },
      req,
    );
    const [row] = await tx
      .select(opsColumns())
      .from(slotsTable)
      .innerJoin(zonesTable, eq(zonesTable.id, slotsTable.zoneId))
      .where(eq(slotsTable.id, Number(id)));
    return toOpsSlot(row!);
  });
}
