CREATE TABLE `stage_template_departments` (
  `stage_template_id` text NOT NULL REFERENCES `stage_templates`(`id`) ON DELETE CASCADE,
  `department_id` text NOT NULL REFERENCES `departments`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`stage_template_id`, `department_id`)
);
--> statement-breakpoint
CREATE INDEX `stage_template_departments_dept_idx` ON `stage_template_departments` (`department_id`);
--> statement-breakpoint
CREATE TABLE `sub_stage_template_departments` (
  `sub_stage_template_id` text NOT NULL REFERENCES `sub_stage_templates`(`id`) ON DELETE CASCADE,
  `department_id` text NOT NULL REFERENCES `departments`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`sub_stage_template_id`, `department_id`)
);
--> statement-breakpoint
CREATE INDEX `sub_stage_template_departments_dept_idx` ON `sub_stage_template_departments` (`department_id`);
--> statement-breakpoint
CREATE TABLE `employee_stage_assignments` (
  `id` text PRIMARY KEY NOT NULL,
  `employee_id` text NOT NULL REFERENCES `employees`(`id`) ON DELETE CASCADE,
  `stage_template_id` text NOT NULL REFERENCES `stage_templates`(`id`) ON DELETE CASCADE,
  `sub_stage_template_id` text REFERENCES `sub_stage_templates`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `employee_stage_assignments_emp_idx` ON `employee_stage_assignments` (`employee_id`);
--> statement-breakpoint
CREATE INDEX `employee_stage_assignments_stage_idx` ON `employee_stage_assignments` (`stage_template_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `employee_stage_assignments_unique` ON `employee_stage_assignments` (`employee_id`, `stage_template_id`, coalesce(`sub_stage_template_id`, ''));
--> statement-breakpoint
CREATE TABLE `project_departments` (
  `project_id` text NOT NULL REFERENCES `projects`(`id`) ON DELETE CASCADE,
  `department_id` text NOT NULL REFERENCES `departments`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`project_id`, `department_id`)
);
--> statement-breakpoint
CREATE INDEX `project_departments_dept_idx` ON `project_departments` (`department_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `stage_template_departments` (`stage_template_id`, `department_id`)
SELECT `id`, `department_id`
FROM `stage_templates`
WHERE `department_id` IS NOT NULL AND TRIM(`department_id`) != '';
--> statement-breakpoint
INSERT OR IGNORE INTO `sub_stage_template_departments` (`sub_stage_template_id`, `department_id`)
SELECT `id`, `department_id`
FROM `sub_stage_templates`
WHERE `department_id` IS NOT NULL AND TRIM(`department_id`) != '';
--> statement-breakpoint
INSERT OR IGNORE INTO `project_departments` (`project_id`, `department_id`)
SELECT DISTINCT a.`project_id`, e.`department_id`
FROM `project_employee_assignments` a
JOIN `employees` e ON e.`id` = a.`employee_id`
WHERE e.`department_id` IS NOT NULL AND TRIM(e.`department_id`) != '';
--> statement-breakpoint
INSERT OR IGNORE INTO `project_departments` (`project_id`, `department_id`)
SELECT DISTINCT pss.`project_id`, pss.`department_id`
FROM `project_sub_stages` pss
WHERE pss.`department_id` IS NOT NULL AND TRIM(pss.`department_id`) != '';
