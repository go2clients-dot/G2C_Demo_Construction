CREATE TABLE IF NOT EXISTS `employee_attendance_records` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`attendance_date` text NOT NULL,
	`status` text NOT NULL,
	`overtime_minutes` integer DEFAULT 0 NOT NULL,
	`remarks` text DEFAULT '' NOT NULL,
	`marked_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`marked_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `employee_attendance_emp_date_unique` ON `employee_attendance_records` (`employee_id`, `attendance_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_attendance_date_idx` ON `employee_attendance_records` (`attendance_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_attendance_emp_idx` ON `employee_attendance_records` (`employee_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_attendance_history` (
	`id` text PRIMARY KEY NOT NULL,
	`attendance_id` text NOT NULL,
	`employee_id` text NOT NULL,
	`attendance_date` text NOT NULL,
	`previous_status` text,
	`new_status` text NOT NULL,
	`previous_overtime_minutes` integer DEFAULT 0,
	`new_overtime_minutes` integer DEFAULT 0 NOT NULL,
	`previous_remarks` text DEFAULT '',
	`new_remarks` text DEFAULT '' NOT NULL,
	`change_reason` text DEFAULT '' NOT NULL,
	`changed_by` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`attendance_id`) REFERENCES `employee_attendance_records`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`changed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_attendance_history_att_idx` ON `employee_attendance_history` (`attendance_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `employee_attendance_history_emp_date_idx` ON `employee_attendance_history` (`employee_id`, `attendance_date`);
--> statement-breakpoint
ALTER TABLE `payroll_attendance` ADD COLUMN `absent_days` real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_attendance` ADD COLUMN `overtime_minutes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_attendance` ADD COLUMN `marked_working_days` real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_attendance` ADD COLUMN `scheduled_working_days` real DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_attendance` ADD COLUMN `completion_status` text DEFAULT 'COMPLETE' NOT NULL;

