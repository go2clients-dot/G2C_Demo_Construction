CREATE TABLE IF NOT EXISTS `payment_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`requester_user_id` text NOT NULL,
	`target_role` text NOT NULL,
	`target_user_id` text,
	`amount_paise` integer NOT NULL,
	`fulfilled_amount_paise` integer DEFAULT 0 NOT NULL,
	`purpose` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`due_date` text,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`decision_reason` text,
	`decided_by` text,
	`decided_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`requester_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payment_requests_project_status_idx` ON `payment_requests` (`project_id`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payment_requests_target_role_idx` ON `payment_requests` (`target_role`, `status`);
--> statement-breakpoint
ALTER TABLE `client_payment_submissions` ADD `intended_recipient_type` text DEFAULT 'COMPANY' NOT NULL;
--> statement-breakpoint
ALTER TABLE `client_payment_submissions` ADD `intended_recipient_employee_id` text REFERENCES `employees`(`id`);
--> statement-breakpoint
ALTER TABLE `client_payment_submissions` ADD `payment_request_id` text REFERENCES `payment_requests`(`id`);
--> statement-breakpoint
ALTER TABLE `client_payment_submissions` ADD `receipt_r2_key` text;
--> statement-breakpoint
ALTER TABLE `client_payment_submissions` ADD `receipt_file_name` text;
--> statement-breakpoint
ALTER TABLE `fund_transfers` ADD `payment_request_id` text REFERENCES `payment_requests`(`id`);
--> statement-breakpoint
ALTER TABLE `fund_transfers` ADD `transfer_type` text DEFAULT 'INTERNAL' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD `receipt_r2_key` text;
--> statement-breakpoint
ALTER TABLE `expenses` ADD `receipt_file_name` text;
