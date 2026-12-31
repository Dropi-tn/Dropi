// Calendar days as YYYY-MM-DD strings (Tunis business days), shared by the console's
// period pickers (#605). UTC arithmetic only: no time zone or DST in a day count.

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

/** `day` moved by `n` days. */
export const addDaysTo = (day: string, n: number) => new Date(toUtc(day) + n * 86_400_000).toISOString().slice(0, 10);

/** A real calendar day: Date.UTC rolls 2026-13-01 over, so it must read back the same. */
export const isRealDay = (day: string) => DAY.test(day) && addDaysTo(day, 0) === day;
