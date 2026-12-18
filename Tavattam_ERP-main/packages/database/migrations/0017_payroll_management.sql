CREATE TABLE IF NOT EXISTS `payroll_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`effective_from` text NOT NULL,
	`payroll_divisor_mode` text DEFAULT 'CALENDAR_DAYS' NOT NULL,
	`custom_divisor` integer,
	`pf_wage_ceiling_paise` integer DEFAULT 1500000 NOT NULL,
	`pf_employee_rate_percent` real DEFAULT 12 NOT NULL,
	`pf_employer_rate_percent` real DEFAULT 12 NOT NULL,
	`pf_restrict_to_ceiling` integer DEFAULT 1 NOT NULL,
	`esi_wage_ceiling_paise` integer DEFAULT 2100000 NOT NULL,
	`esi_employee_rate_percent` real DEFAULT 0.75 NOT NULL,
	`esi_employer_rate_percent` real DEFAULT 3.25 NOT NULL,
	`pt_rules_json` text DEFAULT '[]' NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_by` text,
	`updated_by` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_settings_effective_idx` ON `payroll_settings` (`effective_from`, `is_active`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_payroll_config` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`monthly_gross_paise` integer NOT NULL,
	`basic_salary_paise` integer NOT NULL,
	`da_paise` integer DEFAULT 0 NOT NULL,
	`hra_paise` integer DEFAULT 0 NOT NULL,
	`other_allowances_paise` integer DEFAULT 0 NOT NULL,
	`effective_date` text NOT NULL,
	`payroll_status` text DEFAULT 'ACTIVE' NOT NULL,
	`pf_mode` text DEFAULT 'STATUTORY' NOT NULL,
	`fixed_pf_paise` integer DEFAULT 0 NOT NULL,
	`esi_mode` text DEFAULT 'STATUTORY' NOT NULL,
	`pt_applicable` integer DEFAULT 1 NOT NULL,
	`other_deductions_paise` integer DEFAULT 0 NOT NULL,
	`salary_advance_recovery_paise` integer DEFAULT 0 NOT NULL,
	`remarks` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `employee_payroll_config_emp_unique` ON `employee_payroll_config` (`employee_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_payroll_config_status_idx` ON `employee_payroll_config` (`payroll_status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_payroll_config_history` (
	`id` text PRIMARY KEY NOT NULL,
	`config_id` text NOT NULL,
	`employee_id` text NOT NULL,
	`monthly_gross_paise` integer NOT NULL,
	`basic_salary_paise` integer NOT NULL,
	`da_paise` integer DEFAULT 0 NOT NULL,
	`hra_paise` integer DEFAULT 0 NOT NULL,
	`other_allowances_paise` integer DEFAULT 0 NOT NULL,
	`effective_date` text NOT NULL,
	`payroll_status` text NOT NULL,
	`pf_mode` text NOT NULL,
	`fixed_pf_paise` integer DEFAULT 0 NOT NULL,
	`esi_mode` text NOT NULL,
	`pt_applicable` integer DEFAULT 1 NOT NULL,
	`other_deductions_paise` integer DEFAULT 0 NOT NULL,
	`salary_advance_recovery_paise` integer DEFAULT 0 NOT NULL,
	`changed_by` text NOT NULL,
	`changed_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`change_reason` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`config_id`) REFERENCES `employee_payroll_config`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_payroll_history_emp_idx` ON `employee_payroll_config_history` (`employee_id`, `changed_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `payroll_attendance` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`total_month_days` real NOT NULL,
	`present_days` real DEFAULT 0 NOT NULL,
	`paid_leave_days` real DEFAULT 0 NOT NULL,
	`unpaid_leave_days` real DEFAULT 0 NOT NULL,
	`half_days` real DEFAULT 0 NOT NULL,
	`holiday_days` real DEFAULT 0 NOT NULL,
	`weekly_off_days` real DEFAULT 0 NOT NULL,
	`other_paid_days` real DEFAULT 0 NOT NULL,
	`payable_days` real DEFAULT 0 NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `payroll_attendance_emp_period_unique` ON `payroll_attendance` (`employee_id`, `year`, `month`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_attendance_period_idx` ON `payroll_attendance` (`year`, `month`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `payroll_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`status` text DEFAULT 'DRAFT' NOT NULL,
	`total_gross_paise` integer DEFAULT 0 NOT NULL,
	`total_deductions_paise` integer DEFAULT 0 NOT NULL,
	`total_net_paise` integer DEFAULT 0 NOT NULL,
	`total_paid_paise` integer DEFAULT 0 NOT NULL,
	`total_employees` integer DEFAULT 0 NOT NULL,
	`approved_by` text,
	`approved_at` text,
	`created_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `payroll_runs_period_unique` ON `payroll_runs` (`year`, `month`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_runs_status_idx` ON `payroll_runs` (`status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `payroll_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`payroll_run_id` text NOT NULL,
	`employee_id` text NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`status` text DEFAULT 'DRAFT' NOT NULL,
	`calendar_days` real NOT NULL,
	`payable_days` real NOT NULL,
	`present_days` real NOT NULL,
	`paid_leave_days` real NOT NULL,
	`unpaid_leave_days` real NOT NULL,
	`half_days` real DEFAULT 0 NOT NULL,
	`holiday_days` real DEFAULT 0 NOT NULL,
	`weekly_off_days` real DEFAULT 0 NOT NULL,
	`other_paid_days` real DEFAULT 0 NOT NULL,
	`monthly_gross_paise` integer NOT NULL,
	`basic_paise` integer NOT NULL,
	`da_paise` integer DEFAULT 0 NOT NULL,
	`hra_paise` integer DEFAULT 0 NOT NULL,
	`other_allowances_paise` integer DEFAULT 0 NOT NULL,
	`daily_salary_paise` integer NOT NULL,
	`unpaid_deduction_paise` integer NOT NULL,
	`earned_gross_paise` integer NOT NULL,
	`pf_mode` text NOT NULL,
	`pf_wage_paise` integer DEFAULT 0 NOT NULL,
	`employee_pf_paise` integer DEFAULT 0 NOT NULL,
	`employer_pf_paise` integer DEFAULT 0 NOT NULL,
	`esi_applicable` integer DEFAULT 0 NOT NULL,
	`employee_esi_paise` integer DEFAULT 0 NOT NULL,
	`employer_esi_paise` integer DEFAULT 0 NOT NULL,
	`professional_tax_paise` integer DEFAULT 0 NOT NULL,
	`advance_recovery_paise` integer DEFAULT 0 NOT NULL,
	`other_deductions_paise` integer DEFAULT 0 NOT NULL,
	`total_deductions_paise` integer NOT NULL,
	`net_payable_paise` integer NOT NULL,
	`paid_amount_paise` integer DEFAULT 0 NOT NULL,
	`balance_paise` integer NOT NULL,
	`calculation_snapshot_json` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`payroll_run_id`) REFERENCES `payroll_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `payroll_entries_emp_period_unique` ON `payroll_entries` (`employee_id`, `year`, `month`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_entries_run_idx` ON `payroll_entries` (`payroll_run_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_entries_period_status_idx` ON `payroll_entries` (`year`, `month`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `payroll_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`payroll_entry_id` text NOT NULL,
	`employee_id` text NOT NULL,
	`year` integer NOT NULL,
	`month` integer NOT NULL,
	`amount_paise` integer NOT NULL,
	`payment_date` text NOT NULL,
	`payment_method` text NOT NULL,
	`reference_number` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`recorded_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`payroll_entry_id`) REFERENCES `payroll_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_payments_entry_idx` ON `payroll_payments` (`payroll_entry_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_payments_emp_period_idx` ON `payroll_payments` (`employee_id`, `year`, `month`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `payroll_audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`actor_id` text NOT NULL,
	`details_json` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`actor_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `payroll_audit_entity_idx` ON `payroll_audit_logs` (`entity_type`, `entity_id`);

