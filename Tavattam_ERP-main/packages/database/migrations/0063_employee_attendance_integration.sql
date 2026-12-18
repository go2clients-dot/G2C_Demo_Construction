ALTER TABLE employee_attendance_records ADD COLUMN checkout_payroll_sync_pending integer NOT NULL DEFAULT 0
  CHECK (checkout_payroll_sync_pending IN (0, 1));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS emp_attendance_pending_cutoff_sync_idx
  ON employee_attendance_records (employee_id, attendance_date)
  WHERE checkout_payroll_sync_pending = 1;
--> statement-breakpoint
-- Rebound only open mobile sessions. Completed tracking history is preserved.
UPDATE employee_tracking_sessions AS tr SET configured_cutoff_at = (
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', date(ear.attendance_date, '+2 days') || 'T00:00:00+05:30')
  FROM employee_attendance_records ear WHERE ear.id = tr.attendance_id
)
WHERE tr.mobile_tracking = 1 AND tr.session_status = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM employee_attendance_records ear LEFT JOIN shifts s ON s.id = ear.shift_id
    WHERE ear.id = tr.attendance_id AND ear.check_in_time IS NOT NULL AND ear.check_out_time IS NULL
      AND ear.checkout_expired_at IS NULL AND ear.status <> 'MISSING_CHECKOUT'
      AND (
        COALESCE(json_extract(CASE WHEN json_valid(ear.shift_snapshot) THEN ear.shift_snapshot END, '$.isOvernight'), s.is_overnight, 0) = 1
        OR COALESCE(json_extract(CASE WHEN json_valid(ear.shift_snapshot) THEN ear.shift_snapshot END, '$.endTime'), s.end_time, '18:00')
           < COALESCE(json_extract(CASE WHEN json_valid(ear.shift_snapshot) THEN ear.shift_snapshot END, '$.startTime'), s.start_time, '09:00')
      )
      AND julianday(date(ear.attendance_date, '+2 days') || 'T00:00:00+05:30') > julianday('now')
  );
