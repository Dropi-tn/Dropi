import type { OrderPayer } from "@workspace/api-client-react";

// Pure helpers of the booking flow (#151), unit-tested in logic.test.ts.

/** Steps in order (docs/ux/booking-flow.md; names match the analytics dictionary, #187). */
export const STEPS = ["addresses", "size", "slot", "payer", "confirm"] as const;
export type Step = (typeof STEPS)[number];

/** The step named in /app/book/<step> (#502), or null if it names none. */
export const stepOf = (name: string | undefined): Step | null => STEPS.find((s) => s === name) ?? null;

/**
 * Where a link to a step lands (#502): that step when every step before it is done, else
 * the first one that isn't. A reload empties the draft, so it lands on the first step.
 */
export function reachableStep(wanted: Step | null, done: Record<Exclude<Step, "confirm">, boolean>): Step {
  const firstMissing = STEPS.find((s) => s !== "confirm" && !done[s]) ?? "confirm";
  if (!wanted) return "addresses";
  return STEPS.indexOf(wanted) <= STEPS.indexOf(firstMissing) ? wanted : firstMissing;
}

/**
 * One Idempotency-Key per distinct request body (ADR 0006): a retry of the same body
 * (double tap, lost connection) reuses the key, so at most one order is created; a
 * changed body (new quote, other slot) gets a new key, never a stored refusal.
 */
export function createKeyRing(newKey: () => string = () => crypto.randomUUID()) {
  let last: { body: string; key: string } | null = null;
  return (body: unknown): string => {
    const json = JSON.stringify(body);
    if (last?.body !== json) last = { body: json, key: newKey() };
    return last.key;
  };
}

/**
 * Parses an amount typed in dinars ("85", "85,5", "85.500", " 1 200 ") into integer
 * millimes; null if it isn't a positive amount with at most 3 decimals.
 */
export function parseDinars(text: string): number | null {
  const clean = text.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(clean)) return null;
  const [whole, frac = ""] = clean.split(".");
  const millimes = Number(whole) * 1000 + Number(frac.padEnd(3, "0"));
  return millimes > 0 ? millimes : null;
}

/**
 * Who pays what, for display before the order exists (ADR 0025): one amount per person.
 * The server computes what is really collected (`pickupFeeMillimes`, `amountDueMillimes`).
 */
export const amountsFor = (payer: OrderPayer, priceMillimes: number, goodsMillimes: number) => ({
  sender: payer === "sender" ? priceMillimes : 0,
  recipient: goodsMillimes + (payer === "recipient" ? priceMillimes : 0),
});

/** The next `count` days in Tunis time, as YYYY-MM-DD, starting today. */
export function tunisDays(now: Date, count = 7): string[] {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis", year: "numeric", month: "2-digit", day: "2-digit" });
  const days: string[] = [];
  for (let i = 0; days.length < count; i++) {
    const day = fmt.format(new Date(now.getTime() + i * 86_400_000));
    if (!days.includes(day)) days.push(day);
  }
  return days;
}

/** A Tunis calendar day at noon UTC: safe to format as a date in any time zone near Tunisia. */
export const dayAsDate = (day: string) => new Date(`${day}T12:00:00Z`);

/** The quote can't be used any more (the server allows 30 minutes); a minute of margin. */
export const quoteStale = (expiresAt: string, now = Date.now()) => new Date(expiresAt).getTime() - 60_000 <= now;

/**
 * The alert when every size answers `out_of_area` (#467 review). From 2 kg up, the
 * route may be served while this weight isn't priced (an active table with `w2` cells
 * only, or a route left out), so the alert names the weight instead of saying the
 * route isn't served.
 */
export const allSizesNotServedMessage = (bracket: string) =>
  bracket === "w2" ? ("book.notServed" as const) : ("book.weight.notServed" as const);

/**
 * The pickup the booking starts from (#562): the sender's own address, the first one they saved
 * (the profile setup's), when Dropi serves its zone; else the oldest one it serves. The list
 * comes newest first. Null when none is served: the sender then chooses or adds one.
 */
export function defaultPickup(newestFirst: ReadonlyArray<{ id: string; zoneCode: string | null }>): string | null {
  for (let i = newestFirst.length - 1; i >= 0; i--) if (newestFirst[i].zoneCode) return newestFirst[i].id;
  return null;
}
