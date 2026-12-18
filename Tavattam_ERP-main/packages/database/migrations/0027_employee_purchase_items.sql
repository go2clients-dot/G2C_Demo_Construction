CREATE TABLE IF NOT EXISTS `employee_purchase_items` (
	`id` text PRIMARY KEY NOT NULL,
	`expense_id` text NOT NULL REFERENCES `expenses`(`id`) ON DELETE CASCADE,
	`material_name` text NOT NULL,
	`quantity` real NOT NULL,
	`unit` text NOT NULL,
	`unit_price_paise` integer NOT NULL,
	`total_paise` integer NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_purchase_items_expense_idx` ON `employee_purchase_items` (`expense_id`);

