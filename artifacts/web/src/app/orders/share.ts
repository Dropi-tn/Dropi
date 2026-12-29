// Sharing the recipient's link and code (ADR 0024): no SMS in the pilot, the sender
// forwards them. Pure helpers, unit-tested; the panel is ShareWithRecipient.tsx.
import type { Order } from "@workspace/api-client-react";

/** Before the parcel reaches the recipient (same list as the API's share endpoint). */
export const canShare = (status: Order["status"]) =>
  status === "booked" ||
  status === "assigned" ||
  status === "picked_up" ||
  status === "in_transit" ||
  status === "failed_attempt";

/** The tracking page on this site: `${origin}/t/${token}`. */
export const trackingLink = (origin: string, token: string) => `${origin.replace(/\/+$/, "")}/t/${encodeURIComponent(token)}`;

/** WhatsApp click-to-chat on the recipient's number (E.164 without "+"), with the message prefilled. */
export function whatsappLink(recipientPhoneE164: string, message: string): string {
  const digits = recipientPhoneE164.replace(/\D/g, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
