-- Missing the lock_timeout guard.
CREATE TABLE "gadgets" ("id" serial PRIMARY KEY NOT NULL);
SET lock_timeout = '5s';
