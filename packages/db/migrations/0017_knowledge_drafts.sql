-- Pending OCR reviews. The file and the reading stay until the person saves.
-- Down migration: packages/db/down/0017_knowledge_drafts.sql
CREATE TABLE `knowledge_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`filename` text NOT NULL,
	`media_type` text NOT NULL,
	`byte_size` integer NOT NULL CHECK (`byte_size` >= 0),
	`content_sha256` text NOT NULL,
	`ocr_text` text NOT NULL,
	`ocr_recognized` text NOT NULL,
	`ocr_confidence` integer NOT NULL CHECK (`ocr_confidence` >= 0 AND `ocr_confidence` <= 100),
	`ocr_pages` text NOT NULL,
	`ocr_language` text,
	`ocr_script` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_knowledge_drafts_owner` ON `knowledge_drafts` (`tenant_id`, `owner_user_id`, `created_at`);
