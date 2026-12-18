CREATE TABLE employee_salary_settlement_periods (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  salary_year INTEGER NOT NULL,
  salary_month INTEGER NOT NULL,
  owner TEXT NOT NULL CHECK (owner IN ('STANDARD', 'BUSINESS', 'RECONCILIATION')),
  monthly_salary_paise INTEGER,
  joining_date TEXT,
  legacy_earned_paise INTEGER,
  legacy_standard INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (employee_id, salary_year, salary_month)
);

INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner, monthly_salary_paise, legacy_standard)
SELECT employee_id, salary_year, salary_month,
  CASE WHEN COUNT(DISTINCT source) > 1 THEN 'RECONCILIATION' ELSE MAX(source) END,
  MAX(monthly_salary_paise), MAX(source = 'STANDARD')
FROM (
  SELECT employee_id, salary_year, salary_month, 'STANDARD' AS source, monthly_salary_paise
  FROM employee_payments WHERE salary_year IS NOT NULL AND salary_month IS NOT NULL
  UNION ALL
  SELECT employee_id, year, month, 'BUSINESS', NULL FROM payroll_entries
  WHERE status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR paid_amount_paise > 0
)
GROUP BY employee_id, salary_year, salary_month;

-- Keep the former payable calculation for periods that already have a Standard payment.
UPDATE employee_salary_settlement_periods AS period
SET legacy_earned_paise = (
  SELECT CASE WHEN e.joining_date > date(printf('%04d-%02d-01', period.salary_year, period.salary_month), '+1 month', '-1 day')
    THEN 0 ELSE MAX(0, ROUND(COALESCE(period.monthly_salary_paise, e.salary_paise, 0) * (30 - (
      SELECT COUNT(*) FROM employee_attendance_records a WHERE a.employee_id = e.id AND a.status = 'UNPAID_LEAVE'
        AND a.attendance_date BETWEEN printf('%04d-%02d-01', period.salary_year, period.salary_month)
          AND date(printf('%04d-%02d-01', period.salary_year, period.salary_month), '+1 month', '-1 day')
    )) / 30.0)) END FROM employees e WHERE e.id = period.employee_id
)
WHERE legacy_standard = 1;

CREATE TABLE standard_employee_attendance (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  attendance_date TEXT NOT NULL,
  status TEXT CHECK (status IN ('FULL_DAY', 'ABSENT', 'HALF_DAY_FIRST_HALF', 'HALF_DAY_SECOND_HALF', 'WEEKLY_OFF', 'HOLIDAY')),
  ot_rate INTEGER CHECK (ot_rate IN (1, 2, 3, 4)),
  ot_fixed_paise INTEGER CHECK (ot_fixed_paise > 0),
  fine_rate INTEGER CHECK (fine_rate IN (1, 2, 3)),
  fine_fixed_paise INTEGER CHECK (fine_fixed_paise > 0),
  fine_reason TEXT,
  fine_proposed_by TEXT REFERENCES users(id),
  fine_approved_by TEXT REFERENCES users(id),
  fine_review_note TEXT,
  fine_review_limit_paise INTEGER CHECK (fine_review_limit_paise > 0),
  fine_approved_at TEXT,
  updated_by TEXT NOT NULL REFERENCES users(id),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (ot_rate IS NULL OR ot_fixed_paise IS NULL),
  CHECK (fine_rate IS NULL OR fine_fixed_paise IS NULL),
  CHECK ((fine_rate IS NULL AND fine_fixed_paise IS NULL) OR (length(trim(fine_reason)) > 0 AND fine_proposed_by IS NOT NULL)),
  CHECK (fine_approved_by IS NULL OR (fine_approved_by <> fine_proposed_by AND length(trim(fine_review_note)) > 0
    AND fine_review_limit_paise IS NOT NULL AND fine_approved_at IS NOT NULL)),
  PRIMARY KEY (employee_id, attendance_date)
);
CREATE INDEX standard_employee_attendance_by_date ON standard_employee_attendance(attendance_date);

--> statement-breakpoint
CREATE TRIGGER standard_attendance_claim_period AFTER INSERT ON standard_employee_attendance
WHEN NEW.status IS NOT NULL OR NEW.ot_rate IS NOT NULL OR NEW.ot_fixed_paise IS NOT NULL
BEGIN
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner, monthly_salary_paise, joining_date)
  SELECT id, CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER), CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER), 'STANDARD', salary_paise, joining_date
  FROM employees WHERE id = NEW.employee_id
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;
--> statement-breakpoint
CREATE TRIGGER standard_attendance_claim_updated_period AFTER UPDATE OF status, ot_rate, ot_fixed_paise ON standard_employee_attendance
WHEN NEW.status IS NOT NULL OR NEW.ot_rate IS NOT NULL OR NEW.ot_fixed_paise IS NOT NULL
BEGIN
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner, monthly_salary_paise, joining_date)
  SELECT id, CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER), CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER), 'STANDARD', salary_paise, joining_date
  FROM employees WHERE id = NEW.employee_id
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

--> statement-breakpoint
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

--> statement-breakpoint
CREATE TRIGGER business_payroll_claim_new_period AFTER INSERT ON payroll_entries
WHEN NEW.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR NEW.paid_amount_paise > 0
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = NEW.year AND salary_month = NEW.month AND owner <> 'BUSINESS');
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
  VALUES (NEW.employee_id, NEW.year, NEW.month, 'BUSINESS')
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

--> statement-breakpoint
CREATE TRIGGER business_payroll_claim_updated_period AFTER UPDATE OF status, paid_amount_paise ON payroll_entries
WHEN NEW.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') OR NEW.paid_amount_paise > 0
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = NEW.year AND salary_month = NEW.month AND owner <> 'BUSINESS');
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
  VALUES (NEW.employee_id, NEW.year, NEW.month, 'BUSINESS')
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

--> statement-breakpoint
CREATE TRIGGER standard_attendance_check_period_before_insert BEFORE INSERT ON standard_employee_attendance
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods
    WHERE employee_id = NEW.employee_id AND salary_year = CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER)
      AND salary_month = CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER) AND (owner <> 'STANDARD' OR legacy_standard = 1));
END;

--> statement-breakpoint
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
      OR (OLD.fine_approved_by IS NOT NULL AND (NEW.fine_approved_by IS NOT OLD.fine_approved_by
        OR NEW.fine_rate IS NOT OLD.fine_rate OR NEW.fine_fixed_paise IS NOT OLD.fine_fixed_paise
        OR NEW.fine_reason IS NOT OLD.fine_reason)));
END;

-- Reserve advanced periods that already have automated punches or start receiving them.
INSERT OR IGNORE INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
SELECT DISTINCT employee_id, CAST(substr(attendance_date, 1, 4) AS INTEGER), CAST(substr(attendance_date, 6, 2) AS INTEGER), 'BUSINESS'
FROM employee_attendance_records WHERE check_in_mode = 'AUTOMATED' AND check_in_time IS NOT NULL;

--> statement-breakpoint
CREATE TRIGGER business_attendance_claim_new_period AFTER INSERT ON employee_attendance_records
WHEN NEW.check_in_mode = 'AUTOMATED' AND NEW.check_in_time IS NOT NULL
BEGIN
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
  VALUES (NEW.employee_id, CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER), CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER), 'BUSINESS')
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

--> statement-breakpoint
CREATE TRIGGER business_attendance_claim_updated_period AFTER UPDATE OF check_in_mode, check_in_time ON employee_attendance_records
WHEN NEW.check_in_mode = 'AUTOMATED' AND NEW.check_in_time IS NOT NULL
BEGIN
  INSERT INTO employee_salary_settlement_periods (employee_id, salary_year, salary_month, owner)
  VALUES (NEW.employee_id, CAST(substr(NEW.attendance_date, 1, 4) AS INTEGER), CAST(substr(NEW.attendance_date, 6, 2) AS INTEGER), 'BUSINESS')
  ON CONFLICT (employee_id, salary_year, salary_month) DO NOTHING;
END;

--> statement-breakpoint
CREATE TRIGGER standard_approved_fine_earnings_lock BEFORE UPDATE OF status ON standard_employee_attendance
WHEN (CASE OLD.status WHEN 'FULL_DAY' THEN 2 WHEN 'WEEKLY_OFF' THEN 2 WHEN 'HOLIDAY' THEN 2
      WHEN 'HALF_DAY_FIRST_HALF' THEN 1 WHEN 'HALF_DAY_SECOND_HALF' THEN 1 ELSE 0 END) >
     (CASE NEW.status WHEN 'FULL_DAY' THEN 2 WHEN 'WEEKLY_OFF' THEN 2 WHEN 'HOLIDAY' THEN 2
      WHEN 'HALF_DAY_FIRST_HALF' THEN 1 WHEN 'HALF_DAY_SECOND_HALF' THEN 1 ELSE 0 END)
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_FINE_REVIEW_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM standard_employee_attendance
    WHERE employee_id = OLD.employee_id AND substr(attendance_date, 1, 7) = substr(OLD.attendance_date, 1, 7)
      AND fine_approved_by IS NOT NULL);
END;
