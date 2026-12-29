-- Daily cash close per courier (#180, E2): declared by one person, confirmed by
-- another, with the expected amount, the discrepancy and the handover journal.
-- Expand-only: one new table. Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "courier_cash_closes" (
	"courier_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"declared_millimes" integer NOT NULL,
	"declared_by" uuid,
	"declared_at" timestamp with time zone NOT NULL,
	"expected_millimes" bigint,
	"discrepancy_millimes" bigint,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"handover_journal_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_cash_closes_pk" PRIMARY KEY("courier_id","business_date"),
	CONSTRAINT "courier_cash_closes_declared_range" CHECK ("courier_cash_closes"."declared_millimes" between 0 and 100000000),
	CONSTRAINT "courier_cash_closes_confirmed_consistent" CHECK (("courier_cash_closes"."confirmed_at" is null) = ("courier_cash_closes"."expected_millimes" is null) and ("courier_cash_closes"."confirmed_at" is null) = ("courier_cash_closes"."discrepancy_millimes" is null) and ("courier_cash_closes"."confirmed_at" is not null or "courier_cash_closes"."handover_journal_id" is null)),
	CONSTRAINT "courier_cash_closes_discrepancy_math" CHECK ("courier_cash_closes"."confirmed_at" is null or "courier_cash_closes"."discrepancy_millimes" = "courier_cash_closes"."expected_millimes" - "courier_cash_closes"."declared_millimes"),
	CONSTRAINT "courier_cash_closes_two_people" CHECK ("courier_cash_closes"."confirmed_by" is null or "courier_cash_closes"."confirmed_by" <> "courier_cash_closes"."declared_by")
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_cash_closes" ADD CONSTRAINT "courier_cash_closes_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_cash_closes" ADD CONSTRAINT "courier_cash_closes_declared_by_users_id_fk" FOREIGN KEY ("declared_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_cash_closes" ADD CONSTRAINT "courier_cash_closes_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_cash_closes" ADD CONSTRAINT "courier_cash_closes_handover_journal_id_ledger_journals_id_fk" FOREIGN KEY ("handover_journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_cash_closes_date_idx" ON "courier_cash_closes" USING btree ("business_date");--> statement-breakpoint

-- A confirmed close never changes, for every role; no DELETE or TRUNCATE at all. The app
-- role keeps its default grants (it updates open closes): the triggers do the refusing,
-- like for orders. Allowed:
-- a new declaration and the confirmation of an open close, and the foreign keys' own
-- ON DELETE SET NULL of declared_by/confirmed_by when a user is purged.
CREATE OR REPLACE FUNCTION courier_cash_close_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.confirmed_at IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'declared_by' - 'confirmed_by') = (to_jsonb(OLD) - 'declared_by' - 'confirmed_by')
     AND (NEW.declared_by IS NULL OR NEW.declared_by = OLD.declared_by)
     AND (NEW.confirmed_by IS NULL OR NEW.confirmed_by = OLD.confirmed_by) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'courier_cash_closes: a confirmed close is final (% rejected)', TG_OP USING ERRCODE = '42501';
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER courier_cash_closes_guard BEFORE UPDATE OR DELETE ON "courier_cash_closes"
  FOR EACH ROW EXECUTE FUNCTION courier_cash_close_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER courier_cash_closes_no_truncate BEFORE TRUNCATE ON "courier_cash_closes"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();
