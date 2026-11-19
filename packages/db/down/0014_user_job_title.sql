-- Down migration for 0014. Not applied by Wrangler.
ALTER TABLE `users` DROP COLUMN `job_title`;
