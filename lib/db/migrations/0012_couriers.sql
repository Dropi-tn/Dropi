-- Couriers for the ops-assisted pilot (#157, epic #18). Expand-only: a new table,
-- unused by old code. Foreign keys are inline so a re-run is a no-op. dropi_app gets
-- DML through 0001's default privileges.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "couriers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid CONSTRAINT "couriers_user_id_users_id_fk" REFERENCES "public"."users"("id"),
	"name" text NOT NULL,
	"phone_e164" text NOT NULL,
	"zone_id" uuid CONSTRAINT "couriers_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "couriers_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "couriers_phone_e164_unique" UNIQUE("phone_e164"),
	CONSTRAINT "couriers_name_not_blank" CHECK (length(btrim("couriers"."name")) between 1 and 120),
	CONSTRAINT "couriers_phone_e164_format" CHECK ("couriers"."phone_e164" ~ '^\+[1-9][0-9]{6,14}$')
);
