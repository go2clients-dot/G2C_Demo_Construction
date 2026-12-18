CREATE TABLE automated_attendance_payroll_sync (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  revision TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  PRIMARY KEY (employee_id, period)
);
CREATE INDEX automated_attendance_payroll_sync_due ON automated_attendance_payroll_sync(available_at, employee_id, period);

CREATE TABLE automated_attendance_no_show_cursor (
  kind TEXT PRIMARY KEY CHECK (kind IN ('DAY','OVERNIGHT')),
  attendance_date TEXT NOT NULL,
  last_employee_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO automated_attendance_no_show_cursor(kind, attendance_date)
VALUES ('DAY', date('now', '+330 minutes')), ('OVERNIGHT', date('now', '+330 minutes'));

CREATE TRIGGER automated_attendance_queue_payroll_insert
AFTER INSERT ON employee_attendance_records
WHEN NEW.check_in_mode = 'AUTOMATED' AND NEW.status NOT IN ('ON_WORKING','UNMARKED')
BEGIN
  INSERT INTO automated_attendance_payroll_sync(employee_id, period, revision, actor_id)
  VALUES (NEW.employee_id, substr(NEW.attendance_date, 1, 7), lower(hex(randomblob(16))), NEW.marked_by)
  ON CONFLICT(employee_id, period) DO UPDATE SET revision=excluded.revision, actor_id=excluded.actor_id,
    attempts=0, available_at=0, last_error=NULL;
END;

CREATE TRIGGER automated_attendance_queue_payroll_update
AFTER UPDATE OF status, check_in_time, check_out_time, checkout_expired_at, approved_leave, shift_snapshot,
  overtime_review_status, overtime_approved_minutes, total_working_minutes ON employee_attendance_records
WHEN COALESCE(NEW.check_in_mode, OLD.check_in_mode, CASE WHEN OLD.status = 'ON_WORKING' THEN 'AUTOMATED' END) = 'AUTOMATED'
BEGIN
  INSERT INTO automated_attendance_payroll_sync(employee_id, period, revision, actor_id)
  VALUES (NEW.employee_id, substr(NEW.attendance_date, 1, 7), lower(hex(randomblob(16))), NEW.marked_by)
  ON CONFLICT(employee_id, period) DO UPDATE SET revision=excluded.revision, actor_id=excluded.actor_id,
    attempts=0, available_at=0, last_error=NULL;
END;
