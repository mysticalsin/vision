-- Down migration for 0018. Not applied by Wrangler.
-- Confidential rows become internal, then the old check is restored by the same copy.
UPDATE `source_items` SET `confidentiality` = 'internal' WHERE `confidentiality` = 'confidential';
--> statement-breakpoint
-- The up migration is reversed by restoring the check from 0011. Apply that file's
-- source_items definition only after this update. The copy is the reverse of 0018.
CREATE TABLE `knowledge_chunks__hold` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`item_id` text NOT NULL,
	`version_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`heading` text,
	`text` text NOT NULL,
	`token_count` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `knowledge_chunks__hold` (`id`, `tenant_id`, `item_id`, `version_id`, `ordinal`, `heading`, `text`, `token_count`)
SELECT `id`, `tenant_id`, `item_id`, `version_id`, `ordinal`, `heading`, `text`, `token_count` FROM `knowledge_chunks`;
--> statement-breakpoint
CREATE TABLE `item_versions__hold` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`item_id` text NOT NULL,
	`content_sha256` text NOT NULL,
	`byte_size` integer NOT NULL,
	`media_type` text NOT NULL,
	`created_at` integer NOT NULL,
	`retrieved_at` integer NOT NULL,
	`retrieved_by` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `item_versions__hold` (`id`, `tenant_id`, `item_id`, `content_sha256`, `byte_size`, `media_type`, `created_at`, `retrieved_at`, `retrieved_by`)
SELECT `id`, `tenant_id`, `item_id`, `content_sha256`, `byte_size`, `media_type`, `created_at`, `retrieved_at`, `retrieved_by` FROM `item_versions`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_au`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_ad`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_ai`;
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_fts`;
--> statement-breakpoint
DROP TABLE `knowledge_chunks`;
--> statement-breakpoint
DROP TABLE `item_versions`;
--> statement-breakpoint
CREATE TABLE `source_items__next` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`source_id` text NOT NULL,
	`adapter` text NOT NULL CHECK (`adapter` IN ('upload', 'mcp', 'graph')),
	`kind` text NOT NULL CHECK (`kind` IN ('proposal', 'success_story', 'rfp', 'company_fact', 'crm_record', 'other')),
	`label` text NOT NULL CHECK (`label` IN ('sales_knowledge', 'client_references', 'case_studies', 'recruitment', 'internal_processes', 'project_records', 'marketing', 'confidential_customer')),
	`confidentiality` text NOT NULL CHECK (`confidentiality` IN ('internal', 'named_client', 'external')),
	`region` text,
	`client` text,
	`sector` text,
	`year` integer CHECK (`year` IS NULL OR (`year` >= 1900 AND `year` <= 2100)),
	`locator` text NOT NULL,
	`title` text NOT NULL,
	`web_url` text,
	`author` text,
	`source_modified_at` integer,
	`retrieved_at` integer NOT NULL,
	`retrieved_by` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`content_sha256` text NOT NULL,
	`rights` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `knowledge_sources`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`retrieved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `source_items__next` (`id`, `tenant_id`, `source_id`, `adapter`, `kind`, `label`, `confidentiality`, `region`, `client`, `sector`, `year`, `locator`, `title`, `web_url`, `author`, `source_modified_at`, `retrieved_at`, `retrieved_by`, `owner_user_id`, `content_sha256`, `rights`, `created_at`, `updated_at`)
SELECT `id`, `tenant_id`, `source_id`, `adapter`, `kind`, `label`, `confidentiality`, `region`, `client`, `sector`, `year`, `locator`, `title`, `web_url`, `author`, `source_modified_at`, `retrieved_at`, `retrieved_by`, `owner_user_id`, `content_sha256`, `rights`, `created_at`, `updated_at` FROM `source_items`;
--> statement-breakpoint
DROP TABLE `source_items`;
--> statement-breakpoint
ALTER TABLE `source_items__next` RENAME TO `source_items`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_source_items_owner_sha` ON `source_items` (`tenant_id`, `owner_user_id`, `content_sha256`);
--> statement-breakpoint
CREATE INDEX `idx_source_items_source` ON `source_items` (`source_id`);
--> statement-breakpoint
CREATE INDEX `idx_source_items_owner` ON `source_items` (`owner_user_id`);
--> statement-breakpoint
CREATE INDEX `idx_source_items_filters` ON `source_items` (`tenant_id`, `kind`, `label`, `region`, `year`);
--> statement-breakpoint
CREATE TABLE `item_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`item_id` text NOT NULL,
	`content_sha256` text NOT NULL,
	`byte_size` integer NOT NULL CHECK (`byte_size` >= 0),
	`media_type` text NOT NULL,
	`created_at` integer NOT NULL,
	`retrieved_at` integer NOT NULL,
	`retrieved_by` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `source_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`retrieved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `item_versions` (`id`, `tenant_id`, `item_id`, `content_sha256`, `byte_size`, `media_type`, `created_at`, `retrieved_at`, `retrieved_by`)
SELECT `id`, `tenant_id`, `item_id`, `content_sha256`, `byte_size`, `media_type`, `created_at`, `retrieved_at`, `retrieved_by` FROM `item_versions__hold`;
--> statement-breakpoint
DROP TABLE `item_versions__hold`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_item_versions_item_sha` ON `item_versions` (`item_id`, `content_sha256`);
--> statement-breakpoint
CREATE INDEX `idx_item_versions_item` ON `item_versions` (`item_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE `knowledge_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`item_id` text NOT NULL,
	`version_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`heading` text,
	`text` text NOT NULL,
	`token_count` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `source_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`version_id`) REFERENCES `item_versions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_knowledge_chunks_version_ordinal` ON `knowledge_chunks` (`version_id`, `ordinal`);
--> statement-breakpoint
CREATE INDEX `idx_knowledge_chunks_item` ON `knowledge_chunks` (`item_id`);
--> statement-breakpoint
CREATE INDEX `idx_knowledge_chunks_tenant` ON `knowledge_chunks` (`tenant_id`);
--> statement-breakpoint
CREATE VIRTUAL TABLE `knowledge_fts` USING fts5(
	text,
	tenant_id UNINDEXED,
	content='knowledge_chunks',
	content_rowid='rowid'
);
--> statement-breakpoint
CREATE TRIGGER `knowledge_chunks_ai` AFTER INSERT ON `knowledge_chunks` BEGIN
	INSERT INTO `knowledge_fts`(rowid, text, tenant_id) VALUES (new.rowid, new.text, new.tenant_id);
END;
--> statement-breakpoint
CREATE TRIGGER `knowledge_chunks_ad` AFTER DELETE ON `knowledge_chunks` BEGIN
	INSERT INTO `knowledge_fts`(`knowledge_fts`, rowid, text, tenant_id) VALUES ('delete', old.rowid, old.text, old.tenant_id);
END;
--> statement-breakpoint
CREATE TRIGGER `knowledge_chunks_au` AFTER UPDATE ON `knowledge_chunks` BEGIN
	INSERT INTO `knowledge_fts`(`knowledge_fts`, rowid, text, tenant_id) VALUES ('delete', old.rowid, old.text, old.tenant_id);
	INSERT INTO `knowledge_fts`(rowid, text, tenant_id) VALUES (new.rowid, new.text, new.tenant_id);
END;
--> statement-breakpoint
INSERT INTO `knowledge_chunks` (`id`, `tenant_id`, `item_id`, `version_id`, `ordinal`, `heading`, `text`, `token_count`)
SELECT `id`, `tenant_id`, `item_id`, `version_id`, `ordinal`, `heading`, `text`, `token_count` FROM `knowledge_chunks__hold`;
--> statement-breakpoint
DROP TABLE `knowledge_chunks__hold`;
