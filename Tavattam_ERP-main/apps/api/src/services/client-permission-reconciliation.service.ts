import type { ClientPortalPermissionKey } from "@tavattam/shared";

export interface EffectivePermissionChange {
  clientId: string;
  projectId: string;
  key: ClientPortalPermissionKey;
  previousEnabled: boolean;
  newEnabled: boolean;
}

interface ReconciliationActor { id: string }

interface ReconciliationPlan {
  statements: D1PreparedStatement[];
  affectedWorkflows: number;
}

const REASON = "Client permission change reconciliation";

function reconciliationInsert(
  db: D1Database,
  input: EffectivePermissionChange,
  actor: ReconciliationActor,
  changeId: string,
  affectedRequestId: string | null,
  previousStatus: string | null,
  resultingStatus: string | null,
  details: Record<string, unknown>,
): D1PreparedStatement {
  return db.prepare(`INSERT INTO client_permission_reconciliations
    (id,change_id,client_id,project_id,permission_key,previous_enabled,new_enabled,changed_by,affected_request_id,previous_workflow_status,resulting_workflow_status,reason,details_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), changeId, input.clientId, input.projectId, input.key,
    input.previousEnabled ? 1 : 0, input.newEnabled ? 1 : 0, actor.id,
    affectedRequestId, previousStatus, resultingStatus, REASON, JSON.stringify(details),
  );
}

async function clientUserId(db: D1Database, clientId: string): Promise<string | null> {
  return (await db.prepare("SELECT user_id userId FROM clients WHERE id=?").bind(clientId).first<{ userId: string | null }>())?.userId ?? null;
}

async function isDesignatedClient(db: D1Database, input: EffectivePermissionChange): Promise<boolean> {
  return Boolean(await db.prepare("SELECT 1 FROM project_clients WHERE project_id=? AND client_id=? AND is_primary=1")
    .bind(input.projectId, input.clientId).first());
}

async function reconcileDisabledProjectApproval(
  db: D1Database, actor: ReconciliationActor, changeId: string, input: EffectivePermissionChange,
): Promise<ReconciliationPlan> {
  if (!await isDesignatedClient(db, input)) return { statements: [], affectedWorkflows: 0 };
  const userId = await clientUserId(db, input.clientId);
  const project = await db.prepare("SELECT status FROM projects WHERE id=?")
    .bind(input.projectId).first<{ status: string }>();
  if (!project || project.status !== "AWAITING_CLIENT_APPROVAL") return { statements: [], affectedWorkflows: 0 };
  const requests = await db.prepare(`SELECT id,status FROM approval_requests
    WHERE project_id=? AND type='INITIAL_PROJECT_APPROVAL' AND status='PENDING'
      AND (? IS NULL OR assigned_approver_id=?)`).bind(input.projectId, userId, userId).all<{ id: string; status: string }>();
  const statements: D1PreparedStatement[] = [];
  for (const request of requests.results ?? []) {
    statements.push(
      db.prepare("UPDATE approval_requests SET status='CANCELLED',decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_notes=? WHERE id=? AND status='PENDING'")
        .bind(actor.id, "Withdrawn because Project Approval permission was disabled", request.id),
      reconciliationInsert(db, input, actor, changeId, request.id, request.status, "CANCELLED", {
        workflow: "PROJECT_APPROVAL",
      }),
    );
  }
  statements.push(
    db.prepare("UPDATE projects SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'").bind(input.projectId),
    db.prepare("UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE project_id=? AND user_id=? AND type='PROJECT_CLIENT_APPROVAL_REQUIRED' AND read_at IS NULL").bind(input.projectId, userId),
    db.prepare("INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'PROJECT_CLIENT_APPROVAL_RECONCILED','PROJECT',?,?,?)")
      .bind(crypto.randomUUID(), input.projectId, actor.id, input.projectId, REASON, JSON.stringify({ status: "AWAITING_CLIENT_APPROVAL", permission: input.key })),
  );
  if (!(requests.results ?? []).length) statements.push(reconciliationInsert(db, input, actor, changeId, null, project.status, "AWAITING_CLIENT_APPROVAL", { workflow: "PROJECT_APPROVAL" }));
  return { statements, affectedWorkflows: Math.max(1, (requests.results ?? []).length) };
}

async function reconcileDisabledStageApproval(
  db: D1Database, actor: ReconciliationActor, changeId: string, input: EffectivePermissionChange,
): Promise<ReconciliationPlan> {
  if (!await isDesignatedClient(db, input)) return { statements: [], affectedWorkflows: 0 };
  const userId = await clientUserId(db, input.clientId);
  const pending = await db.prepare(`SELECT id,project_stage_id stageId,project_sub_stage_id subStageId,status
    FROM stage_completion_submissions WHERE project_id=? AND status='AWAITING_CLIENT_APPROVAL'`)
    .bind(input.projectId).all<{ id: string; stageId: string; subStageId: string | null; status: string }>();
  const statements: D1PreparedStatement[] = [];
  for (const submission of pending.results ?? []) {
    statements.push(
      db.prepare("UPDATE stage_completion_submissions SET status='AWAITING_APPROVAL' WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'").bind(submission.id),
      db.prepare("UPDATE project_stages SET status='AWAITING_ADMIN_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'").bind(submission.stageId),
      ...(submission.subStageId ? [db.prepare("UPDATE project_sub_stages SET status='AWAITING_ADMIN_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'").bind(submission.subStageId)] : []),
      db.prepare("INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'STAGE_CLIENT_APPROVAL_RECONCILED','STAGE_COMPLETION_SUBMISSION',?,?,?)")
        .bind(crypto.randomUUID(), input.projectId, actor.id, submission.id, REASON, JSON.stringify({ status: "AWAITING_APPROVAL", permission: input.key })),
      reconciliationInsert(db, input, actor, changeId, submission.id, submission.status, "AWAITING_APPROVAL", { workflow: "STAGE_APPROVAL", stageId: submission.stageId, subStageId: submission.subStageId }),
    );
  }
  if ((pending.results ?? []).length) statements.push(
    db.prepare("UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE project_id=? AND user_id=? AND type='STAGE_CLIENT_APPROVAL_REQUIRED' AND read_at IS NULL").bind(input.projectId, userId),
  );
  return { statements, affectedWorkflows: (pending.results ?? []).length };
}

async function reconcileDisabledDocumentApproval(
  db: D1Database, actor: ReconciliationActor, changeId: string, input: EffectivePermissionChange,
): Promise<ReconciliationPlan> {
  if (!await isDesignatedClient(db, input)) return { statements: [], affectedWorkflows: 0 };
  const userId = await clientUserId(db, input.clientId);
  const pending = await db.prepare(`SELECT id,document_version_id documentVersionId,requested_by requestedBy,notes,status
    FROM approval_requests WHERE project_id=? AND type='DOCUMENT_APPROVAL' AND status='PENDING' AND assigned_approver_id=?`)
    .bind(input.projectId, userId).all<{ id: string; documentVersionId: string | null; requestedBy: string; notes: string | null; status: string }>();
  const statements: D1PreparedStatement[] = [];
  for (const request of pending.results ?? []) {
    const reviewer = await db.prepare(`SELECT u.id FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id JOIN users u ON u.id=e.user_id
      WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL AND u.is_active=1 AND u.id!=? ORDER BY a.assigned_at LIMIT 1`)
      .bind(input.projectId, request.requestedBy).first<{ id: string }>();
    const successorId = crypto.randomUUID();
    statements.push(
      db.prepare("UPDATE approval_requests SET status='CANCELLED',decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_notes=?,superseded_by_request_id=? WHERE id=? AND status='PENDING'")
        .bind(actor.id, "Withdrawn because Document & Drawing Approval permission was disabled", successorId, request.id),
      db.prepare(`INSERT INTO approval_requests (id,project_id,document_version_id,type,requested_by,assigned_approver_id,notes,status)
        SELECT ?,project_id,document_version_id,type,requested_by,?,?, 'PENDING' FROM approval_requests WHERE id=? AND status='CANCELLED'`)
        .bind(successorId, reviewer?.id ?? null, `${request.notes ?? ""}\n[Internal review required after client permission reconciliation]`.trim(), request.id),
      db.prepare("INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'DOCUMENT_CLIENT_APPROVAL_RECONCILED','APPROVAL_REQUEST',?,?,?)")
        .bind(crypto.randomUUID(), input.projectId, actor.id, request.id, REASON, JSON.stringify({ status: "CANCELLED", successorRequestId: successorId, internalReviewerId: reviewer?.id ?? null })),
      reconciliationInsert(db, input, actor, changeId, request.id, request.status, "CANCELLED", { workflow: "DOCUMENT_APPROVAL", successorRequestId: successorId, internalReviewerId: reviewer?.id ?? null }),
    );
  }
  if ((pending.results ?? []).length) statements.push(
    db.prepare("UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE project_id=? AND user_id=? AND type='DOCUMENT_CLIENT_APPROVAL_REQUIRED' AND read_at IS NULL").bind(input.projectId, userId),
  );
  return { statements, affectedWorkflows: (pending.results ?? []).length };
}

function notificationReconciliationStatements(db: D1Database, input: EffectivePermissionChange, userId: string | null): D1PreparedStatement[] {
  if (input.newEnabled || !userId) return [];
  const types = input.key === "view_payment_requests" || input.key === "outstanding_payments" || input.key === "make_payments_submit_proof"
    ? ["MONEY_REQUEST", "PAYMENT_REQUEST_REJECTED"]
    : input.key === "payment_history"
      ? ["PAYMENT_VERIFIED", "PAYMENT_REJECTED"]
      : [];
  if (!types.length) return [];
  return [db.prepare(`UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP)
    WHERE project_id=? AND user_id=? AND type IN (${types.map(() => "?").join(",")}) AND read_at IS NULL`)
    .bind(input.projectId, userId, ...types)];
}

export async function buildPermissionReconciliationPlan(
  db: D1Database,
  actor: ReconciliationActor,
  changes: readonly EffectivePermissionChange[],
  changeId = crypto.randomUUID(),
): Promise<ReconciliationPlan & { changeId: string }> {
  const statements: D1PreparedStatement[] = [];
  let affectedWorkflows = 0;
  for (const input of changes) {
    if (input.previousEnabled === input.newEnabled) continue;
    let plan: ReconciliationPlan = { statements: [], affectedWorkflows: 0 };
    if (!input.newEnabled && input.key === "project_approval") plan = await reconcileDisabledProjectApproval(db, actor, changeId, input);
    if (!input.newEnabled && input.key === "stage_approval") plan = await reconcileDisabledStageApproval(db, actor, changeId, input);
    if (!input.newEnabled && input.key === "document_drawing_approval") plan = await reconcileDisabledDocumentApproval(db, actor, changeId, input);
    statements.push(...plan.statements);
    affectedWorkflows += plan.affectedWorkflows;
    const userId = await clientUserId(db, input.clientId);
    statements.push(...notificationReconciliationStatements(db, input, userId));
    if (!plan.affectedWorkflows) statements.push(reconciliationInsert(db, input, actor, changeId, null, null, null, { workflow: "NONE", futureActionsOnly: input.newEnabled }));
  }
  return { statements, affectedWorkflows, changeId };
}
