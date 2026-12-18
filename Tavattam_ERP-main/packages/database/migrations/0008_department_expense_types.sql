CREATE TABLE `expense_types` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text COLLATE NOCASE NOT NULL,
  `code` text COLLATE NOCASE NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_types_code_unique` ON `expense_types` (`code` COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX `expense_types_name_unique` ON `expense_types` (`name` COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `expense_types_is_active_idx` ON `expense_types` (`is_active`);
--> statement-breakpoint
CREATE TABLE `expense_type_departments` (
  `expense_type_id` text NOT NULL REFERENCES `expense_types`(`id`) ON DELETE CASCADE,
  `department_id` text NOT NULL REFERENCES `departments`(`id`) ON DELETE CASCADE,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  PRIMARY KEY (`expense_type_id`, `department_id`)
);
--> statement-breakpoint
CREATE INDEX `expense_type_departments_dept_idx` ON `expense_type_departments` (`department_id`);
--> statement-breakpoint
ALTER TABLE `expenses` ADD `expense_type_id` text REFERENCES `expense_types`(`id`);
--> statement-breakpoint
CREATE INDEX `expenses_expense_type_id_idx` ON `expenses` (`expense_type_id`);
--> statement-breakpoint
ALTER TABLE `reimbursement_claims` ADD `expense_type_id` text REFERENCES `expense_types`(`id`);
--> statement-breakpoint
CREATE INDEX `reimbursement_claims_expense_type_id_idx` ON `reimbursement_claims` (`expense_type_id`);
--> statement-breakpoint
INSERT OR IGNORE INTO `expense_types` (`id`, `name`, `code`, `description`, `is_active`)
VALUES
  ('et_material', 'Construction Materials', 'MATERIAL', 'Raw materials, cement, steel, bricks, sand', 1),
  ('et_labour', 'Labour & Wages', 'LABOUR', 'Daily and weekly worker wages, masons, carpenters', 1),
  ('et_transport', 'Transportation & Freight', 'TRANSPORT', 'Freight, logistics, vehicle hire, delivery fees', 1),
  ('et_equipment', 'Equipment Rental', 'EQUIPMENT_RENTAL', 'Machinery, mixer, scaffolding, excavator rentals', 1),
  ('et_fuel', 'Fuel & Power', 'FUEL', 'Diesel, generator fuel, electricity, site power', 1),
  ('et_arch_supplies', 'Architectural Supplies', 'ARCH_SUPPLIES', 'Drafting tools, 3D printing, surveying supplies', 1),
  ('et_office_rent', 'Office Rent', 'OFFICE_RENT', 'Corporate and branch office rental lease', 1),
  ('et_utilities', 'Utilities & Bills', 'UTILITIES', 'Electricity, water, internet, telephone bills', 1),
  ('et_other', 'Miscellaneous & Others', 'OTHER', 'General unforeseen site and project expenses', 1);
--> statement-breakpoint
INSERT OR IGNORE INTO `expense_type_departments` (`expense_type_id`, `department_id`)
SELECT et.`id`, d.`id`
FROM `expense_types` et
CROSS JOIN `departments` d
WHERE d.`code` = 'CIVIL' AND et.`code` IN ('MATERIAL', 'LABOUR', 'TRANSPORT', 'EQUIPMENT_RENTAL', 'FUEL', 'OTHER');
--> statement-breakpoint
INSERT OR IGNORE INTO `expense_type_departments` (`expense_type_id`, `department_id`)
SELECT et.`id`, d.`id`
FROM `expense_types` et
CROSS JOIN `departments` d
WHERE d.`code` = 'ARCH' AND et.`code` IN ('ARCH_SUPPLIES', 'TRANSPORT', 'OTHER');
