PRAGMA foreign_keys=OFF;

CREATE TABLE `vendor_payments_new` (
  `id` text PRIMARY KEY NOT NULL,
  `expense_id` text NOT NULL REFERENCES `expenses`(`id`),
  `vendor_id` text NOT NULL REFERENCES `vendors`(`id`),
  `project_id` text REFERENCES `projects`(`id`),
  `source_account_id` text NOT NULL REFERENCES `financial_accounts`(`id`),
  `funding_source` text DEFAULT 'FINANCIAL_ACCOUNT' NOT NULL,
  `amount_paise` integer NOT NULL,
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

INSERT INTO `vendor_payments_new` (
  `id`, `expense_id`, `vendor_id`, `project_id`, `source_account_id`, `funding_source`,
  `amount_paise`, `payment_date`, `payment_mode`, `reference`, `notes`,
  `receipt_r2_key`, `receipt_file_name`, `receipt_content_type`, `receipt_size_bytes`,
  `recorded_by`, `idempotency_key`, `created_at`
)
SELECT
  `id`, `expense_id`, `vendor_id`, `project_id`, `source_account_id`, `funding_source`,
  `amount_paise`, `payment_date`, `payment_mode`, `reference`, `notes`,
  `receipt_r2_key`, `receipt_file_name`, `receipt_content_type`, `receipt_size_bytes`,
  `recorded_by`, `idempotency_key`, `created_at`
FROM `vendor_payments`;

DROP TABLE `vendor_payments`;
ALTER TABLE `vendor_payments_new` RENAME TO `vendor_payments`;

CREATE INDEX `vendor_payments_expense_idx` ON `vendor_payments` (`expense_id`);
CREATE INDEX `vendor_payments_vendor_idx` ON `vendor_payments` (`vendor_id`);
CREATE INDEX `vendor_payments_project_idx` ON `vendor_payments` (`project_id`);
CREATE UNIQUE INDEX `vendor_payments_idempotency_unique` ON `vendor_payments` (`idempotency_key`);

PRAGMA foreign_keys=ON;
