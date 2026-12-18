PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS `boq_custom_library_items` (
  `id` text PRIMARY KEY NOT NULL,
  `category_code` text NOT NULL,
  `category_name` text NOT NULL,
  `item_code` text NOT NULL,
  `name` text NOT NULL,
  `description` text NOT NULL DEFAULT '',
  `unit` text NOT NULL,
  `formula_type` text NOT NULL,
  `formula_expression` text,
  `measurement_fields_json` text NOT NULL DEFAULT '[]',
  `variable_units_json` text NOT NULL DEFAULT '{}',
  `created_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` text NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS `boq_custom_library_category_idx` ON `boq_custom_library_items` (`category_name`, `created_at`);
