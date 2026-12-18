-- One cash payment can settle several dates. Historical payment and ledger rows stay intact.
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
CREATE INDEX standard_salary_allocations_by_day ON standard_salary_daily_allocations(employee_id, attendance_date);

-- Existing monthly base salary is the difference of cumulative rounded earnings.
-- Any short-month top-up belongs to the last date. Apply fines to the incident
-- first; excess from dates without enough earnings reduces remaining monthly earnings.
CREATE VIEW standard_salary_daily_earnings AS
WITH daily AS (
  SELECT a.employee_id, a.attendance_date, p.salary_year, p.salary_month,
    COALESCE(p.monthly_salary_paise, e.salary_paise, 0) AS salary,
    date(printf('%04d-%02d-01', p.salary_year, p.salary_month), '+1 month', '-1 day') AS month_end,
    COALESCE(p.joining_date, e.joining_date) AS joining_date,
    CASE a.status WHEN 'FULL_DAY' THEN 2 WHEN 'WEEKLY_OFF' THEN 2 WHEN 'HOLIDAY' THEN 2
      WHEN 'HALF_DAY_FIRST_HALF' THEN 1 WHEN 'HALF_DAY_SECOND_HALF' THEN 1 ELSE 0 END AS units,
    COALESCE(a.ot_fixed_paise, ROUND(COALESCE(p.monthly_salary_paise,e.salary_paise,0) * a.ot_rate / 60.0), 0) AS ot,
    CASE WHEN COALESCE(a.fine_validated_by, a.fine_approved_by) IS NOT NULL AND (
      a.fine_clearance_reference IS NULL OR (c.evidence_reference = a.fine_clearance_reference AND c.reason = a.fine_reason AND (
        c.recovered_payment_id IS NOT NULL OR (date('now', '+330 minutes') BETWEEN c.cleared_on AND c.recover_by AND (
          c.coverage_source_date IS NULL OR EXISTS (
            SELECT 1 FROM manual_employee_fine_clearances source, json_each(source.covered_attendance_dates) covered
            WHERE source.employee_id = c.employee_id AND source.attendance_date = c.coverage_source_date
              AND source.coverage_source_date IS NULL AND covered.value = c.attendance_date
              AND source.evidence_reference = c.evidence_reference AND source.reason = c.reason
              AND source.statutory_wages_paise = c.statutory_wages_paise AND source.other_deductions_paise = c.other_deductions_paise
              AND source.maximum_fine_paise = c.maximum_fine_paise AND source.cleared_on = c.cleared_on AND source.recover_by = c.recover_by
          )
        ))
      ))
    ) THEN COALESCE(a.fine_fixed_paise, ROUND(COALESCE(p.monthly_salary_paise,e.salary_paise,0) * a.fine_rate / 60.0), 0) ELSE 0 END AS fine,
    c.cleared_on AS clearance_start, c.recover_by AS clearance_end, c.recovered_payment_id
  FROM employee_salary_settlement_periods p
  JOIN employees e ON e.id = p.employee_id
  JOIN standard_employee_attendance a ON a.employee_id = p.employee_id
    AND a.attendance_date BETWEEN printf('%04d-%02d-01', p.salary_year, p.salary_month)
    AND date(printf('%04d-%02d-01', p.salary_year, p.salary_month), '+1 month', '-1 day')
  LEFT JOIN manual_employee_fine_clearances c ON c.employee_id = a.employee_id AND c.attendance_date = a.attendance_date
  WHERE p.owner = 'STANDARD' AND p.legacy_standard = 0
    AND a.attendance_date BETWEEN COALESCE(p.joining_date,e.joining_date) AND date('now', '+330 minutes')
    AND (e.employment_status = 'ACTIVE' OR a.attendance_date <= COALESCE(
      (SELECT MAX(last.attendance_date) FROM standard_employee_attendance last WHERE last.employee_id = a.employee_id AND last.status IS NOT NULL),
      date('now', '+330 minutes')))
), cumulative AS (
  SELECT *, SUM(units) OVER (period ORDER BY attendance_date ROWS UNBOUNDED PRECEDING) AS through_units,
    SUM(units) OVER period AS total_units
  FROM daily WINDOW period AS (PARTITION BY employee_id, salary_year, salary_month)
), wages AS (
  SELECT *,
    (CASE WHEN attendance_date = month_end AND joining_date <= date(month_end, 'start of month')
      AND total_units = 2 * CAST(strftime('%d',month_end) AS INTEGER) THEN salary
      ELSE MIN(salary, ROUND(salary * through_units / 60.0)) END)
      - MIN(salary, ROUND(salary * (through_units - units) / 60.0)) AS base
  FROM cumulative
), fine_distribution AS (
  SELECT *, SUM(MAX(0, fine - base - ot)) OVER period AS excess_fines,
    SUM(MAX(0, base + ot - fine)) OVER (period ORDER BY attendance_date ROWS UNBOUNDED PRECEDING) AS through_net
  FROM wages WINDOW period AS (PARTITION BY employee_id, salary_year, salary_month)
)
SELECT *, CAST(MAX(0, through_net - excess_fines)
  - MAX(0, through_net - MAX(0, base + ot - fine) - excess_fines) AS INTEGER) AS net_paise
FROM fine_distribution;

CREATE VIEW standard_salary_settled_days AS
SELECT employee_id, attendance_date, SUM(cash_paise + advance_offset_paise) AS settled_paise,
  MAX(settled_in_full) AS settled_in_full
FROM standard_salary_daily_allocations GROUP BY employee_id, attendance_date;

-- Backfill only a uniquely attributable payment with unchanged inputs, a salary
-- snapshot, and enough same-period earnings known by the payment date. More
-- complex or uncertain records retain the existing paid-period protection.
WITH candidates AS (
  SELECT p.*, d.attendance_date, d.net_paise,
    SUM(d.net_paise) OVER (PARTITION BY p.id ORDER BY d.attendance_date ROWS UNBOUNDED PRECEDING) - d.net_paise AS prior_net,
    SUM(d.net_paise) OVER (PARTITION BY p.id) AS available
  FROM employee_payments p
  JOIN employee_salary_settlement_periods s ON s.employee_id=p.employee_id AND s.salary_year=p.salary_year AND s.salary_month=p.salary_month
  JOIN standard_salary_daily_earnings d ON d.employee_id=p.employee_id AND d.salary_year=p.salary_year AND d.salary_month=p.salary_month
  WHERE p.payment_kind='SALARY' AND p.advance_recovered_paise=0 AND p.monthly_salary_paise=s.monthly_salary_paise
    AND d.attendance_date <= p.payment_date AND d.net_paise > 0
    AND (SELECT COUNT(*) FROM employee_payments other WHERE other.employee_id=p.employee_id AND other.payment_kind='SALARY'
      AND other.salary_year=p.salary_year AND other.salary_month=p.salary_month)=1
    AND NOT EXISTS (SELECT 1 FROM standard_employee_attendance a WHERE a.employee_id=p.employee_id
      AND substr(a.attendance_date,1,7)=printf('%04d-%02d',p.salary_year,p.salary_month)
      AND (a.updated_at >= p.created_at OR a.attendance_date > p.payment_date OR a.fine_rate IS NOT NULL OR a.fine_fixed_paise IS NOT NULL))
)
INSERT INTO standard_salary_daily_allocations
SELECT id, employee_id, attendance_date, net_paise, MIN(net_paise,amount_paise-prior_net), 0,
  amount_paise-prior_net >= net_paise
FROM candidates WHERE available >= amount_paise AND amount_paise > prior_net;

CREATE VIEW standard_salary_unallocated_payments AS
SELECT p.* FROM employee_payments p WHERE p.payment_kind='SALARY'
  AND NOT EXISTS (SELECT 1 FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id);

CREATE VIEW standard_salary_period_payments AS
SELECT employee_id, salary_year, salary_month, amount_paise, advance_recovered_paise, monthly_salary_paise
FROM standard_salary_unallocated_payments
UNION ALL
SELECT a.employee_id, CAST(substr(a.attendance_date,1,4) AS INTEGER), CAST(substr(a.attendance_date,6,2) AS INTEGER),
  a.cash_paise, a.advance_offset_paise, NULL
FROM standard_salary_daily_allocations a;

DROP TRIGGER standard_attendance_check_paid_day;
CREATE TRIGGER standard_attendance_check_paid_day BEFORE UPDATE ON standard_employee_attendance
BEGIN
  SELECT RAISE(ABORT, 'SALARY_PERIOD_RECONCILIATION_REQUIRED')
  WHERE EXISTS (SELECT 1 FROM employee_salary_settlement_periods p WHERE p.employee_id=OLD.employee_id
    AND printf('%04d-%02d',p.salary_year,p.salary_month)=substr(OLD.attendance_date,1,7)
    AND (p.owner <> 'STANDARD' OR p.legacy_standard=1));

  SELECT RAISE(ABORT, 'STANDARD_PAID_ATTENDANCE_LOCKED')
  WHERE (OLD.status IS NOT NEW.status OR OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise
    OR OLD.fine_rate IS NOT NEW.fine_rate OR OLD.fine_fixed_paise IS NOT NEW.fine_fixed_paise OR OLD.fine_reason IS NOT NEW.fine_reason
    OR OLD.fine_approved_by IS NOT NEW.fine_approved_by OR OLD.fine_validated_by IS NOT NEW.fine_validated_by)
  AND EXISTS (SELECT 1 FROM standard_salary_settled_days s LEFT JOIN standard_salary_daily_earnings d
    ON d.employee_id=s.employee_id AND d.attendance_date=s.attendance_date
    WHERE s.employee_id=OLD.employee_id AND s.attendance_date=OLD.attendance_date
      AND (s.settled_in_full=1 OR s.settled_paise>=COALESCE(d.net_paise,0)));

  SELECT RAISE(ABORT, 'STANDARD_PAID_ATTENDANCE_LOCKED')
  WHERE (
    EXISTS (SELECT 1 FROM standard_salary_unallocated_payments p WHERE p.employee_id=OLD.employee_id
      AND printf('%04d-%02d',p.salary_year,p.salary_month)=substr(OLD.attendance_date,1,7))
    AND ((OLD.status IS NOT NULL AND OLD.status IS NOT NEW.status)
      OR ((OLD.ot_rate IS NOT NULL OR OLD.ot_fixed_paise IS NOT NULL)
        AND (OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise)))
  ) OR (COALESCE(OLD.fine_validated_by,OLD.fine_approved_by) IS NOT NULL
    AND (OLD.fine_rate IS NOT NEW.fine_rate OR OLD.fine_fixed_paise IS NOT NEW.fine_fixed_paise OR OLD.fine_reason IS NOT NEW.fine_reason
      OR OLD.fine_approved_by IS NOT NEW.fine_approved_by OR OLD.fine_validated_by IS NOT NEW.fine_validated_by)
    AND (EXISTS (SELECT 1 FROM manual_employee_fine_clearances c WHERE c.employee_id=OLD.employee_id
      AND c.attendance_date=OLD.attendance_date AND c.recovered_payment_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM standard_salary_unallocated_payments p WHERE p.employee_id=OLD.employee_id
        AND printf('%04d-%02d',p.salary_year,p.salary_month)=substr(OLD.attendance_date,1,7))));
END;

-- Recompute the whole affected month: cumulative rounding, the monthly cap and
-- deductions may shift earnings on another settled date.
CREATE TRIGGER standard_attendance_check_daily_floor AFTER UPDATE OF status, ot_rate, ot_fixed_paise, fine_rate,
  fine_fixed_paise, fine_reason, fine_validated_by, fine_approved_by ON standard_employee_attendance
WHEN OLD.status IS NOT NEW.status OR OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise
  OR OLD.fine_rate IS NOT NEW.fine_rate OR OLD.fine_fixed_paise IS NOT NEW.fine_fixed_paise OR OLD.fine_reason IS NOT NEW.fine_reason
  OR OLD.fine_validated_by IS NOT NEW.fine_validated_by OR OLD.fine_approved_by IS NOT NEW.fine_approved_by
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_DAILY_SETTLEMENT_FLOOR') WHERE EXISTS (
    SELECT 1 FROM standard_salary_settled_days s LEFT JOIN standard_salary_daily_earnings d
      ON d.employee_id=s.employee_id AND d.attendance_date=s.attendance_date
    WHERE s.employee_id=NEW.employee_id AND substr(s.attendance_date,1,7)=substr(NEW.attendance_date,1,7)
      AND COALESCE(d.net_paise,0)<s.settled_paise);
END;

CREATE TRIGGER standard_attendance_check_daily_floor_on_insert AFTER INSERT ON standard_employee_attendance
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_DAILY_SETTLEMENT_FLOOR') WHERE EXISTS (
    SELECT 1 FROM standard_salary_settled_days s LEFT JOIN standard_salary_daily_earnings d
      ON d.employee_id=s.employee_id AND d.attendance_date=s.attendance_date
    WHERE s.employee_id=NEW.employee_id AND substr(s.attendance_date,1,7)=substr(NEW.attendance_date,1,7)
      AND COALESCE(d.net_paise,0)<s.settled_paise);
END;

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
