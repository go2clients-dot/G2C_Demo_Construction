CREATE TABLE `vendor_types` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text COLLATE NOCASE NOT NULL,
  `code` text COLLATE NOCASE NOT NULL,
  `description` text DEFAULT '' NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_types_code_unique` ON `vendor_types` (`code` COLLATE NOCASE);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_types_name_unique` ON `vendor_types` (`name` COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `vendor_types_is_active_idx` ON `vendor_types` (`is_active`);
--> statement-breakpoint
INSERT OR IGNORE INTO `vendor_types` (`id`, `name`, `code`, `description`, `is_active`)
VALUES
  ('vt_bld_mat', 'Building Materials', 'BUILDING_MATERIALS', 'Cement, steel, sand, bricks, aggregate, blocks', 1),
  ('vt_electrical', 'Electrical', 'ELECTRICAL', 'Wires, conduits, switches, switchgear, fixtures', 1),
  ('vt_plumbing', 'Plumbing', 'PLUMBING', 'Pipes, fittings, sanitary ware, CPVC, pumps', 1),
  ('vt_painting', 'Painting', 'PAINTING', 'Paints, primers, putty, rollers, thinners', 1),
  ('vt_hardware', 'Hardware', 'HARDWARE', 'Fasteners, nails, locks, tools, safety gear', 1),
  ('vt_equip', 'Equipment Rental', 'EQUIPMENT_RENTAL', 'Mixers, vibrators, scaffolding, earthmovers, compactors', 1),
  ('vt_transport', 'Transportation', 'TRANSPORTATION', 'Truck hire, logistics, freight, tractors, tempo delivery', 1),
  ('vt_other', 'Other', 'OTHER', 'Miscellaneous site and trade suppliers', 1);
--> statement-breakpoint
CREATE TABLE `vendors` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text COLLATE NOCASE NOT NULL,
  `vendor_type` text NOT NULL,
  `vendor_type_id` text REFERENCES `vendor_types`(`id`),
  `description` text DEFAULT '' NOT NULL,
  `is_active` integer DEFAULT 1 NOT NULL,
  `created_by` text NOT NULL REFERENCES `users`(`id`),
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendors_name_unique` ON `vendors` (`name` COLLATE NOCASE);
--> statement-breakpoint
CREATE INDEX `vendors_is_active_idx` ON `vendors` (`is_active`);
--> statement-breakpoint
CREATE INDEX `vendors_type_idx` ON `vendors` (`vendor_type`);
--> statement-breakpoint
ALTER TABLE `expenses` ADD `vendor_id` text REFERENCES `vendors`(`id`);
--> statement-breakpoint
ALTER TABLE `expenses` ADD `settlement_type` text DEFAULT 'SITE_FUNDS' NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD `amount_paid_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `expenses` ADD `reimbursement_claim_id` text REFERENCES `reimbursement_claims`(`id`);
--> statement-breakpoint
CREATE INDEX `expenses_vendor_idx` ON `expenses` (`vendor_id`);
--> statement-breakpoint
CREATE INDEX `expenses_settlement_type_idx` ON `expenses` (`settlement_type`);
--> statement-breakpoint
UPDATE `expenses` SET `amount_paid_paise` = `amount_paise` WHERE `payment_status` = 'PAID';
--> statement-breakpoint
ALTER TABLE `reimbursement_claims` ADD `expense_id` text REFERENCES `expenses`(`id`);
--> statement-breakpoint
ALTER TABLE `reimbursement_claims` ADD `amount_reimbursed_paise` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `reimbursement_claims` ADD `reimbursement_status` text DEFAULT 'PENDING' NOT NULL;
--> statement-breakpoint
CREATE INDEX `reimbursement_claims_expense_idx` ON `reimbursement_claims` (`expense_id`);
--> statement-breakpoint
CREATE INDEX `reimbursement_claims_reimb_status_idx` ON `reimbursement_claims` (`reimbursement_status`);
--> statement-breakpoint
UPDATE `reimbursement_claims` SET `amount_reimbursed_paise` = `amount_paise`, `reimbursement_status` = 'FULLY_REIMBURSED' WHERE `status` = 'PAID';
--> statement-breakpoint
CREATE TABLE `vendor_payments` (
  `id` text PRIMARY KEY NOT NULL,
  `expense_id` text NOT NULL REFERENCES `expenses`(`id`),
  `vendor_id` text NOT NULL REFERENCES `vendors`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `source_account_id` text NOT NULL REFERENCES `financial_accounts`(`id`),
  `amount_paise` integer NOT NULL,
  `payment_date` text NOT NULL,
  `payment_mode` text NOT NULL,
  `reference` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `receipt_r2_key` text,
  `receipt_file_name` text,
  `receipt_content_type` text,
  `receipt_size_bytes` integer,
  `recorded_by` text NOT NULL REFERENCES `users`(`id`),
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vendor_payments_expense_idx` ON `vendor_payments` (`expense_id`);
--> statement-breakpoint
CREATE INDEX `vendor_payments_vendor_idx` ON `vendor_payments` (`vendor_id`);
--> statement-breakpoint
CREATE INDEX `vendor_payments_project_idx` ON `vendor_payments` (`project_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_payments_idempotency_unique` ON `vendor_payments` (`idempotency_key`);
--> statement-breakpoint
CREATE TABLE `reimbursement_payments` (
  `id` text PRIMARY KEY NOT NULL,
  `reimbursement_claim_id` text NOT NULL REFERENCES `reimbursement_claims`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `source_account_id` text NOT NULL REFERENCES `financial_accounts`(`id`),
  `amount_paise` integer NOT NULL,
  `payment_date` text NOT NULL,
  `payment_mode` text NOT NULL,
  `reference` text DEFAULT '' NOT NULL,
  `notes` text DEFAULT '' NOT NULL,
  `receipt_r2_key` text,
  `receipt_file_name` text,
  `receipt_content_type` text,
  `receipt_size_bytes` integer,
  `recorded_by` text NOT NULL REFERENCES `users`(`id`),
  `idempotency_key` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reimbursement_payments_claim_idx` ON `reimbursement_payments` (`reimbursement_claim_id`);
--> statement-breakpoint
CREATE INDEX `reimbursement_payments_project_idx` ON `reimbursement_payments` (`project_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `reimbursement_payments_idempotency_unique` ON `reimbursement_payments` (`idempotency_key`);
