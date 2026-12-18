CREATE TABLE `employee_fund_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL REFERENCES `projects`(`id`),
	`requester_employee_id` text NOT NULL REFERENCES `employees`(`id`),
	`requested_amount_paise` integer NOT NULL,
	`approved_amount_paise` integer,
	`purpose` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`reviewed_by` text REFERENCES `users`(`id`),
	`reviewed_at` text,
	`rejection_reason` text,
	`fund_transfer_id` text REFERENCES `fund_transfers`(`id`),
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `employee_fund_requests_project_status_idx` ON `employee_fund_requests` (`project_id`, `status`);
--> statement-breakpoint
CREATE INDEX `employee_fund_requests_employee_idx` ON `employee_fund_requests` (`requester_employee_id`);
--> statement-breakpoint
CREATE INDEX `employee_fund_requests_status_idx` ON `employee_fund_requests` (`status`);

