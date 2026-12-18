CREATE TRIGGER IF NOT EXISTS projects_internal_approval_default
AFTER INSERT ON projects
WHEN NEW.status = 'AWAITING_CLIENT_APPROVAL'
  AND NEW.internal_approved_at IS NULL
  AND NEW.internal_approved_by IS NULL
BEGIN
  UPDATE projects SET status = 'INTERNAL_APPROVAL_PENDING' WHERE id = NEW.id;
END;
