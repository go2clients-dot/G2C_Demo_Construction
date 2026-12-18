CREATE TABLE IF NOT EXISTS `project_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text DEFAULT 'Untitled Project' NOT NULL,
	`project_code` text NOT NULL,
	`step` integer DEFAULT 0 NOT NULL,
	`form_data` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_drafts_created_by_idx` ON `project_drafts` (`created_by`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_drafts_updated_at_idx` ON `project_drafts` (`updated_at`);

