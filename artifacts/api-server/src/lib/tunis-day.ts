// Calendar days in Tunis (Africa/Tunis, UTC+1, no daylight saving since 2009), shared by
// the catalog routes and the pickup slots.

export const TUNIS_TZ = "Africa/Tunis";

/** YYYY-MM-DD of `now` in Africa/Tunis. */
export function tunisToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TUNIS_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** `day` plus `days`, as YYYY-MM-DD; null when `day` is not a real calendar date. */
export function addDays(day: string, days: number): string | null {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) return null;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
