-- Personalized landing pages and their attached Vision videos.
-- Down migration: packages/db/down/0021_personalized_landings.sql
CREATE TABLE `personalized_landings` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`customer` text NOT NULL CHECK (`customer` IN ('amaris', 'mantu')),
	`recipient_company` text NOT NULL DEFAULT '',
	`title` text NOT NULL,
	`status` text NOT NULL DEFAULT 'draft' CHECK (`status` IN ('draft', 'published', 'archived')),
	`archetype` text NOT NULL DEFAULT 'cinematic-screening',
	`anonymized` integer NOT NULL DEFAULT 0 CHECK (`anonymized` IN (0, 1)),
	`spec_json` text NOT NULL,
	`pack_json` text NOT NULL,
	`quality_json` text NOT NULL,
	`sources_json` text NOT NULL DEFAULT '[]',
	`engine` text NOT NULL DEFAULT 'deterministic',
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`published_at` integer,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_personalized_landings_slug` ON `personalized_landings` (`slug`);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landings_updated` ON `personalized_landings` (`updated_at`);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landings_status_slug` ON `personalized_landings` (`status`, `slug`);
--> statement-breakpoint
CREATE TABLE `personalized_landing_videos` (
	`landing_id` text NOT NULL,
	`video_id` text NOT NULL,
	`position` integer NOT NULL DEFAULT 0,
	`caption` text,
	`featured` integer NOT NULL DEFAULT 0 CHECK (`featured` IN (0, 1)),
	PRIMARY KEY (`landing_id`, `video_id`),
	FOREIGN KEY (`landing_id`) REFERENCES `personalized_landings`(`id`) ON DELETE CASCADE,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landing_videos_video` ON `personalized_landing_videos` (`video_id`);
