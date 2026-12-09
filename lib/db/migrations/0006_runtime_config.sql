-- Feature flags and runtime settings (ADR 0012, #75). Expand-only: a new table,
-- unused by old code. dropi_app gets DML through the default privileges of 0001.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "runtime_config" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text
);
