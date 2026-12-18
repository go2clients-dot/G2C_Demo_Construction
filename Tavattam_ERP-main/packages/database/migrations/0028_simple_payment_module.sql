CREATE TABLE `simple_payment_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`request_number` text NOT NULL,
	`requester_user_id` text NOT NULL REFERENCES `users`(`id`),
	`requester_role` text NOT NULL,
	`recipient_user_id` text NOT NULL REFERENCES `users`(`id`),
	`recipient_role` text NOT NULL,
	`project_id` text REFERENCES `projects`(`id`),
	`amount_paise` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`purpose` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `simple_payment_requests_num_unique` ON `simple_payment_requests` (`request_number`);
--> statement-breakpoint
CREATE INDEX `simple_payment_requests_requester_idx` ON `simple_payment_requests` (`requester_user_id`, `status`);
--> statement-breakpoint
CREATE INDEX `simple_payment_requests_recipient_idx` ON `simple_payment_requests` (`recipient_user_id`, `status`);
--> statement-breakpoint
CREATE INDEX `simple_payment_requests_project_idx` ON `simple_payment_requests` (`project_id`);
--> statement-breakpoint
CREATE TABLE `simple_payment_transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`payment_reference` text NOT NULL,
	`payment_request_id` text REFERENCES `simple_payment_requests`(`id`),
	`payer_user_id` text NOT NULL REFERENCES `users`(`id`),
	`payer_role` text NOT NULL,
	`recipient_user_id` text NOT NULL REFERENCES `users`(`id`),
	`recipient_role` text NOT NULL,
	`payment_type` text DEFAULT 'MONEY_RECEIVED' NOT NULL,
	`project_id` text REFERENCES `projects`(`id`),
	`amount_paise` integer NOT NULL,
	`currency` text DEFAULT 'INR' NOT NULL,
	`payment_method` text NOT NULL,
	`payment_date` text NOT NULL,
	`transaction_reference` text DEFAULT '' NOT NULL,
	`proof_r2_key` text,
	`proof_file_name` text,
	`notes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'AWAITING_VERIFICATION' NOT NULL,
	`verified_by` text REFERENCES `users`(`id`),
	`verified_at` text,
	`rejection_reason` text,
	`idempotency_key` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `simple_payment_tx_ref_unique` ON `simple_payment_transactions` (`payment_reference`);
--> statement-breakpoint
CREATE UNIQUE INDEX `simple_payment_tx_idempotency_unique` ON `simple_payment_transactions` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `simple_payment_tx_payer_idx` ON `simple_payment_transactions` (`payer_user_id`, `status`);
--> statement-breakpoint
CREATE INDEX `simple_payment_tx_recipient_idx` ON `simple_payment_transactions` (`recipient_user_id`, `status`);
--> statement-breakpoint
CREATE INDEX `simple_payment_tx_request_idx` ON `simple_payment_transactions` (`payment_request_id`);
--> statement-breakpoint
CREATE INDEX `simple_payment_tx_project_idx` ON `simple_payment_transactions` (`project_id`);
--> statement-breakpoint
CREATE INDEX `simple_payment_tx_date_idx` ON `simple_payment_transactions` (`payment_date`);
