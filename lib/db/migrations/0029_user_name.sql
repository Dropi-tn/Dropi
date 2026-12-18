-- The account holder's name, asked once (#496): copied into each new order's pickup so the
-- courier knows whom to ask for. Expand-only: a new nullable column; old code ignores it.
-- Idempotent: IF NOT EXISTS and a named constraint added once.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "name" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "users" ADD CONSTRAINT "users_name_length" CHECK ("users"."name" is null or char_length(btrim("users"."name")) between 1 and 120);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
