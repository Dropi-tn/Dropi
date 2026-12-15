-- Who pays the delivery (ADR 0025, #464): `orders.payer` (sender | recipient; older
-- orders are `sender`) and the delivery price collected from the sender at pickup
-- (`fee_collected_at` / `fee_collected_by`, set through lib/cash and audited).
-- Expand-only: new columns with a default or nullable. Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "payer" text DEFAULT 'sender' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "fee_collected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "fee_collected_by" uuid;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "orders" ADD CONSTRAINT "orders_fee_collected_by_users_id_fk" FOREIGN KEY ("fee_collected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "orders" ADD CONSTRAINT "orders_payer_format" CHECK ("orders"."payer" ~ '^[a-z_]{1,20}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
