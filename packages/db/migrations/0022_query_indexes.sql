-- Indexes for the admin video list, the review queue, live shares, viewer forwards,
-- notification payload filters and the exception audit.
-- Down migration: packages/db/down/0022_query_indexes.sql
CREATE INDEX `idx_videos_list_created` ON `videos` (`created_at`, `id`) WHERE `status` <> 'deleted';
--> statement-breakpoint
CREATE INDEX `idx_videos_status_created` ON `videos` (`status`, `created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_video_versions_status_created` ON `video_versions` (`status`, `created_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_shares_live` ON `shares` (`expires_at`) WHERE `revoked_at` IS NULL;
--> statement-breakpoint
CREATE INDEX `idx_viewers_origin_verified` ON `viewers` (`origin`, `first_verified_at`, `id`);
--> statement-breakpoint
CREATE INDEX `idx_notifications_names_customer` ON `notifications` (
	json_extract(`payload`, '$.customerId'),
	json_extract(`payload`, '$.videoId')
) WHERE `kind` = 'video_names_customer';
--> statement-breakpoint
CREATE INDEX `idx_notifications_share_flagged` ON `notifications` (
	`user_id`,
	json_extract(`payload`, '$.shareId'),
	json_extract(`payload`, '$.videoId')
) WHERE `kind` = 'share_flagged';
--> statement-breakpoint
CREATE INDEX `idx_audit_action_target` ON `audit_log` (`action`, `target_id`);
--> statement-breakpoint
CREATE INDEX `idx_scope_reviews_status_expires` ON `scope_reviews` (`status`, `exception_expires_at`);
