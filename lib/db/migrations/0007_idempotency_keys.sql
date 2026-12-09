-- Idempotency-Key records (ADR 0006 §5, #145). Expand-only: a new table, unused by
-- old code. dropi_app gets DML through the default privileges of 0001.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "idempotency_keys" (
	"user_id" uuid NOT NULL CONSTRAINT "idempotency_keys_user_id_users_id_fk" REFERENCES "public"."users"("id") ON DELETE cascade,
	"key" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"response_code" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY("user_id","key"),
	CONSTRAINT "idempotency_keys_status_check" CHECK ("idempotency_keys"."status" in ('in_progress', 'completed')),
	CONSTRAINT "idempotency_keys_completed_check" CHECK ("idempotency_keys"."status" = 'in_progress' or ("idempotency_keys"."response_code" is not null and "idempotency_keys"."completed_at" is not null))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idempotency_keys_created_at_idx" ON "idempotency_keys" USING btree ("created_at");
