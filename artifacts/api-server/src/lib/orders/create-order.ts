import { randomInt } from "node:crypto";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import {
  addressesTable,
  db,
  orderEventsTable,
  ordersTable,
  slotsTable,
  usersTable,
  zonesTable,
  type Address,
  type AddressSnapshot,
} from "@workspace/db";
import { normalizeTunisianPhone } from "../auth/phone";
import { ApiHttpError, notFound } from "../api-error";
import { isUniqueViolation } from "../db-errors";
import type { Flags } from "../flags";
import { enqueueOutbox } from "../outbox";
import { smsOutbox } from "../sms";
import { getValidQuote } from "../quotes";
import { TERMS_VERSION } from "../terms";
import { toOrderView } from "./view";

// Booking (#147, epic #11): turns the customer's quote into an order in ONE
// transaction. The price comes from the quote (computed server-side, #146), never
// from the client; the slot place is claimed with a guarded UPDATE, so a slot can
// never be overbooked; the addresses are copied, so later edits never change the
// order. The route requires an Idempotency-Key: a retried request gets the same order.
// The customer must have accepted the current terms of service (#150): the version is
// stored on the order, and an outdated one is refused before anything is reserved.

/** The recipient typed for this order (ADR 0025): copied into the order, never saved as an address. */
export type DropoffFields = {
  governorate: string;
  delegation?: string | null;
  area?: string | null;
  landmark: string;
  street?: string | null;
  pin?: { lat: number; lng: number } | null;
  recipientName: string;
  recipientPhone: string;
};

export type CreateOrderFields = {
  quoteId: string;
  pickupAddressId: string;
  /** Give exactly one of `dropoff` (current) and `deliveryAddressId` (deprecated, ADR 0025). */
  dropoff?: DropoffFields;
  deliveryAddressId?: string;
  slotId: string;
  codMillimes?: number;
  /** Who pays the delivery (ADR 0025); absent = `sender`. */
  payer?: "sender" | "recipient";
  termsVersion: string;
};

const conflict = (reason: string, message: string) => new ApiHttpError(409, "conflict", message, { reason });
const outOfArea = (side: "pickup" | "delivery") =>
  new ApiHttpError(400, "out_of_area", "Dropi does not deliver there yet.", { side });

// Unambiguous on the phone and on a label: no 0/O, 1/I/L.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const newPublicCode = (): string =>
  `DRP-${Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("")}`;

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });

/** A saved address as it is now; the contact defaults to the account holder (ADR 0025). */
const snapshotOf = (a: Address, contact: { name: string; phoneE164: string }): AddressSnapshot => ({
  governorate: a.governorate,
  delegation: a.delegation,
  area: a.area,
  landmark: a.landmark,
  street: a.street,
  lat: a.lat,
  lng: a.lng,
  recipientName: a.recipientName ?? contact.name,
  recipientPhoneE164: a.recipientPhoneE164 ?? contact.phoneE164,
});

const optionalText = (value: string | null | undefined) => (value?.trim() ? value.trim() : null);

/** The typed recipient as an order snapshot, or a 400 naming the bad fields. */
function dropoffSnapshot(d: DropoffFields): AddressSnapshot {
  const bad: string[] = [];
  const governorate = d.governorate.trim();
  const landmark = d.landmark.trim();
  const recipientName = d.recipientName.trim();
  const phone = normalizeTunisianPhone(d.recipientPhone);
  if (!governorate) bad.push("dropoff.governorate");
  if (!landmark) bad.push("dropoff.landmark");
  if (!recipientName) bad.push("dropoff.recipientName");
  if (!phone) bad.push("dropoff.recipientPhone");
  if (bad.length > 0) throw invalid(bad);
  return {
    governorate,
    delegation: optionalText(d.delegation),
    area: optionalText(d.area),
    landmark,
    street: optionalText(d.street),
    lat: d.pin?.lat ?? null,
    lng: d.pin?.lng ?? null,
    recipientName,
    recipientPhoneE164: phone!,
  };
}

export async function createOrder(userId: string, input: CreateOrderFields, flags: Flags, now = new Date()) {
  if (!flags.booking) {
    throw new ApiHttpError(503, "unavailable", "Booking is not open yet.", { reason: "booking_disabled" });
  }
  // Cash-on-delivery cap (decision #52 item 7, setting `max_cod_millimes`).
  if ((input.codMillimes ?? 0) > flags.max_cod_millimes) {
    throw new ApiHttpError(400, "validation_failed", "The cash-on-delivery amount is above the limit.", {
      invalid: ["codMillimes"],
      reason: "cod_too_high",
      maxCodMillimes: flags.max_cod_millimes,
    });
  }
  if (input.termsVersion !== TERMS_VERSION) {
    throw new ApiHttpError(409, "conflict", "The terms of service have changed. Please read and accept them again.", {
      reason: "terms_outdated",
      termsVersion: TERMS_VERSION,
    });
  }
  const quote = await getValidQuote(userId, input.quoteId, now);
  if (!quote) throw notFound();

  if ((input.dropoff === undefined) === (input.deliveryAddressId === undefined)) {
    throw invalid(["dropoff", "deliveryAddressId"]);
  }
  const dropoff = input.dropoff ? dropoffSnapshot(input.dropoff) : undefined;

  const ownAddress = async (id: string) => {
    const [row] = await db
      .select({ address: addressesTable, zoneCode: zonesTable.code, zoneActive: zonesTable.active })
      .from(addressesTable)
      .leftJoin(zonesTable, eq(zonesTable.id, addressesTable.zoneId))
      .where(and(eq(addressesTable.id, id), eq(addressesTable.userId, userId), isNull(addressesTable.deletedAt)));
    if (!row) throw notFound();
    return row;
  };
  const [pickup, legacyDelivery, [holder]] = await Promise.all([
    ownAddress(input.pickupAddressId),
    input.deliveryAddressId === undefined ? undefined : ownAddress(input.deliveryAddressId),
    db.select({ phoneE164: usersTable.phoneE164, name: usersTable.name }).from(usersTable).where(eq(usersTable.id, userId)),
  ]);
  // The courier calls the pickup contact: the address's own contact, else the account holder.
  if (!pickup.address.recipientPhoneE164 && !holder?.phoneE164) throw invalid(["pickupAddressId"]);
  // The courier asks for the account holder by name (#496); the label only when no name was given.
  const holderContact = { name: holder?.name ?? pickup.address.label ?? "", phoneE164: holder?.phoneE164 ?? "" };
  // A saved address used as the recipient (deprecated) must name one.
  if (legacyDelivery && (!legacyDelivery.address.recipientName || !legacyDelivery.address.recipientPhoneE164)) {
    throw invalid(["deliveryAddressId"]);
  }

  // The delivery zone is the saved address's, or (typed recipient) the quote's.
  const [deliveryZone] = legacyDelivery
    ? [
        {
          id: legacyDelivery.address.zoneId,
          code: legacyDelivery.zoneCode,
          active: legacyDelivery.zoneActive,
          governorates: [] as string[],
        },
      ]
    : await db
        .select({ id: zonesTable.id, code: zonesTable.code, active: zonesTable.active, governorates: zonesTable.governorates })
        .from(zonesTable)
        .where(eq(zonesTable.id, quote.toZoneId));
  // The zones must still be open (the pilot list can shrink after the quote)…
  const open = (zone: { code: string | null; active: boolean | null } | undefined) =>
    zone !== undefined && zone.code !== null && zone.active === true && flags.pilot_cities.includes(zone.code);
  if (!open({ code: pickup.zoneCode, active: pickup.zoneActive })) throw outOfArea("pickup");
  if (!open(deliveryZone)) throw outOfArea("delivery");
  // …and the ones the price was computed for.
  if (pickup.address.zoneId !== quote.fromZoneId || deliveryZone!.id !== quote.toZoneId) {
    throw conflict("quote_mismatch", "The price was for other zones. Please get a new quote.");
  }
  // A typed recipient must be in a governorate the quoted zone covers (#490): otherwise a
  // cheap zone could be quoted for a farther address. Zones that list none aren't checked.
  const covered = deliveryZone!.governorates;
  if (dropoff && covered.length > 0 && !covered.includes(dropoff.governorate)) throw invalid(["dropoff.governorate"]);
  const pickupSnapshot = snapshotOf(pickup.address, holderContact);
  const dropoffSnap = dropoff ?? snapshotOf(legacyDelivery!.address, holderContact);

  const result = await db.transaction(async (tx) => {
    const slotId = Number(input.slotId);
    // Claim a place: only in the pickup zone, before the slot starts, below capacity.
    const [claimed] = await tx
      .update(slotsTable)
      .set({ booked: sql`${slotsTable.booked} + 1` })
      .where(
        and(
          eq(slotsTable.id, slotId),
          eq(slotsTable.zoneId, quote.fromZoneId),
          gt(slotsTable.startsAt, now),
          lt(slotsTable.booked, slotsTable.capacity),
          isNull(slotsTable.closedAt), // a closed slot takes no booking (#469)
        ),
      )
      .returning({ id: slotsTable.id, startsAt: slotsTable.startsAt, endsAt: slotsTable.endsAt });
    if (!claimed) {
      const [slot] = await tx
        .select({ zoneId: slotsTable.zoneId, startsAt: slotsTable.startsAt })
        .from(slotsTable)
        .where(eq(slotsTable.id, slotId));
      if (!slot || slot.zoneId !== quote.fromZoneId || slot.startsAt <= now) {
        throw new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: ["slotId"] });
      }
      throw conflict("slot_full", "This pickup slot is full. Please choose another one.");
    }

    // A fresh code; a clash (about one in 10^8 per pair) is retried inside a savepoint.
    let order: typeof ordersTable.$inferSelect | undefined;
    for (let attempt = 0; !order; attempt++) {
      try {
        order = await tx.transaction(async (sp) => {
          const [row] = await sp
            .insert(ordersTable)
            .values({
              publicCode: newPublicCode(),
              customerId: userId,
              pickupZoneId: quote.fromZoneId,
              dropoffZoneId: quote.toZoneId,
              pickup: pickupSnapshot,
              dropoff: dropoffSnap,
              slotId: claimed.id,
              size: quote.size,
              weightBracket: quote.weightBracket,
              quoteId: quote.id,
              priceTableId: quote.priceTableId,
              priceMillimes: quote.totalMillimes,
              codMillimes: input.codMillimes ?? 0,
              payer: input.payer ?? "sender",
              termsVersion: input.termsVersion,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          return row;
        });
      } catch (err) {
        if (isUniqueViolation(err, "orders_quote_id_unique")) {
          throw conflict("quote_used", "This price was already used for a booking.");
        }
        if (!isUniqueViolation(err, "orders_public_code_unique") || attempt >= 4) throw err;
      }
    }

    await tx.insert(orderEventsTable).values({
      orderId: order.id,
      seq: 1,
      fromStatus: null,
      toStatus: "booked",
      actorId: userId,
      actorRole: "customer",
      at: now,
    });
    // The confirmation SMS to the customer and the tracking link to the recipient
    // (worker #164 reads the order when sending; no personal data in the payload).
    for (const message of smsOutbox(order.id, "booked")) await enqueueOutbox(tx, message);
    return { order, slot: claimed };
  });

  return toOrderView(result.order, {
    pickupZoneCode: pickup.zoneCode!,
    deliveryZoneCode: deliveryZone!.code!,
    slot: result.slot,
  });
}
