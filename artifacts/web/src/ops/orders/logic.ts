import type { OpsOrder, OrderStatus } from "@workspace/api-client-react";

// Pure helpers of the ops orders console (#159), unit-tested in logic.test.ts.

/**
 * Status changes ops may record (POST /v1/ops/orders/{id}/status, #158), from the
 * order lifecycle (#143, `lib/orders/transitions.ts` in the API): a display copy, the
 * API decides. Assigning a courier is a separate action (`/assignment`).
 */
export const OPS_MOVES: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  booked: ["cancelled"],
  assigned: ["picked_up", "booked", "cancelled"],
  picked_up: ["in_transit"],
  in_transit: ["delivered", "failed_attempt"],
  failed_attempt: ["in_transit", "returned"],
  delivered: [],
  returned: [],
  cancelled: [],
};

/**
 * The moves offered for this order: after the last delivery attempt (#468), going back in
 * transit is refused by the API (409 `attempts_exhausted`), so only the return is offered.
 */
export function movesFor(order: Pick<OpsOrder, "status" | "deliveryAttempts" | "maxDeliveryAttempts">): readonly OrderStatus[] {
  const moves = OPS_MOVES[order.status];
  if (order.status !== "failed_attempt" || order.deliveryAttempts < order.maxDeliveryAttempts) return moves;
  return moves.filter((to) => to !== "in_transit");
}

/** A courier can be (re)assigned before pickup. */
export const canAssign = (status: OrderStatus) => status === "booked" || status === "assigned";

/**
 * Reason codes offered for each move (the API takes `^[a-z0-9_]{1,40}$`, never free
 * text, and stores it on the timeline and in the audit log). The first is the default.
 */
export const MOVE_REASONS: Readonly<Partial<Record<OrderStatus, readonly string[]>>> = {
  picked_up: ["courier_called"],
  in_transit: ["courier_called", "second_attempt"],
  delivered: ["courier_called", "recipient_confirmed"],
  failed_attempt: ["recipient_absent", "recipient_refused", "wrong_address", "recipient_unreachable"],
  returned: ["returned_to_sender"],
  booked: ["courier_unavailable", "ops_correction"],
  cancelled: ["customer_request", "ops_correction"],
};

export const ASSIGN_REASONS = ["dispatch", "courier_unavailable", "rebalance"] as const;

/**
 * Applies a refresh to the rows on screen **without reordering them** (the issue: no
 * auto-reorder while someone is reading): known orders are updated in place, keeping
 * the highest `version` (the API overlaps refreshes), and new ones go to the end.
 * `joins` decides which unknown orders are added (default: all): a refresh also brings
 * orders outside the filters (see `stillMatches`), and those must not appear.
 * Returns the rows and the ids that changed, to highlight them.
 */
export function mergeOrders(
  current: readonly OpsOrder[],
  incoming: readonly OpsOrder[],
  joins: (order: OpsOrder) => boolean = () => true,
) {
  const latest = new Map<string, OpsOrder>();
  for (const o of incoming) {
    const seen = latest.get(o.id);
    if (!seen || o.version > seen.version) latest.set(o.id, o);
  }
  const changed = new Set<string>();
  const rows = current.map((o) => {
    const next = latest.get(o.id);
    latest.delete(o.id);
    if (next && next.version > o.version) {
      changed.add(o.id);
      return next;
    }
    return o;
  });
  for (const o of latest.values()) {
    if (!joins(o)) continue;
    changed.add(o.id);
    rows.push(o);
  }
  return { rows, changed };
}

export type SortKey = "slot" | "status" | "code" | "updated";
export type SortDir = "ascending" | "descending";

const STATUS_ORDER: readonly OrderStatus[] = [
  "booked",
  "assigned",
  "picked_up",
  "in_transit",
  "failed_attempt",
  "delivered",
  "returned",
  "cancelled",
];

/** Sorted copy; ties keep their current order (Array.prototype.sort is stable). */
export function sortOrders(rows: readonly OpsOrder[], key: SortKey, dir: SortDir): OpsOrder[] {
  const value = (o: OpsOrder): string | number =>
    key === "slot"
      ? o.slot
        ? Date.parse(o.slot.startsAt)
        : Number.MAX_SAFE_INTEGER // no slot: last
      : key === "status"
        ? STATUS_ORDER.indexOf(o.status)
        : key === "code"
          ? o.publicCode
          : Date.parse(o.updatedAt);
  const sign = dir === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    return x < y ? -sign : x > y ? sign : 0;
  });
}

/**
 * The filters an order can leave while someone reads the list: its status, and its day when the
 * slot is moved (#154). A refresh asks the API without them, or an order that left would never
 * come back and its row would keep the old status (#632); this then tells which orders belong.
 */
export const stillMatches = (o: OpsOrder, filters: { status?: OrderStatus; date?: string }) =>
  (!filters.status || o.status === filters.status) &&
  (!filters.date || (o.slot !== null && tunisToday(new Date(o.slot.startsAt)) === filters.date));

/** An order code as typed or pasted (spaces around, any letter case), or null when it cannot be one (the API's pattern). */
export function readOrderCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9-]{6,20}$/.test(code) ? code : null;
}

/** The orders page showing this one order, whatever its day (#636). */
export const orderByCodePath = (code: string) => `/orders?code=${encodeURIComponent(code)}`;

/** Today in Tunis, YYYY-MM-DD: the default day filter. */
export const tunisToday = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tunis", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

/**
 * An order another console page (the Today list) asks the orders page to open (#626). Its id
 * travels in history state and is used once, like the support search handoff. Returns the id, or null.
 */
export type OrderHandoff = { openOrder: string };

export const orderHandoff = (id: string): OrderHandoff => ({ openOrder: id });

export function readOrderHandoff(state: unknown): string | null {
  if (typeof state !== "object" || state === null) return null;
  const id = (state as Partial<OrderHandoff>).openOrder;
  return typeof id === "string" && id ? id : null;
}
