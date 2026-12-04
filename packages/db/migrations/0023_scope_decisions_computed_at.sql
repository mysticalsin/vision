-- The daily purge deletes scope_decisions by computed_at alone.
-- idx_scope_decisions_user leads with user_id, so it does not serve that filter.
-- Down migration: packages/db/down/0023_scope_decisions_computed_at.sql
CREATE INDEX `idx_scope_decisions_computed_at` ON `scope_decisions` (`computed_at`);
