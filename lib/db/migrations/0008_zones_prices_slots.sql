-- Zones, price tables, prices and slots (#99, epic #10). Expand-only: four new tables,
-- no data (pilot data comes from #142). dropi_app gets DML through 0001's default privileges.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name_fr" text NOT NULL,
	"name_ar" text NOT NULL,
	"name_en" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zones_code_unique" UNIQUE("code"),
	CONSTRAINT "zones_code_format" CHECK ("zones"."code" ~ '^[a-z0-9-]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "price_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"activated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	CONSTRAINT "price_tables_status_check" CHECK ("price_tables"."status" in ('draft', 'active', 'archived'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "prices" (
	"price_table_id" uuid NOT NULL CONSTRAINT "prices_price_table_id_price_tables_id_fk" REFERENCES "public"."price_tables"("id") ON DELETE cascade,
	"from_zone_id" uuid NOT NULL CONSTRAINT "prices_from_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"to_zone_id" uuid NOT NULL CONSTRAINT "prices_to_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"size" text NOT NULL,
	"amount_millimes" integer NOT NULL,
	CONSTRAINT "prices_pkey" PRIMARY KEY("price_table_id","from_zone_id","to_zone_id","size"),
	CONSTRAINT "prices_amount_non_negative" CHECK ("prices"."amount_millimes" >= 0),
	CONSTRAINT "prices_size_format" CHECK ("prices"."size" ~ '^[a-z0-9_]{1,20}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "slots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"zone_id" uuid NOT NULL CONSTRAINT "slots_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"capacity" integer NOT NULL,
	"booked" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slots_zone_start_unique" UNIQUE("zone_id","starts_at"),
	CONSTRAINT "slots_time_order" CHECK ("slots"."ends_at" > "slots"."starts_at"),
	CONSTRAINT "slots_capacity_non_negative" CHECK ("slots"."capacity" >= 0),
	CONSTRAINT "slots_booked_within_capacity" CHECK ("slots"."booked" >= 0 and "slots"."booked" <= "slots"."capacity")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "price_tables_one_active" ON "price_tables" USING btree ("status") WHERE "price_tables"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "slots_starts_at_idx" ON "slots" USING btree ("starts_at");