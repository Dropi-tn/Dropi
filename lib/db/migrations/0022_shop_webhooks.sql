-- Shop webhooks (#194, ADR 0021): subscriptions (no secret stored: derived from a
-- Secret Manager key) and a per-attempt delivery log without bodies. Expand-only: two
-- new tables and a widened CHECK. Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"event_id" text NOT NULL,
	"attempt" integer NOT NULL,
	"status_code" integer,
	"error" text,
	"duration_ms" integer NOT NULL,
	"outbox_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"url" text NOT NULL,
	"events" text[] NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"previous_secret_valid_until" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"disabled_reason" text,
	"failing_since" timestamp with time zone,
	"created_by_key" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "webhook_subscriptions_url_https" CHECK ("webhook_subscriptions"."url" ~ '^https://' and length("webhook_subscriptions"."url") <= 2048),
	CONSTRAINT "webhook_subscriptions_events_valid" CHECK (cardinality("webhook_subscriptions"."events") >= 1 and "webhook_subscriptions"."events" <@ array['order.status_changed']::text[]),
	CONSTRAINT "webhook_subscriptions_secret_version_positive" CHECK ("webhook_subscriptions"."secret_version" >= 1),
	CONSTRAINT "webhook_subscriptions_disabled_reason" CHECK ("webhook_subscriptions"."disabled_reason" is null or "webhook_subscriptions"."disabled_reason" in ('gone', 'failing'))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_subscription_id_webhook_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."webhook_subscriptions"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "webhook_subscriptions" ADD CONSTRAINT "webhook_subscriptions_created_by_key_shop_api_keys_id_fk" FOREIGN KEY ("created_by_key") REFERENCES "public"."shop_api_keys"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhook_deliveries_subscription_idx" ON "webhook_deliveries" USING btree ("subscription_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "webhook_subscriptions_shop_live_idx" ON "webhook_subscriptions" USING btree ("shop_id") WHERE "webhook_subscriptions"."deleted_at" is null;--> statement-breakpoint
-- Widen the key scopes (adds webhooks:manage): drop and re-add the CHECK, NOT VALID then
-- validated, so the table is never scanned under a long lock. Every existing row passes.
ALTER TABLE "shop_api_keys" DROP CONSTRAINT IF EXISTS "shop_api_keys_scopes_valid";--> statement-breakpoint
ALTER TABLE "shop_api_keys" ADD CONSTRAINT "shop_api_keys_scopes_valid" CHECK (cardinality("shop_api_keys"."scopes") between 1 and 3 and "shop_api_keys"."scopes" <@ array['orders:read', 'orders:write', 'webhooks:manage']::text[]) NOT VALID;--> statement-breakpoint
ALTER TABLE "shop_api_keys" VALIDATE CONSTRAINT "shop_api_keys_scopes_valid";