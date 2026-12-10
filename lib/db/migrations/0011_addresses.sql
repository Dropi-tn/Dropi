-- Saved addresses (#100, epic #9). Expand-only: a new table, unused by old code.
-- Foreign keys are inline so a re-run is a no-op. dropi_app gets DML through 0001's
-- default privileges.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL CONSTRAINT "addresses_user_id_users_id_fk" REFERENCES "public"."users"("id"),
	"label" text,
	"governorate" text NOT NULL,
	"delegation" text,
	"area" text,
	"landmark" text NOT NULL,
	"street" text,
	"lat" double precision,
	"lng" double precision,
	"zone_id" uuid CONSTRAINT "addresses_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"recipient_name" text NOT NULL,
	"recipient_phone_e164" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "addresses_landmark_not_blank" CHECK (length(btrim("addresses"."landmark")) between 1 and 200),
	CONSTRAINT "addresses_governorate_not_blank" CHECK (length(btrim("addresses"."governorate")) between 1 and 60),
	CONSTRAINT "addresses_recipient_name_not_blank" CHECK (length(btrim("addresses"."recipient_name")) between 1 and 120),
	CONSTRAINT "addresses_recipient_phone_e164_format" CHECK ("addresses"."recipient_phone_e164" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "addresses_pin_complete" CHECK (("addresses"."lat" is null) = ("addresses"."lng" is null)),
	CONSTRAINT "addresses_lat_range" CHECK ("addresses"."lat" between -90 and 90),
	CONSTRAINT "addresses_lng_range" CHECK ("addresses"."lng" between -180 and 180)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "addresses_user_id_live_idx" ON "addresses" USING btree ("user_id") WHERE "addresses"."deleted_at" is null;