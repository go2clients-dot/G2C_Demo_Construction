PRAGMA foreign_keys=OFF;

CREATE TABLE `ledger_entries_new` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`account_id` text NOT NULL,
	`transaction_type` text NOT NULL,
	`direction` text NOT NULL,
	`amount_paise` integer NOT NULL,
	`reference_type` text NOT NULL,
	`reference_id` text NOT NULL,
	`reversal_of_id` text,
	`description` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `financial_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);

INSERT INTO `ledger_entries_new` (
	`id`, `project_id`, `account_id`, `transaction_type`, `direction`, `amount_paise`,
	`reference_type`, `reference_id`, `reversal_of_id`, `description`, `created_by`, `created_at`
)
SELECT `id`, `project_id`, `account_id`, `transaction_type`, `direction`, `amount_paise`,
	`reference_type`, `reference_id`, `reversal_of_id`, `description`, `created_by`, `created_at`
FROM `ledger_entries`;

DROP TABLE `ledger_entries`;
ALTER TABLE `ledger_entries_new` RENAME TO `ledger_entries`;

CREATE UNIQUE INDEX `ledger_reference_direction_unique` ON `ledger_entries` (`reference_type`,`reference_id`,`account_id`,`direction`);
CREATE INDEX `ledger_project_idx` ON `ledger_entries` (`project_id`,`created_at`);
CREATE INDEX `ledger_account_idx` ON `ledger_entries` (`account_id`,`created_at`);

PRAGMA foreign_keys=ON;
