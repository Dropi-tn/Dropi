// "Send again to this recipient" (#622): a finished order hands its id to the booking in
// history state, never the recipient's details and never in the URL (#502). The booking
// reads them again from the sender's own order.

type AgainState = { bookAgain: string };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const againState = (orderId: string): AgainState => ({ bookAgain: orderId });

export function readAgain(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const id = (state as Partial<AgainState>).bookAgain;
  return typeof id === "string" && UUID.test(id) ? id : null;
}
