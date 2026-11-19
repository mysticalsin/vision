-- Removes the completion claim. completed_at is unchanged.
ALTER TABLE `uploads` DROP COLUMN `claimed_at`;
