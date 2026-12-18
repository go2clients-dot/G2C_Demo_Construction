CREATE TABLE IF NOT EXISTS `labour_roles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_by` text REFERENCES `users`(`id`),
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `labour_roles_name_unique` ON `labour_roles` (LOWER(TRIM(`name`)));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `labour_roles_status_idx` ON `labour_roles` (`status`);
--> statement-breakpoint
ALTER TABLE `labours` ADD COLUMN `role_id` text REFERENCES `labour_roles`(`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `labours_role_idx` ON `labours` (`role_id`);
