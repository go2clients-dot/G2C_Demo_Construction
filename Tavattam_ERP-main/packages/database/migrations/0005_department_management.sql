CREATE TABLE `departments` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text COLLATE NOCASE NOT NULL,
  `code` text COLLATE NOCASE NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `departments_code_unique` ON `departments` (`code` COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX `departments_name_unique` ON `departments` (`name` COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `departments_is_active_idx` ON `departments` (`is_active`);
--> statement-breakpoint
ALTER TABLE `users` ADD `department_id` text REFERENCES `departments`(`id`);
--> statement-breakpoint
CREATE INDEX `users_department_id_idx` ON `users` (`department_id`);
--> statement-breakpoint
ALTER TABLE `employees` ADD `department_id` text REFERENCES `departments`(`id`);
--> statement-breakpoint
CREATE INDEX `employees_department_id_idx` ON `employees` (`department_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `departments` (`id`, `name`, `code`, `description`, `is_active`)
VALUES ('dept_arch', 'Architecture', 'ARCH', 'Design and planning', 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `departments` (`id`, `name`, `code`, `description`, `is_active`)
VALUES ('dept_civil', 'Civil', 'CIVIL', 'Construction work and site engineering', 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `departments` (`id`, `name`, `code`, `description`, `is_active`)
SELECT
  'dept_' || lower(hex(randomblob(8))),
  TRIM(u.department),
  UPPER(SUBSTR(REPLACE(TRIM(u.department), ' ', '_'), 1, 20)),
  '',
  1
FROM users u
WHERE u.department IS NOT NULL
  AND TRIM(u.department) != ''
  AND NOT EXISTS (
    SELECT 1 FROM departments d WHERE LOWER(TRIM(d.name)) = LOWER(TRIM(u.department))
  )
GROUP BY LOWER(TRIM(u.department));
--> statement-breakpoint
UPDATE users
SET department_id = (
  SELECT d.id FROM departments d
  WHERE LOWER(TRIM(d.name)) = LOWER(TRIM(users.department))
  LIMIT 1
)
WHERE department IS NOT NULL AND TRIM(department) != '' AND department_id IS NULL;
--> statement-breakpoint
UPDATE employees
SET department_id = (
  SELECT u.department_id FROM users u WHERE u.id = employees.user_id
)
WHERE department_id IS NULL AND user_id IS NOT NULL;
