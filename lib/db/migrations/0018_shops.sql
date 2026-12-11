-- Shops and the shop's own order reference (#189, epic #28). Expand-only: a new table,
-- a nullable column, a partial unique index, and a FK on orders.shop_id (nothing writes
-- that column yet), added NOT VALID then validated to keep the lock short. Membership
-- stays in user_roles (ADR 0007); its FK to shops is a later contract migration (E4).
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact_phone_e164" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shops_name_not_blank" CHECK (length(btrim("shops"."name")) between 1 and 120),
	CONSTRAINT "shops_contact_phone_e164_format" CHECK ("shops"."contact_phone_e164" is null or "shops"."contact_phone_e164" ~ '^\+[1-9][0-9]{6,14}$')
);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "external_ref" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_shop_id_shops_id_fk";--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_external_ref_format" CHECK ("orders"."external_ref" is null or ("orders"."shop_id" is not null and "orders"."external_ref" ~ '^[A-Za-z0-9._:/#-]{1,64}$'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "orders_shop_external_ref_unique" ON "orders" USING btree ("shop_id","external_ref") WHERE "orders"."external_ref" is not null;
