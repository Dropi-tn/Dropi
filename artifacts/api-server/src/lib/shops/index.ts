import type { Request } from "express";
import { and, eq, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";
import {
  db,
  orderEventsTable,
  ordersTable,
  priceTablesTable,
  pricesTable,
  shopsTable,
  slotsTable,
  zonesTable,
  type AddressSnapshot,
} from "@workspace/db";
import { ApiHttpError } from "../api-error";
import { recordAuditEvent } from "../audit";
import { normalizeTunisianPhone } from "../auth/phone";
import { isUniqueViolation } from "../db-errors";
import type { Flags } from "../flags";
import { newPublicCode } from "../orders/create-order";
import { enqueueOutbox } from "../outbox";
import { smsOutbox } from "../sms";
import { TERMS_VERSION } from "../terms";
import { validateRow, type RawRow, type RowError, type ValidRow } from "./import-rows";

// Shops (#190, epic #28): the pickup address and the bulk import of orders from a CSV
// file the browser parsed. Every imported order is picked up at the shop's address,
// in one pickup slot, priced from the active price table (never from the client),
// and is idempotent by the shop's own order id (`external_ref`, unique per shop).

export type ShopActor = { userId: string; role: "shop_member" | "admin" };

const invalid = (paths: string[]) => new ApiHttpError(400, "validation_failed", "Please check the request.", { invalid: paths });
const conflict = (reason: string, message: string, details: Record<string, unknown> = {}) =>
  new ApiHttpError(409, "conflict", message, { reason, ...details });

// ---------------------------------------------------------------- pickup address

export type PickupAddressInput = {
  governorate: string;
  delegation?: string | null;
  area?: string | null;
  landmark: string;
  street?: string | null;
  pin?: { lat: number; lng: number } | null;
  zoneCode: string;
  contactName: string;
  contactPhone: string;
};

const toPickupView = (address: AddressSnapshot | null, zoneCode: string | null) => ({
  address:
    address && zoneCode
      ? {
          zoneCode,
          governorate: address.governorate,
          delegation: address.delegation,
          area: address.area,
          landmark: address.landmark,
          street: address.street,
          pin: address.lat === null || address.lng === null ? null : { lat: address.lat, lng: address.lng },
          contactName: address.recipientName,
          contactPhoneE164: address.recipientPhoneE164,
        }
      : null,
});

async function shopRow(shopId: string) {
  const [row] = await db
    .select({ shop: shopsTable, zoneCode: zonesTable.code })
    .from(shopsTable)
    .leftJoin(zonesTable, eq(zonesTable.id, shopsTable.pickupZoneId))
    .where(eq(shopsTable.id, shopId));
  if (!row) throw new ApiHttpError(404, "not_found", "Not found.");
  return row;
}

export async function getPickupAddress(shopId: string) {
  const { shop, zoneCode } = await shopRow(shopId);
  return toPickupView(shop.pickupAddress, zoneCode);
}

export async function setPickupAddress(shopId: string, input: PickupAddressInput, actor: ShopActor, req?: Pick<Request, "id">) {
  await shopRow(shopId);
  const bad: string[] = [];
  const req_ = (value: string, field: string) => {
    const t = value.trim();
    if (!t) bad.push(field);
    return t;
  };
  const opt = (value: string | null | undefined) => (value && value.trim() ? value.trim() : null);
  const governorate = req_(input.governorate, "governorate");
  const landmark = req_(input.landmark, "landmark");
  const contactName = req_(input.contactName, "contactName");
  const phone = normalizeTunisianPhone(input.contactPhone);
  if (!phone) bad.push("contactPhone");
  const [zone] = await db
    .select({ id: zonesTable.id, code: zonesTable.code })
    .from(zonesTable)
    .where(and(eq(zonesTable.code, input.zoneCode.trim().toLowerCase()), eq(zonesTable.active, true)));
  if (!zone) bad.push("zoneCode");
  if (bad.length > 0) throw invalid(bad);

  const address: AddressSnapshot = {
    governorate,
    delegation: opt(input.delegation),
    area: opt(input.area),
    landmark,
    street: opt(input.street),
    lat: input.pin?.lat ?? null,
    lng: input.pin?.lng ?? null,
    recipientName: contactName,
    recipientPhoneE164: phone!,
  };
  await db.transaction(async (tx) => {
    await tx
      .update(shopsTable)
      .set({ pickupAddress: address, pickupZoneId: zone!.id, updatedAt: new Date() })
      .where(eq(shopsTable.id, shopId));
    await recordAuditEvent(
      tx,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "shop.pickup_address_set",
        entityType: "shop",
        entityId: shopId,
        summary: { zoneCode: zone!.code },
      },
      req,
    );
  });
  return toPickupView(address, zone!.code);
}

// ---------------------------------------------------------------- import

export const MAX_IMPORT_ROWS = 500;

export type ImportInput = { dryRun: boolean; slotId: string; termsVersion: string; rows: RawRow[] };

type RowStatus = "created" | "would_create" | "duplicate" | "invalid" | "failed";
type RowResult = {
  row: number;
  externalRef: string | null;
  status: RowStatus;
  orderId: string | null;
  publicCode: string | null;
  priceMillimes: number | null;
  errors: RowError[];
};

const result = (
  index: number,
  externalRef: string | null,
  status: RowStatus,
  extra: Partial<Pick<RowResult, "orderId" | "publicCode" | "priceMillimes" | "errors">> = {},
): RowResult => ({
  row: index + 1,
  externalRef,
  status,
  orderId: extra.orderId ?? null,
  publicCode: extra.publicCode ?? null,
  priceMillimes: extra.priceMillimes ?? null,
  errors: extra.errors ?? [],
});

const refOf = (raw: RawRow) => (typeof raw.externalRef === "string" && raw.externalRef.trim() ? raw.externalRef.trim() : null);

export async function importOrders(
  shopId: string,
  input: ImportInput,
  actor: ShopActor,
  flags: Flags,
  req?: Pick<Request, "id">,
  now = new Date(),
) {
  // Request-level checks: any of these rejects the whole file, before any row.
  if (!flags.booking) throw new ApiHttpError(503, "unavailable", "Booking is not open yet.", { reason: "booking_disabled" });
  if (input.termsVersion !== TERMS_VERSION) {
    throw conflict("terms_outdated", "The terms of service have changed. Please read and accept them again.", {
      termsVersion: TERMS_VERSION,
    });
  }
  const { shop, zoneCode: shopZoneCode } = await shopRow(shopId);
  if (!shop.active) throw conflict("shop_inactive", "This shop is not active.");
  if (!shop.pickupAddress || !shop.pickupZoneId || !shopZoneCode) {
    throw conflict("pickup_address_missing", "Set the shop's pickup address first.");
  }
  const [shopZone] = await db.select({ active: zonesTable.active }).from(zonesTable).where(eq(zonesTable.id, shop.pickupZoneId));
  if (!shopZone?.active || !flags.pilot_cities.includes(shopZoneCode)) {
    throw new ApiHttpError(400, "out_of_area", "Dropi does not deliver there yet.", { side: "pickup" });
  }
  const slotId = Number(input.slotId);
  const [slot] = await db
    .select({
      zoneId: slotsTable.zoneId,
      startsAt: slotsTable.startsAt,
      remaining: sql<number>`${slotsTable.capacity} - ${slotsTable.booked}`.mapWith(Number),
    })
    .from(slotsTable)
    .where(eq(slotsTable.id, slotId));
  if (!slot || slot.zoneId !== shop.pickupZoneId || slot.startsAt <= now) throw invalid(["slotId"]);
  const [table] = await db
    .select({ id: priceTablesTable.id })
    .from(priceTablesTable)
    .where(eq(priceTablesTable.status, "active"));
  if (!table) {
    throw new ApiHttpError(503, "unavailable", "Prices are not available right now. Please try again later.", {
      reason: "no_active_price_table",
    });
  }

  // Lookups for all rows at once: zones, prices from the shop's zone, references already used.
  const codes = [
    ...new Set(input.rows.map((r) => (typeof r.zoneCode === "string" ? r.zoneCode.trim().toLowerCase() : "")).filter(Boolean)),
  ];
  const refs = [...new Set(input.rows.map(refOf).filter((r): r is string => r !== null))];
  const [zoneRows, priceRows, existing] = await Promise.all([
    codes.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: zonesTable.id, code: zonesTable.code, active: zonesTable.active })
          .from(zonesTable)
          .where(inArray(zonesTable.code, codes)),
    db
      .select({ toZoneId: pricesTable.toZoneId, size: pricesTable.size, amount: pricesTable.amountMillimes })
      .from(pricesTable)
      .where(and(eq(pricesTable.priceTableId, table.id), eq(pricesTable.fromZoneId, shop.pickupZoneId))),
    refs.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: ordersTable.id, publicCode: ordersTable.publicCode, externalRef: ordersTable.externalRef })
          .from(ordersTable)
          .where(and(eq(ordersTable.shopId, shopId), isNotNull(ordersTable.externalRef), inArray(ordersTable.externalRef, refs))),
  ]);
  const ctx = {
    zones: new Map(zoneRows.map((z) => [z.code, { id: z.id, served: z.active && flags.pilot_cities.includes(z.code) }])),
    prices: new Map(priceRows.map((p) => [`${p.toZoneId}:${p.size}`, p.amount])),
    maxCodMillimes: flags.max_cod_millimes,
    shopCod: flags.shop_cod,
  };
  const already = new Map(existing.map((o) => [o.externalRef!, o]));

  // Validate every row; a reference used twice in the file is an error on both rows.
  const counts = new Map<string, number>();
  for (const ref of input.rows.map(refOf)) if (ref) counts.set(ref, (counts.get(ref) ?? 0) + 1);
  const checked = input.rows.map((raw, index) => {
    const ref = refOf(raw);
    const { row, errors } = validateRow(raw, ctx);
    if (ref && (counts.get(ref) ?? 0) > 1) errors.push({ field: "externalRef", code: "duplicate_in_file" });
    return { index, ref, row: errors.length > 0 ? null : row, errors };
  });

  const results: RowResult[] = [];
  let remaining = slot.remaining;
  for (const c of checked) {
    if (c.ref && already.has(c.ref) && c.errors.every((e) => e.code !== "duplicate_in_file")) {
      const o = already.get(c.ref)!;
      results.push(result(c.index, c.ref, "duplicate", { orderId: o.id, publicCode: o.publicCode }));
      continue;
    }
    if (!c.row) {
      results.push(result(c.index, c.ref, "invalid", { errors: c.errors }));
      continue;
    }
    if (input.dryRun) {
      // A preview of capacity: rows beyond the places left would fail.
      if (remaining <= 0) results.push(result(c.index, c.ref, "failed", { errors: [{ field: "row", code: "slot_full" }] }));
      else {
        remaining -= 1;
        results.push(result(c.index, c.ref, "would_create", { priceMillimes: c.row.priceMillimes }));
      }
      continue;
    }
    results.push(
      await createOne(
        shopId,
        shop.pickupAddress,
        shop.pickupZoneId,
        slotId,
        table.id,
        input.termsVersion,
        c.row,
        c.index,
        actor,
        now,
      ),
    );
  }

  const tally = (status: RowStatus) => results.filter((r) => r.status === status).length;
  const summary = {
    rows: results.length,
    created: tally("created"),
    wouldCreate: tally("would_create"),
    duplicate: tally("duplicate"),
    invalid: tally("invalid"),
    failed: tally("failed"),
  };
  if (!input.dryRun) {
    await recordAuditEvent(
      db,
      {
        actorId: actor.userId,
        actorRole: actor.role,
        action: "shop.import",
        entityType: "shop",
        entityId: shopId,
        summary: { ...summary, slotId: String(slotId) },
      },
      req,
    );
  }
  return { dryRun: input.dryRun, counts: summary, rows: results };
}

/** One order in its own transaction, so a failing row never undoes the others. */
async function createOne(
  shopId: string,
  pickup: AddressSnapshot,
  pickupZoneId: string,
  slotId: number,
  priceTableId: string,
  termsVersion: string,
  row: ValidRow,
  index: number,
  actor: ShopActor,
  now: Date,
): Promise<RowResult> {
  try {
    return await db.transaction(async (tx) => {
      // Claim a place with booking's guarded UPDATE (#147): never overbooked.
      const [claimed] = await tx
        .update(slotsTable)
        .set({ booked: sql`${slotsTable.booked} + 1` })
        .where(and(eq(slotsTable.id, slotId), gt(slotsTable.startsAt, now), lt(slotsTable.booked, slotsTable.capacity)))
        .returning({ id: slotsTable.id });
      if (!claimed) return result(index, row.externalRef, "failed", { errors: [{ field: "row", code: "slot_full" }] });

      let order: typeof ordersTable.$inferSelect | undefined;
      for (let attempt = 0; !order; attempt++) {
        try {
          order = await tx.transaction(async (sp) => {
            const [inserted] = await sp
              .insert(ordersTable)
              .values({
                publicCode: newPublicCode(),
                customerId: actor.userId,
                shopId,
                externalRef: row.externalRef,
                pickupZoneId,
                dropoffZoneId: row.zoneId,
                pickup,
                dropoff: row.dropoff,
                slotId,
                size: row.size,
                priceTableId,
                priceMillimes: row.priceMillimes,
                codMillimes: row.codMillimes,
                termsVersion,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            return inserted;
          });
        } catch (err) {
          // A code clash (about one in 10^8) is retried; anything else goes up.
          if (!isUniqueViolation(err, "orders_public_code_unique") || attempt >= 4) throw err;
        }
      }
      await tx.insert(orderEventsTable).values({
        orderId: order.id,
        seq: 1,
        fromStatus: null,
        toStatus: "booked",
        actorId: actor.userId,
        actorRole: actor.role,
        at: now,
      });
      for (const message of smsOutbox(order.id, "booked")) await enqueueOutbox(tx, message);
      return result(index, row.externalRef, "created", {
        orderId: order.id,
        publicCode: order.publicCode,
        priceMillimes: order.priceMillimes,
      });
    });
  } catch (err) {
    // The same reference imported concurrently: the other request created it.
    if (isUniqueViolation(err, "orders_shop_external_ref_unique")) {
      const [existing] = await db
        .select({ id: ordersTable.id, publicCode: ordersTable.publicCode })
        .from(ordersTable)
        .where(and(eq(ordersTable.shopId, shopId), eq(ordersTable.externalRef, row.externalRef)));
      return result(index, row.externalRef, "duplicate", { orderId: existing?.id, publicCode: existing?.publicCode });
    }
    throw err;
  }
}
