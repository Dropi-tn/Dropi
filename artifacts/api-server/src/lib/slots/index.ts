import type { Request } from "express";
import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import { db, slotsTable, zonesTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../api-error";
import { recordAuditEvent } from "../audit";
import type { Flags } from "../flags";

// Standard pickup slots (ADR 0025, #469). The sender only picks one of the fixed daily
// windows (settings `pickup_windows`, `pickup_days`, `pickup_slot_capacity`); nothing
// else creates slots. Generation is idempotent: the unique (zone, start) key makes a
// repeat a no-op, and an existing slot (capacity changed by ops, places booked) is never
// touched. Tunis is UTC+1 with no daylight saving.

export type SlotActor = { userId: string; role: "ops" | "admin" };
type SlotFlags = Pick<Flags, "pilot_cities" | "pickup_windows" | "pickup_days" | "pickup_slot_capacity">;

const TUNIS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_GENERATE_DAYS = 14;

/** "YYYY-MM-DD" of `now` in Tunis. */
export const tunisDate = (now: Date): string => new Date(now.getTime() + TUNIS_OFFSET_MS).toISOString().slice(0, 10);

/** The instant of `HH:MM` on a Tunis calendar day. */
const tunisInstant = (day: string, hhmm: string): Date => new Date(Date.parse(`${day}T${hhmm}:00+01:00`));

/** ISO weekday (1 = Monday … 7 = Sunday) of a calendar day. */
const isoWeekday = (day: string): number => {
  const d = new Date(`${day}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
};

/** The standard windows from today (Tunis) for `days` days, future ones only. */
export function standardWindows(flags: SlotFlags, days: number, now: Date): { startsAt: Date; endsAt: Date }[] {
  const today = tunisDate(now);
  const out: { startsAt: Date; endsAt: Date }[] = [];
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.parse(`${today}T12:00:00Z`) + i * DAY_MS).toISOString().slice(0, 10);
    if (!flags.pickup_days.includes(isoWeekday(day))) continue;
    for (const w of flags.pickup_windows) {
      const startsAt = tunisInstant(day, w.start);
      if (startsAt > now) out.push({ startsAt, endsAt: tunisInstant(day, w.end) });
    }
  }
  return out;
}

/**
 * Creates the missing standard slots of every open pilot zone for the next `days` days.
 * Returns how many were created (0 on a repeat). Audited when called by staff.
 */
export async function generateSlots(
  flags: SlotFlags,
  options: { days: number; now?: Date; actor?: SlotActor; req?: Pick<Request, "id"> },
): Promise<{ created: number; zones: number; days: number }> {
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
  return db.transaction(async (tx) => {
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
          entityId: tunisDate(now),
          summary: { days: options.days, zones: zones.length, created },
        },
        options.req,
      );
    }
    return { created, zones: zones.length, days: options.days };
  });
}

const opsColumns = () => ({
  id: slotsTable.id,
  zoneCode: zonesTable.code,
  startsAt: slotsTable.startsAt,
  endsAt: slotsTable.endsAt,
  capacity: slotsTable.capacity,
  booked: slotsTable.booked,
});
type OpsSlotRow = { id: number; zoneCode: string; startsAt: Date; endsAt: Date; capacity: number; booked: number };
const toOpsSlot = (r: OpsSlotRow) => ({ ...r, id: String(r.id), closed: r.capacity <= r.booked });

/** One Tunis day of slots for ops, every zone or one, with capacity and places booked. */
export async function listOpsSlots(date: string, zone?: string) {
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
 * Sets a slot's capacity (ops). `capacity` equal to the places booked closes the slot to
 * new bookings; raising it reopens it. Never below the places already booked.
 */
export async function updateSlotCapacity(id: string, capacity: number, actor: SlotActor, req?: Pick<Request, "id">) {
  return db.transaction(async (tx) => {
    const [slot] = await tx
      .select({ capacity: slotsTable.capacity, booked: slotsTable.booked })
      .from(slotsTable)
      .where(eq(slotsTable.id, Number(id)))
      .for("update");
    if (!slot) throw notFound();
    if (capacity < slot.booked) {
      throw new ApiHttpError(409, "conflict", "The capacity cannot be below the places already booked.", {
        reason: "capacity_below_booked",
        booked: slot.booked,
      });
    }
    await tx
      .update(slotsTable)
      .set({ capacity })
      .where(eq(slotsTable.id, Number(id)));
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "slot.update",
        entityType: "slot",
        entityId: id,
        summary: { capacityBefore: slot.capacity, capacityAfter: capacity, booked: slot.booked },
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
