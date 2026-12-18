CREATE TABLE `labour_payments` (
  `id` text PRIMARY KEY NOT NULL,
  `labour_id` text NOT NULL REFERENCES `labours`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `funding_source` text DEFAULT 'FINANCIAL_ACCOUNT' NOT NULL,
  `source_account_id` text REFERENCES `financial_accounts`(`id`),
  `amount_paise` integer NOT NULL,
  `wage_settlement_paise` integer DEFAULT 0 NOT NULL,
  `advance_paise` integer DEFAULT 0 NOT NULL,
  `advance_recovered_paise` integer DEFAULT 0 NOT NULL,
  `payment_date` text NOT NULL,
  `payment_mode` text NOT NULL,
  `reference` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `receipt_r2_key` text,
  `receipt_file_name` text,
  `receipt_content_type` text,
  `receipt_size_bytes` integer,
  `recorded_by` text NOT NULL REFERENCES `users`(`id`),
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `labour_payments_idempotency_unique` ON `labour_payments` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `labour_payments_labour_idx` ON `labour_payments` (`labour_id`);
--> statement-breakpoint
CREATE INDEX `labour_payments_project_idx` ON `labour_payments` (`project_id`);
--> statement-breakpoint
CREATE INDEX `labour_payments_date_idx` ON `labour_payments` (`payment_date`);
--> statement-breakpoint
CREATE TABLE `labour_advances` (
  `id` text PRIMARY KEY NOT NULL,
  `labour_id` text NOT NULL REFERENCES `labours`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `payment_id` text NOT NULL REFERENCES `labour_payments`(`id`),
  `original_amount_paise` integer NOT NULL,
  `recovered_amount_paise` integer DEFAULT 0 NOT NULL,
  `remaining_amount_paise` integer NOT NULL,
  `status` text DEFAULT 'OPEN' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `created_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `labour_advances_labour_project_idx` ON `labour_advances` (`labour_id`, `project_id`);
--> statement-breakpoint
CREATE INDEX `labour_advances_status_idx` ON `labour_advances` (`status`);
--> statement-breakpoint
CREATE INDEX `labour_advances_payment_idx` ON `labour_advances` (`payment_id`);
--> statement-breakpoint
CREATE TABLE `labour_advance_recoveries` (
  `id` text PRIMARY KEY NOT NULL,
  `advance_id` text NOT NULL REFERENCES `labour_advances`(`id`),
  `payment_id` text NOT NULL REFERENCES `labour_payments`(`id`),
  `amount_paise` integer NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `labour_advance_recoveries_advance_idx` ON `labour_advance_recoveries` (`advance_id`);
--> statement-breakpoint
CREATE INDEX `labour_advance_recoveries_payment_idx` ON `labour_advance_recoveries` (`payment_id`);
--> statement-breakpoint
ALTER TABLE `reimbursement_claims` ADD `labour_payment_id` text REFERENCES `labour_payments`(`id`);
--> statement-breakpoint
CREATE INDEX `reimbursement_claims_labour_payment_idx` ON `reimbursement_claims` (`labour_payment_id`);
--> statement-breakpoint
ALTER TABLE `vendor_payments` ADD `funding_source` text DEFAULT 'FINANCIAL_ACCOUNT' NOT NULL;
