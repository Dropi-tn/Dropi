import { sql } from "drizzle-orm";
import {
  bigserial,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ordersTable } from "./orders";
import { usersTable } from "./users";

// Online payments (#110, ADR 0009: Stripe, cash on delivery stays the default). Card
// data never reaches us (Payment Element, PCI SAQ A): these tables keep Stripe's ids,
// amounts and statuses only. Payment rows are never deleted (triggers reject it for every
// role): a refund is a compensating Stripe refund plus ledger entries (#212, #210).

export const PAYMENT_PROVIDERS = ["stripe"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** Our status of one attempt; Stripe's PaymentIntent statuses map onto it (#208). */
export const PAYMENT_STATUSES = ["pending", "processing", "succeeded", "failed", "canceled"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

// One row per payment attempt of an order (a failed payment is retried as a new
// attempt, #209). At most one attempt in flight and at most one success per order.
export const paymentsTable = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => ordersTable.id),
    attempt: integer("attempt").notNull(),
    provider: text("provider").$type<PaymentProvider>().notNull().default("stripe"),
    // The PaymentIntent id (`pi_…`), set once Stripe has created it.
    providerRef: text("provider_ref"),
    // The order price being paid, in millimes (TND), fixed at booking.
    amountMillimes: integer("amount_millimes").notNull(),
    // What the card is charged: minor units of `currency` (ADR 0006); EUR when TND
    // presentment is not available (ADR 0009), converted at quote time.
    amountMinor: integer("amount_minor").notNull(),
    currency: text("currency").notNull(),
    status: text("status").$type<PaymentStatus>().notNull().default("pending"),
    // Stripe's decline or error code of a failed attempt (decline rates by reason, #220). Never a message or card data.
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("payments_order_attempt_unique").on(table.orderId, table.attempt),
    unique("payments_provider_ref_unique").on(table.provider, table.providerRef),
    uniqueIndex("payments_one_success_per_order")
      .on(table.orderId)
      .where(sql`${table.status} = 'succeeded'`),
    uniqueIndex("payments_one_in_flight_per_order")
      .on(table.orderId)
      .where(sql`${table.status} in ('pending', 'processing')`),
    index("payments_status_updated_idx").on(table.status, table.updatedAt),
    check("payments_attempt_positive", sql`${table.attempt} >= 1`),
    check("payments_provider_valid", sql`${table.provider} in (${list(PAYMENT_PROVIDERS)})`),
    check("payments_status_valid", sql`${table.status} in (${list(PAYMENT_STATUSES)})`),
    check("payments_amounts_positive", sql`${table.amountMillimes} > 0 and ${table.amountMinor} > 0`),
    check("payments_currency_format", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check("payments_provider_ref_format", sql`${table.providerRef} is null or ${table.providerRef} ~ '^[A-Za-z0-9_]{1,255}$'`),
    check("payments_failure_code_format", sql`${table.failureCode} is null or ${table.failureCode} ~ '^[a-z0-9_]{1,64}$'`),
  ],
);

export type Payment = typeof paymentsTable.$inferSelect;

// Provider webhook events as received (#208), for idempotent processing and replay:
// the same event id is stored once. The payload can hold billing details Stripe
// collected (name, email): it is never logged, and the retention register sets how
// long it is kept (#115 purges it).
export const paymentEventsTable = pgTable(
  "payment_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    provider: text("provider").$type<PaymentProvider>().notNull().default("stripe"),
    providerEventId: text("provider_event_id").notNull(),
    type: text("type").notNull(),
    paymentId: uuid("payment_id").references(() => paymentsTable.id),
    payload: jsonb("payload").$type<unknown>(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    unique("payment_events_provider_event_unique").on(table.provider, table.providerEventId),
    index("payment_events_payment_idx").on(table.paymentId),
    index("payment_events_unprocessed_idx")
      .on(table.receivedAt)
      .where(sql`${table.processedAt} is null`),
    check("payment_events_provider_valid", sql`${table.provider} in (${list(PAYMENT_PROVIDERS)})`),
    check("payment_events_event_id_format", sql`${table.providerEventId} ~ '^[A-Za-z0-9_]{1,255}$'`),
    check("payment_events_type_format", sql`${table.type} ~ '^[a-z0-9_.]{1,100}$'`),
  ],
);

export type PaymentEvent = typeof paymentEventsTable.$inferSelect;

// A user's customer record at the provider (`cus_…`), created on their first online
// payment. Removed with the user (account deletion, #165, also deletes it at Stripe).
export const paymentCustomersTable = pgTable(
  "payment_customers",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    provider: text("provider").$type<PaymentProvider>().notNull().default("stripe"),
    providerCustomerId: text("provider_customer_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "payment_customers_pkey", columns: [table.userId, table.provider] }),
    unique("payment_customers_provider_customer_unique").on(table.provider, table.providerCustomerId),
    check("payment_customers_provider_valid", sql`${table.provider} in (${list(PAYMENT_PROVIDERS)})`),
    check("payment_customers_customer_id_format", sql`${table.providerCustomerId} ~ '^[A-Za-z0-9_]{1,255}$'`),
  ],
);

export type PaymentCustomer = typeof paymentCustomersTable.$inferSelect;
