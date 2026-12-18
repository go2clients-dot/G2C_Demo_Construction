CREATE TABLE IF NOT EXISTS `system_backups` (
	`id` text PRIMARY KEY NOT NULL,
	`operation_id` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`backup_size_bytes` integer NOT NULL,
	`r2_key` text,
	`table_counts` text NOT NULL,
	`status` text NOT NULL,
	`created_by` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `system_backups_created_at_idx` ON `system_backups` (`created_at`);

