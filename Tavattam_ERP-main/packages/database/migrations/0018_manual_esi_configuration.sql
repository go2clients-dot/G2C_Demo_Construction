ALTER TABLE `employee_payroll_config` ADD COLUMN `fixed_esi_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `employee_payroll_config_history` ADD COLUMN `fixed_esi_paise` integer DEFAULT 0 NOT NULL;

