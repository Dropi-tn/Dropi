-- Session revocation and bans (#97). Expand-only: two nullable columns without default
-- (metadata-only ALTERs); old code ignores them.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tokens_valid_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "banned_at" timestamp with time zone;
