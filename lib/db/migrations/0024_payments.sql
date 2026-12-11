-- Online payments (#110, ADR 0009). Expand-only: three new tables. Payment rows are never
-- deleted (a refund is a compensating refund + ledger entries, #212/#210).
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_customers" (
	"user_id" uuid NOT NULL,
	"provider" text DEFAULT 'stripe' NOT NULL,
	"provider_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_customers_pkey" PRIMARY KEY("user_id","provider"),
	CONSTRAINT "payment_customers_provider_customer_unique" UNIQUE("provider","provider_customer_id"),
	CONSTRAINT "payment_customers_provider_valid" CHECK ("payment_customers"."provider" in ('stripe')),
	CONSTRAINT "payment_customers_customer_id_format" CHECK ("payment_customers"."provider_customer_id" ~ '^[A-Za-z0-9_]{1,255}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payment_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"provider" text DEFAULT 'stripe' NOT NULL,
	"provider_event_id" text NOT NULL,
	"type" text NOT NULL,
	"payment_id" uuid,
	"payload" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "payment_events_provider_event_unique" UNIQUE("provider","provider_event_id"),
	CONSTRAINT "payment_events_provider_valid" CHECK ("payment_events"."provider" in ('stripe')),
	CONSTRAINT "payment_events_event_id_format" CHECK ("payment_events"."provider_event_id" ~ '^[A-Za-z0-9_]{1,255}$'),
	CONSTRAINT "payment_events_type_format" CHECK ("payment_events"."type" ~ '^[a-z0-9_.]{1,100}$')
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"provider" text DEFAULT 'stripe' NOT NULL,
	"provider_ref" text,
	"amount_millimes" integer NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"failure_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_order_attempt_unique" UNIQUE("order_id","attempt"),
	CONSTRAINT "payments_provider_ref_unique" UNIQUE("provider","provider_ref"),
	CONSTRAINT "payments_attempt_positive" CHECK ("payments"."attempt" >= 1),
	CONSTRAINT "payments_provider_valid" CHECK ("payments"."provider" in ('stripe')),
	CONSTRAINT "payments_status_valid" CHECK ("payments"."status" in ('pending', 'processing', 'succeeded', 'failed', 'canceled')),
	CONSTRAINT "payments_amounts_positive" CHECK ("payments"."amount_millimes" > 0 and "payments"."amount_minor" > 0),
	CONSTRAINT "payments_currency_format" CHECK ("payments"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "payments_provider_ref_format" CHECK ("payments"."provider_ref" is null or "payments"."provider_ref" ~ '^[A-Za-z0-9_]{1,255}$'),
	CONSTRAINT "payments_failure_code_format" CHECK ("payments"."failure_code" is null or "payments"."failure_code" ~ '^[a-z0-9_]{1,64}$')
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "payment_customers" ADD CONSTRAINT "payment_customers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_events_payment_idx" ON "payment_events" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_events_unprocessed_idx" ON "payment_events" USING btree ("received_at") WHERE "payment_events"."processed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_success_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."status" = 'succeeded';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_one_in_flight_per_order" ON "payments" USING btree ("order_id") WHERE "payments"."status" in ('pending', 'processing');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_status_updated_idx" ON "payments" USING btree ("status","updated_at");--> statement-breakpoint
-- Money rows are never deleted, by any role: rejected by triggers (the app role keeps
-- its usual privileges, so older code's role checks still pass on this schema).
CREATE OR REPLACE FUNCTION payments_reject_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are never deleted (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER payments_no_delete BEFORE DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION payments_reject_delete();--> statement-breakpoint
CREATE OR REPLACE TRIGGER payments_no_truncate BEFORE TRUNCATE ON "payments"
  FOR EACH STATEMENT EXECUTE FUNCTION payments_reject_delete();--> statement-breakpoint
CREATE OR REPLACE TRIGGER payment_events_no_delete BEFORE DELETE ON "payment_events"
  FOR EACH ROW EXECUTE FUNCTION payments_reject_delete();--> statement-breakpoint
CREATE OR REPLACE TRIGGER payment_events_no_truncate BEFORE TRUNCATE ON "payment_events"
  FOR EACH STATEMENT EXECUTE FUNCTION payments_reject_delete();
