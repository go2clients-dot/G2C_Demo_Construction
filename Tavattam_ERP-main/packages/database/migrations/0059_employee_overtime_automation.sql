ALTER TABLE attendance_settings
  ADD COLUMN overtime_rules text CHECK (overtime_rules IS NULL OR json_valid(overtime_rules));
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN overtime_actual_minutes integer CHECK (overtime_actual_minutes >= 0);
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN overtime_eligible_minutes integer CHECK (overtime_eligible_minutes >= 0);
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN overtime_approved_minutes integer CHECK (overtime_approved_minutes >= 0);
--> statement-breakpoint
ALTER TABLE employee_attendance_records
  ADD COLUMN overtime_review_status text CHECK (overtime_review_status IN ('PENDING', 'APPROVED', 'REJECTED'));
