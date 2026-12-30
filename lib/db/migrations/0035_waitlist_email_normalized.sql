-- One email, one spelling on the waitlist (#59). The API has stored emails trimmed and
-- lower-cased for a long time, and the Replit import does the same; older rows may not be.
-- Expand-only: no column, index or API change.
--
-- 1. Normalise the rows that can be normalised: trim and lower-case an email unless another
--    row of the same tag has the same normalised email (that would break the unique index).
-- 2. Refuse any new or updated row that isn't normalised. The CHECK is added NOT VALID,
--    so rows left as they are by step 1 (collisions) don't block the migration.
--
-- Before applying to production, count the collisions (they stay as they are and need a
-- person to merge them):
--   select tag, lower(btrim(email)) as email, count(*) from waitlist_signups
--    group by 1, 2 having count(*) > 1;
--
-- Idempotent: a re-run is a no-op.
SET lock_timeout = '5s';--> statement-breakpoint
UPDATE "waitlist_signups" w SET "email" = lower(btrim(w."email"))
 WHERE w."email" <> lower(btrim(w."email"))
   AND NOT EXISTS (
     SELECT 1 FROM "waitlist_signups" o
      WHERE o."tag" = w."tag" AND o."id" <> w."id" AND lower(btrim(o."email")) = lower(btrim(w."email"))
   );--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "waitlist_signups" ADD CONSTRAINT "waitlist_signups_email_normalized" CHECK ("waitlist_signups"."email" = lower(btrim("waitlist_signups"."email"))) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
