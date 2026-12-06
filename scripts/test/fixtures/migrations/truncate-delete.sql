SET lock_timeout = '5s';
TRUNCATE TABLE "widgets";
DELETE FROM "widgets" WHERE id < 10;
