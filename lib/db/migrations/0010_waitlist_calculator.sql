-- Time-calculator signup columns (#121). Expand-only: four nullable columns, no default,
-- so old code keeps working and the ALTERs are metadata-only (no table rewrite).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "waitlist_signups" ADD COLUMN IF NOT EXISTS "lang" text;--> statement-breakpoint
ALTER TABLE "waitlist_signups" ADD COLUMN IF NOT EXISTS "send_report" boolean;--> statement-breakpoint
ALTER TABLE "waitlist_signups" ADD COLUMN IF NOT EXISTS "report" jsonb;--> statement-breakpoint
ALTER TABLE "waitlist_signups" ADD COLUMN IF NOT EXISTS "report_sent_at" timestamp with time zone;
