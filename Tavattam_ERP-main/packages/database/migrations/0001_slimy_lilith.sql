CREATE TABLE `security_audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text,
	`outcome` text NOT NULL,
	`ip_hash` text,
	`context_json` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `security_audit_actor_idx` ON `security_audit_logs` (`actor_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `security_audit_action_idx` ON `security_audit_logs` (`action`,`created_at`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `idle_expires_at` text;--> statement-breakpoint
ALTER TABLE `users` ADD `password_version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `password_changed_at` text;--> statement-breakpoint
ALTER TABLE `users` ADD `department` text;--> statement-breakpoint
ALTER TABLE `users` ADD `last_successful_login_at` text;
--> statement-breakpoint
UPDATE `users`
SET `role` = 'SUPER_ADMIN', `updated_at` = CURRENT_TIMESTAMP
WHERE `id` = (
	SELECT `id` FROM `users` WHERE `role` = 'ADMIN' ORDER BY `created_at`, `id` LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM `users` WHERE `role` = 'SUPER_ADMIN');
