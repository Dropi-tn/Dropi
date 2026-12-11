import type { ParcelSize, PriceCell } from "@workspace/api-client-react";

// Price grid of the ops editor (#141): zone × zone × size, edited in TND with up to
// three decimals and sent to the API in integer millimes (1 TND = 1000, ADR 0006).
// Pure functions, no React, so they are unit-tested on their own.

export const SIZES = ["small", "medium", "large"] as const satisfies readonly ParcelSize[];

/** The API's ceiling for one price (`PriceCell.amountMillimes` maximum). */
export const MAX_MILLIMES = 10_000_000;

export const cellKey = (from: string, to: string, size: ParcelSize) => `${from}|${to}|${size}`;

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
  return new Map(cells.map((c) => [cellKey(c.from, c.to, c.size), formatTnd(c.amountMillimes)]));
}

/** The cells to send, or the keys of the cells that are not valid prices. */
export function toCells(texts: ReadonlyMap<string, string>): { cells: PriceCell[]; invalid: string[] } {
  const cells: PriceCell[] = [];
  const invalid: string[] = [];
  for (const [key, text] of texts) {
    const amount = parseTnd(text);
    if (amount === "invalid") invalid.push(key);
    else if (amount !== null) {
      const [from, to, size] = key.split("|") as [string, string, ParcelSize];
      cells.push({ from, to, size, amountMillimes: amount });
    }
  }
  return { cells, invalid };
}

/** True when the edited texts would send different cells than `saved`. */
export function isDirty(texts: ReadonlyMap<string, string>, saved: readonly PriceCell[]): boolean {
  const { cells, invalid } = toCells(texts);
  return invalid.length > 0 || diffCells(saved, cells).length > 0;
}

export type Change = { from: string; to: string; size: ParcelSize; before: number | null; after: number | null };

/** Cells added, removed or repriced from `before` to `after`, in a stable order. */
export function diffCells(before: readonly PriceCell[], after: readonly PriceCell[]): Change[] {
  const old = new Map(before.map((c) => [cellKey(c.from, c.to, c.size), c]));
  const next = new Map(after.map((c) => [cellKey(c.from, c.to, c.size), c]));
  const changes: Change[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key);
    const b = next.get(key);
    if (a?.amountMillimes === b?.amountMillimes) continue;
    const { from, to, size } = (b ?? a)!;
    changes.push({ from, to, size, before: a?.amountMillimes ?? null, after: b?.amountMillimes ?? null });
  }
  const order = (c: Change) => `${c.from}|${c.to}|${SIZES.indexOf(c.size)}`;
  return changes.sort((x, y) => order(x).localeCompare(order(y)));
}

/** Zone codes for the grid axes: the active zones in their order, then codes only the table uses. */
export function axisCodes(activeZones: readonly string[], cells: readonly PriceCell[]): string[] {
  const extra = new Set<string>();
  for (const c of cells) for (const code of [c.from, c.to]) if (!activeZones.includes(code)) extra.add(code);
  return [...activeZones, ...[...extra].sort()];
}
