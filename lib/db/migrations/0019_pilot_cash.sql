-- Pilot cash on delivery (#169, decision #52 item 7). Expand-only: six nullable orders
-- columns (metadata-only), a partial index, and checks/FKs that new nullable columns
-- satisfy trivially (FKs added NOT VALID, then validated). Idempotent.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_collected_millimes" integer;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_collected_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_collected_by" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_remitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_remitted_by" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cash_remittance_ref" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_collected_by_users_id_fk" FOREIGN KEY ("cash_collected_by") REFERENCES "public"."users"("id") NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_cash_collected_by_users_id_fk";--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_remitted_by_users_id_fk" FOREIGN KEY ("cash_remitted_by") REFERENCES "public"."users"("id") NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_cash_remitted_by_users_id_fk";--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_cash_collected_at_idx" ON "orders" USING btree ("cash_collected_at") WHERE "orders"."cash_collected_at" is not null;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_collected_consistent" CHECK (("orders"."cash_collected_millimes" is null) = ("orders"."cash_collected_at" is null) and ("orders"."cash_collected_millimes" is null or "orders"."cash_collected_millimes" between 0 and 10000000));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_remitted_consistent" CHECK (("orders"."cash_remitted_at" is null) = ("orders"."cash_remittance_ref" is null) and ("orders"."cash_remitted_at" is null or "orders"."cash_collected_at" is not null));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_cash_remittance_ref_format" CHECK ("orders"."cash_remittance_ref" is null or "orders"."cash_remittance_ref" ~ '^[A-Za-z0-9._/-]{1,64}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
