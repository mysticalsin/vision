-- One single-use confirmation for sending a bid. 0016 is the bid tables. This file does not change them.
-- Down migration: packages/db/down/0017_bid_send_confirmations.sql
CREATE TABLE `bid_send_confirmations` (
	`id` text PRIMARY KEY NOT NULL,
	`bid_id` text NOT NULL,
	`user_id` text NOT NULL,
	`document_hash` text NOT NULL,
	`recipients` text NOT NULL,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	FOREIGN KEY (`bid_id`) REFERENCES `bids`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_bid_send_confirmations_bid` ON `bid_send_confirmations` (`bid_id`);
