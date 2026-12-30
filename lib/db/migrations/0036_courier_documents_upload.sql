-- Courier application and document upload (#176, ADR 0019). Expand-only.
-- 1. `couriers.deactivated_at`: when a courier was offboarded (#402). Courier documents are
--    deleted 90 days later (retention register, decided on #176). Couriers already inactive
--    get the time of their last `courier.deactivate` audit event, or `updated_at` when there
--    is none (profiles made inactive by hand before #402).
-- 2. `courier_documents`: the stored type, size and SHA-256 (ADR 0019 §3), and `replaced_at`
--    for a document the applicant uploaded again, with one current document of each type per
--    application. No route wrote documents before #176, so the unique index builds on an
--    empty table.
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN IF NOT EXISTS "deactivated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "courier_documents" ADD COLUMN IF NOT EXISTS "content_type" text;--> statement-breakpoint
ALTER TABLE "courier_documents" ADD COLUMN IF NOT EXISTS "size_bytes" integer;--> statement-breakpoint
ALTER TABLE "courier_documents" ADD COLUMN IF NOT EXISTS "sha256" text;--> statement-breakpoint
ALTER TABLE "courier_documents" ADD COLUMN IF NOT EXISTS "replaced_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "courier_documents_application_type_current_unique" ON "courier_documents" USING btree ("application_id","type") WHERE "courier_documents"."replaced_at" is null and "courier_documents"."application_id" is not null;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_documents" ADD CONSTRAINT "courier_documents_content_type_format" CHECK ("courier_documents"."content_type" is null or "courier_documents"."content_type" in ('image/jpeg', 'image/webp'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_documents" ADD CONSTRAINT "courier_documents_size_range" CHECK ("courier_documents"."size_bytes" is null or "courier_documents"."size_bytes" between 1 and 2097152);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "courier_documents" ADD CONSTRAINT "courier_documents_sha256_format" CHECK ("courier_documents"."sha256" is null or "courier_documents"."sha256" ~ '^[0-9a-f]{64}$');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
-- Backfill only where it was never set (a re-run changes nothing).
UPDATE "couriers" c SET "deactivated_at" = coalesce(
	(SELECT max(a."occurred_at") FROM "audit_events" a
	  WHERE a."entity_type" = 'courier' AND a."entity_id" = c."id"::text AND a."action" = 'courier.deactivate'),
	c."updated_at")
WHERE c."active" = false AND c."deactivated_at" IS NULL;
