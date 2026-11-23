-- Down migration for 0011. Not applied by Wrangler. Drops the knowledge tables and
-- puts back the knowledge.read and knowledge.admin rows the up migration remapped.
CREATE TABLE IF NOT EXISTS `knowledge_grant_remap` (
	`role_id` text NOT NULL,
	`section` text NOT NULL,
	PRIMARY KEY (`role_id`, `section`)
);
--> statement-breakpoint
DELETE FROM `role_sections` WHERE `section` = 'knowledge';
--> statement-breakpoint
DROP TABLE IF EXISTS `role_sections__previous`;
--> statement-breakpoint
CREATE TABLE `role_sections__previous` (
	`role_id` text NOT NULL,
	`section` text NOT NULL,
	PRIMARY KEY (`role_id`, `section`),
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade,
	CHECK (`section` IN (
		'videos', 'shares', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing',
		'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss',
		'knowledge.read', 'knowledge.admin', 'access.admin', 'platform.admin'
	))
);
--> statement-breakpoint
INSERT INTO `role_sections__previous` (`role_id`, `section`)
SELECT `role_id`, `section` FROM `role_sections`;
--> statement-breakpoint
DROP TABLE `role_sections`;
--> statement-breakpoint
ALTER TABLE `role_sections__previous` RENAME TO `role_sections`;
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT 'role_admin', 'knowledge.read'
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` WHERE `role_id` = 'role_admin' AND `section` = 'knowledge.read'
);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT 'role_admin', 'knowledge.admin'
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` WHERE `role_id` = 'role_admin' AND `section` = 'knowledge.admin'
);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT 'role_bid_manager', 'knowledge.read'
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` WHERE `role_id` = 'role_bid_manager' AND `section` = 'knowledge.read'
);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT 'role_bid_contributor', 'knowledge.read'
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` WHERE `role_id` = 'role_bid_contributor' AND `section` = 'knowledge.read'
);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT 'role_director', 'knowledge.read'
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` WHERE `role_id` = 'role_director' AND `section` = 'knowledge.read'
);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`)
SELECT `role_id`, `section` FROM `knowledge_grant_remap` AS old
WHERE NOT EXISTS (
	SELECT 1 FROM `role_sections` AS held
	WHERE held.`role_id` = old.`role_id` AND held.`section` = old.`section`
);
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_grant_remap`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_au`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_ad`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `knowledge_chunks_ai`;
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_fts`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_knowledge_chunks_tenant`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_knowledge_chunks_item`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_knowledge_chunks_version_ordinal`;
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_chunks`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_item_versions_item`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_item_versions_item_sha`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_item_versions_tenant_sha`;
--> statement-breakpoint
DROP TABLE IF EXISTS `item_versions`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_source_items_filters`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_source_items_owner`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_source_items_source`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_source_items_owner_sha`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_source_items_tenant_sha`;
--> statement-breakpoint
DROP TABLE IF EXISTS `source_items`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_knowledge_sources_tenant`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_knowledge_sources_tenant_adapter`;
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_sources`;
