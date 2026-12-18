ALTER TABLE `project_tasks` ADD COLUMN `assigned_to_type` text DEFAULT 'EMPLOYEE' NOT NULL;
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD COLUMN `assigned_employee_id` text REFERENCES `employees`(`id`);
--> statement-breakpoint
ALTER TABLE `project_tasks` ADD COLUMN `assigned_labour_id` text REFERENCES `labours`(`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_assigned_emp_idx` ON `project_tasks` (`assigned_employee_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_tasks_assigned_labour_idx` ON `project_tasks` (`assigned_labour_id`);
