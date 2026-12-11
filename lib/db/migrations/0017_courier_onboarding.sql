-- Courier onboarding and shifts (#175, epics #18/#19). Expand-only: three new tables,
-- unused by old code. Foreign keys are inline and everything is IF NOT EXISTS, so a
-- re-run is a no-op. dropi_app gets DML through 0001's default privileges.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "courier_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL CONSTRAINT "courier_applications_user_id_users_id_fk" REFERENCES "public"."users"("id"),
	"name" text NOT NULL,
	"phone_e164" text NOT NULL,
	"zone_id" uuid CONSTRAINT "courier_applications_zone_id_zones_id_fk" REFERENCES "public"."zones"("id"),
	"vehicle" text NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"reviewed_by" uuid CONSTRAINT "courier_applications_reviewed_by_users_id_fk" REFERENCES "public"."users"("id"),
	"reviewed_at" timestamp with time zone,
	"rejection_reason" text,
	"courier_id" uuid CONSTRAINT "courier_applications_courier_id_couriers_id_fk" REFERENCES "public"."couriers"("id"),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_applications_status_format" CHECK ("courier_applications"."status" ~ '^[a-z_]{1,30}$'),
	CONSTRAINT "courier_applications_name_not_blank" CHECK (length(btrim("courier_applications"."name")) between 1 and 120),
	CONSTRAINT "courier_applications_phone_e164_format" CHECK ("courier_applications"."phone_e164" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "courier_applications_vehicle_format" CHECK ("courier_applications"."vehicle" ~ '^[a-z_]{1,30}$'),
	CONSTRAINT "courier_applications_rejection_reason_format" CHECK ("courier_applications"."rejection_reason" is null or "courier_applications"."rejection_reason" ~ '^[a-z0-9_]{1,40}$'),
	CONSTRAINT "courier_applications_review_consistent" CHECK (("courier_applications"."status" in ('submitted', 'withdrawn')) or ("courier_applications"."reviewed_by" is not null and "courier_applications"."reviewed_at" is not null)),
	CONSTRAINT "courier_applications_approved_has_courier" CHECK ("courier_applications"."status" <> 'approved' or "courier_applications"."courier_id" is not null)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "courier_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid CONSTRAINT "courier_documents_application_id_courier_applications_id_fk" REFERENCES "public"."courier_applications"("id"),
	"courier_id" uuid CONSTRAINT "courier_documents_courier_id_couriers_id_fk" REFERENCES "public"."couriers"("id"),
	"type" text NOT NULL,
	"storage_path" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" uuid CONSTRAINT "courier_documents_reviewed_by_users_id_fk" REFERENCES "public"."users"("id"),
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "courier_documents_owner" CHECK ("courier_documents"."application_id" is not null or "courier_documents"."courier_id" is not null),
	CONSTRAINT "courier_documents_type_format" CHECK ("courier_documents"."type" ~ '^[a-z_]{1,30}$'),
	CONSTRAINT "courier_documents_status_format" CHECK ("courier_documents"."status" ~ '^[a-z_]{1,30}$'),
	CONSTRAINT "courier_documents_storage_path_format" CHECK (length("courier_documents"."storage_path") <= 300 and "courier_documents"."storage_path" ~ '^[a-z0-9][a-z0-9/_.-]*$' and "courier_documents"."storage_path" !~ '\.\.'),
	CONSTRAINT "courier_documents_review_consistent" CHECK ("courier_documents"."status" = 'pending' or ("courier_documents"."reviewed_by" is not null and "courier_documents"."reviewed_at" is not null))
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "shifts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"courier_id" uuid NOT NULL CONSTRAINT "shifts_courier_id_couriers_id_fk" REFERENCES "public"."couriers"("id"),
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "shifts_end_after_start" CHECK ("shifts"."ended_at" is null or "shifts"."ended_at" > "shifts"."started_at")
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "courier_applications_user_open_unique" ON "courier_applications" USING btree ("user_id") WHERE "courier_applications"."status" = 'submitted';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_applications_status_created_idx" ON "courier_applications" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "courier_documents_storage_path_unique" ON "courier_documents" USING btree ("storage_path");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_documents_application_idx" ON "courier_documents" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "courier_documents_courier_idx" ON "courier_documents" USING btree ("courier_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shifts_courier_open_unique" ON "shifts" USING btree ("courier_id") WHERE "shifts"."ended_at" is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shifts_courier_started_idx" ON "shifts" USING btree ("courier_id","started_at");
