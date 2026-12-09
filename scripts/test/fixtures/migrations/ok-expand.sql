-- Expand only: new table, nullable column, index.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "widgets" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"note" text
);--> statement-breakpoint
ALTER TABLE "widgets" ADD COLUMN "color" text;--> statement-breakpoint
ALTER TABLE "widgets" ADD COLUMN "qty" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "widgets" ALTER COLUMN "note" DROP NOT NULL;--> statement-breakpoint
ALTER TYPE "widget_kind" ADD VALUE IF NOT EXISTS 'new_kind';--> statement-breakpoint
CREATE INDEX "widgets_name_idx" ON "widgets" USING btree ("name");
