-- Separate cash posting from attendance-date allocation without rewriting legacy payments.
ALTER TABLE employee_payments ADD COLUMN unified_salary_payment INTEGER NOT NULL DEFAULT 0
  CHECK (unified_salary_payment IN (0,1) AND (unified_salary_payment = 0 OR payment_kind = 'SALARY'));

CREATE TABLE employee_salary_frozen_days (
  employee_id TEXT NOT NULL,
  attendance_date TEXT NOT NULL,
  regular_paise INTEGER NOT NULL CHECK (regular_paise >= 0),
  overtime_paise INTEGER NOT NULL CHECK (overtime_paise >= 0),
  fine_paise INTEGER NOT NULL CHECK (fine_paise >= 0),
  monthly_deduction_paise INTEGER NOT NULL CHECK (monthly_deduction_paise >= 0),
  net_paise INTEGER NOT NULL CHECK (net_paise >= 0 AND net_paise = regular_paise + overtime_paise - fine_paise - monthly_deduction_paise),
  PRIMARY KEY (employee_id, attendance_date),
  FOREIGN KEY (employee_id, attendance_date) REFERENCES employee_salary_date_ownership(employee_id, attendance_date)
);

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
CREATE INDEX employee_salary_daily_allocations_by_day ON employee_salary_daily_allocations(employee_id, attendance_date);

DROP VIEW standard_salary_unallocated_payments;
CREATE VIEW standard_salary_unallocated_payments AS
SELECT p.* FROM employee_payments p WHERE p.payment_kind = 'SALARY' AND p.unified_salary_payment = 0
  AND NOT EXISTS (SELECT 1 FROM standard_salary_daily_allocations a WHERE a.payment_id = p.id);

DROP VIEW standard_salary_settled_days;
CREATE VIEW standard_salary_settled_days AS
WITH allocations AS (
  SELECT employee_id, attendance_date, cash_paise + advance_offset_paise AS applied, settled_in_full
  FROM standard_salary_daily_allocations
  UNION ALL
  SELECT a.employee_id, a.attendance_date, a.cash_paise + a.advance_offset_paise, 0
  FROM employee_salary_daily_allocations a JOIN employee_salary_date_ownership d USING(employee_id, attendance_date)
  WHERE d.source = 'STANDARD'
)
SELECT a.employee_id, a.attendance_date, SUM(applied) AS settled_paise,
  MAX(settled_in_full) OR COALESCE(SUM(applied) >= MAX(f.net_paise),0) AS settled_in_full
FROM allocations a LEFT JOIN employee_salary_frozen_days f USING(employee_id, attendance_date)
GROUP BY a.employee_id, a.attendance_date;

DROP VIEW standard_salary_period_payments;
CREATE VIEW standard_salary_period_payments AS
SELECT employee_id,salary_year,salary_month,amount_paise,advance_recovered_paise,monthly_salary_paise
FROM standard_salary_unallocated_payments
UNION ALL
SELECT employee_id,CAST(substr(attendance_date,1,4) AS INTEGER),CAST(substr(attendance_date,6,2) AS INTEGER),
  cash_paise,advance_offset_paise,NULL FROM standard_salary_daily_allocations
UNION ALL
SELECT a.employee_id,CAST(substr(a.attendance_date,1,4) AS INTEGER),CAST(substr(a.attendance_date,6,2) AS INTEGER),
  a.cash_paise,a.advance_offset_paise,NULL
FROM employee_salary_daily_allocations a JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
WHERE d.source='STANDARD';

DROP TRIGGER standard_payment_claim_period;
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

CREATE TRIGGER employee_salary_dated_payroll_approval_guard BEFORE UPDATE OF status ON payroll_entries
WHEN OLD.status NOT IN ('APPROVED','PARTIALLY_PAID','PAID') AND NEW.status IN ('APPROVED','PARTIALLY_PAID','PAID')
  AND EXISTS (SELECT 1 FROM employee_salary_date_ownership
    WHERE employee_id = NEW.employee_id AND source = 'BUSINESS' AND substr(attendance_date,1,7) = printf('%04d-%02d',NEW.year,NEW.month))
BEGIN
  SELECT RAISE(ABORT, 'UNIFIED_SALARY_SETTLEMENT_REQUIRED');
END;

CREATE TRIGGER employee_salary_dated_payroll_insert_guard BEFORE INSERT ON payroll_entries
WHEN NEW.status IN ('APPROVED','PARTIALLY_PAID','PAID') AND EXISTS (SELECT 1 FROM employee_salary_date_ownership
  WHERE employee_id = NEW.employee_id AND source = 'BUSINESS' AND substr(attendance_date,1,7) = printf('%04d-%02d',NEW.year,NEW.month))
BEGIN
  SELECT RAISE(ABORT, 'UNIFIED_SALARY_SETTLEMENT_REQUIRED');
END;

CREATE TRIGGER employee_salary_business_punch_lock BEFORE UPDATE OF status, check_in_time, check_out_time, shift_snapshot,
  approved_leave, overtime_review_status, overtime_approved_minutes, overtime_multiplier ON employee_attendance_records
WHEN EXISTS (SELECT 1 FROM employee_salary_frozen_days WHERE employee_id = OLD.employee_id AND attendance_date = OLD.attendance_date)
BEGIN
  SELECT RAISE(ABORT, 'DATED_SALARY_ATTENDANCE_LOCKED');
END;

CREATE TRIGGER employee_salary_business_punch_delete_lock BEFORE DELETE ON employee_attendance_records
WHEN EXISTS (SELECT 1 FROM employee_salary_frozen_days f JOIN employee_salary_date_ownership d USING(employee_id,attendance_date)
  WHERE f.employee_id = OLD.employee_id AND f.attendance_date = OLD.attendance_date AND d.source = 'BUSINESS')
BEGIN
  SELECT RAISE(ABORT, 'DATED_SALARY_ATTENDANCE_LOCKED');
END;

CREATE TRIGGER employee_salary_overtime_insert_lock BEFORE INSERT ON employee_overtime_sessions
WHEN EXISTS (SELECT 1 FROM employee_attendance_records e JOIN employee_salary_frozen_days f USING(employee_id,attendance_date)
  WHERE e.id = NEW.attendance_id)
BEGIN
  SELECT RAISE(ABORT, 'DATED_SALARY_ATTENDANCE_LOCKED');
END;

CREATE TRIGGER employee_salary_overtime_update_lock BEFORE UPDATE ON employee_overtime_sessions
WHEN EXISTS (SELECT 1 FROM employee_attendance_records e JOIN employee_salary_frozen_days f USING(employee_id,attendance_date)
  WHERE e.id = OLD.attendance_id)
BEGIN
  SELECT RAISE(ABORT, 'DATED_SALARY_ATTENDANCE_LOCKED');
END;

CREATE TRIGGER employee_salary_overtime_delete_lock BEFORE DELETE ON employee_overtime_sessions
WHEN EXISTS (SELECT 1 FROM employee_attendance_records e JOIN employee_salary_frozen_days f USING(employee_id,attendance_date)
  WHERE e.id = OLD.attendance_id)
BEGIN
  SELECT RAISE(ABORT, 'DATED_SALARY_ATTENDANCE_LOCKED');
END;

-- D1 settlements take an optimistic read and recheck these revisions inside
-- the same writer transaction as the allocation, expense and wallet debit.
CREATE TABLE employee_salary_source_revisions (
  scope TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL
);

CREATE TRIGGER salary_revision_employees_insert AFTER INSERT ON employees
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_employees_update AFTER UPDATE ON employees
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_employees_delete AFTER DELETE ON employees
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_attendance_insert AFTER INSERT ON standard_employee_attendance
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_attendance_update AFTER UPDATE ON standard_employee_attendance
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_attendance_delete AFTER DELETE ON standard_employee_attendance
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_business_attendance_insert AFTER INSERT ON employee_attendance_records
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_business_attendance_update AFTER UPDATE ON employee_attendance_records
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_business_attendance_delete AFTER DELETE ON employee_attendance_records
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_overtime_sessions_insert AFTER INSERT ON employee_overtime_sessions
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_overtime_sessions_update AFTER UPDATE ON employee_overtime_sessions
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_overtime_sessions_delete AFTER DELETE ON employee_overtime_sessions
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_periods_insert AFTER INSERT ON employee_salary_settlement_periods
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_periods_update AFTER UPDATE ON employee_salary_settlement_periods
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_periods_delete AFTER DELETE ON employee_salary_settlement_periods
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_ownership_insert AFTER INSERT ON employee_salary_date_ownership
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_ownership_update AFTER UPDATE ON employee_salary_date_ownership
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_ownership_delete AFTER DELETE ON employee_salary_date_ownership
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_reconciliation_insert AFTER INSERT ON employee_salary_date_reconciliation
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_reconciliation_update AFTER UPDATE ON employee_salary_date_reconciliation
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_date_reconciliation_delete AFTER DELETE ON employee_salary_date_reconciliation
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_employee_payments_insert AFTER INSERT ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_employee_payments_update AFTER UPDATE ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_employee_payments_delete AFTER DELETE ON employee_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_allocations_insert AFTER INSERT ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_allocations_update AFTER UPDATE ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_legacy_allocations_delete AFTER DELETE ON standard_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_daily_allocations_insert AFTER INSERT ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_daily_allocations_update AFTER UPDATE ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_daily_allocations_delete AFTER DELETE ON employee_salary_daily_allocations
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_frozen_days_insert AFTER INSERT ON employee_salary_frozen_days
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_frozen_days_update AFTER UPDATE ON employee_salary_frozen_days
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_frozen_days_delete AFTER DELETE ON employee_salary_frozen_days
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_fines_insert AFTER INSERT ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_fines_update AFTER UPDATE ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_standard_fines_delete AFTER DELETE ON manual_employee_fine_clearances
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_insert AFTER INSERT ON employee_payroll_config
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_update AFTER UPDATE ON employee_payroll_config
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_delete AFTER DELETE ON employee_payroll_config
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_history_insert AFTER INSERT ON employee_payroll_config_history
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_history_update AFTER UPDATE ON employee_payroll_config_history
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_config_history_delete AFTER DELETE ON employee_payroll_config_history
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_entries_insert AFTER INSERT ON payroll_entries
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_entries_update AFTER UPDATE ON payroll_entries
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_entries_delete AFTER DELETE ON payroll_entries
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_payments_insert AFTER INSERT ON payroll_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_payments_update AFTER UPDATE ON payroll_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (NEW.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_payments_delete AFTER DELETE ON payroll_payments
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES (OLD.employee_id,1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_settings_insert AFTER INSERT ON payroll_settings
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES ('PAYROLL_SETTINGS',1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_settings_update AFTER UPDATE ON payroll_settings
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES ('PAYROLL_SETTINGS',1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER salary_revision_payroll_settings_delete AFTER DELETE ON payroll_settings
BEGIN
  INSERT INTO employee_salary_source_revisions (scope,revision) VALUES ('PAYROLL_SETTINGS',1)
  ON CONFLICT(scope) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER employee_salary_standard_attendance_frozen BEFORE UPDATE ON standard_employee_attendance
WHEN EXISTS (SELECT 1 FROM employee_salary_frozen_days WHERE employee_id=OLD.employee_id AND attendance_date=OLD.attendance_date)
  AND (NEW.status IS NOT OLD.status OR NEW.ot_rate IS NOT OLD.ot_rate OR NEW.ot_fixed_paise IS NOT OLD.ot_fixed_paise OR
    NEW.fine_rate IS NOT OLD.fine_rate OR NEW.fine_fixed_paise IS NOT OLD.fine_fixed_paise OR
    NEW.fine_reason IS NOT OLD.fine_reason OR NEW.fine_validated_by IS NOT OLD.fine_validated_by OR
    NEW.fine_approved_by IS NOT OLD.fine_approved_by OR NEW.fine_clearance_reference IS NOT OLD.fine_clearance_reference)
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_PAID_ATTENDANCE_LOCKED');
END;

DROP VIEW employee_salary_date_protection;
CREATE VIEW employee_salary_date_protection AS
SELECT d.employee_id, d.attendance_date, d.source, COALESCE(s.settled_paise,0) AS standard_settled_paise,
  EXISTS (SELECT 1 FROM employee_salary_date_reconciliation r
    WHERE r.employee_id=d.employee_id AND r.period IN ('*',substr(d.attendance_date,1,7))) AS requires_reconciliation,
  EXISTS (SELECT 1 FROM employee_salary_frozen_days f
    WHERE f.employee_id=d.employee_id AND f.attendance_date=d.attendance_date) AS dated_settled
FROM employee_salary_date_ownership d
LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date);
