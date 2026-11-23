-- Down migration for 0007. Not applied by the test runner or by this change.
-- Drops only the tables, the indexes, and the column that 0007 added. 0006 stays.
DROP INDEX IF EXISTS `idx_champion_briefs_viewer_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_calculator_opens_viewer_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `idx_assumption_entries_viewer_id`;
--> statement-breakpoint
DROP TABLE IF EXISTS `buyer_content_clock`;
--> statement-breakpoint
DROP TABLE IF EXISTS `champion_briefs`;
--> statement-breakpoint
DROP TABLE IF EXISTS `calculator_opens`;
--> statement-breakpoint
DROP TABLE IF EXISTS `assumption_entries`;
--> statement-breakpoint
DROP TABLE IF EXISTS `proof_bindings`;
--> statement-breakpoint
DROP TABLE IF EXISTS `problem_templates`;
--> statement-breakpoint
ALTER TABLE `videos` DROP COLUMN `synthetic`;
