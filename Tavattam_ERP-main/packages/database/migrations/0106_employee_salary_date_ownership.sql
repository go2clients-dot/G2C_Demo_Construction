-- One earnings source per employee and attendance date. Legacy salary period
-- rows remain the source of historical financial terms until settlement is reconciled.
CREATE TABLE employee_salary_date_ownership (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  attendance_date TEXT NOT NULL CHECK (date(attendance_date) IS NOT NULL AND date(attendance_date) = attendance_date),
  source TEXT NOT NULL CHECK (source IN ('STANDARD', 'BUSINESS')),
  PRIMARY KEY (employee_id, attendance_date)
);

CREATE TABLE employee_salary_plan_transitions (
  id INTEGER PRIMARY KEY,
  plan TEXT NOT NULL CHECK (plan IN ('BASIC', 'STANDARD', 'BUSINESS')),
  observed_at TEXT NOT NULL,
  effective_date TEXT NOT NULL CHECK (date(effective_date) IS NOT NULL AND date(effective_date) = effective_date)
);

CREATE TABLE employee_salary_date_reconciliation (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  period TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('OVERLAPPING_ATTENDANCE', 'UNALLOCATED_STANDARD_PAYMENT', 'FINALIZED_BUSINESS_PERIOD', 'LEGACY_STANDARD_PERIOD', 'MIXED_LEGACY_PERIOD')),
  PRIMARY KEY (employee_id, period, reason)
);

-- Preserve both sets of evidence and keep the affected period on legacy
-- safeguards when neither date source can be chosen safely.
INSERT INTO employee_salary_date_reconciliation
SELECT DISTINCT s.employee_id, substr(s.attendance_date, 1, 7), 'OVERLAPPING_ATTENDANCE'
FROM standard_employee_attendance s
JOIN employee_attendance_records b USING(employee_id, attendance_date)
WHERE (s.status IS NOT NULL OR s.ot_rate IS NOT NULL OR s.ot_fixed_paise IS NOT NULL)
  AND b.check_in_mode = 'AUTOMATED'
  AND (b.check_in_time IS NOT NULL OR b.check_out_time IS NOT NULL OR b.approved_leave IS NOT NULL);

INSERT INTO employee_salary_date_reconciliation
SELECT DISTINCT employee_id,
  CASE WHEN salary_year IS NULL OR salary_month IS NULL THEN '*' ELSE printf('%04d-%02d',salary_year,salary_month) END,
  'UNALLOCATED_STANDARD_PAYMENT'
FROM standard_salary_unallocated_payments;

INSERT INTO employee_salary_date_reconciliation
SELECT employee_id, printf('%04d-%02d',year,month), 'FINALIZED_BUSINESS_PERIOD'
FROM payroll_entries
WHERE status IN ('APPROVED','PARTIALLY_PAID','PAID') OR paid_amount_paise > 0;

INSERT INTO employee_salary_date_reconciliation
SELECT employee_id, printf('%04d-%02d',salary_year,salary_month),
  CASE WHEN owner = 'RECONCILIATION' THEN 'MIXED_LEGACY_PERIOD' ELSE 'LEGACY_STANDARD_PERIOD' END
FROM employee_salary_settlement_periods WHERE owner = 'RECONCILIATION' OR legacy_standard = 1;

INSERT INTO employee_salary_date_ownership
SELECT employee_id, attendance_date, 'STANDARD'
FROM standard_employee_attendance
WHERE status IS NOT NULL OR ot_rate IS NOT NULL OR ot_fixed_paise IS NOT NULL
   OR EXISTS (SELECT 1 FROM standard_salary_daily_allocations a
     WHERE a.employee_id = standard_employee_attendance.employee_id AND a.attendance_date = standard_employee_attendance.attendance_date);

INSERT INTO employee_salary_date_ownership
SELECT employee_id, attendance_date, 'BUSINESS'
FROM employee_attendance_records
WHERE check_in_mode = 'AUTOMATED'
  AND (check_in_time IS NOT NULL OR check_out_time IS NOT NULL OR approved_leave IS NOT NULL OR status IN ('ABSENT','HOLIDAY','WEEKLY_OFF'))
ON CONFLICT(employee_id, attendance_date) DO NOTHING;

CREATE VIEW employee_salary_date_protection AS
SELECT d.employee_id, d.attendance_date, d.source, COALESCE(s.settled_paise, 0) AS standard_settled_paise,
  EXISTS (SELECT 1 FROM employee_salary_date_reconciliation r
    WHERE r.employee_id = d.employee_id AND r.period IN ('*',substr(d.attendance_date,1,7))) AS requires_reconciliation,
  0 AS dated_settled
FROM employee_salary_date_ownership d
LEFT JOIN standard_salary_settled_days s USING(employee_id,attendance_date);

CREATE TRIGGER employee_salary_date_claim_standard_insert AFTER INSERT ON standard_employee_attendance
WHEN NEW.status IS NOT NULL OR NEW.ot_rate IS NOT NULL OR NEW.ot_fixed_paise IS NOT NULL
BEGIN
  SELECT RAISE(ABORT,'SALARY_DATE_OWNED_BY_BUSINESS') WHERE EXISTS (
    SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=NEW.employee_id AND attendance_date=NEW.attendance_date AND source='BUSINESS');
  INSERT INTO employee_salary_date_ownership VALUES(NEW.employee_id,NEW.attendance_date,'STANDARD')
    ON CONFLICT(employee_id,attendance_date) DO NOTHING;
END;

CREATE TRIGGER employee_salary_date_claim_standard_update AFTER UPDATE OF status,ot_rate,ot_fixed_paise ON standard_employee_attendance
WHEN (NEW.status IS NOT NULL OR NEW.ot_rate IS NOT NULL OR NEW.ot_fixed_paise IS NOT NULL)
  AND (OLD.status IS NOT NEW.status OR OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise)
BEGIN
  SELECT RAISE(ABORT,'SALARY_DATE_OWNED_BY_BUSINESS') WHERE EXISTS (
    SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=NEW.employee_id AND attendance_date=NEW.attendance_date AND source='BUSINESS');
  INSERT INTO employee_salary_date_ownership VALUES(NEW.employee_id,NEW.attendance_date,'STANDARD')
    ON CONFLICT(employee_id,attendance_date) DO NOTHING;
END;

CREATE TRIGGER employee_salary_date_claim_business_insert AFTER INSERT ON employee_attendance_records
WHEN NEW.check_in_mode='AUTOMATED'
  AND (NEW.check_in_time IS NOT NULL OR NEW.approved_leave IS NOT NULL OR NEW.status IN ('ABSENT','HOLIDAY','WEEKLY_OFF'))
BEGIN
  SELECT RAISE(ABORT,'SALARY_DATE_OWNED_BY_STANDARD') WHERE EXISTS (
    SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=NEW.employee_id AND attendance_date=NEW.attendance_date AND source='STANDARD');
  INSERT INTO employee_salary_date_ownership VALUES(NEW.employee_id,NEW.attendance_date,'BUSINESS')
    ON CONFLICT(employee_id,attendance_date) DO NOTHING;
END;

CREATE TRIGGER employee_salary_date_claim_business_update AFTER UPDATE OF check_in_mode,check_in_time,check_out_time,status,approved_leave ON employee_attendance_records
WHEN NEW.check_in_mode='AUTOMATED'
  AND (NEW.check_in_time IS NOT NULL OR NEW.approved_leave IS NOT NULL OR NEW.status IN ('ABSENT','HOLIDAY','WEEKLY_OFF'))
  AND (OLD.check_in_mode IS NOT NEW.check_in_mode OR OLD.check_in_time IS NOT NEW.check_in_time
    OR OLD.check_out_time IS NOT NEW.check_out_time OR OLD.status IS NOT NEW.status OR OLD.approved_leave IS NOT NEW.approved_leave)
BEGIN
  SELECT RAISE(ABORT,'SALARY_DATE_OWNED_BY_STANDARD') WHERE EXISTS (
    SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=NEW.employee_id AND attendance_date=NEW.attendance_date AND source='STANDARD');
  INSERT INTO employee_salary_date_ownership VALUES(NEW.employee_id,NEW.attendance_date,'BUSINESS')
    ON CONFLICT(employee_id,attendance_date) DO NOTHING;
END;
