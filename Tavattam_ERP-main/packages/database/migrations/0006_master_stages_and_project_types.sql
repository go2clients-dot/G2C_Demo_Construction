CREATE TABLE `project_types` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text COLLATE NOCASE NOT NULL,
  `code` text COLLATE NOCASE NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_types_code_unique` ON `project_types` (`code` COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_types_name_unique` ON `project_types` (`name` COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `project_types_is_active_idx` ON `project_types` (`is_active`);
--> statement-breakpoint
CREATE TABLE `project_type_stages` (
  `project_type_id` text NOT NULL REFERENCES `project_types`(`id`) ON DELETE CASCADE,
  `stage_template_id` text NOT NULL REFERENCES `stage_templates`(`id`) ON DELETE CASCADE,
  `default_order` integer DEFAULT 0 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`project_type_id`, `stage_template_id`)
);
--> statement-breakpoint
CREATE INDEX `project_type_stages_type_order_idx` ON `project_type_stages` (`project_type_id`, `default_order`);
--> statement-breakpoint
ALTER TABLE `projects` ADD `project_type_id` text REFERENCES `project_types`(`id`);
--> statement-breakpoint
CREATE INDEX `projects_project_type_id_idx` ON `projects` (`project_type_id`);
--> statement-breakpoint
ALTER TABLE `stage_templates` ADD `code` text DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE `stage_templates` ADD `department_id` text REFERENCES `departments`(`id`);
--> statement-breakpoint
CREATE INDEX `stage_templates_department_id_idx` ON `stage_templates` (`department_id`);
--> statement-breakpoint
CREATE TABLE `sub_stage_templates` (
  `id` text PRIMARY KEY NOT NULL,
  `master_stage_id` text NOT NULL REFERENCES `stage_templates`(`id`) ON DELETE CASCADE,
  `name` text NOT NULL,
  `code` text DEFAULT '' NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `default_order` integer DEFAULT 1 NOT NULL,
  `department_id` text REFERENCES `departments`(`id`),
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sub_stage_templates_master_order_idx` ON `sub_stage_templates` (`master_stage_id`, `default_order`);
--> statement-breakpoint
CREATE INDEX `sub_stage_templates_department_idx` ON `sub_stage_templates` (`department_id`);
--> statement-breakpoint
CREATE INDEX `sub_stage_templates_is_active_idx` ON `sub_stage_templates` (`is_active`);
--> statement-breakpoint
CREATE TABLE `project_sub_stages` (
  `id` text PRIMARY KEY NOT NULL,
  `project_id` text NOT NULL REFERENCES `projects`(`id`) ON DELETE CASCADE,
  `project_stage_id` text NOT NULL REFERENCES `project_stages`(`id`) ON DELETE CASCADE,
  `sub_stage_template_id` text REFERENCES `sub_stage_templates`(`id`),
  `name_snapshot` text NOT NULL,
  `description_snapshot` text DEFAULT '' NOT NULL,
  `sequence` integer NOT NULL,
  `status` text DEFAULT 'LOCKED' NOT NULL,
  `department_id` text REFERENCES `departments`(`id`),
  `completed_at` text,
  `completed_by` text REFERENCES `users`(`id`),
  `completion_notes` text,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_sub_stages_seq_unique` ON `project_sub_stages` (`project_stage_id`, `sequence`);
--> statement-breakpoint
CREATE INDEX `project_sub_stages_project_status_idx` ON `project_sub_stages` (`project_id`, `status`);
--> statement-breakpoint
CREATE INDEX `project_sub_stages_stage_status_idx` ON `project_sub_stages` (`project_stage_id`, `status`);
--> statement-breakpoint
CREATE INDEX `project_sub_stages_department_idx` ON `project_sub_stages` (`department_id`);
--> statement-breakpoint
ALTER TABLE `stage_completion_submissions` ADD `project_sub_stage_id` text REFERENCES `project_sub_stages`(`id`);
--> statement-breakpoint
CREATE INDEX `stage_completion_submissions_sub_stage_idx` ON `stage_completion_submissions` (`project_sub_stage_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `project_types` (`id`, `name`, `code`, `description`, `is_active`)
VALUES 
  ('pt_residential', 'Residential', 'RESIDENTIAL', 'Residential homes, villas, and apartments', 1),
  ('pt_commercial', 'Commercial', 'COMMERCIAL', 'Commercial complexes, retail, and offices', 1),
  ('pt_renovation', 'Renovation', 'RENOVATION', 'Remodeling, additions, and restorations', 1),
  ('pt_interior', 'Interior', 'INTERIOR', 'Interior architectural fit-outs', 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `project_types` (`id`, `name`, `code`, `description`, `is_active`)
SELECT
  'pt_' || lower(hex(randomblob(8))),
  TRIM(p.project_type),
  UPPER(SUBSTR(REPLACE(TRIM(p.project_type), ' ', '_'), 1, 30)),
  'Migrated project type',
  1
FROM projects p
WHERE p.project_type IS NOT NULL
  AND TRIM(p.project_type) != ''
  AND NOT EXISTS (
    SELECT 1 FROM project_types pt WHERE LOWER(TRIM(pt.name)) = LOWER(TRIM(p.project_type))
       OR LOWER(TRIM(pt.code)) = LOWER(TRIM(p.project_type))
  )
GROUP BY LOWER(TRIM(p.project_type));
--> statement-breakpoint
UPDATE projects
SET project_type_id = (
  SELECT pt.id FROM project_types pt
  WHERE LOWER(TRIM(pt.name)) = LOWER(TRIM(projects.project_type))
     OR LOWER(TRIM(pt.code)) = LOWER(TRIM(projects.project_type))
  LIMIT 1
)
WHERE project_type_id IS NULL AND project_type IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO `project_type_stages` (`project_type_id`, `stage_template_id`, `default_order`)
SELECT pt.id, st.id, st.default_order
FROM project_types pt
CROSS JOIN stage_templates st
WHERE st.is_active = 1
  AND NOT EXISTS (
    SELECT 1 FROM project_type_stages pts
    WHERE pts.project_type_id = pt.id AND pts.stage_template_id = st.id
  );
