-- Down migration for 0019. Not applied by Wrangler.
ALTER TABLE `users` DROP COLUMN `job_title`;
