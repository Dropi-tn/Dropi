import type { Anomaly, AnomalyType } from "@workspace/api-client-react";

// Pure rules of the anomaly report page (#597, API #397): no DOM, unit-tested.

/** The kinds, most serious first: the order the API answers in and the page shows. */
export const ANOMALY_TYPES: readonly AnomalyType[] = [
  "cash_shortfall",
  "cash_not_collected",
  "courier_failure_rate",
  "repeated_failed_attempts",
];

/** The longest period the API takes (`from`..`to`, both included). */
export const MAX_PERIOD_DAYS = 31;
/** The default period: the last 7 days, today included. */
export const DEFAULT_PERIOD_DAYS = 7;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toUtc = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));

/** `day` (YYYY-MM-DD) moved by `n` days, as YYYY-MM-DD. */
export const addDays = (day: string, n: number) => new Date(toUtc(day) + n * 86_400_000).toISOString().slice(0, 10);

/** Days in `from`..`to`, both included (1 for one day). */
export const periodDays = (from: string, to: string) => Math.round((toUtc(to) - toUtc(from)) / 86_400_000) + 1;

export type Period = { from: string; to: string };
export type PeriodError = "invalid" | "order" | "future" | "tooLong";

/** The period from the URL (`?from=&to=`), the last 7 days by default. */
export function periodFromSearch(search: string, today: string): Period {
  const params = new URLSearchParams(search);
  return {
    from: params.get("from") ?? addDays(today, -(DEFAULT_PERIOD_DAYS - 1)),
    to: params.get("to") ?? today,
  };
}

/** Why the API would refuse this period, or null: checked before any request. */
export function periodError({ from, to }: Period, today: string): PeriodError | null {
  // A real calendar day: Date.UTC rolls 2026-13-01 over, so it must read back the same.
  const real = (day: string) => DAY.test(day) && addDays(day, 0) === day;
  if (!real(from) || !real(to)) return "invalid";
  if (from > to) return "order";
  if (to > today) return "future";
  if (periodDays(from, to) > MAX_PERIOD_DAYS) return "tooLong";
  return null;
}

/** The anomalies grouped by kind, in ANOMALY_TYPES order; kinds with none are left out. */
export function groupByType(items: readonly Anomaly[]): { type: AnomalyType; items: Anomaly[] }[] {
  return ANOMALY_TYPES.map((type) => ({ type, items: items.filter((i) => i.type === type) })).filter((g) => g.items.length > 0);
}
