import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { couriersTable } from "./couriers";
import { priceTablesTable } from "./price-tables";
import { DEFAULT_WEIGHT_BRACKET, type ParcelSize, type WeightBracket } from "./prices";
import { quotesTable } from "./quotes";
import { shopsTable } from "./shops";
import { slotsTable } from "./slots";
import { usersTable } from "./users";
import { zonesTable } from "./zones";

// Orders and their append-only history (#101, epic #12).
//
// Lifecycle (#12): booked → assigned → picked_up → in_transit → delivered, plus
// cancelled, failed_attempt and returned. `status` is plain text validated in
// TypeScript (as outbox and audit_events), so a new status needs no contract
// migration; the allowed transitions live in code (#143). Every change bumps
// `version` (optimistic locking: UPDATE … WHERE version = $v) and appends an
// `order_events` row in the same transaction.
//
// An order copies what it was booked with: the pickup and drop-off addresses
// (snapshots, so editing or deleting an address never changes it) and the price
// (integer millimes from the quote and its price table, so editing prices never
// changes it either).
//
// Personal data: the two address snapshots (names, phones, addresses). Orders are
// kept for accounting and disputes; anonymisation replaces the snapshots instead
// of deleting the row (retention register, #165).
export const ORDER_PAYERS = ["sender", "recipient"] as const;
export type OrderPayer = (typeof ORDER_PAYERS)[number];

export const ORDER_STATUSES = [
  "booked",
  "assigned",
  "picked_up",
  "in_transit",
  "delivered",
  "failed_attempt",
  "returned",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** An address as it was when the order was booked (copied from `addresses`). */
export type AddressSnapshot = {
  governorate: string;
  delegation: string | null;
  area: string | null;
  landmark: string;
  street: string | null;
  lat: number | null;
  lng: number | null;
  recipientName: string;
  recipientPhoneE164: string;
};

export const ordersTable = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Short code people read on the phone and on the parcel ("DRP-7K3M9Q"); made by the app (#147).
    publicCode: text("public_code").notNull(),
    status: text("status").$type<OrderStatus>().notNull().default("booked"),
    version: integer("version").notNull().default(0),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => usersTable.id),
    // The sending shop, if any (#189).
    shopId: uuid("shop_id").references(() => shopsTable.id),
    // The shop's own order id (e.g. its e-commerce order number), unique per shop (#189).
    externalRef: text("external_ref"),
    courierId: uuid("courier_id").references(() => couriersTable.id),
    pickupZoneId: uuid("pickup_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    dropoffZoneId: uuid("dropoff_zone_id")
      .notNull()
      .references(() => zonesTable.id),
    pickup: jsonb("pickup").$type<AddressSnapshot>().notNull(),
    dropoff: jsonb("dropoff").$type<AddressSnapshot>().notNull(),
    slotId: bigint("slot_id", { mode: "number" }).references(() => slotsTable.id),
    size: text("size").$type<ParcelSize>().notNull(),
    // #466: rows created before weight brackets existed are the lightest one.
    weightBracket: text("weight_bracket").$type<WeightBracket>().notNull().default(DEFAULT_WEIGHT_BRACKET),
    // The quote the customer accepted (#146), at most once; set to null when quotes are purged.
    quoteId: uuid("quote_id").references(() => quotesTable.id, { onDelete: "set null" }),
    priceTableId: uuid("price_table_id")
      .notNull()
      .references(() => priceTablesTable.id),
    priceMillimes: integer("price_millimes").notNull(),
    // Cash the courier collects from the recipient for the sender (0 = none).
    codMillimes: integer("cod_millimes").notNull().default(0),
    // Who pays the delivery (ADR 0025, #464): `sender` (paid at pickup) or `recipient`
    // (paid at delivery, with any goods value, as one amount). Older orders: `sender`.
    payer: text("payer").$type<OrderPayer>().notNull().default("sender"),
    // The delivery price collected from the sender at pickup (payer = sender), set
    // through lib/cash and audited. Null = not collected at pickup: the fee is then
    // deducted from the cash collected at delivery, as before ADR 0025.
    feeCollectedAt: timestamp("fee_collected_at", { withTimezone: true }),
    feeCollectedBy: uuid("fee_collected_by").references(() => usersTable.id),
    // Failed delivery attempts so far (#468, decision #461): each `failed_attempt` adds
    // one. After MAX_DELIVERY_ATTEMPTS (3, in the API) the order can only be returned.
    deliveryAttempts: integer("delivery_attempts").notNull().default(0),
    // The return fee the sender pays when the parcel comes back (#468): set once, on
    // `returned`, from the delivery price and the `return_fee_percent` setting. Null
    // for every order that was not returned.
    returnFeeMillimes: integer("return_fee_millimes"),
    // Orders booked before the payer choice of ADR 0025 (#465): true for every order that
    // existed when migration 0032 ran, false for all later ones. They keep the old rule:
    // nothing is collected at pickup, and the fee is deducted from the delivery cash.
    legacyFeeRule: boolean("legacy_fee_rule").notNull().default(false),
    // The recipient's delivery code (#102, #103), never stored in clear: a salted slow
    // hash (the code is short, so a plain digest would be reversible from a leak).
    // Wrong attempts are counted; after the limit the code is locked until ops act.
    deliveryCodeHash: text("delivery_code_hash"),
    deliveryCodeAttempts: integer("delivery_code_attempts").notNull().default(0),
    deliveryCodeLockedAt: timestamp("delivery_code_locked_at", { withTimezone: true }),
    // Pilot cash on delivery (#169, decision #52 item 7): what the courier actually
    // collected, and when Dropi paid the sender (collected minus the delivery fee).
    // Set only by ops through lib/cash, every change audited; never edited silently.
    cashCollectedMillimes: integer("cash_collected_millimes"),
    cashCollectedAt: timestamp("cash_collected_at", { withTimezone: true }),
    cashCollectedBy: uuid("cash_collected_by").references(() => usersTable.id),
    cashRemittedAt: timestamp("cash_remitted_at", { withTimezone: true }),
    cashRemittedBy: uuid("cash_remitted_by").references(() => usersTable.id),
    // The bank transfer or receipt reference of the remittance.
    cashRemittanceRef: text("cash_remittance_ref"),
    // The terms of service version the customer accepted when booking (#150), e.g.
    // "2026-12-11". Null only for orders booked before acceptance was recorded.
    termsVersion: text("terms_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("orders_public_code_unique").on(table.publicCode),
    // A quote books at most one order (#147).
    uniqueIndex("orders_quote_id_unique")
      .on(table.quoteId)
      .where(sql`${table.quoteId} is not null`),
    // A shop references each of its orders once; lookup by the shop's own id.
    uniqueIndex("orders_shop_external_ref_unique")
      .on(table.shopId, table.externalRef)
      .where(sql`${table.externalRef} is not null`),
    // A customer's orders, newest first.
    index("orders_customer_created_idx").on(table.customerId, table.createdAt),
    // Ops list by status, and its "changed since" polling cursor (#156).
    index("orders_status_updated_idx").on(table.status, table.updatedAt),
    index("orders_updated_idx").on(table.updatedAt),
    // Support search by phone (#185): the sender's and the recipient's numbers in the snapshots.
    index("orders_pickup_phone_idx").on(sql`(${table.pickup} ->> 'recipientPhoneE164')`),
    index("orders_dropoff_phone_idx").on(sql`(${table.dropoff} ->> 'recipientPhoneE164')`),
    // A courier's current jobs.
    index("orders_courier_status_idx")
      .on(table.courierId, table.status)
      .where(sql`${table.courierId} is not null`),
    check("orders_public_code_format", sql`${table.publicCode} ~ '^[A-Z0-9-]{6,20}$'`),
    check("orders_status_format", sql`${table.status} ~ '^[a-z_]{1,30}$'`),
    check("orders_size_format", sql`${table.size} ~ '^[a-z0-9_]{1,20}$'`),
    check("orders_payer_format", sql`${table.payer} ~ '^[a-z_]{1,20}$'`),
    check("orders_weight_bracket_format", sql`${table.weightBracket} ~ '^[a-z0-9_]{1,20}$'`),
    check("orders_version_non_negative", sql`${table.version} >= 0`),
    check(
      "orders_terms_version_format",
      sql`${table.termsVersion} is null or ${table.termsVersion} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
    check(
      "orders_external_ref_format",
      sql`${table.externalRef} is null or (${table.shopId} is not null and ${table.externalRef} ~ '^[A-Za-z0-9._:/#-]{1,64}$')`,
    ),
    check(
      "orders_cash_collected_consistent",
      sql`(${table.cashCollectedMillimes} is null) = (${table.cashCollectedAt} is null) and (${table.cashCollectedMillimes} is null or ${table.cashCollectedMillimes} between 0 and 10000000)`,
    ),
    check(
      "orders_cash_remitted_consistent",
      sql`(${table.cashRemittedAt} is null) = (${table.cashRemittanceRef} is null) and (${table.cashRemittedAt} is null or ${table.cashCollectedAt} is not null)`,
    ),
    check(
      "orders_cash_remittance_ref_format",
      sql`${table.cashRemittanceRef} is null or ${table.cashRemittanceRef} ~ '^[A-Za-z0-9._/-]{1,64}$'`,
    ),
    // The daily cash report (#169): collections of a day.
    index("orders_cash_collected_at_idx")
      .on(table.cashCollectedAt)
      .where(sql`${table.cashCollectedAt} is not null`),
    check("orders_delivery_code_attempts_non_negative", sql`${table.deliveryCodeAttempts} >= 0`),
    check("orders_delivery_attempts_non_negative", sql`${table.deliveryAttempts} >= 0`),
    check(
      "orders_return_fee_range",
      sql`${table.returnFeeMillimes} is null or ${table.returnFeeMillimes} between 0 and 10000000`,
    ),
    check("orders_delivery_code_hash_length", sql`length(${table.deliveryCodeHash}) between 20 and 255`),
    check("orders_amounts_range", sql`${table.priceMillimes} >= 0 and ${table.codMillimes} between 0 and 10000000`),
    check(
      "orders_snapshots_are_objects",
      sql`jsonb_typeof(${table.pickup}) = 'object' and jsonb_typeof(${table.dropoff}) = 'object'`,
    ),
  ],
);

// One row per status change, never updated or deleted (the runtime role has
// INSERT and SELECT only, and a trigger refuses changes, as for audit_events).
// `seq` numbers the events of an order from 1; (order_id, seq) is unique, so two
// concurrent writers cannot both append the same step.
export const orderEventsTable = pgTable(
  "order_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => ordersTable.id),
    seq: integer("seq").notNull(),
    // Null for the first event (booking).
    fromStatus: text("from_status").$type<OrderStatus>(),
    toStatus: text("to_status").$type<OrderStatus>().notNull(),
    // The user who acted; null for the system (jobs). Kept when a user is purged.
    actorId: uuid("actor_id").references(() => usersTable.id, { onDelete: "set null" }),
    actorRole: text("actor_role").notNull(),
    // A short code (e.g. "recipient_absent"), never free text with personal data.
    reason: text("reason"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("order_events_order_seq_unique").on(table.orderId, table.seq),
    check("order_events_seq_positive", sql`${table.seq} >= 1`),
    check("order_events_first_has_no_from", sql`(${table.seq} = 1) = (${table.fromStatus} is null)`),
    check("order_events_reason_format", sql`${table.reason} ~ '^[a-z0-9_]{1,40}$'`),
  ],
);

export const insertOrderSchema = createInsertSchema(ordersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  version: true,
});
export type InsertOrder = z.infer<typeof insertOrderSchema>;
export type Order = typeof ordersTable.$inferSelect;
export type OrderEvent = typeof orderEventsTable.$inferSelect;
