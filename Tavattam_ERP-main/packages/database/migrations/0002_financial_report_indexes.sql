CREATE INDEX IF NOT EXISTS `client_payments_date_status_idx` ON `client_payment_submissions` (`status`, `payment_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `client_payments_project_date_idx` ON `client_payment_submissions` (`project_id`, `payment_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `expenses_status_date_idx` ON `expenses` (`payment_status`, `expense_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `expenses_category_date_idx` ON `expenses` (`category`, `expense_date`);
