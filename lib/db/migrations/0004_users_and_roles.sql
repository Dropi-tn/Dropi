-- Users and roles (ADR 0007, #95). Expand-only: two new tables, nothing else changes.
-- The app role dropi_app gets DML on them through default privileges (0001_app_role.sql).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"firebase_uid" text NOT NULL,
	"phone_e164" text,
	"lang" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "users_firebase_uid_unique" UNIQUE("firebase_uid"),
	CONSTRAINT "users_phone_e164_unique" UNIQUE("phone_e164"),
	CONSTRAINT "users_phone_e164_format" CHECK ("users"."phone_e164" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "users_lang_check" CHECK ("users"."lang" in ('fr', 'ar', 'en'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_roles" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL CONSTRAINT "user_roles_user_id_users_id_fk" REFERENCES "public"."users"("id"),
	"role" text NOT NULL,
	"shop_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_roles_user_role_shop_unique" UNIQUE NULLS NOT DISTINCT("user_id","role","shop_id"),
	CONSTRAINT "user_roles_role_check" CHECK ("user_roles"."role" in ('customer', 'courier', 'ops', 'support', 'admin', 'shop_member')),
	CONSTRAINT "user_roles_shop_check" CHECK (("user_roles"."role" = 'shop_member') = ("user_roles"."shop_id" is not null))
);
