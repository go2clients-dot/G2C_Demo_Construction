ALTER TABLE employee_attendance_records
  ADD COLUMN check_in_mode text CHECK (check_in_mode IN ('MANUAL', 'AUTOMATED'));
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN checkout_expired_at text;
