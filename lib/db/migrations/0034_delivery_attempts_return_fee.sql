-- At most 3 delivery attempts, then a return fee (#468, decision #461 / ADR 0025).
-- Expand-only: two new columns on orders. `delivery_attempts` counts the failed
-- attempts of an order (the API refuses a 4th try), `return_fee_millimes` is set once
-- when a parcel is returned. Orders already in flight get their past failed attempts
-- counted from their history; returned orders keep a null fee (no fee after the fact).
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivery_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "return_fee_millimes" integer;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_attempts_non_negative" CHECK ("orders"."delivery_attempts" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "orders" ADD CONSTRAINT "orders_return_fee_range" CHECK ("orders"."return_fee_millimes" is null or "orders"."return_fee_millimes" between 0 and 10000000);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Backfill from the history, only where it was never counted (a re-run changes nothing).
UPDATE "orders" o SET "delivery_attempts" = e.n
FROM (
	SELECT "order_id", count(*)::int AS n FROM "order_events" WHERE "to_status" = 'failed_attempt' GROUP BY "order_id"
) e
WHERE e."order_id" = o."id" AND o."delivery_attempts" = 0;
