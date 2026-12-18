CREATE TABLE IF NOT EXISTS `project_tasks` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `project_stage_id` text NOT NULL,
  `title` text NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `due_date` text,
  `priority` text DEFAULT 'MEDIUM' NOT NULL,
  `status` text DEFAULT 'PENDING' NOT NULL,
  `created_by` text NOT NULL,
  `completed_at` text,
  `completed_by` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`),
  FOREIGN KEY (`completed_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_project_idx` ON `project_tasks` (`project_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_stage_idx` ON `project_tasks` (`project_stage_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_status_idx` ON `project_tasks` (`status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_priority_idx` ON `project_tasks` (`priority`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `project_task_assignments` (
  `id` text PRIMARY KEY NOT NULL,
  `task_id` text NOT NULL,
  `employee_id` text NOT NULL,
  `assigned_by` text NOT NULL,
  `assigned_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`task_id`) REFERENCES `project_tasks`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`assigned_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `project_task_assignment_unique` ON `project_task_assignments` (`task_id`, `employee_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_task_assignments_emp_idx` ON `project_task_assignments` (`employee_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_task_assignments_task_idx` ON `project_task_assignments` (`task_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `daily_task_updates` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL,
  `project_stage_id` text NOT NULL,
  `task_id` text,
  `employee_id` text NOT NULL,
  `employee_name` text NOT NULL,
  `title` text NOT NULL,
  `remarks` text DEFAULT '' NOT NULL,
  `submission_date` text NOT NULL,
  `created_by` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`project_stage_id`) REFERENCES `project_stages`(`id`),
  FOREIGN KEY (`task_id`) REFERENCES `project_tasks`(`id`) ON DELETE SET NULL,
  FOREIGN KEY (`employee_id`) REFERENCES `employees`(`id`),
  FOREIGN KEY (`created_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_updates_project_idx` ON `daily_task_updates` (`project_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_updates_stage_idx` ON `daily_task_updates` (`project_stage_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_updates_task_idx` ON `daily_task_updates` (`task_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_updates_employee_idx` ON `daily_task_updates` (`employee_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_updates_date_idx` ON `daily_task_updates` (`submission_date`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `daily_task_photos` (
  `id` text PRIMARY KEY NOT NULL,
  `daily_task_id` text NOT NULL,
  `project_id` text NOT NULL,
  `r2_key` text NOT NULL,
  `file_name` text NOT NULL,
  `content_type` text NOT NULL,
  `size_bytes` integer NOT NULL,
  `checksum` text NOT NULL,
  `uploaded_by` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  FOREIGN KEY (`daily_task_id`) REFERENCES `daily_task_updates`(`id`) ON DELETE CASCADE,
  FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`),
  FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `daily_task_photos_r2_unique` ON `daily_task_photos` (`r2_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_photos_task_idx` ON `daily_task_photos` (`daily_task_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `daily_task_photos_proj_idx` ON `daily_task_photos` (`project_id`);

