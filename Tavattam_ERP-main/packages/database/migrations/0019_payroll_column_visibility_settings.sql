ALTER TABLE `payroll_settings` ADD COLUMN `show_pf_column` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_settings` ADD COLUMN `show_esi_column` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `payroll_settings` ADD COLUMN `show_pt_column` integer DEFAULT 1 NOT NULL;

