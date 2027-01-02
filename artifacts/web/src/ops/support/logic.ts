import type { SupportSearchInput } from "@workspace/api-client-react";

/**
 * Read the support search box (#186): what a caller reads out is either an order code
 * (it has letters: "drp-7k3m9q") or a phone number (digits, maybe +216 / 00216, spaces).
 * The API normalises both; this only decides which field to send. Null when empty or
 * clearly neither.
 */
export function readSupportSearch(raw: string): SupportSearchInput | null {
  const text = raw.trim();
  if (!text) return null;
  if (/[a-z]/i.test(text)) return /^[a-z0-9-]{4,20}$/i.test(text) ? { code: text.toUpperCase() } : null;
  const digits = text.replace(/[\s.()-]/g, "");
  return /^(\+|00)?[0-9]{8,15}$/.test(digits) ? { phone: digits } : null;
}

/**
 * A search handed to the support page by another console page (the Today search box).
 * It travels in the browser's history state, never in the URL, so a phone number is
 * not kept in addresses, logs or the Referer. Returns the text, or null.
 */
export type SupportHandoff = { supportQuery: string };

export const supportHandoff = (text: string): SupportHandoff => ({ supportQuery: text.trim() });

export function readSupportHandoff(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const q = (state as Partial<SupportHandoff>).supportQuery;
  return typeof q === "string" && q.trim() && q.length <= 64 ? q.trim() : null;
}
