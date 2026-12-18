ALTER TABLE `projects` ADD COLUMN `site_latitude` real;
--> statement-breakpoint
ALTER TABLE `projects` ADD COLUMN `site_longitude` real;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `office_attendance_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`office_name` text DEFAULT 'Main Office' NOT NULL,
	`office_address` text DEFAULT '' NOT NULL,
	`latitude` real,
	`longitude` real,
	`radius_meters` integer DEFAULT 500 NOT NULL,
	`max_accuracy_meters` integer DEFAULT 150 NOT NULL,
	`allow_self_attendance` integer DEFAULT 1 NOT NULL,
	`updated_by` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `attendance_source` text DEFAULT 'ADMIN' NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `gps_latitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `gps_longitude` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `gps_accuracy_meters` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `authorized_location_type` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `authorized_project_id` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `authorized_location_name` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `authorized_latitude_snapshot` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `authorized_longitude_snapshot` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `distance_meters` real;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `gps_verified_at` text;
--> statement-breakpoint
ALTER TABLE `employee_attendance_records` ADD COLUMN `verification_status` text DEFAULT 'ADMIN_RECORDED';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_attendance_gps_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`user_id` text NOT NULL,
	`attendance_date` text NOT NULL,
	`gps_latitude` real,
	`gps_longitude` real,
	`gps_accuracy_meters` real,
	`observation_timestamp` text,
	`authorized_location_type` text,
	`authorized_project_id` text,
	`authorized_latitude_snapshot` real,
	`authorized_longitude_snapshot` real,
	`distance_meters` real,
	`outcome` text NOT NULL,
	`failure_reason` text DEFAULT '' NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_att_gps_attempts_emp_time_idx` ON `employee_attendance_gps_attempts` (`employee_id`, `created_at`);

