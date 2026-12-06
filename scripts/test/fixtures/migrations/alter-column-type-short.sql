SET lock_timeout = '5s';
ALTER TABLE "widgets" ALTER COLUMN "qty" TYPE bigint USING qty::bigint;
