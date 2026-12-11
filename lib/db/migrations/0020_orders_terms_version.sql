-- Terms of service acceptance (#150). Expand-only: one nullable orders column
-- (metadata-only; existing orders stay NULL) and a format check that NULL satisfies,
-- added NOT VALID then validated so the scan does not block writes. Idempotent.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "terms_version" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_terms_version_format" CHECK ("orders"."terms_version" is null or "orders"."terms_version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "orders" VALIDATE CONSTRAINT "orders_terms_version_format";
