ALTER TABLE `employee_fund_requests` ADD COLUMN `approval_reason` text;
--> statement-breakpoint
ALTER TABLE `employee_fund_requests` ADD COLUMN `disbursed_amount_paise` integer;
--> statement-breakpoint
ALTER TABLE `employee_fund_requests` ADD COLUMN `disbursed_by` text REFERENCES `users`(`id`);
--> statement-breakpoint
ALTER TABLE `employee_fund_requests` ADD COLUMN `disbursed_at` text;

