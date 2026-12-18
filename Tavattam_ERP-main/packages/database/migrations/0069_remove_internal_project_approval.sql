DROP TRIGGER IF EXISTS projects_internal_approval_default;

UPDATE approval_requests
SET assigned_approver_id = (
      SELECT c.user_id
      FROM project_clients pc
      JOIN clients c ON c.id = pc.client_id
      WHERE pc.project_id = approval_requests.project_id
        AND pc.is_primary = 1
      LIMIT 1
    ),
    notes = CASE
      WHEN notes IS NULL OR notes = '' THEN 'Awaiting client approval'
      ELSE notes
    END
WHERE type = 'INITIAL_PROJECT_APPROVAL'
  AND status = 'PENDING'
  AND project_id IN (SELECT id FROM projects WHERE status = 'INTERNAL_APPROVAL_PENDING');

UPDATE projects
SET status = 'AWAITING_CLIENT_APPROVAL',
    updated_at = CURRENT_TIMESTAMP
WHERE status = 'INTERNAL_APPROVAL_PENDING';
