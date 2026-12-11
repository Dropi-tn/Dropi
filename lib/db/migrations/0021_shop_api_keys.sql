-- Shop API keys (#193, ADR 0020): only the SHA-256 of each key and a display prefix are
-- stored; the key is shown once. Expand-only: a new table (dropi_app gets DML through
-- the default privileges of 0001). Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shop_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "shop_api_keys_name_not_blank" CHECK (length(btrim("shop_api_keys"."name")) between 1 and 60),
	CONSTRAINT "shop_api_keys_key_prefix_format" CHECK ("shop_api_keys"."key_prefix" ~ '^dsk_live_[A-Za-z0-9_-]{12}$'),
	CONSTRAINT "shop_api_keys_key_hash_format" CHECK ("shop_api_keys"."key_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "shop_api_keys_scopes_valid" CHECK (cardinality("shop_api_keys"."scopes") between 1 and 2 and "shop_api_keys"."scopes" <@ array['orders:read', 'orders:write']::text[]),
	CONSTRAINT "shop_api_keys_revoked_by" CHECK (("shop_api_keys"."revoked_at" is null) = ("shop_api_keys"."revoked_by" is null))
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shop_api_keys" ADD CONSTRAINT "shop_api_keys_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shop_api_keys" ADD CONSTRAINT "shop_api_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "shop_api_keys" ADD CONSTRAINT "shop_api_keys_revoked_by_users_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shop_api_keys_key_hash_unique" ON "shop_api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shop_api_keys_shop_active_idx" ON "shop_api_keys" USING btree ("shop_id") WHERE "shop_api_keys"."revoked_at" is null;