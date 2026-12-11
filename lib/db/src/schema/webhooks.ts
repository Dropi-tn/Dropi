import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { shopApiKeysTable } from "./shop-api-keys";
import { shopsTable } from "./shops";

// Shop webhooks (#194, ADR 0021). A subscription's signing secret is never stored: it is
// derived from WEBHOOK_SIGNING_KEY (Secret Manager), the subscription id and
// `secret_version`. During a rotation the previous version also signs until
// `previous_secret_valid_until`. Deliveries go through the outbox (kind `webhook`).
// No personal data: shop and key ids, URLs chosen by the shop, delivery metadata.
export const WEBHOOK_EVENT_TYPES = ["order.status_changed"] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

const eventList = sql.raw(WEBHOOK_EVENT_TYPES.map((e) => `'${e}'`).join(", "));

export const webhookSubscriptionsTable = pgTable(
  "webhook_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    shopId: uuid("shop_id")
      .notNull()
      .references(() => shopsTable.id),
    url: text("url").notNull(),
    events: text("events").array().$type<WebhookEventType[]>().notNull(),
    secretVersion: integer("secret_version").notNull().default(1),
    previousSecretValidUntil: timestamp("previous_secret_valid_until", { withTimezone: true }),
    active: boolean("active").notNull().default(true),
    // Why the delivery worker stopped it: `gone` (receiver answered 410) or `failing` (3 days of failures).
    disabledReason: text("disabled_reason"),
    // First failed delivery of the current failure run; null after any success.
    failingSince: timestamp("failing_since", { withTimezone: true }),
    createdByKey: uuid("created_by_key")
      .notNull()
      .references(() => shopApiKeysTable.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    index("webhook_subscriptions_shop_live_idx")
      .on(table.shopId)
      .where(sql`${table.deletedAt} is null`),
    check("webhook_subscriptions_url_https", sql`${table.url} ~ '^https://' and length(${table.url}) <= 2048`),
    check(
      "webhook_subscriptions_events_valid",
      sql`cardinality(${table.events}) >= 1 and ${table.events} <@ array[${eventList}]::text[]`,
    ),
    check("webhook_subscriptions_secret_version_positive", sql`${table.secretVersion} >= 1`),
    check(
      "webhook_subscriptions_disabled_reason",
      sql`${table.disabledReason} is null or ${table.disabledReason} in ('gone', 'failing')`,
    ),
  ],
);

export type WebhookSubscription = typeof webhookSubscriptionsTable.$inferSelect;

// One row per delivery attempt (ADR 0021 §8): no request or response bodies. Kept 30
// days (retention register; purged by #115).
export const webhookDeliveriesTable = pgTable(
  "webhook_deliveries",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => webhookSubscriptionsTable.id),
    eventId: text("event_id").notNull(),
    attempt: integer("attempt").notNull(),
    // HTTP status of the receiver's answer; null when there was none (see `error`).
    statusCode: integer("status_code"),
    // Error class when there was no answer: timeout, unsafe_destination, network.
    error: text("error"),
    durationMs: integer("duration_ms").notNull(),
    outboxId: bigint("outbox_id", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("webhook_deliveries_subscription_idx").on(table.subscriptionId, table.createdAt)],
);

export type WebhookDelivery = typeof webhookDeliveriesTable.$inferSelect;
