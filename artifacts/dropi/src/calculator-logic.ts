// Time calculator rules (#125, spec approved in #123): pure functions, no DOM, so they
// can be checked in isolation. The server recomputes the hours (#122) with the same
// formula; the page only shows them.

export type Method = "post" | "louage" | "friend" | "other";

export type Answers = {
  method: Method;
  parcelsPerYear: number;
  senderTripMinutes: number;
  waitingMinutes: number;
  recipientMoves: boolean;
  recipientTripMinutes: number;
};

export const DEFAULTS: Answers = {
  method: "post",
  parcelsPerYear: 6,
  senderTripMinutes: 40,
  waitingMinutes: 20,
  recipientMoves: true,
  recipientTripMinutes: 40,
};

export const LIMITS = {
  parcelsPerYear: { min: 0, max: 200 },
  senderTripMinutes: { min: 0, max: 300 },
  waitingMinutes: { min: 0, max: 300 },
  recipientTripMinutes: { min: 0, max: 300 },
} as const;

export type NumberField = keyof typeof LIMITS;

/** A typed value brought into range: empty → minimum, decimals rounded, outside → the limit. */
export function clampValue(raw: string, field: NumberField): { value: number; adjusted: boolean } {
  const { min, max } = LIMITS[field];
  const trimmed = raw.trim();
  const parsed = Number(trimmed.replace(",", "."));
  if (trimmed === "" || !Number.isFinite(parsed)) return { value: min, adjusted: true };
  const value = Math.min(max, Math.max(min, Math.round(parsed)));
  return { value, adjusted: value !== parsed };
}

export type Result = {
  senderMinutesPerParcel: number;
  recipientMinutesPerParcel: number;
  senderHours: number;
  recipientHours: number;
  hoursPerYear: number;
  senderTrips: number;
  recipientTrips: number;
};

const oneDecimal = (n: number) => Math.round(n * 10) / 10;

/** Same formula as the API's calculatorHours() (#122): parcels × (trip + wait + recipient trip) ÷ 60, 1 decimal. */
export function compute(a: Answers): Result {
  const senderMinutesPerParcel = a.senderTripMinutes + a.waitingMinutes;
  const recipientMinutesPerParcel = a.recipientMoves ? a.recipientTripMinutes : 0;
  return {
    senderMinutesPerParcel,
    recipientMinutesPerParcel,
    senderHours: oneDecimal((a.parcelsPerYear * senderMinutesPerParcel) / 60),
    recipientHours: oneDecimal((a.parcelsPerYear * recipientMinutesPerParcel) / 60),
    hoursPerYear: oneDecimal((a.parcelsPerYear * (senderMinutesPerParcel + recipientMinutesPerParcel)) / 60),
    senderTrips: a.parcelsPerYear,
    recipientTrips: a.recipientMoves ? a.parcelsPerYear : 0,
  };
}

/** "10,0" in French, "10.0" in Arabic (Western digits, #134) and English. */
export const formatHours = (hours: number, lang: string): string => {
  const text = hours.toFixed(1);
  return lang === "fr" ? text.replace(".", ",") : text;
};

/** Fills `{name}` placeholders. */
export const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));

/** The `report` sent to POST /api/waitlist (CalculatorReport; hoursPerYear is recomputed by the server). */
export function reportOf(a: Answers, city: string) {
  return {
    method: a.method,
    parcelsPerYear: a.parcelsPerYear,
    senderTripMinutes: a.senderTripMinutes,
    waitingMinutes: a.waitingMinutes,
    recipientMoves: a.recipientMoves,
    ...(a.recipientMoves ? { recipientTripMinutes: a.recipientTripMinutes } : {}),
    hoursPerYear: compute(a).hoursPerYear,
    ...(city ? { city } : {}),
  };
}

export const isMethod = (value: string): value is Method => ["post", "louage", "friend", "other"].includes(value);
