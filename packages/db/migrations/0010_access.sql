-- Roles, the sections they grant, and who holds them. Region scope is derived, never typed in by hand.
-- Existing users.role values are copied: admin to Admin, anything else to Manager. The column stays.
CREATE TABLE `roles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`system` integer NOT NULL CHECK (`system` IN (0, 1)),
	`created_by` text,
	`updated_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roles_name_unique` ON `roles` (`name`);
--> statement-breakpoint
CREATE TABLE `role_sections` (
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
CREATE TABLE `user_roles` (
	`user_id` text NOT NULL,
	`role_id` text NOT NULL,
	`granted_by` text,
	`granted_at` integer NOT NULL,
	PRIMARY KEY (`user_id`, `role_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`granted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_user_roles_role_id` ON `user_roles` (`role_id`);
--> statement-breakpoint
CREATE TABLE `access_region_map` (
	`mapping_version` integer NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`region` text NOT NULL,
	PRIMARY KEY (`mapping_version`, `kind`, `value`),
	CHECK (`kind` IN ('location', 'team', 'powerbi'))
);
--> statement-breakpoint
CREATE TABLE `access_scopes` (
	`user_id` text PRIMARY KEY NOT NULL,
	`regions` text NOT NULL,
	`director` integer NOT NULL CHECK (`director` IN (0, 1)),
	`computed_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `scope_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`inputs` text NOT NULL,
	`mapping_version` integer NOT NULL,
	`result` text NOT NULL,
	`reason` text,
	`computed_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_scope_decisions_user` ON `scope_decisions` (`user_id`, `computed_at`);
--> statement-breakpoint
CREATE TABLE `scope_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`reason` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('open', 'resolved')),
	`exception_regions` text,
	`exception_expires_at` integer,
	`resolved_by` text,
	`resolution_reason` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resolved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_scope_reviews_user` ON `scope_reviews` (`user_id`, `status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `scope_reviews_one_open` ON `scope_reviews` (`user_id`, `reason`) WHERE `status` = 'open';
--> statement-breakpoint
INSERT INTO `roles` (`id`, `name`, `system`, `created_by`, `updated_by`, `created_at`, `updated_at`) VALUES
	('role_admin', 'Admin', 1, NULL, NULL, 0, 0),
	('role_manager', 'Manager', 1, NULL, NULL, 0, 0),
	('role_bid_manager', 'Bid manager', 1, NULL, NULL, 0, 0),
	('role_bid_contributor', 'Bid contributor', 1, NULL, NULL, 0, 0),
	('role_pricing_approver', 'Pricing approver', 1, NULL, NULL, 0, 0),
	('role_reviewer', 'Reviewer', 1, NULL, NULL, 0, 0),
	('role_director', 'Director', 1, NULL, NULL, 0, 0);
--> statement-breakpoint
INSERT INTO `role_sections` (`role_id`, `section`) VALUES
	('role_admin', 'videos'),
	('role_admin', 'shares'),
	('role_admin', 'bid'),
	('role_admin', 'bid.qualify'),
	('role_admin', 'bid.solution'),
	('role_admin', 'bid.pricing'),
	('role_admin', 'bid.pricing.approve'),
	('role_admin', 'bid.drafting'),
	('role_admin', 'bid.reviews'),
	('role_admin', 'bid.approve'),
	('role_admin', 'winloss'),
	('role_admin', 'knowledge.read'),
	('role_admin', 'knowledge.admin'),
	('role_admin', 'access.admin'),
	('role_admin', 'platform.admin'),
	('role_manager', 'videos'),
	('role_manager', 'shares'),
	('role_bid_manager', 'bid'),
	('role_bid_manager', 'bid.qualify'),
	('role_bid_manager', 'bid.solution'),
	('role_bid_manager', 'bid.pricing'),
	('role_bid_manager', 'bid.drafting'),
	('role_bid_manager', 'bid.reviews'),
	('role_bid_manager', 'winloss'),
	('role_bid_manager', 'knowledge.read'),
	('role_bid_contributor', 'bid'),
	('role_bid_contributor', 'bid.solution'),
	('role_bid_contributor', 'bid.drafting'),
	('role_bid_contributor', 'knowledge.read'),
	('role_pricing_approver', 'bid'),
	('role_pricing_approver', 'bid.pricing'),
	('role_pricing_approver', 'bid.pricing.approve'),
	('role_reviewer', 'bid'),
	('role_reviewer', 'bid.reviews'),
	('role_director', 'bid'),
	('role_director', 'bid.qualify'),
	('role_director', 'bid.approve'),
	('role_director', 'winloss'),
	('role_director', 'knowledge.read');
--> statement-breakpoint
INSERT INTO `user_roles` (`user_id`, `role_id`, `granted_by`, `granted_at`)
SELECT `id`, CASE `role` WHEN 'admin' THEN 'role_admin' ELSE 'role_manager' END, NULL, `created_at`
FROM `users`;
