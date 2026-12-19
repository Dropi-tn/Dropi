-- Email delivery outcomes and the suppression list (#228, ADR 0011 §1). Two new tables:
-- email_deliveries (one row per handed-over email: state, SMTP attempts, error class and
-- code, no error text) and email_suppressions (SHA-256 of addresses refused for good).
-- Expand-only: old code never reads them. Both tables are new and empty, so the foreign
-- key and the CHECKs validate at once. Idempotent: IF NOT EXISTS and named constraints.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_deliveries" (
	"outbox_id" bigint PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"smtp_attempts" integer DEFAULT 0 NOT NULL,
	"retries_requested" integer DEFAULT 0 NOT NULL,
	"error_class" text,
	"smtp_code" text,
	"message_id" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"final_at" timestamp with time zone,
	CONSTRAINT "email_deliveries_attempts_nonnegative" CHECK ("email_deliveries"."smtp_attempts" >= 0 and "email_deliveries"."retries_requested" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_suppressions" (
	"address_sha256" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"smtp_code" text,
	"outbox_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_suppressions_sha256_hex" CHECK ("email_suppressions"."address_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_outbox_id_outbox_id_fk" FOREIGN KEY ("outbox_id") REFERENCES "public"."outbox"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_deliveries_open_idx" ON "email_deliveries" USING btree ("outbox_id") WHERE "email_deliveries"."final_at" is null;
