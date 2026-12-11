-- Append-only double-entry cash ledger (#107, E2). Expand-only: four new tables, their
-- grants and guard triggers. Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_code_unique" UNIQUE("code"),
	CONSTRAINT "ledger_accounts_code_format" CHECK ("ledger_accounts"."code" ~ '^[a-z][a-z0-9_]*(:[A-Za-z0-9_-]+)*$' and length("ledger_accounts"."code") <= 120),
	CONSTRAINT "ledger_accounts_kind_valid" CHECK ("ledger_accounts"."kind" in ('asset', 'liability', 'revenue', 'expense', 'equity'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_closed_days" (
	"business_date" date PRIMARY KEY NOT NULL,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_by" uuid
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"journal_id" bigint NOT NULL,
	"account_id" uuid NOT NULL,
	"amount_millimes" bigint NOT NULL,
	CONSTRAINT "ledger_entries_amount_nonzero" CHECK ("ledger_entries"."amount_millimes" <> 0),
	CONSTRAINT "ledger_entries_amount_bounded" CHECK (abs("ledger_entries"."amount_millimes") <= 1000000000000)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_journals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"idem_key" text NOT NULL,
	"business_date" date NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid,
	"reversal_of" bigint,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_journals_idem_key_unique" UNIQUE("idem_key"),
	CONSTRAINT "ledger_journals_reversal_of_unique" UNIQUE("reversal_of"),
	CONSTRAINT "ledger_journals_kind_format" CHECK ("ledger_journals"."kind" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "ledger_journals_idem_key_length" CHECK (length("ledger_journals"."idem_key") between 1 and 200)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_closed_days" ADD CONSTRAINT "ledger_closed_days_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_journal_id_ledger_journals_id_fk" FOREIGN KEY ("journal_id") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_journals" ADD CONSTRAINT "ledger_journals_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_journals" ADD CONSTRAINT "ledger_journals_reversal_of_ledger_journals_id_fk" FOREIGN KEY ("reversal_of") REFERENCES "public"."ledger_journals"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "ledger_journals" ADD CONSTRAINT "ledger_journals_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_entries_journal_idx" ON "ledger_entries" USING btree ("journal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_entries_account_idx" ON "ledger_entries" USING btree ("account_id","journal_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_journals_business_date_idx" ON "ledger_journals" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_journals_order_idx" ON "ledger_journals" USING btree ("order_id") WHERE "ledger_journals"."order_id" is not null;--> statement-breakpoint

-- 1. The app role may only read and insert. Accounts can't be deleted either.
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "ledger_journals", "ledger_entries", "ledger_closed_days" FROM dropi_app;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "ledger_accounts" FROM dropi_app;--> statement-breakpoint

-- 2. Append-only for every role. The one allowed UPDATE is the foreign key's own
-- ON DELETE SET NULL when a user is purged: created_by/closed_by becomes null and
-- nothing else changes.
CREATE OR REPLACE FUNCTION ledger_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'created_by' - 'closed_by') = (to_jsonb(OLD) - 'created_by' - 'closed_by')
     AND (to_jsonb(NEW) ->> 'created_by') IS NULL
     AND (to_jsonb(NEW) ->> 'closed_by') IS NULL THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_accounts_no_update_delete BEFORE UPDATE OR DELETE ON "ledger_accounts"
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_accounts_no_truncate BEFORE TRUNCATE ON "ledger_accounts"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_journals_no_update_delete BEFORE UPDATE OR DELETE ON "ledger_journals"
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_journals_no_truncate BEFORE TRUNCATE ON "ledger_journals"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_entries_no_update_delete BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON "ledger_entries"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_closed_days_no_update_delete BEFORE UPDATE OR DELETE ON "ledger_closed_days"
  FOR EACH ROW EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_closed_days_no_truncate BEFORE TRUNCATE ON "ledger_closed_days"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_reject_change();--> statement-breakpoint

-- 3. A new journal: never on a closed day; created_at is the transaction's start (the
-- entry guard relies on it); a reversal must target a journal that isn't one itself.
CREATE OR REPLACE FUNCTION ledger_journal_before_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_at := now();
  IF EXISTS (SELECT 1 FROM ledger_closed_days WHERE business_date = NEW.business_date) THEN
    RAISE EXCEPTION 'ledger day % is closed', NEW.business_date USING ERRCODE = '23514';
  END IF;
  IF NEW.reversal_of IS NOT NULL
     AND EXISTS (SELECT 1 FROM ledger_journals WHERE id = NEW.reversal_of AND reversal_of IS NOT NULL) THEN
    RAISE EXCEPTION 'journal % is itself a reversal: post a new journal instead', NEW.reversal_of USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_journals_before_insert BEFORE INSERT ON "ledger_journals"
  FOR EACH ROW EXECUTE FUNCTION ledger_journal_before_insert();--> statement-breakpoint

-- 4. Entries only in the transaction that created their journal (same now(); works
-- inside savepoints too), so a committed journal can never grow.
CREATE OR REPLACE FUNCTION ledger_entry_before_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_journals WHERE id = NEW.journal_id AND created_at = now()) THEN
    RAISE EXCEPTION 'entries can only be added with their journal (journal %)', NEW.journal_id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER ledger_entries_before_insert BEFORE INSERT ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION ledger_entry_before_insert();--> statement-breakpoint

-- 5. At COMMIT (deferred): every journal has entries summing to zero, and a reversal
-- is exactly the original's entries with opposite signs.
CREATE OR REPLACE FUNCTION ledger_journal_check_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- Read through jsonb: PL/pgSQL would fail on NEW.journal_id for a journals row.
  j_id bigint := (to_jsonb(NEW) ->> CASE WHEN TG_TABLE_NAME = 'ledger_entries' THEN 'journal_id' ELSE 'id' END)::bigint;
  j_reversal_of bigint;
  n integer;
  total numeric;
BEGIN
  SELECT count(*), coalesce(sum(amount_millimes), 0) INTO n, total FROM ledger_entries WHERE journal_id = j_id;
  IF n = 0 THEN
    RAISE EXCEPTION 'journal % has no entries', j_id USING ERRCODE = '23514';
  END IF;
  IF total <> 0 THEN
    RAISE EXCEPTION 'journal % does not balance (sum %)', j_id, total USING ERRCODE = '23514';
  END IF;
  SELECT reversal_of INTO j_reversal_of FROM ledger_journals WHERE id = j_id;
  IF j_reversal_of IS NOT NULL AND EXISTS (
    (SELECT account_id, -amount_millimes FROM ledger_entries WHERE journal_id = j_reversal_of
     EXCEPT ALL SELECT account_id, amount_millimes FROM ledger_entries WHERE journal_id = j_id)
    UNION ALL
    (SELECT account_id, amount_millimes FROM ledger_entries WHERE journal_id = j_id
     EXCEPT ALL SELECT account_id, -amount_millimes FROM ledger_entries WHERE journal_id = j_reversal_of)
  ) THEN
    RAISE EXCEPTION 'journal % does not exactly reverse journal %', j_id, j_reversal_of USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_journals_balanced' AND tgrelid = 'ledger_journals'::regclass) THEN
    CREATE CONSTRAINT TRIGGER ledger_journals_balanced AFTER INSERT ON "ledger_journals"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_journal_check_balanced();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ledger_entries_balanced' AND tgrelid = 'ledger_entries'::regclass) THEN
    CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON "ledger_entries"
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_journal_check_balanced();
  END IF;
END $$;
