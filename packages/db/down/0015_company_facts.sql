-- Down migration for 0015. Drops only the facts tables.
-- The unique index includes owner_section and is dropped with company_facts.
DROP TABLE IF EXISTS `company_fact_revisions`;
--> statement-breakpoint
DROP TABLE IF EXISTS `company_facts`;
