ALTER TABLE `employees` ADD COLUMN `assigned_shift_id` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_in_time` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_out_time` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_in_ip` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_out_ip` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_in_latitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_in_longitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_out_latitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `check_out_longitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `total_working_minutes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `is_late_check_in` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `late_minutes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `is_early_checkout` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `early_minutes` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `shift_id` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `shift_snapshot` text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workplace_locations` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`radius_meters` integer DEFAULT 200 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `workplace_locations_active_idx` ON `workplace_locations` (`is_active`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `attendance_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`verification_mode` text DEFAULT 'GPS' NOT NULL,
	`allowed_ips` text DEFAULT '[]' NOT NULL,
	`default_radius_meters` integer DEFAULT 200 NOT NULL,
	`max_accuracy_meters` integer DEFAULT 100 NOT NULL,
	`tracking_interval_seconds` integer DEFAULT 300 NOT NULL,
	`tracking_enabled` integer DEFAULT 1 NOT NULL,
	`updated_by` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `shifts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL,
	`start_time` text NOT NULL,
	`end_time` text NOT NULL,
	`working_days` text DEFAULT '["MON","TUE","WED","THU","FRI","SAT"]' NOT NULL,
	`break_duration_minutes` integer DEFAULT 60 NOT NULL,
	`min_hours_full_day` real DEFAULT 8.0 NOT NULL,
	`min_hours_half_day` real DEFAULT 4.0 NOT NULL,
	`grace_late_minutes` integer DEFAULT 15 NOT NULL,
	`early_checkout_minutes` integer DEFAULT 15 NOT NULL,
	`is_overnight` integer DEFAULT 0 NOT NULL,
	`overtime_enabled` integer DEFAULT 0 NOT NULL,
	`min_overtime_minutes` integer DEFAULT 30 NOT NULL,
	`department_id` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `shifts_code_unique` ON `shifts` (`code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shifts_is_active_idx` ON `shifts` (`is_active`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `shifts_department_id_idx` ON `shifts` (`department_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `leave_types` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`annual_allowance` real DEFAULT 12 NOT NULL,
	`is_paid` integer DEFAULT 1 NOT NULL,
	`allows_half_day` integer DEFAULT 1 NOT NULL,
	`allow_carry_forward` integer DEFAULT 0 NOT NULL,
	`max_carry_forward_days` real DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `leave_types_code_unique` ON `leave_types` (`code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `leave_types_active_idx` ON `leave_types` (`is_active`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `holiday_calendar` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`holiday_date` text NOT NULL,
	`year` integer NOT NULL,
	`is_optional` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `holiday_calendar_date_unique` ON `holiday_calendar` (`holiday_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `holiday_calendar_year_idx` ON `holiday_calendar` (`year`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `leave_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`leave_type_id` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`is_half_day` integer DEFAULT 0 NOT NULL,
	`half_day_session` text,
	`total_days` real DEFAULT 1.0 NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`reviewed_by` text,
	`review_remarks` text DEFAULT '' NOT NULL,
	`reviewed_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`leave_type_id`) REFERENCES `leave_types`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`reviewed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `leave_requests_emp_status_idx` ON `leave_requests` (`employee_id`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `leave_requests_dates_idx` ON `leave_requests` (`start_date`, `end_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_leave_balances` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`leave_type_id` text NOT NULL,
	`year` integer NOT NULL,
	`allocated_days` real DEFAULT 0 NOT NULL,
	`used_days` real DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`leave_type_id`) REFERENCES `leave_types`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `emp_leave_balances_unique` ON `employee_leave_balances` (`employee_id`, `leave_type_id`, `year`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_leave_balances_year_idx` ON `employee_leave_balances` (`year`);
