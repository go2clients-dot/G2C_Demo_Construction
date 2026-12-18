CREATE TABLE employee_overtime_sessions (
  id TEXT PRIMARY KEY NOT NULL,
  attendance_id TEXT NOT NULL REFERENCES employee_attendance_records(id) ON DELETE RESTRICT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  authorized_until TEXT NOT NULL,
  start_evidence TEXT CONSTRAINT employee_overtime_start_evidence_json CHECK (start_evidence IS NULL OR json_valid(start_evidence)),
  end_evidence TEXT CONSTRAINT employee_overtime_end_evidence_json CHECK (end_evidence IS NULL OR json_valid(end_evidence)),
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  revision TEXT NOT NULL,
  CONSTRAINT employee_overtime_start_window CHECK (julianday(started_at) IS NOT NULL AND julianday(authorized_until) IS NOT NULL AND julianday(started_at) < julianday(authorized_until)),
  CONSTRAINT employee_overtime_end_window CHECK (ended_at IS NULL OR (julianday(ended_at) IS NOT NULL AND julianday(ended_at) > julianday(started_at)))
);
CREATE INDEX employee_overtime_sessions_attendance ON employee_overtime_sessions(attendance_id, started_at);
CREATE INDEX employee_overtime_sessions_employee ON employee_overtime_sessions(employee_id, authorized_until) WHERE ended_at IS NULL;

ALTER TABLE employee_tracking_sessions ADD COLUMN overtime_session_id TEXT REFERENCES employee_overtime_sessions(id) ON DELETE RESTRICT;
DROP INDEX emp_tracking_sessions_emp_date_idx;
CREATE UNIQUE INDEX emp_tracking_sessions_emp_date_idx ON employee_tracking_sessions(employee_id, session_date) WHERE overtime_session_id IS NULL;
CREATE UNIQUE INDEX emp_tracking_sessions_overtime_idx ON employee_tracking_sessions(overtime_session_id) WHERE overtime_session_id IS NOT NULL;

CREATE VIEW employee_tracking_work_records AS
SELECT id, employee_id, id AS parent_id, NULL AS overtime_session_id, attendance_date, shift_id, shift_snapshot,
  check_in_mode, check_in_time, check_out_time, checkout_expired_at, status, authorized_location_type,
  authorized_project_id, geofence_results, NULL AS authorized_until,
  check_in_latitude, check_in_longitude, check_out_latitude, check_out_longitude
FROM employee_attendance_records
UNION ALL
SELECT ot.id, ot.employee_id, ear.id, ot.id, ear.attendance_date, ear.shift_id, json_remove(ear.shift_snapshot, '$.originalPunches'),
  ear.check_in_mode, ot.started_at, ot.ended_at, NULL, 'ON_WORKING',
  CASE WHEN ot.project_id IS NOT NULL THEN 'PROJECT' END, ot.project_id, NULL, ot.authorized_until,
  json_extract(ot.start_evidence, '$.latitude'), json_extract(ot.start_evidence, '$.longitude'),
  json_extract(ot.end_evidence, '$.latitude'), json_extract(ot.end_evidence, '$.longitude')
FROM employee_overtime_sessions ot JOIN employee_attendance_records ear ON ear.id = ot.attendance_id;

CREATE TRIGGER employee_overtime_session_insert_guard BEFORE INSERT ON employee_overtime_sessions
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_SESSION_CONFLICT') WHERE NOT EXISTS (
    SELECT 1 FROM employee_attendance_records parent WHERE parent.id = NEW.attendance_id
      AND parent.employee_id = NEW.employee_id AND parent.check_in_mode = 'AUTOMATED'
      AND parent.check_out_time IS NOT NULL AND julianday(parent.check_out_time) <= julianday(NEW.started_at)
  ) OR EXISTS (
    SELECT 1 FROM employee_overtime_sessions existing WHERE existing.employee_id = NEW.employee_id
      AND julianday(existing.started_at) < julianday(COALESCE(NEW.ended_at, NEW.authorized_until))
      AND julianday(COALESCE(existing.ended_at, existing.authorized_until)) > julianday(NEW.started_at)
  ) OR EXISTS (
    SELECT 1 FROM employee_attendance_records regular WHERE regular.employee_id = NEW.employee_id AND regular.check_in_time IS NOT NULL
      AND julianday(regular.check_in_time) < julianday(COALESCE(NEW.ended_at, NEW.authorized_until))
      AND (regular.check_out_time IS NULL OR julianday(regular.check_out_time) > julianday(NEW.started_at))
      AND (regular.checkout_expired_at IS NULL OR julianday(regular.checkout_expired_at) > julianday(NEW.started_at))
  );
END;

CREATE TRIGGER employee_overtime_session_update_guard BEFORE UPDATE OF started_at, ended_at ON employee_overtime_sessions
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_SESSION_CONFLICT') WHERE EXISTS (
    SELECT 1 FROM employee_overtime_sessions existing WHERE existing.employee_id = NEW.employee_id AND existing.id <> OLD.id
      AND julianday(existing.started_at) < julianday(COALESCE(NEW.ended_at, NEW.authorized_until))
      AND julianday(COALESCE(existing.ended_at, existing.authorized_until)) > julianday(NEW.started_at)
  ) OR EXISTS (
    SELECT 1 FROM employee_attendance_records regular WHERE regular.employee_id = NEW.employee_id AND regular.check_in_time IS NOT NULL
      AND julianday(regular.check_in_time) < julianday(COALESCE(NEW.ended_at, NEW.authorized_until))
      AND (regular.check_out_time IS NULL OR julianday(regular.check_out_time) > julianday(NEW.started_at))
      AND (regular.checkout_expired_at IS NULL OR julianday(regular.checkout_expired_at) > julianday(NEW.started_at))
  );
END;

CREATE TRIGGER employee_overtime_regular_punch_guard BEFORE UPDATE OF check_in_time, check_out_time ON employee_attendance_records
WHEN NEW.check_in_time IS NOT NULL AND (NEW.check_in_time IS NOT OLD.check_in_time OR NEW.check_out_time IS NOT OLD.check_out_time)
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_SESSION_CONFLICT') WHERE EXISTS (
    SELECT 1 FROM employee_overtime_sessions ot WHERE ot.employee_id = NEW.employee_id
      AND julianday(COALESCE(ot.ended_at, ot.authorized_until)) > julianday(NEW.check_in_time)
      AND (NEW.check_out_time IS NULL
        OR julianday(ot.started_at) < julianday(NEW.check_out_time))
  );
END;

CREATE TRIGGER employee_overtime_regular_insert_guard BEFORE INSERT ON employee_attendance_records
WHEN NEW.check_in_time IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_SESSION_CONFLICT') WHERE EXISTS (
    SELECT 1 FROM employee_overtime_sessions ot WHERE ot.employee_id = NEW.employee_id
      AND julianday(COALESCE(ot.ended_at, ot.authorized_until)) > julianday(NEW.check_in_time)
      AND (NEW.check_out_time IS NULL
        OR julianday(ot.started_at) < julianday(NEW.check_out_time))
  );
END;

CREATE TRIGGER employee_overtime_stop_tracking AFTER UPDATE OF ended_at ON employee_overtime_sessions
WHEN NEW.ended_at IS NOT NULL
BEGIN
  UPDATE employee_tracking_sessions SET session_status = 'COMPLETED', stop_reason = 'ATTENDANCE_CHECKOUT',
    actual_end_time = MIN(configured_cutoff_at, NEW.ended_at), updated_at = CURRENT_TIMESTAMP
  WHERE overtime_session_id = NEW.id AND session_status = 'ACTIVE';
END;

CREATE TRIGGER employee_overtime_payroll_finalization_guard BEFORE UPDATE OF status ON payroll_entries
WHEN OLD.status NOT IN ('APPROVED','PARTIALLY_PAID','PAID') AND NEW.status IN ('APPROVED','PARTIALLY_PAID','PAID')
  AND EXISTS (
    SELECT 1 FROM employee_overtime_sessions ot JOIN employee_attendance_records ear ON ear.id = ot.attendance_id
    WHERE ot.employee_id = NEW.employee_id AND ot.ended_at IS NULL
      AND substr(ear.attendance_date, 1, 7) = printf('%04d-%02d', NEW.year, NEW.month)
  )
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_CHECKOUT_REQUIRED');
END;

CREATE TRIGGER employee_overtime_payroll_insert_guard BEFORE INSERT ON payroll_entries
WHEN NEW.status IN ('APPROVED','PARTIALLY_PAID','PAID')
  AND EXISTS (
    SELECT 1 FROM employee_overtime_sessions ot JOIN employee_attendance_records ear ON ear.id = ot.attendance_id
    WHERE ot.employee_id = NEW.employee_id AND ot.ended_at IS NULL
      AND substr(ear.attendance_date, 1, 7) = printf('%04d-%02d', NEW.year, NEW.month)
  )
BEGIN
  SELECT RAISE(ABORT, 'OVERTIME_CHECKOUT_REQUIRED');
END;
