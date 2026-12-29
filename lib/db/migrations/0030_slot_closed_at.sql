-- A pickup slot can be closed explicitly (#469 review): by ops, or by the generator when its
-- window is no longer standard. A closed slot takes no new booking whatever its capacity, so a
-- cancellation (booked - 1) can't reopen it. Expand-only: a new nullable column; old code
-- ignores it. Idempotent: IF NOT EXISTS.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "slots" ADD COLUMN IF NOT EXISTS "closed_at" timestamp with time zone;
