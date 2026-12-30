-- Weight brackets (#466, decision #461 / ADR 0025): the price depends on size, weight
-- and route. Adds `weight_bracket` to prices, quotes and orders. Existing rows get
-- 'w2' (up to 2 kg, the lightest bracket) through the column default.
--
-- One contract step (E4-contract-migration): the primary key of `prices` gains the
-- new column. Dropping the old 4-column key is unavoidable, since a w2 and a w5 price
-- for the same route and size would collide with it. No data is lost: every existing
-- row is still unique under the wider key, and the swap runs in one transaction.
-- Rollback to the previous app: it reads prices by route and size only, so a table
-- with several brackets would give it an arbitrary one of them. Roll back only while
-- the active price table still has w2 cells only (see the PR).
--
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint c
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
		WHERE c.conname = 'prices_pkey' AND c.conrelid = 'public.prices'::regclass AND a.attname = 'weight_bracket'
	) THEN
		ALTER TABLE "prices" DROP CONSTRAINT IF EXISTS "prices_pkey";
		ALTER TABLE "prices" ADD CONSTRAINT "prices_pkey" PRIMARY KEY ("price_table_id", "from_zone_id", "to_zone_id", "size", "weight_bracket");
	END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "prices" ADD CONSTRAINT "prices_weight_bracket_format" CHECK ("prices"."weight_bracket" ~ '^[a-z0-9_]{1,20}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "quotes" ADD CONSTRAINT "quotes_weight_bracket_format" CHECK ("quotes"."weight_bracket" ~ '^[a-z0-9_]{1,20}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_weight_bracket_format" CHECK ("orders"."weight_bracket" ~ '^[a-z0-9_]{1,20}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
