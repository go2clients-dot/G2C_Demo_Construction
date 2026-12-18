-- Convert only accounts explicitly provisioned as standalone customer Admins.
-- An account without that provenance remains unchanged for manual review.
UPDATE users AS candidate
SET role='OWNER', updated_at=CURRENT_TIMESTAMP
WHERE candidate.role='ADMIN'
  AND NOT EXISTS (SELECT 1 FROM employees WHERE user_id=candidate.id)
  AND NOT EXISTS (SELECT 1 FROM clients WHERE user_id=candidate.id)
  AND EXISTS (
    SELECT 1 FROM security_audit_logs
    WHERE target_type='USER' AND target_id=candidate.id AND action='USER_CREATED' AND outcome='SUCCESS'
      AND json_extract(CASE WHEN json_valid(context_json) THEN context_json ELSE '{}' END, '$.role')='ADMIN'
  )
  AND NOT EXISTS (
    SELECT 1 FROM security_audit_logs
    WHERE target_type='USER' AND target_id=candidate.id
      AND action IN ('USER_ROLE_CHANGED','EMPLOYEE_DELETED')
  );
--> statement-breakpoint
CREATE VIEW erp_owner_unclassified_admins AS
SELECT u.id, u.email, u.is_active
FROM users u
WHERE u.role='ADMIN' AND NOT EXISTS (SELECT 1 FROM employees WHERE user_id=u.id);
