-- The governorates a zone covers (#490), so a recipient typed on an order can be checked
-- against the quoted delivery zone. Empty = not checked yet, until the reviewed zone data
-- (#142) lists them. Expand-only: a new column with a default; old code ignores it.
-- Idempotent: IF NOT EXISTS.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "zones" ADD COLUMN IF NOT EXISTS "governorates" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
-- Only the 24 governorate names the apps store, spelled exactly (#490 review): a typo in
-- the zone data is refused at load time instead of silently refusing every recipient.
DO $$ BEGIN
  ALTER TABLE "zones" ADD CONSTRAINT "zones_governorates_known" CHECK ("zones"."governorates" <@ ARRAY['Tunis', 'Ariana', 'Ben Arous', 'Manouba', 'Nabeul', 'Zaghouan', 'Bizerte', 'Béja', 'Jendouba', 'Le Kef', 'Siliana', 'Sousse', 'Monastir', 'Mahdia', 'Sfax', 'Kairouan', 'Kasserine', 'Sidi Bouzid', 'Gabès', 'Médenine', 'Tataouine', 'Gafsa', 'Tozeur', 'Kébili']::text[]);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
