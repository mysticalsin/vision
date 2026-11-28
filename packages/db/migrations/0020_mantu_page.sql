-- The company page is Mantu. Shares and opens stored under the old page id move with it.
CREATE TABLE `landing_doc_shares_mantu` (
	`id` text PRIMARY KEY NOT NULL,
	`page_id` text NOT NULL CHECK (`page_id` IN ('amaris', 'mantu')),
	`created_by` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_enc` text NOT NULL,
	`expires_at` integer NOT NULL,
	`password_hash` text,
	`download_allowed` integer NOT NULL DEFAULT 0 CHECK (`download_allowed` IN (0, 1)),
	`watermark_enabled` integer NOT NULL DEFAULT 0 CHECK (`watermark_enabled` IN (0, 1)),
	`film` text,
	`anonymized` integer NOT NULL DEFAULT 0 CHECK (`anonymized` IN (0, 1)),
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
INSERT INTO `landing_doc_shares_mantu` (
	`id`, `page_id`, `created_by`, `token_hash`, `token_enc`, `expires_at`, `password_hash`,
	`download_allowed`, `watermark_enabled`, `film`, `anonymized`, `revoked_at`, `created_at`
)
SELECT
	`id`,
	CASE `page_id` WHEN 'montu' THEN 'mantu' ELSE `page_id` END,
	`created_by`, `token_hash`, `token_enc`, `expires_at`, `password_hash`,
	`download_allowed`, `watermark_enabled`, `film`, `anonymized`, `revoked_at`, `created_at`
FROM `landing_doc_shares`;
--> statement-breakpoint
CREATE TABLE `landing_doc_recipients_keep` (
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	PRIMARY KEY (`share_id`, `email`)
);
--> statement-breakpoint
INSERT INTO `landing_doc_recipients_keep` (`share_id`, `email`)
SELECT `share_id`, `email` FROM `landing_doc_recipients`;
--> statement-breakpoint
CREATE TABLE `landing_doc_opens_keep` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`forwarded` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `landing_doc_opens_keep` (`id`, `share_id`, `email`, `forwarded`, `created_at`)
SELECT `id`, `share_id`, `email`, `forwarded`, `created_at` FROM `landing_doc_opens`;
--> statement-breakpoint
CREATE TABLE `landing_doc_codes_keep` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `landing_doc_codes_keep` (
	`id`, `share_id`, `email`, `code_hash`, `attempts`, `expires_at`, `consumed_at`, `created_at`
)
SELECT `id`, `share_id`, `email`, `code_hash`, `attempts`, `expires_at`, `consumed_at`, `created_at`
FROM `landing_doc_codes`;
--> statement-breakpoint
CREATE TABLE `landing_doc_sessions_keep` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`token_hash` text NOT NULL,
	`password_ok` integer NOT NULL,
	`password_attempts` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `landing_doc_sessions_keep` (
	`id`, `share_id`, `email`, `token_hash`, `password_ok`, `password_attempts`, `expires_at`, `created_at`
)
SELECT
	`id`, `share_id`, `email`, `token_hash`, `password_ok`, `password_attempts`, `expires_at`, `created_at`
FROM `landing_doc_sessions`;
--> statement-breakpoint
DROP TABLE `landing_doc_sessions`;
--> statement-breakpoint
DROP TABLE `landing_doc_codes`;
--> statement-breakpoint
DROP TABLE `landing_doc_opens`;
--> statement-breakpoint
DROP TABLE `landing_doc_recipients`;
--> statement-breakpoint
DROP TABLE `landing_doc_shares`;
--> statement-breakpoint
ALTER TABLE `landing_doc_shares_mantu` RENAME TO `landing_doc_shares`;
--> statement-breakpoint
CREATE UNIQUE INDEX `landing_doc_shares_token_hash` ON `landing_doc_shares` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `idx_landing_doc_shares_page` ON `landing_doc_shares` (`page_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `landing_doc_recipients` (
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	PRIMARY KEY (`share_id`, `email`),
	FOREIGN KEY (`share_id`) REFERENCES `landing_doc_shares`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `landing_doc_recipients` (`share_id`, `email`)
SELECT `share_id`, `email` FROM `landing_doc_recipients_keep`;
--> statement-breakpoint
DROP TABLE `landing_doc_recipients_keep`;
--> statement-breakpoint
CREATE TABLE `landing_doc_opens` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`forwarded` integer NOT NULL DEFAULT 0 CHECK (`forwarded` IN (0, 1)),
	`created_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `landing_doc_shares`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `landing_doc_opens` (`id`, `share_id`, `email`, `forwarded`, `created_at`)
SELECT `id`, `share_id`, `email`, `forwarded`, `created_at` FROM `landing_doc_opens_keep`;
--> statement-breakpoint
DROP TABLE `landing_doc_opens_keep`;
--> statement-breakpoint
CREATE UNIQUE INDEX `landing_doc_opens_share_email` ON `landing_doc_opens` (`share_id`, `email`);
--> statement-breakpoint
CREATE TABLE `landing_doc_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer NOT NULL DEFAULT 0,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `landing_doc_shares`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `landing_doc_codes` (
	`id`, `share_id`, `email`, `code_hash`, `attempts`, `expires_at`, `consumed_at`, `created_at`
)
SELECT `id`, `share_id`, `email`, `code_hash`, `attempts`, `expires_at`, `consumed_at`, `created_at`
FROM `landing_doc_codes_keep`;
--> statement-breakpoint
DROP TABLE `landing_doc_codes_keep`;
--> statement-breakpoint
CREATE INDEX `idx_landing_doc_codes_share` ON `landing_doc_codes` (`share_id`, `email`, `created_at`);
--> statement-breakpoint
CREATE TABLE `landing_doc_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`email` text NOT NULL,
	`token_hash` text NOT NULL,
	`password_ok` integer NOT NULL DEFAULT 0 CHECK (`password_ok` IN (0, 1)),
	`password_attempts` integer NOT NULL DEFAULT 0,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `landing_doc_shares`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `landing_doc_sessions` (
	`id`, `share_id`, `email`, `token_hash`, `password_ok`, `password_attempts`, `expires_at`, `created_at`
)
SELECT
	`id`, `share_id`, `email`, `token_hash`, `password_ok`, `password_attempts`, `expires_at`, `created_at`
FROM `landing_doc_sessions_keep`;
--> statement-breakpoint
DROP TABLE `landing_doc_sessions_keep`;
--> statement-breakpoint
CREATE UNIQUE INDEX `landing_doc_sessions_token_hash` ON `landing_doc_sessions` (`token_hash`);
--> statement-breakpoint
UPDATE `landing_opens` SET `page_id` = 'mantu' WHERE `page_id` = 'montu';
