import { and, eq, isNull, sql } from "drizzle-orm";
import {
  addressesTable,
  db,
  priceTablesTable,
  pricesTable,
  quotesTable,
  slotsTable,
  zonesTable,
  DEFAULT_WEIGHT_BRACKET,
  type ParcelSize,
  type WeightBracket,
} from "@workspace/db";
import { ApiHttpError } from "../api-error";
import type { Flags } from "../flags";

// Price quotes (#146, epic #11). The price is computed here, from the active price
// table, never taken from the client; the quote is stored with an expiry so booking
// (#147) can check that the customer books the price they saw (getValidQuote).
// Nothing is reserved: the slot is only checked, booking re-checks capacity.
//
// The quote rows hold no personal data of their own (ids and amounts only).

/** A quote can be booked for this long after it is created. */
export const QUOTE_TTL_MS = 30 * 60_000;

export type Side = { addressId?: string; zoneCode?: string };
export type CreateQuoteFields = {
  pickup: Side;
  delivery: Side;
  size: ParcelSize;
  /** Absent = `w2` (up to 2 kg) for clients that don't ask for the weight yet (ADR 0025). */
  weightBracket?: WeightBracket;
  slotId?: string;
};

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const outOfArea = (side: "pickup" | "delivery" | "route") =>
  new ApiHttpError(400, "out_of_area", "Dropi does not deliver there yet.", { side });

type Zone = { id: string; code: string };

/** The zone of one side, or an error: a foreign or deleted address is 404, an unserved zone `out_of_area`. */
async function zoneOf(userId: string, side: Side, name: "pickup" | "delivery", pilotCities: string[]): Promise<Zone> {
  let zone: { id: string; code: string; active: boolean } | undefined;
  if (side.addressId !== undefined) {
    const [row] = await db
      .select({ id: zonesTable.id, code: zonesTable.code, active: zonesTable.active, addressId: addressesTable.id })
      .from(addressesTable)
      .leftJoin(zonesTable, eq(zonesTable.id, addressesTable.zoneId))
      .where(and(eq(addressesTable.id, side.addressId), eq(addressesTable.userId, userId), isNull(addressesTable.deletedAt)));
    if (!row) throw new ApiHttpError(404, "not_found", "Not found.");
    zone = row.id === null ? undefined : { id: row.id, code: row.code!, active: row.active! };
  } else {
    [zone] = await db
      .select({ id: zonesTable.id, code: zonesTable.code, active: zonesTable.active })
      .from(zonesTable)
      .where(eq(zonesTable.code, side.zoneCode!));
  }
  if (!zone || !zone.active || !pilotCities.includes(zone.code)) throw outOfArea(name);
  return { id: zone.id, code: zone.code };
}

async function checkSlot(slotId: string, pickupZoneId: string, now: Date) {
  const [slot] = await db
    .select({
      zoneId: slotsTable.zoneId,
      startsAt: slotsTable.startsAt,
      remaining: sql<number>`${slotsTable.capacity} - ${slotsTable.booked}`.mapWith(Number),
    })
    .from(slotsTable)
    .where(eq(slotsTable.id, Number(slotId)));
  // Unknown, another zone's, or already started: the client must pick another slot.
  if (!slot || slot.zoneId !== pickupZoneId || slot.startsAt <= now) throw invalid(["slotId"]);
  if (slot.remaining <= 0) throw new ApiHttpError(409, "conflict", "This pickup slot is full.", { reason: "slot_full" });
}

/** Prices a delivery and stores the quote. `flags` is the current snapshot (booking must be on). */
export async function createQuote(userId: string, input: CreateQuoteFields, flags: Flags, now = new Date()) {
  if (!flags.booking) throw new ApiHttpError(403, "forbidden", "Booking is not open yet.", { reason: "booking_disabled" });
  const from = await zoneOf(userId, input.pickup, "pickup", flags.pilot_cities);
  const to = await zoneOf(userId, input.delivery, "delivery", flags.pilot_cities);

  const [table] = await db
    .select({ id: priceTablesTable.id })
    .from(priceTablesTable)
    .where(eq(priceTablesTable.status, "active"));
  if (!table) throw new ApiHttpError(503, "unavailable", "Prices are not available right now. Please try again later.");
  const weightBracket = input.weightBracket ?? DEFAULT_WEIGHT_BRACKET;
  // The cell for this weight; a table without weight brackets (w2 cells only) prices
  // every weight the same (ADR 0025, #466).
  const cells = await db
    .select({ amount: pricesTable.amountMillimes, weightBracket: pricesTable.weightBracket })
    .from(pricesTable)
    .where(
      and(
        eq(pricesTable.priceTableId, table.id),
        eq(pricesTable.fromZoneId, from.id),
        eq(pricesTable.toZoneId, to.id),
        eq(pricesTable.size, input.size),
      ),
    );
  const weightAgnostic = cells.length > 0 && cells.every((c) => c.weightBracket === DEFAULT_WEIGHT_BRACKET);
  const price = cells.find((c) => c.weightBracket === weightBracket) ?? (weightAgnostic ? cells[0] : undefined);
  if (!price) throw outOfArea("route");

  if (input.slotId !== undefined) await checkSlot(input.slotId, from.id, now);

  const deliveryFee = price.amount;
  const [quote] = await db
    .insert(quotesTable)
    .values({
      userId,
      priceTableId: table.id,
      fromZoneId: from.id,
      toZoneId: to.id,
      pickupAddressId: input.pickup.addressId ?? null,
      deliveryAddressId: input.delivery.addressId ?? null,
      slotId: input.slotId === undefined ? null : Number(input.slotId),
      size: input.size,
      weightBracket,
      deliveryFeeMillimes: deliveryFee,
      totalMillimes: deliveryFee,
      createdAt: now,
      expiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
    })
    .returning();
  return {
    id: quote.id,
    pickupZoneCode: from.code,
    deliveryZoneCode: to.code,
    pickupAddressId: quote.pickupAddressId,
    deliveryAddressId: quote.deliveryAddressId,
    size: quote.size,
    weightBracket: quote.weightBracket,
    slotId: quote.slotId === null ? null : String(quote.slotId),
    lines: [{ kind: "delivery_fee", amountMillimes: quote.deliveryFeeMillimes }],
    totalMillimes: quote.totalMillimes,
    expiresAt: quote.expiresAt,
    createdAt: quote.createdAt,
  };
}

/**
 * The user's quote if it can still be booked (#147): null when it is not theirs or
 * does not exist (answer 404), 409 `conflict` with `reason: quote_expired` once expired.
 */
export async function getValidQuote(userId: string, quoteId: string, now = new Date()) {
  const [quote] = await db
    .select()
    .from(quotesTable)
    .where(and(eq(quotesTable.id, quoteId), eq(quotesTable.userId, userId)));
  if (!quote) return null;
  if (quote.expiresAt <= now) {
    throw new ApiHttpError(409, "conflict", "This price has expired. Please get a new quote.", { reason: "quote_expired" });
  }
  return quote;
}
