-- Existing monthly and finalized payroll records retain their original values.
ALTER TABLE payroll_attendance ADD COLUMN attendance_breakdown_json text;
