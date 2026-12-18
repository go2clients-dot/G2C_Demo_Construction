ALTER TABLE leave_types ADD COLUMN policy_config text CHECK (policy_config IS NULL OR json_valid(policy_config));
--> statement-breakpoint
ALTER TABLE leave_requests ADD COLUMN policy_snapshot text CHECK (policy_snapshot IS NULL OR json_valid(policy_snapshot));
--> statement-breakpoint
ALTER TABLE leave_requests ADD COLUMN review_token text;
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN approved_leave text CHECK (approved_leave IS NULL OR json_valid(approved_leave));
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN holiday_work_minutes integer CHECK (holiday_work_minutes >= 0);
--> statement-breakpoint
ALTER TABLE employee_attendance_records ADD COLUMN weekly_off_work_minutes integer CHECK (weekly_off_work_minutes >= 0);
