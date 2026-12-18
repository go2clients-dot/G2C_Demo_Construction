ALTER TABLE `expenses` ADD COLUMN `expense_type` text DEFAULT 'MATERIAL' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD COLUMN `payment_type` text DEFAULT 'EXPENSE' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD COLUMN `payment_method` text DEFAULT 'CASH';
--> statement-breakpoint
ALTER TABLE `expenses` ADD COLUMN `notes` text DEFAULT '';
