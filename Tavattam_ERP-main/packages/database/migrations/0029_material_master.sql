CREATE TABLE IF NOT EXISTS `materials` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`unit` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`created_by` text REFERENCES `users`(`id`),
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `materials_name_unique` ON `materials` (LOWER(TRIM(`name`)));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `materials_status_idx` ON `materials` (`status`);

