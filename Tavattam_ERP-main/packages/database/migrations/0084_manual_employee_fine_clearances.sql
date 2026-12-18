-- Trusted compliance records maintained outside the attendance entry screen.
-- The evidence reference identifies the approved notice, show-cause record,
-- age eligibility, and statutory fine register and approved use of proceeds.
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
  recovered_payment_id TEXT REFERENCES employee_payments(id),
  PRIMARY KEY (employee_id, attendance_date)
);
ALTER TABLE standard_employee_attendance ADD COLUMN fine_clearance_reference TEXT;
