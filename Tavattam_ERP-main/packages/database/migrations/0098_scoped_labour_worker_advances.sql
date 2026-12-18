ALTER TABLE labour_worker_advances ADD COLUMN project_scope_json TEXT
  CHECK (project_scope_json IS NULL OR (
    json_valid(project_scope_json) AND json_type(project_scope_json) = 'array'
    AND json_array_length(project_scope_json) > 0
  ));

CREATE TRIGGER labour_employee_advance_scope_required
BEFORE INSERT ON labour_worker_advances
WHEN NEW.project_scope_json IS NULL AND EXISTS (
  SELECT 1 FROM financial_accounts WHERE id = NEW.account_id AND holder_type = 'EMPLOYEE'
)
BEGIN SELECT RAISE(ABORT, 'LABOUR_EMPLOYEE_ADVANCE_SCOPE_REQUIRED'); END;

CREATE TRIGGER labour_worker_advance_project_scope
BEFORE INSERT ON labour_worker_advance_allocations
WHEN EXISTS (
  SELECT 1 FROM labour_worker_advances a JOIN labour_payments p ON p.id = NEW.payment_id
  WHERE a.id = NEW.advance_id AND a.project_scope_json IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM json_each(a.project_scope_json) WHERE value = p.project_id)
)
BEGIN SELECT RAISE(ABORT, 'LABOUR_WORKER_ADVANCE_PROJECT_FORBIDDEN'); END;
