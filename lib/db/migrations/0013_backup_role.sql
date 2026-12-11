-- Read-only role for the nightly logical backup (#57). Expand-only, idempotent.
-- Created WITHOUT login, like dropi_app (0001): the login/password is set out of band
-- by the database owner (docs/runbooks/backup.md), never in a migration.
-- Plain SELECT grants instead of the predefined pg_read_all_data: same effect for
-- this schema, and it does not depend on the hosting provider letting the owner
-- grant a predefined role.
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dropi_backup') THEN
    CREATE ROLE dropi_backup NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO dropi_backup;--> statement-breakpoint
-- Every table, the migration bookkeeping included (a restore needs it), and every
-- sequence (pg_dump reads their current values). Nothing else.
GRANT SELECT ON ALL TABLES IN SCHEMA public TO dropi_backup;--> statement-breakpoint
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO dropi_backup;--> statement-breakpoint
-- Tables and sequences created by future migrations (run by this same owner role).
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO dropi_backup;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO dropi_backup;
