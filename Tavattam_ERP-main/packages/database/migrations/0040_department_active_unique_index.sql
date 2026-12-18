DROP INDEX IF EXISTS `departments_code_unique`;
--> statement-breakpoint
DROP INDEX IF EXISTS `departments_name_unique`;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `departments_code_active_unique` ON `departments` (`code` COLLATE NOCASE) WHERE `is_active` = 1;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `departments_name_active_unique` ON `departments` (`name` COLLATE NOCASE) WHERE `is_active` = 1;
