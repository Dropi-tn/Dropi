import type { OpsShop } from "@workspace/api-client-react";
import { addDaysTo, isRealDay } from "../days";

// Pure rules of the shop payouts pages (#605, API #192): no DOM, unit-tested.

/** The longest statement the API takes (`from`..`to`). */
export const MAX_STATEMENT_DAYS = 366;
/** The largest payout the API takes, in millimes (1,000,000 DT). */
export const MAX_PAYOUT_MILLIMES = 1_000_000_000;

/** Ledger journal kinds that can touch a shop's account, with a label; others show their code. */
export const STATEMENT_KINDS = [
  "cod_collected",
  "fee_collected",
  "return_fee",
  "reversal",
  "cod_remitted",
  "shop_payout",
] as const;
export type StatementKind = (typeof STATEMENT_KINDS)[number];
export const isStatementKind = (kind: string): kind is StatementKind => (STATEMENT_KINDS as readonly string[]).includes(kind);

/** Shops owed money first (most owed first), then the others by name, as the API sorts them. */
export function byOwed(shops: readonly OpsShop[]): OpsShop[] {
  return [...shops].sort((a, b) => b.owedMillimes - a.owedMillimes || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The statement period from the URL, the current month (Tunis) up to today by default. */
export function statementPeriod(search: string, today: string): { from: string; to: string } {
  const params = new URLSearchParams(search);
  return { from: params.get("from") ?? `${today.slice(0, 8)}01`, to: params.get("to") ?? today };
}

export type PeriodError = "invalid" | "order" | "future" | "tooLong";

/** Why the API would refuse this statement period, or null. */
export function statementPeriodError({ from, to }: { from: string; to: string }, today: string): PeriodError | null {
  if (!isRealDay(from) || !isRealDay(to)) return "invalid";
  if (from > to) return "order";
  if (to > today) return "future";
  if (addDaysTo(from, MAX_STATEMENT_DAYS) < to) return "tooLong";
  return null;
}

/** A payout typed in dinars ("250", "250,5", "1250.750") -> millimes; null when not a valid amount above 0. */
export function parsePayout(text: string): number | null {
  const value = text.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(value)) return null;
  const [whole, decimals = ""] = value.split(".");
  const millimes = Number(whole) * 1000 + Number(decimals.padEnd(3, "0"));
  return millimes >= 1 && millimes <= MAX_PAYOUT_MILLIMES ? millimes : null;
}

/** A bank transfer or receipt reference, as the API accepts it (no personal data). */
export const isPayoutReference = (text: string) => /^[A-Za-z0-9._/-]{1,64}$/.test(text.trim());
