CREATE TABLE IF NOT EXISTS `user_module_permissions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`module_id` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `user_module_permissions_user_module_unique` ON `user_module_permissions` (`user_id`, `module_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `user_module_permissions_user_idx` ON `user_module_permissions` (`user_id`);

