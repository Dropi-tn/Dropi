-- Shop CSV import (#190): the shop's pickup address, copied into every imported order.
-- Expand-only: two nullable columns, a foreign key and a CHECK. Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN IF NOT EXISTS "pickup_address" jsonb;--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN IF NOT EXISTS "pickup_zone_id" uuid;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shops" ADD CONSTRAINT "shops_pickup_zone_id_zones_id_fk" FOREIGN KEY ("pickup_zone_id") REFERENCES "public"."zones"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Both columns are new and null, so the CHECK holds for every row.
DO $$ BEGIN
	ALTER TABLE "shops" ADD CONSTRAINT "shops_pickup_address_consistent" CHECK (("shops"."pickup_address" is null) = ("shops"."pickup_zone_id" is null) and ("shops"."pickup_address" is null or jsonb_typeof("shops"."pickup_address") = 'object'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
