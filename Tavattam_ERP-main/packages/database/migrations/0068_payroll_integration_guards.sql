-- Version all reads that can affect payroll validation. The approval batch compares
-- the revision with the one read before validation, inside its first write.
CREATE TABLE payroll_approval_revision (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL
);
INSERT INTO payroll_approval_revision (id, revision) VALUES (1, 0);

CREATE TABLE payroll_cancelled_payment_requests (
  idempotency_key TEXT PRIMARY KEY NOT NULL,
  payroll_entry_id TEXT NOT NULL REFERENCES payroll_entries(id),
  cancelled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

--> statement-breakpoint
CREATE TRIGGER payroll_revision_users_update
AFTER UPDATE OF is_active, department_id ON "users"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employees_insert
AFTER INSERT ON "employees"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employees_update
AFTER UPDATE OF salary_paise, joining_date, employment_status, assigned_shift_id, department_id, user_id ON "employees"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employees_delete
AFTER DELETE ON "employees"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_insert
AFTER INSERT ON "employee_payroll_config"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_update
AFTER UPDATE ON "employee_payroll_config"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_delete
AFTER DELETE ON "employee_payroll_config"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_history_insert
AFTER INSERT ON "employee_payroll_config_history"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_history_update
AFTER UPDATE ON "employee_payroll_config_history"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_payroll_config_history_delete
AFTER DELETE ON "employee_payroll_config_history"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_settings_insert
AFTER INSERT ON "payroll_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_settings_update
AFTER UPDATE ON "payroll_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_settings_delete
AFTER DELETE ON "payroll_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_attendance_settings_insert
AFTER INSERT ON "attendance_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_attendance_settings_update
AFTER UPDATE OF attendance_mode ON "attendance_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_attendance_settings_delete
AFTER DELETE ON "attendance_settings"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_shifts_insert
AFTER INSERT ON "shifts"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_shifts_update
AFTER UPDATE ON "shifts"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_shifts_delete
AFTER DELETE ON "shifts"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_holiday_calendar_insert
AFTER INSERT ON "holiday_calendar"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_holiday_calendar_update
AFTER UPDATE ON "holiday_calendar"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_holiday_calendar_delete
AFTER DELETE ON "holiday_calendar"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_leave_requests_insert
AFTER INSERT ON "leave_requests"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_leave_requests_update
AFTER UPDATE ON "leave_requests"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_leave_requests_delete
AFTER DELETE ON "leave_requests"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_attendance_records_insert
AFTER INSERT ON "employee_attendance_records"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_attendance_records_update
AFTER UPDATE ON "employee_attendance_records"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_employee_attendance_records_delete
AFTER DELETE ON "employee_attendance_records"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_attendance_insert
AFTER INSERT ON "payroll_attendance"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_attendance_update
AFTER UPDATE ON "payroll_attendance"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_payroll_attendance_delete
AFTER DELETE ON "payroll_attendance"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_plan_insert
AFTER INSERT ON "Plan"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_plan_update
AFTER UPDATE ON "Plan"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;

--> statement-breakpoint
CREATE TRIGGER payroll_revision_plan_delete
AFTER DELETE ON "Plan"
BEGIN
  UPDATE payroll_approval_revision SET revision = revision + 1 WHERE id = 1;
END;
