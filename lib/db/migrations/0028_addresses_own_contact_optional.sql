-- Saved addresses are the user's own (ADR 0025, #462): recipients are typed on each
-- order. The recipient columns are no longer written (ADR 0025 §3): only addresses saved
-- before keep them. Expand-only: relaxing NOT NULL keeps old code working; the columns
-- are dropped in a later contract step. Idempotent: DROP NOT NULL on a nullable column
-- is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "addresses" ALTER COLUMN "recipient_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "addresses" ALTER COLUMN "recipient_phone_e164" DROP NOT NULL;
