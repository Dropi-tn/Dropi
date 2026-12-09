SET lock_timeout = '5s';
ALTER TABLE "widgets" ADD COLUMN "a" text, ADD COLUMN "price" numeric(10,2) NOT NULL;
