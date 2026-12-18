ALTER TABLE project_labour_attendance ADD COLUMN overtime_fixed_paise INTEGER
  CHECK (overtime_fixed_paise IS NULL OR overtime_fixed_paise > 0);
ALTER TABLE labour_attendance_history ADD COLUMN previous_overtime_fixed_paise INTEGER;
ALTER TABLE labour_attendance_history ADD COLUMN new_overtime_fixed_paise INTEGER;

-- SQLite serializes these checks with the write, including across project requests.
CREATE TRIGGER labour_attendance_prevent_slot_overlap_insert
BEFORE INSERT ON project_labour_attendance
WHEN NEW.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
BEGIN
  SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_SLOT_CONFLICT')
  WHERE EXISTS (
    SELECT 1 FROM project_labour_attendance a
    WHERE a.labour_id = NEW.labour_id AND a.attendance_date = NEW.attendance_date
      AND a.project_id <> NEW.project_id
      AND a.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
      AND (a.attendance_session = 'FULL_DAY' OR NEW.attendance_session = 'FULL_DAY'
        OR a.attendance_session = NEW.attendance_session)
  );
END;

CREATE TRIGGER labour_attendance_prevent_slot_overlap_update
BEFORE UPDATE OF labour_id, project_id, attendance_date, attendance_session ON project_labour_attendance
WHEN NEW.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
  AND (OLD.labour_id IS NOT NEW.labour_id OR OLD.project_id IS NOT NEW.project_id
    OR OLD.attendance_date IS NOT NEW.attendance_date OR OLD.attendance_session IS NOT NEW.attendance_session)
BEGIN
  SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_SLOT_CONFLICT')
  WHERE EXISTS (
    SELECT 1 FROM project_labour_attendance a
    WHERE a.id <> OLD.id AND a.labour_id = NEW.labour_id AND a.attendance_date = NEW.attendance_date
      AND a.project_id <> NEW.project_id
      AND a.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
      AND (a.attendance_session = 'FULL_DAY' OR NEW.attendance_session = 'FULL_DAY'
        OR a.attendance_session = NEW.attendance_session)
  );
END;
