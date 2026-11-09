-- Champion brief: one per screening, started by its staff from a problem template, editable by its verified viewers
-- while shared with them, then released by staff (the released text is kept as it was). Additive.
CREATE TABLE `share_briefs` (
	`share_id` text PRIMARY KEY NOT NULL,
	`template_id` text NOT NULL,
	`template_version` integer NOT NULL,
	`assumptions` text DEFAULT '{}' NOT NULL,
	`problem` text,
	`impact` text,
	`next_step` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by_user` text,
	`updated_by_viewer` text,
	`released_at` integer,
	`released_by` text,
	`released_text` text,
	FOREIGN KEY (`share_id`) REFERENCES `shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_user`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_viewer`) REFERENCES `viewers`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`released_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
