-- Indexes for knowledge listing/dedupe/chunk previews, shares & analytics date ranges,
-- viewer consent covering lookups, admin lists, notifications, admin sign-in links,
-- retention purges (sessions, OTP, read notifications, 90-day buyer content),
-- landing shares/opens/personalized landings, video detections, overdue facts,
-- scope reviews and dev outbox.
-- Down migration: packages/db/down/0028_api_query_indexes.sql
CREATE INDEX `idx_source_items_tenant_sha` ON `source_items` (`tenant_id`, `content_sha256`);
--> statement-breakpoint
CREATE INDEX `idx_source_items_tenant_retrieved` ON `source_items` (`tenant_id`, `retrieved_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_knowledge_chunks_item_ordinal` ON `knowledge_chunks` (`item_id`, `ordinal`);
--> statement-breakpoint
CREATE INDEX `idx_shares_created_at_id` ON `shares` (`created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_viewers_first_verified_at` ON `viewers` (`first_verified_at`);
--> statement-breakpoint
CREATE INDEX `idx_viewers_share_last_seen` ON `viewers` (`share_id`, `last_seen_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_viewer_consents_decided` ON `viewer_consents` (`decided_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_viewer_consents_viewer_policy_decided` ON `viewer_consents` (`viewer_id`, `policy_version`, `decided_at`, `id`, `analytics`);
--> statement-breakpoint
CREATE INDEX `idx_users_created_at_id` ON `users` (`created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_users_active_admins` ON `users` (`id`) WHERE `role` = 'admin' AND `disabled_at` IS NULL;
--> statement-breakpoint
CREATE INDEX `idx_audit_log_action_created` ON `audit_log` (`action`, `created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_notifications_user_created` ON `notifications` (`user_id`, `created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_notifications_read_at` ON `notifications` (`read_at`) WHERE `read_at` IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `idx_otp_challenges_created_at` ON `otp_challenges` (`created_at`);
--> statement-breakpoint
CREATE INDEX `idx_otp_challenges_admin_link_hash` ON `otp_challenges` (`code_hash`) WHERE `purpose` = 'admin_link' AND `consumed_at` IS NULL;
--> statement-breakpoint
CREATE INDEX `idx_sessions_last_seen_at` ON `sessions` (`last_seen_at`);
--> statement-breakpoint
CREATE INDEX `idx_share_questions_created_at_id` ON `share_questions` (`created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_assumption_entries_first_stored` ON `assumption_entries` (`first_stored_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_calculator_opens_first_stored` ON `calculator_opens` (`first_stored_at`, `share_id`, `viewer_id`);
--> statement-breakpoint
CREATE INDEX `idx_champion_briefs_first_stored` ON `champion_briefs` (`first_stored_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_buyer_content_clock_first_stored` ON `buyer_content_clock` (`first_stored_at`, `kind`, `key`);
--> statement-breakpoint
CREATE INDEX `idx_landing_opens_opened_at_id` ON `landing_opens` (`opened_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_landing_doc_opens_share_created` ON `landing_doc_opens` (`share_id`, `created_at`, `email`);
--> statement-breakpoint
CREATE INDEX `idx_landing_doc_sessions_share` ON `landing_doc_sessions` (`share_id`);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landings_customer_status_updated` ON `personalized_landings` (`customer`, `status`, `updated_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landings_status_updated` ON `personalized_landings` (`status`, `updated_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_personalized_landings_customer_updated` ON `personalized_landings` (`customer`, `updated_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_detections_version_start` ON `detections` (`version_id`, `start_ms`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_company_facts_tenant_due` ON `company_facts` (`tenant_id`, `review_due_at`, `subject`);
--> statement-breakpoint
CREATE INDEX `idx_scope_reviews_status_created` ON `scope_reviews` (`status`, `created_at`);
--> statement-breakpoint
CREATE INDEX `idx_dev_outbox_to_created` ON `dev_outbox` (`to_email`, `created_at`, `id`);
