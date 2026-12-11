-- Orders and their append-only history (#101, epic #12). Expand-only: new tables,
-- unused by old code. Foreign keys are inline so a re-run is a no-op. dropi_app gets
-- DML through 0001's default privileges; order_events is then limited to INSERT and
-- SELECT, and a trigger refuses any change (as audit_events, 0002).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"public_code" text NOT NULL,
	"status" text DEFAULT 'booked' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"customer_id" uuid NOT NULL CONSTRAINT "orders_customer_id_users_id_fk" REFERENCES "public"."users"("id"),
	"shop_id" uuid,
	"courier_id" uuid CONSTRAINT "orders_courier_id_couriers_id_fk" REFERENCES "public"."couriers"("id"),
	"pickup_zone_id" uuid NOT NULL CONSTRAINT "orders_pickup_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"dropoff_zone_id" uuid NOT NULL CONSTRAINT "orders_dropoff_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"pickup" jsonb NOT NULL,
	"dropoff" jsonb NOT NULL,
	"slot_id" bigint CONSTRAINT "orders_slot_id_slots_id_fk" REFERENCES "public"."slots"("id"),
	"size" text NOT NULL,
	"quote_id" uuid CONSTRAINT "orders_quote_id_quotes_id_fk" REFERENCES "public"."quotes"("id") ON DELETE set null,
	"price_table_id" uuid NOT NULL CONSTRAINT "orders_price_table_id_price_tables_id_fk" REFERENCES "public"."price_tables"("id"),
	"price_millimes" integer NOT NULL,
	"cod_millimes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_public_code_unique" UNIQUE("public_code"),
	CONSTRAINT "orders_public_code_format" CHECK ("orders"."public_code" ~ '^[A-Z0-9-]{6,20}$'),
	CONSTRAINT "orders_status_format" CHECK ("orders"."status" ~ '^[a-z_]{1,30}$'),
	CONSTRAINT "orders_size_format" CHECK ("orders"."size" ~ '^[a-z0-9_]{1,20}$'),
	CONSTRAINT "orders_version_non_negative" CHECK ("orders"."version" >= 0),
	CONSTRAINT "orders_amounts_range" CHECK ("orders"."price_millimes" >= 0 and "orders"."cod_millimes" between 0 and 10000000),
	CONSTRAINT "orders_snapshots_are_objects" CHECK (jsonb_typeof("orders"."pickup") = 'object' and jsonb_typeof("orders"."dropoff") = 'object')
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "order_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL CONSTRAINT "order_events_order_id_orders_id_fk" REFERENCES "public"."orders"("id"),
	"seq" integer NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_id" uuid CONSTRAINT "order_events_actor_id_users_id_fk" REFERENCES "public"."users"("id") ON DELETE set null,
	"actor_role" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_events_order_seq_unique" UNIQUE("order_id","seq"),
	CONSTRAINT "order_events_seq_positive" CHECK ("order_events"."seq" >= 1),
	CONSTRAINT "order_events_first_has_no_from" CHECK (("order_events"."seq" = 1) = ("order_events"."from_status" is null)),
	CONSTRAINT "order_events_reason_format" CHECK ("order_events"."reason" ~ '^[a-z0-9_]{1,40}$')
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "orders_quote_id_unique" ON "orders" USING btree ("quote_id") WHERE "orders"."quote_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_customer_created_idx" ON "orders" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_status_updated_idx" ON "orders" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_updated_idx" ON "orders" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_courier_status_idx" ON "orders" USING btree ("courier_id","status") WHERE "orders"."courier_id" is not null;--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "order_events" FROM dropi_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION order_events_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'order_events is append-only (% rejected)', TG_OP USING ERRCODE = '42501';
END
$$;--> statement-breakpoint
CREATE OR REPLACE TRIGGER order_events_no_update_delete
  BEFORE UPDATE OR DELETE ON "order_events"
  FOR EACH ROW EXECUTE FUNCTION order_events_reject_change();--> statement-breakpoint
CREATE OR REPLACE TRIGGER order_events_no_truncate
  BEFORE TRUNCATE ON "order_events"
  FOR EACH STATEMENT EXECUTE FUNCTION order_events_reject_change();
