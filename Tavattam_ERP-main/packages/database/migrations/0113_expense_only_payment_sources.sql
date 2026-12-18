-- External payments have no wallet account. Preserve every allocation, constraint, index and trigger.
-- Copy dependent rows before dropping their parent so D1 foreign keys stay enabled.
CREATE TABLE phase6b_employee_payments AS SELECT * FROM employee_payments;
--> statement-breakpoint
CREATE TABLE phase6b_vendor_payments AS SELECT * FROM vendor_payments;
--> statement-breakpoint
CREATE TABLE phase6b_employee_salary_daily_allocations AS SELECT * FROM employee_salary_daily_allocations;
--> statement-breakpoint
CREATE TABLE phase6b_standard_salary_daily_allocations AS SELECT * FROM standard_salary_daily_allocations;
--> statement-breakpoint
CREATE TABLE phase6b_manual_employee_fine_clearances AS SELECT * FROM manual_employee_fine_clearances;
--> statement-breakpoint
DROP TABLE manual_employee_fine_clearances;
--> statement-breakpoint
DROP TABLE standard_salary_daily_allocations;
--> statement-breakpoint
DROP TABLE employee_salary_daily_allocations;
--> statement-breakpoint
DROP TABLE vendor_payments;
--> statement-breakpoint
DROP TABLE employee_payments;
--> statement-breakpoint
CREATE TABLE "employee_payments" (
  id TEXT PRIMARY KEY NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  project_id TEXT REFERENCES projects(id),
  source_account_id TEXT REFERENCES financial_accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('CASH', 'BANK_TRANSFER', 'UPI', 'CHEQUE')),
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  salary_year INTEGER CHECK (salary_year BETWEEN 2000 AND 9999),
  salary_month INTEGER CHECK (salary_month BETWEEN 1 AND 12),
  monthly_salary_paise INTEGER CHECK (monthly_salary_paise > 0),
  payment_kind TEXT NOT NULL DEFAULT 'SALARY'
    CHECK (payment_kind IN ('SALARY', 'ADVANCE') AND (payment_kind = 'SALARY' OR
      (salary_year IS NULL AND salary_month IS NULL AND monthly_salary_paise IS NULL))),
  advance_recovered_paise INTEGER NOT NULL DEFAULT 0
    CHECK (advance_recovered_paise >= 0 AND (advance_recovered_paise = 0 OR
      (payment_kind = 'SALARY' AND salary_year IS NOT NULL AND salary_month IS NOT NULL))),
  advance_recovery_reference TEXT
    CHECK (advance_recovered_paise = 0 OR
      (advance_recovery_reference IS NOT NULL AND length(trim(advance_recovery_reference)) > 0)),
  advance_recovery_limit_paise INTEGER
    CHECK (advance_recovered_paise = 0 OR
      (advance_recovery_limit_paise IS NOT NULL AND advance_recovery_limit_paise >= advance_recovered_paise))
, unified_salary_payment INTEGER NOT NULL DEFAULT 0
  CHECK (unified_salary_payment IN (0,1) AND (unified_salary_payment = 0 OR payment_kind = 'SALARY')));
--> statement-breakpoint
INSERT INTO employee_payments SELECT * FROM phase6b_employee_payments;
--> statement-breakpoint
DROP TABLE phase6b_employee_payments;
--> statement-breakpoint
CREATE TABLE "vendor_payments" (
  `id` text PRIMARY KEY NOT NULL,
  `expense_id` text NOT NULL REFERENCES `expenses`(`id`),
  `vendor_id` text NOT NULL REFERENCES `vendors`(`id`),
  `project_id` text REFERENCES `projects`(`id`),
  `source_account_id` text REFERENCES `financial_accounts`(`id`),
  `funding_source` text DEFAULT 'FINANCIAL_ACCOUNT' NOT NULL,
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
INSERT INTO vendor_payments SELECT * FROM phase6b_vendor_payments;
--> statement-breakpoint
DROP TABLE phase6b_vendor_payments;
--> statement-breakpoint
CREATE TABLE employee_salary_daily_allocations (
  payment_id TEXT NOT NULL REFERENCES employee_payments(id),
  employee_id TEXT NOT NULL,
  attendance_date TEXT NOT NULL,
  cash_paise INTEGER NOT NULL CHECK (cash_paise >= 0),
  advance_offset_paise INTEGER NOT NULL CHECK (advance_offset_paise >= 0),
  PRIMARY KEY (payment_id, attendance_date),
  FOREIGN KEY (employee_id, attendance_date) REFERENCES employee_salary_frozen_days(employee_id, attendance_date),
  CHECK (cash_paise + advance_offset_paise > 0)
);
--> statement-breakpoint
INSERT INTO employee_salary_daily_allocations SELECT * FROM phase6b_employee_salary_daily_allocations;
--> statement-breakpoint
DROP TABLE phase6b_employee_salary_daily_allocations;
--> statement-breakpoint
CREATE TABLE standard_salary_daily_allocations (
  payment_id TEXT NOT NULL REFERENCES employee_payments(id),
  employee_id TEXT NOT NULL,
  attendance_date TEXT NOT NULL,
  earnings_paise INTEGER NOT NULL CHECK (earnings_paise > 0),
  cash_paise INTEGER NOT NULL CHECK (cash_paise >= 0),
  advance_offset_paise INTEGER NOT NULL CHECK (advance_offset_paise >= 0),
  settled_in_full INTEGER NOT NULL CHECK (settled_in_full IN (0, 1)),
  PRIMARY KEY (payment_id, attendance_date),
  FOREIGN KEY (employee_id, attendance_date) REFERENCES standard_employee_attendance(employee_id, attendance_date),
  CHECK (cash_paise + advance_offset_paise BETWEEN 1 AND earnings_paise)
);
--> statement-breakpoint
INSERT INTO standard_salary_daily_allocations SELECT * FROM phase6b_standard_salary_daily_allocations;
--> statement-breakpoint
DROP TABLE phase6b_standard_salary_daily_allocations;
--> statement-breakpoint
CREATE TABLE manual_employee_fine_clearances (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  evidence_reference TEXT NOT NULL CHECK (length(trim(evidence_reference)) > 0),
  statutory_wages_paise INTEGER NOT NULL CHECK (statutory_wages_paise > 0),
  other_deductions_paise INTEGER NOT NULL CHECK (other_deductions_paise >= 0),
  maximum_fine_paise INTEGER NOT NULL CHECK (maximum_fine_paise > 0),
  cleared_on TEXT NOT NULL CHECK (date(cleared_on) IS NOT NULL AND cleared_on >= attendance_date),
  recover_by TEXT NOT NULL CHECK (date(recover_by) IS NOT NULL AND recover_by >= cleared_on
    AND recover_by <= date(attendance_date, '+90 days')),
  recovered_payment_id TEXT REFERENCES employee_payments(id), covered_attendance_dates TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(covered_attendance_dates) AND json_type(covered_attendance_dates) = 'array'), coverage_source_date TEXT
  CHECK (coverage_source_date IS NULL OR (coverage_source_date <> attendance_date AND covered_attendance_dates = '[]')),
  PRIMARY KEY (employee_id, attendance_date)
);
--> statement-breakpoint
INSERT INTO manual_employee_fine_clearances SELECT * FROM phase6b_manual_employee_fine_clearances;
--> statement-breakpoint
DROP TABLE phase6b_manual_employee_fine_clearances;
--> statement-breakpoint
CREATE INDEX employee_payments_advance_project_idx ON employee_payments (employee_id, project_id, payment_kind, payment_date);
--> statement-breakpoint
CREATE INDEX employee_payments_employee_payment_date_idx ON employee_payments (employee_id, payment_date);
--> statement-breakpoint
CREATE INDEX employee_payments_project_employee_date_idx ON employee_payments (project_id, employee_id, payment_date);
--> statement-breakpoint
CREATE INDEX employee_payments_salary_period_idx ON employee_payments (employee_id, salary_year, salary_month);
--> statement-breakpoint
CREATE INDEX employee_salary_daily_allocations_by_day ON employee_salary_daily_allocations(employee_id, attendance_date);
--> statement-breakpoint
CREATE TRIGGER employee_salary_unified_allocation_guard BEFORE INSERT ON employee_salary_daily_allocations
BEGIN
  SELECT RAISE(ABORT, 'INVALID_DATED_SALARY_ALLOCATION') WHERE NOT EXISTS (
    SELECT 1 FROM employee_payments p WHERE p.id = NEW.payment_id AND p.employee_id = NEW.employee_id
      AND p.unified_salary_payment = 1 AND NEW.attendance_date <= p.payment_date);
  SELECT RAISE(ABORT, 'DATED_SALARY_OVERALLOCATED') WHERE NEW.cash_paise + NEW.advance_offset_paise
    + COALESCE((SELECT SUM(cash_paise + advance_offset_paise) FROM employee_salary_daily_allocations
      WHERE employee_id = NEW.employee_id AND attendance_date = NEW.attendance_date),0)
    + COALESCE((SELECT SUM(cash_paise + advance_offset_paise) FROM standard_salary_daily_allocations
      WHERE employee_id = NEW.employee_id AND attendance_date = NEW.attendance_date),0)
    > (SELECT net_paise FROM employee_salary_frozen_days WHERE employee_id = NEW.employee_id AND attendance_date = NEW.attendance_date);
END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_employee_payments" AFTER DELETE ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_employee_salary_daily_allocations" AFTER DELETE ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_manual_employee_fine_clearances" AFTER DELETE ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_standard_salary_daily_allocations" AFTER DELETE ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_vendor_payments" AFTER DELETE ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_employee_payments" AFTER INSERT ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_employee_salary_daily_allocations" AFTER INSERT ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_manual_employee_fine_clearances" AFTER INSERT ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_standard_salary_daily_allocations" AFTER INSERT ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_vendor_payments" AFTER INSERT ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_employee_payments" AFTER UPDATE ON "employee_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_employee_salary_daily_allocations" AFTER UPDATE ON "employee_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_manual_employee_fine_clearances" AFTER UPDATE ON "manual_employee_fine_clearances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_standard_salary_daily_allocations" AFTER UPDATE ON "standard_salary_daily_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_vendor_payments" AFTER UPDATE ON "vendor_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_daily_allocations_delete AFTER DELETE ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_daily_allocations_insert AFTER INSERT ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_daily_allocations_update AFTER UPDATE ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_employee_payments_delete AFTER DELETE ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_employee_payments_insert AFTER INSERT ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_employee_payments_update AFTER UPDATE ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_legacy_allocations_delete AFTER DELETE ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_legacy_allocations_insert AFTER INSERT ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_legacy_allocations_update AFTER UPDATE ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_standard_fines_delete AFTER DELETE ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_standard_fines_insert AFTER INSERT ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER salary_revision_standard_fines_update AFTER UPDATE ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;
--> statement-breakpoint
CREATE TRIGGER standard_payment_claim_period BEFORE INSERT ON employee_payments
WHEN NEW.salary_year IS NOT NULL AND NEW.salary_month IS NOT NULL AND NEW.unified_salary_payment = 0
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = NEW.salary_year AND salary_month = NEW.salary_month AND owner <> 'STANDARD');
  SELECT RAISE(ABORT, 'UNIFIED_SALARY_SETTLEMENT_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_date_ownership d
    WHERE d.employee_id = NEW.employee_id AND d.source = 'BUSINESS'
      AND substr(d.attendance_date,1,7) <= printf('%04d-%02d',NEW.salary_year,NEW.salary_month)
      AND d.attendance_date <= NEW.payment_date)
    OR EXISTS (SELECT 1 FROM employee_salary_daily_allocations WHERE employee_id = NEW.employee_id);
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner, monthly_salary_paise)
  VALUES (NEW.employee_id, NEW.salary_year, NEW.salary_month, 'STANDARD', NEW.monthly_salary_paise)
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;
--> statement-breakpoint
CREATE INDEX standard_salary_allocations_by_day ON standard_salary_daily_allocations(employee_id, attendance_date);
--> statement-breakpoint
CREATE TRIGGER standard_salary_check_allocation BEFORE INSERT ON standard_salary_daily_allocations
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_SALARY_INVALID_ALLOCATION')
  WHERE NOT EXISTS (
    SELECT 1 FROM employee_payments p JOIN standard_salary_daily_earnings d
      ON d.employee_id=p.employee_id AND d.attendance_date=NEW.attendance_date
    LEFT JOIN standard_salary_settled_days s ON s.employee_id=d.employee_id AND s.attendance_date=d.attendance_date
    WHERE p.id=NEW.payment_id AND p.payment_kind='SALARY' AND p.employee_id=NEW.employee_id
      AND d.attendance_date<=p.payment_date AND d.net_paise=NEW.earnings_paise
      AND COALESCE(s.settled_paise,0)+NEW.cash_paise+NEW.advance_offset_paise<=d.net_paise
      AND NEW.settled_in_full=(COALESCE(s.settled_paise,0)+NEW.cash_paise+NEW.advance_offset_paise=d.net_paise)
      AND NEW.cash_paise+COALESCE((SELECT SUM(a.cash_paise) FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id),0)<=p.amount_paise
      AND NEW.advance_offset_paise+COALESCE((SELECT SUM(a.advance_offset_paise) FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id),0)<=p.advance_recovered_paise
  );
END;
--> statement-breakpoint
CREATE INDEX `vendor_payments_expense_idx` ON `vendor_payments` (`expense_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `vendor_payments_idempotency_unique` ON `vendor_payments` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `vendor_payments_project_idx` ON `vendor_payments` (`project_id`);
--> statement-breakpoint
CREATE INDEX `vendor_payments_vendor_idx` ON `vendor_payments` (`vendor_id`);
--> statement-breakpoint
CREATE TABLE phase6b_labour_worker_advances AS SELECT * FROM labour_worker_advances;
--> statement-breakpoint
CREATE TABLE phase6b_labour_worker_advance_allocations AS SELECT * FROM labour_worker_advance_allocations;
--> statement-breakpoint
DROP TABLE labour_worker_advance_allocations;
--> statement-breakpoint
DROP TABLE labour_worker_advances;
--> statement-breakpoint
CREATE TABLE labour_worker_advances (
  id TEXT PRIMARY KEY NOT NULL,
  labour_id TEXT NOT NULL REFERENCES labours(id),
  account_id TEXT REFERENCES financial_accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL,
  reference TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  receipt_r2_key TEXT,
  receipt_file_name TEXT,
  receipt_content_type TEXT,
  receipt_size_bytes INTEGER,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
, project_scope_json TEXT
  CHECK (project_scope_json IS NULL OR (
    json_valid(project_scope_json) AND json_type(project_scope_json) = 'array'
    AND json_array_length(project_scope_json) > 0
  )));
--> statement-breakpoint
INSERT INTO labour_worker_advances SELECT * FROM phase6b_labour_worker_advances;
--> statement-breakpoint
DROP TABLE phase6b_labour_worker_advances;
--> statement-breakpoint
CREATE TABLE labour_worker_advance_allocations (
  advance_id TEXT NOT NULL REFERENCES labour_worker_advances(id),
  payment_id TEXT NOT NULL REFERENCES labour_payments(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  PRIMARY KEY (advance_id,payment_id)
);
--> statement-breakpoint
INSERT INTO labour_worker_advance_allocations SELECT * FROM phase6b_labour_worker_advance_allocations;
--> statement-breakpoint
DROP TABLE phase6b_labour_worker_advance_allocations;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_labour_worker_advance_allocations" AFTER DELETE ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_labour_worker_advances" AFTER DELETE ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_labour_worker_advance_allocations" AFTER INSERT ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_labour_worker_advances" AFTER INSERT ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_labour_worker_advance_allocations" AFTER UPDATE ON "labour_worker_advance_allocations"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_labour_worker_advances" AFTER UPDATE ON "labour_worker_advances"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER labour_employee_advance_scope_required
BEFORE INSERT ON labour_worker_advances
WHEN NEW.project_scope_json IS NULL AND EXISTS (
  SELECT 1 FROM financial_accounts WHERE id = NEW.account_id AND holder_type = 'EMPLOYEE'
)
BEGIN SELECT RAISE(ABORT, 'LABOUR_EMPLOYEE_ADVANCE_SCOPE_REQUIRED'); END;
--> statement-breakpoint
CREATE TRIGGER labour_worker_advance_allocation_validate BEFORE INSERT ON labour_worker_advance_allocations
WHEN NOT EXISTS (
  SELECT 1 FROM labour_worker_advances a JOIN labour_payments p ON p.id=NEW.payment_id AND p.labour_id=a.labour_id
  WHERE a.id=NEW.advance_id AND a.payment_date<=p.payment_date
    AND NEW.amount_paise<=a.amount_paise-COALESCE((
      SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE advance_id=a.id),0)
    AND NEW.amount_paise<=p.advance_recovered_paise-COALESCE((
      SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE payment_id=p.id),0)-COALESCE((
      SELECT SUM(amount_paise) FROM labour_advance_recoveries WHERE payment_id=p.id),0)
)
BEGIN SELECT RAISE(ABORT,'LABOUR_WORKER_ADVANCE_ALLOCATION_INVALID'); END;
--> statement-breakpoint
CREATE INDEX labour_worker_advance_payment_idx ON labour_worker_advance_allocations(payment_id);
--> statement-breakpoint
CREATE TRIGGER labour_worker_advance_project_scope
BEFORE INSERT ON labour_worker_advance_allocations
WHEN EXISTS (
  SELECT 1 FROM labour_worker_advances a JOIN labour_payments p ON p.id = NEW.payment_id
  WHERE a.id = NEW.advance_id AND a.project_scope_json IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM json_each(a.project_scope_json) WHERE value = p.project_id)
)
BEGIN SELECT RAISE(ABORT, 'LABOUR_WORKER_ADVANCE_PROJECT_FORBIDDEN'); END;
--> statement-breakpoint
CREATE INDEX labour_worker_advances_labour_date_idx ON labour_worker_advances(labour_id,payment_date,id);
--> statement-breakpoint
CREATE TABLE phase6b_reimbursement_payments AS SELECT * FROM reimbursement_payments;
--> statement-breakpoint
DROP TABLE reimbursement_payments;
--> statement-breakpoint
CREATE TABLE `reimbursement_payments` (
  `id` text PRIMARY KEY NOT NULL,
  `reimbursement_claim_id` text NOT NULL REFERENCES `reimbursement_claims`(`id`),
  `project_id` text NOT NULL REFERENCES `projects`(`id`),
  `source_account_id` text REFERENCES `financial_accounts`(`id`),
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
INSERT INTO reimbursement_payments SELECT * FROM phase6b_reimbursement_payments;
--> statement-breakpoint
DROP TABLE phase6b_reimbursement_payments;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_delete_reimbursement_payments" AFTER DELETE ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_insert_reimbursement_payments" AFTER INSERT ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE TRIGGER "erp_backup_update_reimbursement_payments" AFTER UPDATE ON "reimbursement_payments"
BEGIN UPDATE erp_backup_source_revision SET revision = revision + 1 WHERE id = 1; END;
--> statement-breakpoint
CREATE INDEX `reimbursement_payments_claim_idx` ON `reimbursement_payments` (`reimbursement_claim_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `reimbursement_payments_idempotency_unique` ON `reimbursement_payments` (`idempotency_key`);
--> statement-breakpoint
CREATE INDEX `reimbursement_payments_project_idx` ON `reimbursement_payments` (`project_id`);
