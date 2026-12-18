ALTER TABLE employees ADD COLUMN attendance_workplace_ids TEXT
  CONSTRAINT employees_attendance_workplace_ids_array
  CHECK (attendance_workplace_ids IS NULL OR
    (json_valid(attendance_workplace_ids) AND json_type(attendance_workplace_ids) = 'array'));
