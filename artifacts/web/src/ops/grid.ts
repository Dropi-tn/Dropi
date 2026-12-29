import type { ParcelSize, PriceCell, WeightBracket } from "@workspace/api-client-react";

// Price grid of the ops editor (#141): zone × zone × size × weight bracket (#466), edited in TND with up to
// three decimals and sent to the API in integer millimes (1 TND = 1000, ADR 0006).
// Pure functions, no React, so they are unit-tested on their own.

export const SIZES = ["small", "medium", "large"] as const satisfies readonly ParcelSize[];
export const WEIGHTS = ["w2", "w5", "w10", "w20"] as const satisfies readonly WeightBracket[];

/** The API's ceiling for one price (`PriceCell.amountMillimes` maximum). */
export const MAX_MILLIMES = 10_000_000;

/** Without a weight, the key is the lightest bracket's (`w2`). */
export const cellKey = (from: string, to: string, size: ParcelSize, weight: WeightBracket = "w2") =>
  `${from}|${to}|${size}|${weight}`;

/** 7500 -> "7.500" (always three decimals, as prices are shown in Tunisia). */
export function formatTnd(millimes: number): string {
  const whole = Math.floor(millimes / 1000);
  return `${whole}.${String(millimes % 1000).padStart(3, "0")}`;
}

/**
 * "7.5", "7,500" or "12" -> millimes; "" -> null (no price: the route is not
 * served); anything else -> "invalid". Integer arithmetic only, no float rounding.
 */
export function parseTnd(text: string): number | null | "invalid" {
  const value = text.trim().replace(",", ".");
  if (value === "") return null;
  if (!/^\d{1,5}(\.\d{1,3})?$/.test(value)) return "invalid";
  const [whole, decimals = ""] = value.split(".");
  const millimes = Number(whole) * 1000 + Number(decimals.padEnd(3, "0"));
  return millimes > MAX_MILLIMES ? "invalid" : millimes;
}

/** The text of every cell of a table, keyed by `cellKey`. */
export function toTexts(cells: readonly PriceCell[]): Map<string, string> {
  return new Map(cells.map((c) => [cellKey(c.from, c.to, c.size, c.weightBracket), formatTnd(c.amountMillimes)]));
}

/** The cells to send, or the keys of the cells that are not valid prices. */
export function toCells(texts: ReadonlyMap<string, string>): { cells: PriceCell[]; invalid: string[] } {
  const cells: PriceCell[] = [];
  const invalid: string[] = [];
  for (const [key, text] of texts) {
    const amount = parseTnd(text);
    if (amount === "invalid") invalid.push(key);
    else if (amount !== null) {
      const [from, to, size, weightBracket] = key.split("|") as [string, string, ParcelSize, WeightBracket];
      cells.push({ from, to, size, weightBracket, amountMillimes: amount });
    }
  }
  return { cells, invalid };
}

/** True when the edited texts would send different cells than `saved`. */
export function isDirty(texts: ReadonlyMap<string, string>, saved: readonly PriceCell[]): boolean {
  const { cells, invalid } = toCells(texts);
  return invalid.length > 0 || diffCells(saved, cells).length > 0;
}

export type Change = {
  from: string;
  to: string;
  size: ParcelSize;
  weightBracket: WeightBracket;
  before: number | null;
  after: number | null;
};

/** Cells added, removed or repriced from `before` to `after`, in a stable order. */
export function diffCells(before: readonly PriceCell[], after: readonly PriceCell[]): Change[] {
  const old = new Map(before.map((c) => [cellKey(c.from, c.to, c.size, c.weightBracket), c]));
  const next = new Map(after.map((c) => [cellKey(c.from, c.to, c.size, c.weightBracket), c]));
  const changes: Change[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key);
    const b = next.get(key);
    if (a?.amountMillimes === b?.amountMillimes) continue;
    const { from, to, size, weightBracket } = (b ?? a)!;
    changes.push({ from, to, size, weightBracket, before: a?.amountMillimes ?? null, after: b?.amountMillimes ?? null });
  }
  const order = (c: Change) => `${c.from}|${c.to}|${SIZES.indexOf(c.size)}|${WEIGHTS.indexOf(c.weightBracket)}`;
  return changes.sort((x, y) => order(x).localeCompare(order(y)));
}

/** Zone codes for the grid axes: the active zones in their order, then codes only the table uses. */
export function axisCodes(activeZones: readonly string[], cells: readonly PriceCell[]): string[] {
  const extra = new Set<string>();
  for (const c of cells) for (const code of [c.from, c.to]) if (!activeZones.includes(code)) extra.add(code);
  return [...activeZones, ...[...extra].sort()];
}

export type MissingCell = { from: string; to: string; size: ParcelSize; weightBracket: WeightBracket };

/**
 * The cells a grid lacks to be activated (#466): every route that has at least one
 * price needs one for each size × weight bracket. Same rule as the API's 409
 * `incomplete`, so ops see it before they try. In route, size, weight order.
 */
export function missingCells(cells: readonly PriceCell[]): MissingCell[] {
  const have = new Set(cells.map((c) => cellKey(c.from, c.to, c.size, c.weightBracket)));
  const routes = [...new Set(cells.map((c) => `${c.from}|${c.to}`))].sort();
  const missing: MissingCell[] = [];
  for (const route of routes) {
    const [from, to] = route.split("|") as [string, string];
    for (const size of SIZES)
      for (const weightBracket of WEIGHTS)
        if (!have.has(cellKey(from, to, size, weightBracket))) missing.push({ from, to, size, weightBracket });
  }
  return missing;
}
