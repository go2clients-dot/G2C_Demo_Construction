ALTER TABLE projects ADD COLUMN stage_assignment_mode TEXT NOT NULL DEFAULT 'LEGACY'
  CHECK (stage_assignment_mode IN ('LEGACY', 'EXPLICIT'));

CREATE TABLE project_stage_employee_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  project_stage_id TEXT NOT NULL REFERENCES project_stages(id),
  project_sub_stage_id TEXT REFERENCES project_sub_stages(id),
  employee_id TEXT NOT NULL REFERENCES employees(id),
  assignment_type TEXT NOT NULL CHECK (assignment_type IN ('PRIMARY', 'MEMBER')),
  assigned_by TEXT NOT NULL REFERENCES users(id),
  assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at TEXT
);

CREATE INDEX project_stage_employee_assignments_project_idx
  ON project_stage_employee_assignments(project_id, removed_at);
CREATE INDEX project_stage_employee_assignments_stage_idx
  ON project_stage_employee_assignments(project_stage_id, removed_at);
CREATE INDEX project_stage_employee_assignments_employee_idx
  ON project_stage_employee_assignments(employee_id, removed_at);
CREATE UNIQUE INDEX project_stage_employee_assignments_active_unit_employee_unique
  ON project_stage_employee_assignments(project_stage_id, coalesce(project_sub_stage_id, ''), employee_id)
  WHERE removed_at IS NULL;
CREATE UNIQUE INDEX project_stage_employee_assignments_active_primary_unique
  ON project_stage_employee_assignments(project_stage_id, coalesce(project_sub_stage_id, ''))
  WHERE removed_at IS NULL AND assignment_type = 'PRIMARY';

CREATE TRIGGER project_stage_employee_assignments_validate_insert
BEFORE INSERT ON project_stage_employee_assignments
WHEN NOT EXISTS (
  SELECT 1 FROM project_stages ps
  WHERE ps.id = NEW.project_stage_id AND ps.project_id = NEW.project_id
)
OR (
  NEW.project_sub_stage_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM project_sub_stages pss
    WHERE pss.id = NEW.project_sub_stage_id
      AND pss.project_stage_id = NEW.project_stage_id
      AND pss.project_id = NEW.project_id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'PROJECT_STAGE_ASSIGNMENT_SCOPE_INVALID');
END;

CREATE TRIGGER project_stage_employee_assignments_validate_update
BEFORE UPDATE OF project_id, project_stage_id, project_sub_stage_id ON project_stage_employee_assignments
WHEN NOT EXISTS (
  SELECT 1 FROM project_stages ps
  WHERE ps.id = NEW.project_stage_id AND ps.project_id = NEW.project_id
)
OR (
  NEW.project_sub_stage_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM project_sub_stages pss
    WHERE pss.id = NEW.project_sub_stage_id
      AND pss.project_stage_id = NEW.project_stage_id
      AND pss.project_id = NEW.project_id
  )
)
BEGIN
  SELECT RAISE(ABORT, 'PROJECT_STAGE_ASSIGNMENT_SCOPE_INVALID');
END;
