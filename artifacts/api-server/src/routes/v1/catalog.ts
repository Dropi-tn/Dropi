import { Router, type IRouter } from "express";
import { and, asc, eq, gt, gte, lt, sql } from "drizzle-orm";
import { ListSlotsQueryParams, ListSlotsResponse, ListZonesResponse } from "@workspace/api-zod";
import { db, slotsTable, zonesTable } from "@workspace/db";
import { ApiHttpError, notFound } from "../../lib/api-error";

// Public reference data for booking (#139): zones and pickup slots. No personal
// data, so responses may be cached by browsers and Hosting's CDN, overriding the
// /v1 default `private, no-store`. Booking re-checks capacity (#99 constraint).

const router: IRouter = Router();

export const ZONES_CACHE = "public, max-age=300";
export const SLOTS_CACHE = "public, max-age=30";
export const SLOTS_DAYS_AHEAD = 60;
const TZ = "Africa/Tunis";

const validationFailed = (details: Record<string, unknown>) =>
  new ApiHttpError(400, "validation_failed", "Please check the request.", details);

/** YYYY-MM-DD of `now` in Africa/Tunis. */
export function tunisToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** `day` plus `days`, as YYYY-MM-DD; null when `day` is not a real calendar date. */
export function addDays(day: string, days: number): string | null {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

router.get("/zones", async (_req, res) => {
  const rows = await db
    .select({
      code: zonesTable.code,
      fr: zonesTable.nameFr,
      ar: zonesTable.nameAr,
      en: zonesTable.nameEn,
      governorates: zonesTable.governorates,
    })
    .from(zonesTable)
    .where(eq(zonesTable.active, true))
    .orderBy(asc(zonesTable.sortOrder), asc(zonesTable.code));
  res.set("Cache-Control", ZONES_CACHE);
  res.json(
    ListZonesResponse.parse({
      items: rows.map(({ code, fr, ar, en, governorates }) => ({ code, name: { fr, ar, en }, governorates })),
    }),
  );
});

router.get("/slots", async (req, res) => {
  const parsed = ListSlotsQueryParams.safeParse(req.query);
  if (!parsed.success) throw validationFailed({ query: parsed.error.issues.map((i) => i.path.join(".")) });
  const { zone, date } = parsed.data;
  const today = tunisToday();
  const next = addDays(date, 1);
  const last = addDays(today, SLOTS_DAYS_AHEAD)!;
  if (!next || date < today || date > last) throw validationFailed({ query: ["date"], from: today, to: last });

  const [z] = await db
    .select({ id: zonesTable.id })
    .from(zonesTable)
    .where(and(eq(zonesTable.code, zone), eq(zonesTable.active, true)));
  if (!z) throw notFound("Unknown zone.");

  // Day boundaries in Tunis local time.
  const dayStart = sql`(${date}::date)::timestamp at time zone ${TZ}`;
  const dayEnd = sql`(${next}::date)::timestamp at time zone ${TZ}`;
  const rows = await db
    .select({
      id: slotsTable.id,
      startsAt: slotsTable.startsAt,
      endsAt: slotsTable.endsAt,
      remaining: sql<number>`${slotsTable.capacity} - ${slotsTable.booked}`.mapWith(Number),
    })
    .from(slotsTable)
    .where(
      and(
        eq(slotsTable.zoneId, z.id),
        gte(slotsTable.startsAt, dayStart),
        lt(slotsTable.startsAt, dayEnd),
        gt(slotsTable.startsAt, sql`now()`),
      ),
    )
    .orderBy(asc(slotsTable.startsAt));
  res.set("Cache-Control", SLOTS_CACHE);
  res.json(ListSlotsResponse.parse({ items: rows.map((r) => ({ ...r, id: String(r.id) })) }));
});

export default router;
