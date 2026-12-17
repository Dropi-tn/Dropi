-- The governorates a zone covers (#490), so a recipient typed on an order can be checked
-- against the quoted delivery zone. Empty = not checked yet, until the reviewed zone data
-- (#142) lists them. Expand-only: a new column with a default; old code ignores it.
-- Idempotent: IF NOT EXISTS.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "zones" ADD COLUMN IF NOT EXISTS "governorates" text[] DEFAULT '{}'::text[] NOT NULL;
