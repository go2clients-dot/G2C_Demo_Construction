CREATE TABLE IF NOT EXISTS `employee_tracking_settings` (
	`id` text PRIMARY KEY NOT NULL,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`tracking_start_event` text DEFAULT 'ATTENDANCE_IN' NOT NULL,
	`daily_cutoff_time` text DEFAULT '22:00' NOT NULL,
	`reporting_interval_seconds` integer DEFAULT 300 NOT NULL,
	`movement_threshold_meters` integer DEFAULT 20 NOT NULL,
	`accuracy_threshold_meters` integer DEFAULT 100 NOT NULL,
	`retention_days` integer DEFAULT 90 NOT NULL,
	`stop_on_attendance_out` integer DEFAULT 1 NOT NULL,
	`authorized_roles` text DEFAULT '["SUPER_ADMIN","ADMIN","PROJECT_MANAGER","SITE_SUPERVISOR"]' NOT NULL,
	`updated_by` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_tracking_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`employee_id` text NOT NULL,
	`attendance_id` text,
	`project_id` text,
	`session_date` text NOT NULL,
	`started_at` text NOT NULL,
	`configured_cutoff_at` text NOT NULL,
	`actual_end_time` text,
	`session_status` text DEFAULT 'ACTIVE' NOT NULL,
	`stop_reason` text,
	`stopped_by` text,
	`total_distance_meters` real DEFAULT 0 NOT NULL,
	`point_count` integer DEFAULT 0 NOT NULL,
	`last_recorded_at` text,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`attendance_id`) REFERENCES `employee_attendance_records`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`stopped_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `emp_tracking_sessions_emp_date_idx` ON `employee_tracking_sessions` (`employee_id`, `session_date`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_tracking_sessions_date_status_idx` ON `employee_tracking_sessions` (`session_date`, `session_status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_tracking_sessions_att_idx` ON `employee_tracking_sessions` (`attendance_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_tracking_sessions_proj_idx` ON `employee_tracking_sessions` (`project_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `employee_tracking_points` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`employee_id` text NOT NULL,
	`latitude` real NOT NULL,
	`longitude` real NOT NULL,
	`accuracy_meters` real NOT NULL,
	`recorded_at` text NOT NULL,
	`received_at` text NOT NULL,
	`location_source` text DEFAULT 'GPS' NOT NULL,
	`speed_mps` real,
	`heading_degrees` real,
	`distance_from_prev_meters` real DEFAULT 0 NOT NULL,
	`is_gap_start` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `employee_tracking_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_tracking_pts_session_time_idx` ON `employee_tracking_points` (`session_id`, `recorded_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `emp_tracking_pts_emp_time_idx` ON `employee_tracking_points` (`employee_id`, `recorded_at`);
