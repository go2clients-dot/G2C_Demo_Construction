-- Only list dates explicitly covered by the same documented employee case,
-- approved reason, wage period, per-incident limit and recovery window. No blanket coverage.
ALTER TABLE manual_employee_fine_clearances ADD COLUMN covered_attendance_dates TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(covered_attendance_dates) AND json_type(covered_attendance_dates) = 'array');
-- The save workflow snapshots the existing evidence into the incident's recovery row.
ALTER TABLE manual_employee_fine_clearances ADD COLUMN coverage_source_date TEXT
  CHECK (coverage_source_date IS NULL OR (coverage_source_date <> attendance_date AND covered_attendance_dates = '[]'));
