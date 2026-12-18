CREATE TABLE `labours` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `age` integer,
  `phone_number` text NOT NULL,
  `aadhaar_photo_key` text,
  `aadhaar_photo_url` text,
  `labour_type` text NOT NULL DEFAULT 'TEMPORARY',
  `status` text NOT NULL DEFAULT 'ACTIVE',
  `daily_wage_paise` integer NOT NULL,
  `overtime_percentage` integer NOT NULL DEFAULT 100,
  `created_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `labours_phone_idx` ON `labours` (`phone_number`);
--> statement-breakpoint
CREATE INDEX `labours_status_idx` ON `labours` (`status`);
--> statement-breakpoint
CREATE TABLE `labour_project_assignments` (
  `id` text PRIMARY KEY NOT NULL,
  `labour_id` text NOT NULL REFERENCES `labours`(`id`) ON DELETE CASCADE,
  `project_id` text NOT NULL REFERENCES `projects`(`id`) ON DELETE CASCADE,
  `assigned_by` text NOT NULL REFERENCES `users`(`id`),
  `assigned_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `labour_project_unique` ON `labour_project_assignments` (`labour_id`, `project_id`);
--> statement-breakpoint
CREATE INDEX `labour_project_project_idx` ON `labour_project_assignments` (`project_id`);
--> statement-breakpoint
CREATE INDEX `labour_project_labour_idx` ON `labour_project_assignments` (`labour_id`);
--> statement-breakpoint
CREATE TABLE `project_labour_attendance` (
  `id` text PRIMARY KEY NOT NULL,
  `labour_id` text NOT NULL REFERENCES `labours`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `attendance_date` text NOT NULL,
  `attendance_session` text NOT NULL,
  `overtime_hours` real DEFAULT 0 NOT NULL,
  `overtime_percentage_snapshot` integer DEFAULT 100 NOT NULL,
  `daily_wage_paise_snapshot` integer NOT NULL,
  `base_wage_paise` integer NOT NULL,
  `overtime_wage_paise` integer DEFAULT 0 NOT NULL,
  `total_wage_paise` integer NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `recorded_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `labour_attendance_unique` ON `project_labour_attendance` (`labour_id`, `project_id`, `attendance_date`);
--> statement-breakpoint
CREATE INDEX `labour_attendance_project_date_idx` ON `project_labour_attendance` (`project_id`, `attendance_date`);
--> statement-breakpoint
CREATE INDEX `labour_attendance_labour_date_idx` ON `project_labour_attendance` (`labour_id`, `attendance_date`);
--> statement-breakpoint
CREATE INDEX `labour_attendance_date_idx` ON `project_labour_attendance` (`attendance_date`);
--> statement-breakpoint
CREATE TABLE `labour_attendance_history` (
  `id` text PRIMARY KEY NOT NULL,
  `attendance_id` text NOT NULL REFERENCES `project_labour_attendance`(`id`),
  `labour_id` text NOT NULL REFERENCES `labours`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `attendance_date` text NOT NULL,
  `previous_session` text,
  `new_session` text NOT NULL,
  `previous_overtime_hours` real,
  `new_overtime_hours` real DEFAULT 0 NOT NULL,
  `previous_wage_paise` integer,
  `new_wage_paise` integer NOT NULL,
  `changed_by` text NOT NULL REFERENCES `users`(`id`),
  `change_reason` text DEFAULT '' NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `labour_attendance_history_attendance_idx` ON `labour_attendance_history` (`attendance_id`);
--> statement-breakpoint
CREATE INDEX `labour_attendance_history_labour_idx` ON `labour_attendance_history` (`labour_id`, `attendance_date`);
