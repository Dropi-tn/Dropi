-- Baseline: IF NOT EXISTS so databases created earlier with `drizzle-kit push` can adopt migrations safely.
CREATE TABLE IF NOT EXISTS "waitlist_signups" (
	"id" serial PRIMARY KEY NOT NULL,
	"first_name" text,
	"email" text NOT NULL,
	"tag" text NOT NULL,
	"monthly_orders" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "waitlist_signups_email_tag_unique" ON "waitlist_signups" USING btree ("email","tag");