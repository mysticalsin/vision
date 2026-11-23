-- Knowledge items, their versions and heading-aware chunks, plus the FTS5 index over chunk text.
-- Every table carries tenant_id. Uploads use tenant 'local'.
-- knowledge_fts is an FTS5 external-content table, kept in sync by triggers, same shape as 0002_fts.
-- Down migration: packages/db/down/0011_knowledge.sql
CREATE TABLE `knowledge_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`adapter` text NOT NULL CHECK (`adapter` IN ('upload', 'mcp', 'graph')),
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_knowledge_sources_tenant_adapter` ON `knowledge_sources` (`tenant_id`, `adapter`, `name`);
--> statement-breakpoint
CREATE INDEX `idx_knowledge_sources_tenant` ON `knowledge_sources` (`tenant_id`);
--> statement-breakpoint
CREATE TABLE `source_items` (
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
-- Every role that holds knowledge.read or knowledge.admin receives `knowledge`, once.
-- The old rows are kept in knowledge_grant_remap so the down migration can restore them exactly.
CREATE TABLE `knowledge_grant_remap` (
	`role_id` text NOT NULL,
	`section` text NOT NULL,
	PRIMARY KEY (`role_id`, `section`)
);
--> statement-breakpoint
INSERT INTO `knowledge_grant_remap` (`role_id`, `section`)
SELECT `role_id`, `section` FROM `role_sections`
WHERE `section` IN ('knowledge.read', 'knowledge.admin');
--> statement-breakpoint
DROP TABLE IF EXISTS `role_sections__knowledge`;
--> statement-breakpoint
CREATE TABLE `role_sections__knowledge` (
	`role_id` text NOT NULL,
	`section` text NOT NULL,
	PRIMARY KEY (`role_id`, `section`),
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade,
	CHECK (`section` IN (
		'videos', 'shares', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing',
		'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss',
		'knowledge', 'access.admin', 'platform.admin'
	))
);
--> statement-breakpoint
INSERT INTO `role_sections__knowledge` (`role_id`, `section`)
SELECT `role_id`, `section` FROM `role_sections`
WHERE `section` NOT IN ('knowledge.read', 'knowledge.admin');
--> statement-breakpoint
INSERT INTO `role_sections__knowledge` (`role_id`, `section`)
SELECT DISTINCT `role_id`, 'knowledge' FROM `knowledge_grant_remap` AS old
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections__knowledge` AS held
	WHERE held.`role_id` = old.`role_id` AND held.`section` = 'knowledge'
);
--> statement-breakpoint
DROP TABLE `role_sections`;
--> statement-breakpoint
ALTER TABLE `role_sections__knowledge` RENAME TO `role_sections`;
