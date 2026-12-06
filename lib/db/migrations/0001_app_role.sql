-- Least-privilege role used by the API at runtime (#63). Expand-only, idempotent.
-- The role is created WITHOUT login; the login/password is set out of band per
-- environment (never in a migration). Migrations keep running as the owner role.
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dropi_app') THEN
    CREATE ROLE dropi_app NOLOGIN;
  END IF;
END
$$;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO dropi_app;--> statement-breakpoint
-- Data access only: no CREATE on the schema, no TRUNCATE, no ownership.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dropi_app;--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO dropi_app;--> statement-breakpoint
-- Tables and sequences created by future migrations (run by this same owner role)
-- are usable by the app without manual grants.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO dropi_app;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO dropi_app;--> statement-breakpoint
-- The migration bookkeeping table belongs to the migrator only.
REVOKE ALL ON TABLE public.__drizzle_migrations FROM dropi_app;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = '__drizzle_migrations_id_seq') THEN
    EXECUTE 'REVOKE ALL ON SEQUENCE public.__drizzle_migrations_id_seq FROM dropi_app';
  END IF;
END
$$;
