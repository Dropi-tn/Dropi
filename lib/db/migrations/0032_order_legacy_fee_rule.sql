-- Orders booked before the payer choice of ADR 0025 (#465) keep the old rule: nothing is
-- collected at pickup, and the fee is deducted from the cash collected at delivery.
-- Every order that exists when this runs gets `legacy_fee_rule = true`; the default then
-- becomes false, so every later order follows `payer`. Expand-only: a new NOT NULL column
-- with a constant default (no table rewrite), so old code keeps working. Idempotent: a
-- re-run adds nothing and sets the same default.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "legacy_fee_rule" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "legacy_fee_rule" SET DEFAULT false;
