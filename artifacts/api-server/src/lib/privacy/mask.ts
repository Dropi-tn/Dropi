import type { AddressSnapshot } from "@workspace/db";

// Masked personal data for staff screens (#104). Ops lists show enough to tell
// orders apart and plan routes; the full name, phone and street need an audited
// reveal (lib/privacy/reveal.ts). Pure functions: no database, no logging.

/** "+21698765432" → "+216 •• ••• 432" (Tunisian country code and the last 3 digits). */
export function maskPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  if (digits.length < 7) return "•••";
  // Tunisian numbers keep their country code; others show none (it can identify a person abroad).
  const country = e164.startsWith("+216") ? "+216" : "+•••";
  return `${country} •• ••• ${digits.slice(-3)}`;
}

/** "Leila Ben Ali" → "L. B. A." (initials only). */
export function maskName(name: string): string {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${[...part][0]!.toUpperCase()}.`);
  return initials.length > 0 ? initials.join(" ") : "•";
}

export type MaskedAddress = {
  governorate: string;
  delegation: string | null;
  area: string | null;
  recipientName: string;
  recipientPhone: string;
};

/** What a staff list may show of an address snapshot: no street, landmark or coordinates. */
export function maskAddress(snapshot: AddressSnapshot): MaskedAddress {
  return {
    governorate: snapshot.governorate,
    delegation: snapshot.delegation ?? null,
    area: snapshot.area ?? null,
    recipientName: maskName(snapshot.recipientName),
    recipientPhone: maskPhone(snapshot.recipientPhoneE164),
  };
}
