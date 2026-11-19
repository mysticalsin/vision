-- Down migration for 0012. Not applied by Wrangler.
DROP INDEX IF EXISTS `idx_knowledge_drafts_owner`;
--> statement-breakpoint
DROP TABLE IF EXISTS `knowledge_drafts`;
