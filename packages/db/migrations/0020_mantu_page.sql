-- The public page is mantu. montu is not a page.
-- Forward only: the old spelling is not restored.
PRAGMA foreign_keys=OFF;
--> statement-breakpoint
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
DROP TABLE `landing_doc_shares`;
--> statement-breakpoint
ALTER TABLE `landing_doc_shares_mantu` RENAME TO `landing_doc_shares`;
--> statement-breakpoint
CREATE UNIQUE INDEX `landing_doc_shares_token_hash` ON `landing_doc_shares` (`token_hash`);
--> statement-breakpoint
CREATE INDEX `idx_landing_doc_shares_page` ON `landing_doc_shares` (`page_id`, `created_at`);
--> statement-breakpoint
UPDATE `landing_opens` SET `page_id` = 'mantu' WHERE `page_id` = 'montu';
--> statement-breakpoint
PRAGMA foreign_keys=ON;
