-- Support tools (#185): internal notes on orders, and indexes for the support search by
-- phone number in the order snapshots. Expand-only: one new table and two indexes.
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "order_notes" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action,
	"author_id" uuid REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action,
	"author_role" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_notes_body_length" CHECK (length(btrim("order_notes"."body")) between 1 and 1000),
	CONSTRAINT "order_notes_author_role_format" CHECK ("order_notes"."author_role" ~ '^[a-z_]{1,30}$')
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_notes_order_created_idx" ON "order_notes" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_pickup_phone_idx" ON "orders" USING btree (("pickup" ->> 'recipientPhoneE164'));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_dropoff_phone_idx" ON "orders" USING btree (("dropoff" ->> 'recipientPhoneE164'));
