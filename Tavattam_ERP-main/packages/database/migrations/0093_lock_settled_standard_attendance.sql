-- Once a salary payment has allocated any value to a date, freeze its attendance
-- and adjustments. Advance disbursements have no daily allocations.
CREATE TRIGGER standard_attendance_lock_allocated_day
BEFORE UPDATE ON standard_employee_attendance
WHEN (OLD.employee_id IS NOT NEW.employee_id OR OLD.attendance_date IS NOT NEW.attendance_date
  OR OLD.status IS NOT NEW.status OR OLD.ot_rate IS NOT NEW.ot_rate OR OLD.ot_fixed_paise IS NOT NEW.ot_fixed_paise
  OR OLD.fine_rate IS NOT NEW.fine_rate OR OLD.fine_fixed_paise IS NOT NEW.fine_fixed_paise
  OR OLD.fine_reason IS NOT NEW.fine_reason OR OLD.fine_approved_by IS NOT NEW.fine_approved_by
  OR OLD.fine_validated_by IS NOT NEW.fine_validated_by
  OR OLD.fine_clearance_reference IS NOT NEW.fine_clearance_reference
  OR OLD.fine_employee_explanation IS NOT NEW.fine_employee_explanation)
AND EXISTS (
  SELECT 1 FROM standard_salary_daily_allocations a
  WHERE a.employee_id=OLD.employee_id AND a.attendance_date=OLD.attendance_date
    AND a.cash_paise+a.advance_offset_paise>0
)
BEGIN
  SELECT RAISE(ABORT, 'STANDARD_PAID_ATTENDANCE_LOCKED');
END;
