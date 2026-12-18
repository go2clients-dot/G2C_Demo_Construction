-- The company account is outside every project. Existing accounts and payments keep their IDs and scope.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE financial_accounts_company_scope (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT REFERENCES projects(id),
  holder_type TEXT NOT NULL,
  holder_employee_id TEXT REFERENCES employees(id),
  name TEXT NOT NULL,
  available_paise INTEGER NOT NULL DEFAULT 0,
  reserved_paise INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (project_id IS NOT NULL OR (holder_type = 'COMPANY' AND holder_employee_id IS NULL))
);
INSERT INTO financial_accounts_company_scope SELECT * FROM financial_accounts;
DROP TABLE financial_accounts;
ALTER TABLE financial_accounts_company_scope RENAME TO financial_accounts;
CREATE UNIQUE INDEX financial_account_holder_unique ON financial_accounts (project_id, holder_type, holder_employee_id);
CREATE INDEX financial_accounts_project_idx ON financial_accounts (project_id);
CREATE UNIQUE INDEX financial_accounts_company_scope_unique ON financial_accounts (holder_type) WHERE project_id IS NULL;

INSERT INTO financial_accounts (id, project_id, holder_type, name)
VALUES ('company-funds', NULL, 'COMPANY', 'Company Funds');

CREATE TABLE employee_payments_company_scope (
  id TEXT PRIMARY KEY NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  project_id TEXT REFERENCES projects(id),
  source_account_id TEXT NOT NULL REFERENCES financial_accounts(id),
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
);
INSERT INTO employee_payments_company_scope SELECT * FROM employee_payments;
DROP TRIGGER standard_attendance_check_paid_day;
DROP TABLE employee_payments;
ALTER TABLE employee_payments_company_scope RENAME TO employee_payments;
CREATE INDEX employee_payments_project_employee_date_idx ON employee_payments (project_id, employee_id, payment_date);
CREATE INDEX employee_payments_salary_period_idx ON employee_payments (employee_id, salary_year, salary_month);
CREATE INDEX employee_payments_advance_project_idx ON employee_payments (employee_id, project_id, payment_kind, payment_date);
CREATE INDEX employee_payments_employee_payment_date_idx ON employee_payments (employee_id, payment_date);

CREATE TRIGGER standard_payment_claim_period BEFORE INSERT ON employee_payments
WHEN NEW.salary_year IS NOT NULL AND NEW.salary_month IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = NEW.salary_year AND salary_month = NEW.salary_month AND owner <> 'STANDARD');
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner, monthly_salary_paise)
  VALUES (NEW.employee_id, NEW.salary_year, NEW.salary_month, 'STANDARD', NEW.monthly_salary_paise)
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

CREATE TRIGGER standard_attendance_check_paid_day BEFORE UPDATE ON standard_employee_attendance
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER)
      AND salary_month = CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER) AND (owner <> 'STANDARD' OR legacy_standard = 1));
  SELECT RAISE(ABORT, 'STANDARD_PAID_ATTENDANCE_LOCKED')
  WHERE EXISTS (SELECT 1 FROM employee_payments
    WHERE employee_id = OLD.employee_id AND salary_year = CAST(substr(OLD.attendance_date, 1, 4) AS INTEGER)
      AND salary_month = CAST(substr(OLD.attendance_date, 6, 2) AS INTEGER))
    AND ((OLD.status IS NOT NULL AND OLD.status IS NOT NEW.status)
      OR ((OLD.ot_rate IS NOT NULL OR OLD.ot_fixed_paise IS NOT NULL)
        AND (OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise))
      OR (COALESCE(OLD.fine_validated_by, OLD.fine_approved_by) IS NOT NULL AND (NEW.fine_approved_by IS NOT OLD.fine_approved_by
        OR NEW.fine_validated_by IS NOT OLD.fine_validated_by
        OR NEW.fine_rate IS NOT OLD.fine_rate OR NEW.fine_fixed_paise IS NOT OLD.fine_fixed_paise
        OR NEW.fine_reason IS NOT OLD.fine_reason)));
END;

DROP TRIGGER standard_approved_fine_earnings_lock;

-- Verify copied rows and their references before clearing SQLite's deferred DROP checks.
CREATE TABLE company_payment_migration_fk_check (violation INTEGER CHECK (violation = 0));
INSERT INTO company_payment_migration_fk_check SELECT 1 FROM pragma_foreign_key_check LIMIT 1;
DROP TABLE company_payment_migration_fk_check;
PRAGMA defer_foreign_keys = OFF;
