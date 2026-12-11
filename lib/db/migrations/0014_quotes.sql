-- Price quotes (#146, epic #11). Expand-only: a new table, unused by old code.
-- Foreign keys are inline so a re-run is a no-op. dropi_app gets DML through 0001's
-- default privileges. Quotes never block a purge: the user FK cascades and the
-- address FKs are set to null when an address row is purged (#115).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL CONSTRAINT "quotes_user_id_users_id_fk" REFERENCES "public"."users"("id") ON DELETE cascade,
	"price_table_id" uuid NOT NULL CONSTRAINT "quotes_price_table_id_price_tables_id_fk" REFERENCES "public"."price_tables"("id"),
	"from_zone_id" uuid NOT NULL CONSTRAINT "quotes_from_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"to_zone_id" uuid NOT NULL CONSTRAINT "quotes_to_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"pickup_address_id" uuid CONSTRAINT "quotes_pickup_address_id_addresses_id_fk" REFERENCES "public"."addresses"("id") ON DELETE set null,
	"delivery_address_id" uuid CONSTRAINT "quotes_delivery_address_id_addresses_id_fk" REFERENCES "public"."addresses"("id") ON DELETE set null,
	"slot_id" bigint CONSTRAINT "quotes_slot_id_slots_id_fk" REFERENCES "public"."slots"("id"),
	"size" text NOT NULL,
	"delivery_fee_millimes" integer NOT NULL,
	"total_millimes" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotes_amounts_non_negative" CHECK ("quotes"."delivery_fee_millimes" >= 0 and "quotes"."total_millimes" >= 0),
	CONSTRAINT "quotes_size_format" CHECK ("quotes"."size" ~ '^[a-z0-9_]{1,20}$'),
	CONSTRAINT "quotes_expiry_after_creation" CHECK ("quotes"."expires_at" > "quotes"."created_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_expires_at_idx" ON "quotes" USING btree ("expires_at");
