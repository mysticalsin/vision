-- MCP connections: sealed service tokens, an empty https allowlist, and the latest test attempts.
-- No seed. Tokens are ciphertext only.
-- status, server_type, auth_method and permission are checked against the code enums. D1 has no down migration.
-- Manual rollback, only while these tables are still unused:
-- DROP TABLE IF EXISTS mcp_test_results;
-- DROP TABLE IF EXISTS mcp_connections;
-- DROP TABLE IF EXISTS mcp_allowlist;
-- DELETE FROM d1_migrations WHERE name = '0006_mcp_connections.sql';
CREATE TABLE `mcp_allowlist` (
	`origin` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `mcp_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`server_type` text NOT NULL CHECK (`server_type` IN ('outline', 'http', 'other')),
	`server_url` text NOT NULL,
	`auth_method` text NOT NULL CHECK (`auth_method` IN ('token')),
	`status` text NOT NULL CHECK (`status` IN ('not_connected', 'connected', 'connection_error', 'expired_credentials', 'disabled')),
	`active` integer NOT NULL,
	`permission` text NOT NULL CHECK (`permission` IN ('read_only')),
	`client_facing_allowed` integer DEFAULT 0 NOT NULL,
	`data_sources` text DEFAULT '[]' NOT NULL,
	`allowed_uses` text DEFAULT '[]' NOT NULL,
	`responsible_user_id` text NOT NULL,
	`credential_ciphertext` text,
	`credential_set_at` integer,
	`credential_set_by` text,
	`last_success_at` integer,
	`last_request_at` integer,
	`last_error_class` text,
	`tools` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`responsible_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`credential_set_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_connections_name_unique` ON `mcp_connections` (`name`);
--> statement-breakpoint
CREATE INDEX `idx_mcp_connections_status` ON `mcp_connections` (`status`);
--> statement-breakpoint
CREATE INDEX `idx_mcp_connections_responsible_user_id` ON `mcp_connections` (`responsible_user_id`);
--> statement-breakpoint
CREATE TABLE `mcp_test_results` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`started_at` integer NOT NULL,
	`elapsed_ms` integer NOT NULL,
	`outcome` text NOT NULL,
	`tool_count` integer NOT NULL,
	`tool_names` text NOT NULL,
	`attribution` text NOT NULL,
	`error_class` text,
	FOREIGN KEY (`connection_id`) REFERENCES `mcp_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_test_results_connection_started` ON `mcp_test_results` (`connection_id`,`started_at`);
