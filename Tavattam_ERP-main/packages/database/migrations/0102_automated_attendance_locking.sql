ALTER TABLE employee_attendance_history ADD COLUMN punch_correction TEXT
  CONSTRAINT employee_attendance_punch_correction_json CHECK (punch_correction IS NULL OR json_valid(punch_correction));

CREATE TABLE automated_attendance_period_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  period TEXT NOT NULL CONSTRAINT automated_attendance_period_format CHECK (length(period) = 7 AND period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  action TEXT NOT NULL CONSTRAINT automated_attendance_period_action CHECK (action IN ('LOCK', 'UNLOCK')),
  reason TEXT NOT NULL CONSTRAINT automated_attendance_period_reason CHECK (action = 'LOCK' OR length(trim(reason)) >= 3),
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX automated_attendance_period_events_lookup
  ON automated_attendance_period_events(employee_id, period, id DESC);

CREATE TRIGGER automated_attendance_period_guard_insert
BEFORE INSERT ON employee_attendance_records
WHEN NEW.check_in_mode IS NOT 'MANUAL'
  AND COALESCE(json_type(CASE WHEN json_valid(NEW.shift_snapshot) THEN NEW.shift_snapshot END, '$.manualSchedule'), '') <> 'object'
  AND (SELECT action FROM automated_attendance_period_events WHERE employee_id = NEW.employee_id
    AND period = substr(NEW.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1) = 'LOCK'
BEGIN
  SELECT RAISE(ABORT, 'AUTOMATED_ATTENDANCE_PERIOD_LOCKED');
END;

CREATE TRIGGER automated_attendance_period_guard_update
BEFORE UPDATE ON employee_attendance_records
WHEN (OLD.check_in_mode IS NOT 'MANUAL'
  AND COALESCE(json_type(CASE WHEN json_valid(OLD.shift_snapshot) THEN OLD.shift_snapshot END, '$.manualSchedule'), '') <> 'object'
  AND (SELECT action FROM automated_attendance_period_events WHERE employee_id = OLD.employee_id
    AND period = substr(OLD.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1) = 'LOCK')
  OR (NEW.check_in_mode IS NOT 'MANUAL'
  AND COALESCE(json_type(CASE WHEN json_valid(NEW.shift_snapshot) THEN NEW.shift_snapshot END, '$.manualSchedule'), '') <> 'object'
  AND (SELECT action FROM automated_attendance_period_events WHERE employee_id = NEW.employee_id
    AND period = substr(NEW.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1) = 'LOCK')
BEGIN
  SELECT RAISE(ABORT, 'AUTOMATED_ATTENDANCE_PERIOD_LOCKED');
END;

CREATE TRIGGER automated_attendance_period_guard_delete
BEFORE DELETE ON employee_attendance_records
WHEN OLD.check_in_mode IS NOT 'MANUAL'
  AND COALESCE(json_type(CASE WHEN json_valid(OLD.shift_snapshot) THEN OLD.shift_snapshot END, '$.manualSchedule'), '') <> 'object'
  AND (SELECT action FROM automated_attendance_period_events WHERE employee_id = OLD.employee_id
    AND period = substr(OLD.attendance_date, 1, 7) ORDER BY id DESC LIMIT 1) = 'LOCK'
BEGIN
  SELECT RAISE(ABORT, 'AUTOMATED_ATTENDANCE_PERIOD_LOCKED');
END;
