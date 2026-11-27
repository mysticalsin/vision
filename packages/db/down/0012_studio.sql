-- Down migration for 0012. Not applied by Wrangler.
-- Drops Studio tables and the studio grant. The role_sections check is left able to name
-- `studio` so a later migration can copy rows; no role still holds that section.
DELETE FROM `role_sections` WHERE `section` = 'studio';
--> statement-breakpoint
DROP TABLE IF EXISTS `document_opens`;
--> statement-breakpoint
DROP TABLE IF EXISTS `share_documents`;
--> statement-breakpoint
DROP TABLE IF EXISTS `document_uploads`;
--> statement-breakpoint
DROP TABLE IF EXISTS `document_versions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `documents`;
--> statement-breakpoint
ALTER TABLE `viewer_sessions` DROP COLUMN `password_ok`;
