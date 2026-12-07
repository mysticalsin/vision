-- Multi-file document shares (bundles). One share link can hold 1..50 files in order.
-- Additive migration: backfills existing single-document shares into document_share_items at position 0.
-- Down migration: packages/db/down/0031_document_share_items.sql
ALTER TABLE `document_shares` ADD COLUMN `title` text;
--> statement-breakpoint
CREATE TABLE `document_share_items` (
	`share_id` text NOT NULL,
	`document_id` text NOT NULL,
	`position` integer NOT NULL DEFAULT 0,
	PRIMARY KEY(`share_id`, `document_id`),
	FOREIGN KEY (`share_id`) REFERENCES `document_shares`(`id`) ON DELETE CASCADE,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_document_share_items_document` ON `document_share_items` (`document_id`);
--> statement-breakpoint
CREATE INDEX `idx_document_share_items_share_position` ON `document_share_items` (`share_id`, `position`);
--> statement-breakpoint
INSERT OR IGNORE INTO `document_share_items` (`share_id`, `document_id`, `position`)
SELECT `id`, `document_id`, 0 FROM `document_shares`;
