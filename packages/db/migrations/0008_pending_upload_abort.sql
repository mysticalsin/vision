-- A multipart whose upload row is already gone and whose abort failed.
-- Retention retries the abort. The key is the object name that abort needs. Logs keep the prefix only.
-- attempts and claimed_at are in this file because it has not been applied anywhere yet.
CREATE TABLE `upload_aborts` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`r2_upload_id` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`claimed_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_aborts_r2_upload_id_unique` ON `upload_aborts` (`r2_upload_id`);
--> statement-breakpoint
CREATE INDEX `idx_upload_aborts_created_at` ON `upload_aborts` (`created_at`);
