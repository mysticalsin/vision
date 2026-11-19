-- A display title for a person. It does not grant a section.
-- Down migration: packages/db/down/0014_user_job_title.sql
ALTER TABLE `users` ADD COLUMN `job_title` text;
