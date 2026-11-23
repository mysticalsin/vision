-- Problem room: one synthetic template, one synthetic proof, buyer assumptions, a champion brief,
-- and a content-free first-seen clock. Additive. Existing stories stay non-synthetic.
ALTER TABLE `videos` ADD `synthetic` integer DEFAULT 0 NOT NULL CHECK (`synthetic` IN (0, 1));
--> statement-breakpoint
CREATE TABLE `problem_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`name` text NOT NULL,
	`problem_statement` text NOT NULL,
	`assumptions` text NOT NULL,
	`synthetic` integer NOT NULL CHECK (`synthetic` IN (0, 1)),
	`status` text DEFAULT 'draft' NOT NULL CHECK (`status` IN ('draft', 'approved')),
	`approved_by` text,
	`approved_at` integer,
	`first_stored_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `problem_templates_share_id_unique` ON `problem_templates` (`share_id`);
--> statement-breakpoint
CREATE TABLE `proof_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`template_id` text NOT NULL,
	`video_id` text NOT NULL,
	`bound_by` text,
	`bound_at` integer NOT NULL,
	`first_stored_at` integer NOT NULL,
	FOREIGN KEY (`template_id`) REFERENCES `problem_templates`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`bound_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `proof_bindings_template_id_unique` ON `proof_bindings` (`template_id`);
--> statement-breakpoint
CREATE TABLE `assumption_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`viewer_id` text NOT NULL,
	`assumption_id` text NOT NULL,
	`value` real NOT NULL,
	`unit` text NOT NULL,
	`first_stored_at` integer NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`viewer_id`) REFERENCES `viewers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assumption_entries_buyer_assumption` ON `assumption_entries` (`share_id`,`viewer_id`,`assumption_id`);
--> statement-breakpoint
CREATE INDEX `idx_assumption_entries_viewer_id` ON `assumption_entries` (`viewer_id`);
--> statement-breakpoint
CREATE TABLE `calculator_opens` (
	`share_id` text NOT NULL,
	`viewer_id` text NOT NULL,
	`first_stored_at` integer NOT NULL,
	PRIMARY KEY(`share_id`, `viewer_id`),
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`viewer_id`) REFERENCES `viewers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_calculator_opens_viewer_id` ON `calculator_opens` (`viewer_id`);
--> statement-breakpoint
CREATE TABLE `champion_briefs` (
	`id` text PRIMARY KEY NOT NULL,
	`share_id` text NOT NULL,
	`viewer_id` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL CHECK (`status` IN ('draft', 'released')),
	`body` text NOT NULL,
	`first_stored_at` integer NOT NULL,
	`released_by` text,
	`released_at` integer,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`viewer_id`) REFERENCES `viewers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`released_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `champion_briefs_buyer` ON `champion_briefs` (`share_id`,`viewer_id`);
--> statement-breakpoint
CREATE INDEX `idx_champion_briefs_viewer_id` ON `champion_briefs` (`viewer_id`);
--> statement-breakpoint
CREATE TABLE `buyer_content_clock` (
	`kind` text NOT NULL CHECK (`kind` IN ('entry', 'open', 'brief', 'question')),
	`key` text NOT NULL,
	`first_stored_at` integer NOT NULL,
	PRIMARY KEY(`kind`, `key`)
);
