-- How a screening is opened. `email` keeps the email code (or Cloudflare Access PIN).
-- `public` lets anyone with the link watch, with no email. Existing rows stay `email`.
-- Down migration: packages/db/down/0029_share_access.sql
ALTER TABLE `shares` ADD `access_mode` text NOT NULL DEFAULT 'email';
