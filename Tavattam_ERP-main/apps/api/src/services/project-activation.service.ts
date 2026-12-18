import { ApiError } from "../lib/http";

export async function activateProject(
  db: D1Database,
  input: { projectId: string; actorId: string; expectedStatus: "AWAITING_CLIENT_APPROVAL"; source: string; reason: string },
): Promise<{ id: string; status: "ACTIVE" }> {
  const current = await db.prepare("SELECT status FROM projects WHERE id=?").bind(input.projectId).first<{ status: string }>();
  if (!current) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  if (current.status !== input.expectedStatus) throw new ApiError(409, "PROJECT_ACTIVATION_CONFLICT", "Project is not in the expected approval state");
  const activationLogId = crypto.randomUUID();
  try {
    await db.batch([
    db.prepare("INSERT INTO project_activation_records (project_id,activated_by,activation_source) VALUES (?,?,?)").bind(input.projectId, input.actorId, input.source),
    db.prepare(`UPDATE projects SET status='ACTIVE',approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND status=?`).bind(input.projectId, input.expectedStatus),
    db.prepare(`UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP
      WHERE project_id=? AND status='LOCKED' AND sequence=(SELECT MIN(sequence) FROM project_stages WHERE project_id=? AND status='LOCKED')
      AND EXISTS (SELECT 1 FROM projects WHERE id=? AND status='ACTIVE')`).bind(input.projectId, input.projectId, input.projectId),
    db.prepare(`UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP
      WHERE project_stage_id=(SELECT id FROM project_stages WHERE project_id=? AND status='ACTIVE' ORDER BY sequence LIMIT 1)
      AND status='LOCKED' AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=(SELECT id FROM project_stages WHERE project_id=? AND status='ACTIVE' ORDER BY sequence LIMIT 1) AND status='LOCKED')
      AND EXISTS (SELECT 1 FROM projects WHERE id=? AND status='ACTIVE')`).bind(input.projectId, input.projectId, input.projectId),
    db.prepare("UPDATE approval_requests SET status='APPROVED',decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_notes=? WHERE project_id=? AND type='INITIAL_PROJECT_APPROVAL' AND status='PENDING'").bind(input.actorId, input.reason, input.projectId),
    db.prepare(`INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json)
      SELECT ?,?,?, 'PROJECT_ACTIVATED','PROJECT',?,?,? WHERE EXISTS (SELECT 1 FROM projects WHERE id=? AND status='ACTIVE')
      AND NOT EXISTS (SELECT 1 FROM activity_logs WHERE project_id=? AND action_type='PROJECT_ACTIVATED')`).bind(
        activationLogId, input.projectId, input.actorId, input.projectId, input.reason,
        JSON.stringify({ source: input.source, status: "ACTIVE" }), input.projectId, input.projectId,
      ),
    ]);
  } catch {
    throw new ApiError(409, "PROJECT_ACTIVATION_CONFLICT", "Project activation was already processed or retried");
  }
  const project = await db.prepare("SELECT status FROM projects WHERE id=?").bind(input.projectId).first<{ status: string }>();
  if (project?.status !== "ACTIVE") {
    throw new ApiError(409, "PROJECT_ACTIVATION_CONFLICT", "Project state changed before activation");
  }
  return { id: input.projectId, status: "ACTIVE" };
}
