-- Down migration for 0013. Not applied by the test runner or by this change.
DROP TABLE IF EXISTS `landing_view_events`;
--> statement-breakpoint
DROP TABLE IF EXISTS `landing_consents`;
--> statement-breakpoint
DROP TABLE IF EXISTS `landing_sessions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `landing_visitors`;
--> statement-breakpoint
DROP TABLE IF EXISTS `landing_packs`;
