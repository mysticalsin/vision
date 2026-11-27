-- Studio documents: upload, one share link, in-browser view.
-- The role_sections check gains `studio`, granted to every role that can already share.
-- Down migration: packages/db/down/0012_studio.sql
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`title` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('uploading', 'ready', 'failed')),
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_documents_owner` ON `documents` (`owner_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `document_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`byte_size` integer NOT NULL,
	`content_type` text NOT NULL,
	`file_type` text NOT NULL CHECK (`file_type` IN ('pdf', 'docx', 'pptx', 'xlsx')),
	`filename` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('uploading', 'ready', 'failed')),
	`created_at` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_versions_document` ON `document_versions` (`document_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `document_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`version_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`r2_key` text NOT NULL,
	`multipart_id` text NOT NULL,
	`byte_size` integer NOT NULL,
	`part_size` integer NOT NULL,
	`received_parts` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('uploading', 'ready', 'failed')),
	`created_at` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`version_id`) REFERENCES `document_versions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `share_documents` (
	`share_id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`version_id` text NOT NULL,
	`download_allowed` integer NOT NULL CHECK (`download_allowed` IN (0, 1)),
	`password_hash` text,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`version_id`) REFERENCES `document_versions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_share_documents_document` ON `share_documents` (`document_id`);
--> statement-breakpoint
CREATE TABLE `document_opens` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`viewer_id` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`viewer_id`) REFERENCES `viewers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_document_opens_share_viewer` ON `document_opens` (`share_id`, `viewer_id`);
--> statement-breakpoint
ALTER TABLE `viewer_sessions` ADD COLUMN `password_ok` integer NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE `role_sections__studio` (
	`role_id` text NOT NULL,
	`section` text NOT NULL,
	PRIMARY KEY (`role_id`, `section`),
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade,
	CHECK (`section` IN (
		'videos', 'shares', 'studio', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing',
		'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss',
		'knowledge', 'access.admin', 'platform.admin'
	))
);
--> statement-breakpoint
INSERT INTO `role_sections__studio` (`role_id`, `section`)
SELECT `role_id`, `section` FROM `role_sections`;
--> statement-breakpoint
INSERT OR IGNORE INTO `role_sections__studio` (`role_id`, `section`)
SELECT `role_id`, 'studio' FROM `role_sections` WHERE `section` = 'shares';
--> statement-breakpoint
DROP TABLE `role_sections`;
--> statement-breakpoint
ALTER TABLE `role_sections__studio` RENAME TO `role_sections`;
