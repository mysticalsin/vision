-- A completion claim is its own column. completed_at stays the done mark.
-- Existing rows have claimed_at null, so an unfinished upload stays open.
ALTER TABLE `uploads` ADD `claimed_at` integer;
