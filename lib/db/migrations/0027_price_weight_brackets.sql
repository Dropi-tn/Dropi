-- Price by size, weight and route (ADR 0025, #466): a weight bracket on prices, quotes
-- and orders. Existing rows read as `w2` (up to 2 kg). Idempotent: a re-run is a no-op.
--
-- CONTRACT STEP (label E4-contract-migration): `prices_pkey` gains `weight_bracket`, so
-- the old key is dropped and recreated. Safe for the previous release: no code uses the
-- key as an ON CONFLICT target (price cells are replaced by delete + insert), and its
-- inserts get the `w2` default. The swap runs only while the key lacks the column.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "prices" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "weight_bracket" text DEFAULT 'w2' NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conname = 'prices_pkey' AND c.conrelid = 'prices'::regclass AND a.attname = 'weight_bracket'
  ) THEN
    ALTER TABLE "prices" DROP CONSTRAINT "prices_pkey";
    ALTER TABLE "prices" ADD CONSTRAINT "prices_pkey" PRIMARY KEY ("price_table_id", "from_zone_id", "to_zone_id", "size", "weight_bracket");
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "prices" ADD CONSTRAINT "prices_weight_bracket_format" CHECK ("prices"."weight_bracket" ~ '^[a-z0-9_]{1,20}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
