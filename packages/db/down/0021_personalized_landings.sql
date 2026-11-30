-- Down migration for 0021. Drops the personalized landing page tables only.
DROP TABLE IF EXISTS `personalized_landing_videos`;
--> statement-breakpoint
DROP TABLE IF EXISTS `personalized_landings`;
