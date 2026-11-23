-- A multipart whose upload row is already gone and whose abort failed.
-- Retention retries the abort. The key is the object name that abort needs. Logs keep the prefix only.
-- owner_id is the uploading user's id, never an email. Erase deletes by that id.
-- attempts, claimed_at, and owner_id are in this file because it has not been applied anywhere yet.
CREATE TABLE `upload_aborts` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`r2_upload_id` text NOT NULL,
	`owner_id` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`claimed_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_aborts_r2_upload_id_unique` ON `upload_aborts` (`r2_upload_id`);
--> statement-breakpoint
CREATE INDEX `idx_upload_aborts_created_at` ON `upload_aborts` (`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_upload_aborts_owner_id` ON `upload_aborts` (`owner_id`);
