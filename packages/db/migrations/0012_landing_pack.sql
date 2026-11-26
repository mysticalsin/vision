-- Landing packs: one JSON page bound to one library video, plus the consent and visit rows.
-- The anonymise column is a stored flag. No pipeline runs in this migration.
-- Down migration: packages/db/down/0012_landing_pack.sql
CREATE TABLE `landing_packs` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('draft', 'published')),
	`video_id` text NOT NULL,
	`document` text NOT NULL,
	`anonymize` integer NOT NULL CHECK (`anonymize` IN (0, 1)),
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`published_at` integer,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_landing_packs_slug` ON `landing_packs` (`slug`);
--> statement-breakpoint
CREATE INDEX `idx_landing_packs_video_id` ON `landing_packs` (`video_id`);
--> statement-breakpoint
CREATE TABLE `landing_visitors` (
	`id` text PRIMARY KEY NOT NULL,
	`pack_id` text NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`pack_id`) REFERENCES `landing_packs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_landing_visitors_pack_email` ON `landing_visitors` (`pack_id`, `email`);
--> statement-breakpoint
CREATE TABLE `landing_sessions` (
	`id_hash` text PRIMARY KEY NOT NULL,
	`visitor_id` text NOT NULL,
	`pack_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`visitor_id`) REFERENCES `landing_visitors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pack_id`) REFERENCES `landing_packs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_landing_sessions_pack_id` ON `landing_sessions` (`pack_id`);
--> statement-breakpoint
CREATE TABLE `landing_consents` (
	`id` text PRIMARY KEY NOT NULL,
	`visitor_id` text NOT NULL,
	`analytics` integer NOT NULL CHECK (`analytics` IN (0, 1)),
	`policy_version` text NOT NULL,
	`decided_at` integer NOT NULL,
	FOREIGN KEY (`visitor_id`) REFERENCES `landing_visitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_landing_consents_visitor_id_decided_at` ON `landing_consents` (`visitor_id`, `decided_at`);
--> statement-breakpoint
CREATE TABLE `landing_view_events` (
	`id` text PRIMARY KEY NOT NULL,
	`pack_id` text NOT NULL,
	`visitor_id` text NOT NULL,
	`occurred_at` integer NOT NULL,
	FOREIGN KEY (`pack_id`) REFERENCES `landing_packs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`visitor_id`) REFERENCES `landing_visitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_landing_view_events_pack_id_occurred_at` ON `landing_view_events` (`pack_id`, `occurred_at`);
