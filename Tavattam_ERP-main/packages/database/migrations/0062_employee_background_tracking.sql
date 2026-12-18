ALTER TABLE employee_tracking_settings ADD COLUMN mobile_enabled integer NOT NULL DEFAULT 0 CHECK (mobile_enabled IN (0, 1));
--> statement-breakpoint
ALTER TABLE employee_tracking_settings ADD COLUMN eligible_employee_ids text NOT NULL DEFAULT '[]' CHECK (json_valid(eligible_employee_ids) AND json_type(eligible_employee_ids) = 'array');
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN mobile_tracking integer NOT NULL DEFAULT 0 CHECK (mobile_tracking IN (0, 1));
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN mobile_auth_session_id text;
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN last_interruption text;
--> statement-breakpoint
ALTER TABLE employee_tracking_sessions ADD COLUMN last_interruption_at text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS emp_tracking_retention_idx ON employee_tracking_points (julianday(recorded_at));
