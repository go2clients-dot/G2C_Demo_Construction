-- Keep legacy proposals and approvals and record who validates new manual deductions.
ALTER TABLE standard_employee_attendance ADD COLUMN fine_validated_by TEXT REFERENCES users(id)
  CONSTRAINT standard_fine_within_limits CHECK (
    fine_approved_at IS NULL OR fine_approved_by IS NOT NULL OR fine_validated_by IS NOT NULL
  );

DROP TRIGGER standard_attendance_check_paid_day;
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
      OR (COALESCE(OLD.fine_validated_by, OLD.fine_approved_by) IS NOT NULL AND (NEW.fine_approved_by IS NOT OLD.fine_approved_by
        OR NEW.fine_validated_by IS NOT OLD.fine_validated_by
        OR NEW.fine_rate IS NOT OLD.fine_rate OR NEW.fine_fixed_paise IS NOT OLD.fine_fixed_paise
        OR NEW.fine_reason IS NOT OLD.fine_reason)));
END;

DROP TRIGGER standard_approved_fine_earnings_lock;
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
      AND COALESCE(fine_validated_by, fine_approved_by) IS NOT NULL
      AND (attendance_date <> OLD.attendance_date OR COALESCE(NEW.fine_validated_by, NEW.fine_approved_by) IS NOT NULL));
END;
