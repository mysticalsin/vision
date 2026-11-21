-- Company facts for Mantu and Amaris: a fact, a rate card, or a skill.
-- 0012 and 0013 are reserved by another change. 0014 is reserved by retention.
-- This file does not use those numbers and does not alter role_sections or knowledge_fts.
-- Down migration: packages/db/down/0015_company_facts.sql
CREATE TABLE `company_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`company` text NOT NULL CHECK (`company` IN ('mantu', 'amaris')),
	`kind` text NOT NULL CHECK (`kind` IN ('fact', 'rate_card', 'skill')),
	`subject` text NOT NULL CHECK (length(`subject`) BETWEEN 1 AND 200),
	`value` text NOT NULL CHECK (length(`value`) BETWEEN 1 AND 500),
	`source` text NOT NULL CHECK (length(`source`) BETWEEN 1 AND 8000 AND instr(`source`, `value`) > 0),
	`owner_section` text NOT NULL CHECK (`owner_section` IN (
		'videos', 'shares', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing',
		'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss',
		'knowledge', 'access.admin', 'platform.admin'
	)),
	`verified_at` integer,
	`review_due_at` integer NOT NULL CHECK (`review_due_at` > 0),
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CHECK (`verified_at` IS NULL OR `verified_at` > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_company_facts_identity` ON `company_facts` (`tenant_id`, `company`, `kind`, `subject`, `owner_section`);
--> statement-breakpoint
CREATE INDEX `idx_company_facts_owner_due` ON `company_facts` (`owner_section`, `review_due_at`);
--> statement-breakpoint
CREATE INDEX `idx_company_facts_tenant` ON `company_facts` (`tenant_id`);
--> statement-breakpoint
CREATE TABLE `company_fact_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`fact_id` text NOT NULL,
	`previous_value` text NOT NULL CHECK (length(`previous_value`) BETWEEN 1 AND 500),
	`changed_by` text NOT NULL,
	`changed_at` integer NOT NULL,
	FOREIGN KEY (`fact_id`) REFERENCES `company_facts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_company_fact_revisions_fact` ON `company_fact_revisions` (`fact_id`, `changed_at`);
