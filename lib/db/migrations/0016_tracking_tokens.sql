-- Recipient tracking links and hashed delivery codes (#102, epic #16). Expand-only:
-- a new table, and three new orders columns old code ignores (nullable, or a constant
-- default: metadata-only, no table rewrite). Idempotent: a re-run is a no-op.
-- dropi_app gets DML on tracking_tokens through 0001's default privileges.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tracking_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL CONSTRAINT "tracking_tokens_order_id_orders_id_fk" REFERENCES "public"."orders"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "tracking_tokens_hash_format" CHECK ("tracking_tokens"."token_hash" ~ '^[0-9a-f]{64}$')
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracking_tokens_order_idx" ON "tracking_tokens" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tracking_tokens_expires_idx" ON "tracking_tokens" USING btree ("expires_at") WHERE "tracking_tokens"."expires_at" is not null;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_code_hash" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_code_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_code_locked_at" timestamp with time zone;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_code_attempts_non_negative" CHECK ("orders"."delivery_code_attempts" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_code_hash_length" CHECK (length("orders"."delivery_code_hash") between 20 and 255);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
