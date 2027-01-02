-- Unsubscribe links of optional emails (#229): one row per optional email, keyed by the
-- SHA-256 of its random token (never the token). Points at the waitlist signup it
-- unsubscribes (ON DELETE SET NULL). Expand-only: a new table old code never reads; new and
-- empty, so the foreign key and CHECK validate at once. Idempotent.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_unsubscribe_tokens" (
	"token_sha256" text PRIMARY KEY NOT NULL,
	"waitlist_signup_id" integer,
	"outbox_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "email_unsubscribe_tokens_sha256_hex" CHECK ("email_unsubscribe_tokens"."token_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "email_unsubscribe_tokens" ADD CONSTRAINT "email_unsubscribe_tokens_waitlist_signup_id_waitlist_signups_id_fk" FOREIGN KEY ("waitlist_signup_id") REFERENCES "public"."waitlist_signups"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_unsubscribe_tokens_waitlist_idx" ON "email_unsubscribe_tokens" USING btree ("waitlist_signup_id");
