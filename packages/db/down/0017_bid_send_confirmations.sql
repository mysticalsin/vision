-- Down migration for 0017. Drops only the send confirmation table.
DROP TABLE IF EXISTS `bid_send_confirmations`;
