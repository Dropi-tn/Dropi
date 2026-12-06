/* DROP TABLE x; RENAME COLUMN a TO b; */
SET lock_timeout = '5s';
-- DROP COLUMN old; SET NOT NULL
INSERT INTO "notes" ("body") VALUES ('We DROP TABLE and RENAME it; also it''s ALTER TYPE time');
