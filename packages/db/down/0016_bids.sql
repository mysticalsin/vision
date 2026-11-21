-- Down migration for 0016. Drops the bid tables.
-- 0017 may already have added bid_send_confirmations, which references bids.
-- Drop that table first so this down does not leave it orphaned.
DROP TABLE IF EXISTS `bid_send_confirmations`;
--> statement-breakpoint
DROP TABLE IF EXISTS `bid_shares`;
--> statement-breakpoint
DROP TABLE IF EXISTS `bid_fields`;
--> statement-breakpoint
DROP TABLE IF EXISTS `bids`;
