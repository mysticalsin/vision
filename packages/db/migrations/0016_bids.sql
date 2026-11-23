-- Bids and the filled fields of one proposal template.
-- 0012, 0013 and 0014 are reserved. 0015 is the facts register. This file does not change them.
-- Facts and bids are not deleted here. The daily retention job does not reference these tables.
-- Down migration: packages/db/down/0016_bids.sql
CREATE TABLE `bids` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`title` text NOT NULL CHECK (length(`title`) BETWEEN 1 AND 200),
	`company` text NOT NULL CHECK (`company` IN ('mantu', 'amaris')),
	`template_id` text NOT NULL CHECK (`template_id` = 'proposal-v1'),
	`template_version` integer NOT NULL CHECK (`template_version` = 1),
	`rfp_item_id` text,
	`rfp_text` text NOT NULL CHECK (length(`rfp_text`) <= 100000),
	`context` text NOT NULL CHECK (length(`context`) <= 8000),
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`rfp_item_id`) REFERENCES `source_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_bids_tenant_updated` ON `bids` (`tenant_id`, `updated_at`);
--> statement-breakpoint
CREATE TABLE `bid_fields` (
	`bid_id` text NOT NULL,
	`field_id` text NOT NULL,
	`status` text NOT NULL CHECK (`status` IN ('filled', 'empty')),
	`value` text NOT NULL,
	`reason` text,
	`owner_section` text NOT NULL,
	`rule` text NOT NULL CHECK (`rule` IN ('register', 'document', 'context', 'knowledge', 'always_validate')),
	`citation` text,
	`validated_by` text,
	`validated_at` integer,
	PRIMARY KEY (`bid_id`, `field_id`),
	FOREIGN KEY (`bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`validated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_bid_fields_bid` ON `bid_fields` (`bid_id`);
--> statement-breakpoint
CREATE TABLE `bid_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`bid_id` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_bid_shares_bid` ON `bid_shares` (`bid_id`);
