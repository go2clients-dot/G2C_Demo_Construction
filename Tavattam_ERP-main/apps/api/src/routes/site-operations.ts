import { assertStageMutationAccess, legacyStageAssignmentSql } from "../lib/project-stage-access";
import { getActivePlan } from "../services/plan-validator.service";
import { readCompanyWallet, requireCompanyWallet, operationalWalletMode, requireOperationalWalletActor, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { hasWorkspaceModule } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { formatDateIso, formatCurrencyInr, getKolkataDateParts } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { sha256 } from "../lib/crypto";
import { isAdministrativeRole } from "../lib/permissions";
import { writeSecurityAudit } from "../lib/security-audit";
import {
  assertActiveProjectAssignment,
  assertProjectAccess,
  hasModulePermission,
  requireAnyPermission,
  requirePermission, requireRole,
} from "../middleware/auth";
import type { AppBindings, AuthUser } from "../types";
import { getProjectAssignedUserIds } from "../lib/notifications";
import { assertNoIncompleteStageTasks } from "./tasks";
import { prepareR2Upload } from "../lib/image-processing";
import { requireClientPortalPermission, resolveDesignatedProjectClientPermissions } from "../services/client-portal-permissions.service";

export const siteOperationsRoutes = new Hono<AppBindings>();

siteOperationsRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  if (context.req.path.includes("/notifications")) {
    return next();
  }
  if (user.role !== "CLIENT" && /\/site\/reviews(?:\/|$)/.test(context.req.path)) {
    if (!hasWorkspaceModule(user, "approvals")) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "Approvals access is required.");
    }
    if (user.modules?.includes("approvals")) return await next();
  }
  if (user.role !== "CLIENT" && !hasModulePermission(user, "site_reviews") && !hasModulePermission(user, "projects")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
  }
  await next();
});
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().uuid();
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "image/bmp", "image/x-ms-bmp", "image/tiff"]);
const receiptTypes = new Set([...imageTypes, "application/pdf"]);
const stageAttachmentTypes = new Set([...receiptTypes, "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"]);
const MAX_FILE = 10 * 1024 * 1024;

function assertNotFuture(value: string, field: string) {
  const { year, month, day } = getKolkataDateParts();
  if (value > formatDateIso(year, month, day)) {
    throw new ApiError(
      422,
      "FUTURE_DATE_INVALID",
      `${field} cannot be in the future`,
    );
  }
}

const completionDecisionSchema = z.object({
  decision: z.enum(["APPROVE", "REDO", "RETURN"]),
  remarks: z.string().trim().min(2).max(2000),
  idempotencyKey: id,
  onBehalfOfClient: z.boolean().optional().default(false),
});
const clientRedoDecisionSchema = z.object({
  decision: z.enum(["ACCEPT", "REJECT"]),
  remarks: z.string().trim().min(2).max(2000),
  idempotencyKey: id,
});
const reportSchema = z.object({
  projectId: id,
  projectStageId: id.nullable().optional(),
  reportDate: date,
  workCompleted: z.string().trim().min(2).max(4000),
  workInProgress: z.string().trim().min(2).max(4000),
  labourCount: z.number().int().min(0).max(100000),
  workforceSummary: z.string().trim().max(2000).default(""),
  materialsNotes: z.string().trim().max(4000).default(""),
  equipmentNotes: z.string().trim().max(4000).default(""),
  issuesDelays: z.string().trim().max(4000).default(""),
  nextDayPlan: z.string().trim().min(2).max(4000),
  status: z.enum(["DRAFT", "SUBMITTED"]),
  supersedesReportId: id.nullable().optional(),
});
const reviewReportSchema = z.object({
  decision: z.enum(["REVIEWED", "RETURNED"]),
  comments: z.string().trim().min(2).max(2000),
});
const reimbursementDecisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED"]),
  remarks: z.string().trim().min(2).max(2000),
  idempotencyKey: id,
});
const paymentSchema = z.object({
  sourceAccountId: z.union([id, z.literal("company-funds")]).optional(),
  amountPaise: z.number().int().positive().optional(),
  transferDate: date,
  paymentMode: z.string().trim().min(2).max(50),
  reference: z.string().trim().max(120).default(""),
  remarks: z.string().trim().min(2).max(1000),
  idempotencyKey: id,
});

async function requireSupervisor(context: any, projectId: string) {
  const user = context.get("user") as AuthUser;
  if (user.role !== "SITE_SUPERVISOR" && user.role !== "EMPLOYEE")
    throw new ApiError(
      403,
      "SITE_SUPERVISOR_REQUIRED",
      "A Site Supervisor account is required",
    );
  await assertActiveProjectAssignment(context, projectId, "SITE_SUPERVISOR");
}

async function requireStageSubmissionEligibility(
  context: any,
  projectId: string,
  stageId: string,
  subStageId?: string | null,
) {
  const user = context.get("user") as AuthUser;
  if (isAdministrativeRole(user.role)) return;
  const projectAssignment = await context.env.DB.prepare(
    `SELECT 1 FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id
     WHERE a.project_id=? AND e.user_id=? AND a.removed_at IS NULL`,
  ).bind(projectId, user.id).first();
  if (!projectAssignment) {
    throw new ApiError(403, "NOT_ASSIGNED_TO_PROJECT", "You are not assigned to this project");
  }
  if (!subStageId) {
    await assertStageMutationAccess(context.env.DB, user, projectId, stageId);
    return;
  }
  await assertStageMutationAccess(context.env.DB, user, projectId, stageId);

  const assigned = await context.env.DB.prepare(
    `SELECT 1 FROM project_sub_stages pss
     JOIN project_stages ps ON ps.id=pss.project_stage_id AND ps.project_id=pss.project_id
     WHERE pss.id=? AND ps.id=? AND ps.project_id=?`,
  ).bind(subStageId, stageId, projectId).first();
  if (!assigned) throw new ApiError(403, "STAGE_INELIGIBLE", "You are not authorized for this construction stage");
}


async function ensureStageProgressTables(db: any) {
  try {
    await db.batch([
      db.prepare(`
        CREATE TABLE IF NOT EXISTS stage_progress_updates (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          project_stage_id TEXT NOT NULL,
          project_sub_stage_id TEXT,
          submitted_by TEXT NOT NULL,
          description TEXT NOT NULL,
          remarks TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
          submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          reviewed_by TEXT,
          reviewed_at TEXT,
          review_notes TEXT
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS stage_progress_photos (
          id TEXT PRIMARY KEY,
          progress_update_id TEXT,
          submission_id TEXT,
          project_id TEXT NOT NULL,
          project_stage_id TEXT NOT NULL,
          project_sub_stage_id TEXT,
          r2_key TEXT NOT NULL,
          file_name TEXT NOT NULL,
          content_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          checksum TEXT NOT NULL,
          uploaded_by TEXT NOT NULL,
          is_approved INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`CREATE INDEX IF NOT EXISTS stage_prog_updates_proj_idx ON stage_progress_updates(project_id, project_stage_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS stage_prog_photos_proj_stage_idx ON stage_progress_photos(project_stage_id, is_approved)`),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS stage_completion_records (
          submission_id TEXT PRIMARY KEY NOT NULL REFERENCES stage_completion_submissions(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          completed_by TEXT NOT NULL REFERENCES users(id),
          completion_source TEXT NOT NULL,
          completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`CREATE INDEX IF NOT EXISTS stage_completion_records_project_idx ON stage_completion_records(project_id, completed_at)`),
    ]);
  } catch {
    // Already exists
  }
}

async function validateStage(
  context: any,
  projectId: string,
  stageId?: string | null,
  requireActive = false,
) {
  if (!stageId) return null;
  const stage = (await context.env.DB.prepare(
    "SELECT id, sequence, status, name_snapshot name FROM project_stages WHERE id=? AND project_id=?",
  )
    .bind(stageId, projectId)
    .first()) as any;
  if (!stage)
    throw new ApiError(
      422,
      "STAGE_PROJECT_MISMATCH",
      "The selected stage does not belong to this project",
    );
  const project = await context.env.DB.prepare("SELECT status FROM projects WHERE id = ?").bind(projectId).first() as { status: string } | null;
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  if (project.status !== "ACTIVE") {
    throw new ApiError(409, "PROJECT_NOT_ACTIVE", "Construction activities can begin once the project is approved.");
  }
  if (requireActive && !["ACTIVE", "IN_PROGRESS", "REWORK", "AWAITING_ADMIN_APPROVAL"].includes(stage.status)) {
    if (stage.status === "COMPLETED") {
      throw new ApiError(409, "STAGE_ALREADY_COMPLETED", "This stage has already been completed");
    }
    throw new ApiError(
      409,
      "STAGE_NOT_ACTIVE",
      "Only an active stage can be submitted",
    );
  }
  return stage;
}

async function assignedEngineerUsers(
  context: any,
  projectId: string,
): Promise<string[]> {
  const rows = (await context.env.DB.prepare(
    "SELECT e.user_id userId FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL AND e.user_id IS NOT NULL",
  )
    .bind(projectId)
    .all()) as { results?: Array<{ userId: string }> };
  return (rows.results ?? []).map((row: { userId: string }) => row.userId);
}

function notificationStatements(
  context: any,
  userIds: string[],
  projectId: string,
  type: string,
  title: string,
  message: string,
  targetPath: string,
  guardActivityId?: string,
) {
  return userIds.map((userId) =>
    context.env.DB.prepare(
      guardActivityId
        ? "INSERT INTO notifications (id,user_id,project_id,type,title,message,target_path) SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM activity_logs WHERE id=?)"
        : "INSERT INTO notifications (id,user_id,project_id,type,title,message,target_path) VALUES (?,?,?,?,?,?,?)",
    ).bind(
      crypto.randomUUID(),
      userId,
      projectId,
      type,
      title,
      message,
      targetPath,
      ...(guardActivityId ? [guardActivityId] : []),
    ),
  );
}

async function putFiles(
  context: any,
  files: File[],
  prefix: string,
  projectId: string,
  ownerId: string,
  allowed: Set<string>,
) {
  const stored: Array<{
    id: string;
    key: string;
    file: File;
    checksum: string;
  }> = [];
  for (const file of files) {
    if (file.size <= 0 || file.size > MAX_FILE)
      throw new ApiError(
        422,
        "FILE_NOT_ALLOWED",
        "Files must be approved images or PDFs and no larger than 10 MB",
      );
    const fileId = crypto.randomUUID();
    const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/${prefix}/${fileId}`);
    if (!prepared.convertedImage && !allowed.has(file.type.toLowerCase()) && !allowed.has(prepared.contentType.toLowerCase())) {
      throw new ApiError(422, "FILE_NOT_ALLOWED", "Files must be approved images or PDFs and no larger than 10 MB");
    }
    const checksum = await sha256(prepared.body);
    const storedFile = prepared.convertedImage ? new File([prepared.body], prepared.fileName, { type: prepared.contentType }) : file;
    await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
      httpMetadata: { contentType: prepared.contentType },
      customMetadata: { projectId, ownerId, checksum },
    });
    stored.push({ id: fileId, key: prepared.r2Key, file: storedFile, checksum });
  }
  return stored;
}

async function deleteStored(context: any, stored: Array<{ key: string }>) {
  await Promise.all(
    stored.map((item) => context.env.DOCUMENTS.delete(item.key)),
  );
}

siteOperationsRoutes.get(
  "/projects",
  requirePermission("projects.read"),
  async (context) => {
    const user = context.get("user");
    if (user.role !== "SITE_SUPERVISOR" || !user.employeeId)
      throw new ApiError(
        403,
        "SITE_SUPERVISOR_REQUIRED",
        "A Site Supervisor account is required",
      );
    const rows = await context.env.DB.prepare(
      `SELECT p.id,p.project_code projectCode,p.name,p.description workDescription,p.project_type projectType,p.address siteLocation,p.site_information siteInstructions,p.client_requirements approvedScope,p.expected_start_date plannedStartDate,p.expected_completion_date plannedCompletionDate,p.status operationalStatus,p.construction_completed_at constructionCompletedAt,
    ps.id currentStageId,ps.name_snapshot currentStage,ps.status currentStageStatus,
    (SELECT COUNT(*) FROM project_stages x WHERE x.project_id=p.id AND x.status='COMPLETED') completedStages,
    (SELECT COUNT(*) FROM project_stages x WHERE x.project_id=p.id AND x.status!='SKIPPED') totalStages,
    (SELECT GROUP_CONCAT(e.full_name, ', ') FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=p.id AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL) civilEngineer,
    (SELECT e.contact_number FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=p.id AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL ORDER BY a.assigned_at LIMIT 1) civilEngineerContact
    FROM project_employee_assignments scope JOIN projects p ON p.id=scope.project_id
    LEFT JOIN project_stages ps ON ps.project_id=p.id AND ps.status='ACTIVE'
    WHERE scope.employee_id=? AND scope.role='SITE_SUPERVISOR' AND scope.removed_at IS NULL ORDER BY p.updated_at DESC`,
    )
      .bind(user.employeeId)
      .all<any>();
    return context.json({
      items: (rows.results ?? []).map((row) => ({
        ...row,
        progressPercent: Number(row.totalStages)
          ? Math.round(
              (Number(row.completedStages) * 100) / Number(row.totalStages),
            )
          : 0,
      })),
    });
  },
);

siteOperationsRoutes.get(
  "/projects/:projectId",
  requirePermission("projects.read"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await requireSupervisor(context, projectId);
    const project = await context.env.DB.prepare(
      `SELECT p.id,p.project_code projectCode,p.name,p.description workDescription,p.project_type projectType,p.address siteAddress,p.site_information siteInstructions,p.client_requirements approvedScope,p.expected_start_date plannedStartDate,p.expected_completion_date plannedCompletionDate,p.status operationalStatus,ce.full_name civilEngineer,ce.contact_number civilEngineerContact,c.full_name siteContactName,c.contact_number siteContactNumber
    FROM projects p LEFT JOIN project_employee_assignments a ON a.project_id=p.id AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL LEFT JOIN employees ce ON ce.id=a.employee_id LEFT JOIN project_clients pc ON pc.project_id=p.id AND pc.is_primary=1 LEFT JOIN clients c ON c.id=pc.client_id WHERE p.id=?`,
    )
      .bind(projectId)
      .first();
    if (!project)
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    const drawings = await context.env.DB.prepare(
      "SELECT d.id,d.title,d.category,d.current_version currentVersion FROM project_documents d WHERE d.project_id=? AND d.category IN ('DRAWING','CONSTRUCTION_DRAWING','APPROVED_DRAWING') ORDER BY d.created_at DESC",
    )
      .bind(projectId)
      .all();
    return context.json({ project, drawings: drawings.results });
  },
);

siteOperationsRoutes.get(
  "/stages/:projectId",
  requirePermission("project_stages.read"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await requireClientPortalPermission(context, "stage_progress", projectId);
    const user = context.get("user");
    if (isAdministrativeRole(user.role)) {
      // Administrative roles have full project stages access
    } else if (user.role === "SITE_SUPERVISOR") {
      await requireSupervisor(context, projectId);
    } else if (user.role === "CIVIL_ENGINEER") {
      await assertActiveProjectAssignment(context, projectId, "CIVIL_ENGINEER");
    } else {
      await assertProjectAccess(context, projectId);
    }
    const project = await context.env.DB.prepare(
      "SELECT id,name,status,construction_completed_at constructionCompletedAt FROM projects WHERE id=?",
    )
      .bind(projectId)
      .first();
    const stages = await context.env.DB.prepare(
      `SELECT ps.id,ps.name_snapshot name,ps.description_snapshot description,ps.sequence,ps.status,ps.completed_at completedAt,ps.completion_notes completionNotes,
    CASE WHEN ps.status='COMPLETED' THEN 'COMPLETED' WHEN ps.status='REWORK' THEN 'REWORK' WHEN s.status='AWAITING_APPROVAL' THEN 'AWAITING_APPROVAL' WHEN s.status='AWAITING_CLIENT_APPROVAL' THEN 'AWAITING_CLIENT_APPROVAL' WHEN s.status='RETURNED' THEN 'REWORK' WHEN ps.status IN ('ACTIVE','IN_PROGRESS') THEN 'IN_PROGRESS' ELSE 'PENDING' END displayStatus
    FROM project_stages ps LEFT JOIN stage_completion_submissions s ON s.id=(SELECT x.id FROM stage_completion_submissions x WHERE x.project_stage_id=ps.id ORDER BY x.submitted_at DESC LIMIT 1) WHERE ps.project_id=? ORDER BY ps.sequence`,
    )
      .bind(projectId)
      .all<any>();

    const subStages = await context.env.DB.prepare(
      `SELECT pss.id, pss.project_stage_id projectStageId, pss.name_snapshot name, pss.name_snapshot nameSnapshot, pss.description_snapshot description,
              pss.sequence, pss.status, pss.department_id departmentId, d.name departmentName,
              pss.completed_at completedAt, pss.completed_by completedBy, pss.completion_notes completionNotes,
              CASE WHEN pss.status='COMPLETED' THEN 'COMPLETED'
                   WHEN pss.status='REWORK' THEN 'REWORK'
                   WHEN sub_s.status='AWAITING_APPROVAL' THEN 'AWAITING_APPROVAL'
                   WHEN sub_s.status='AWAITING_CLIENT_APPROVAL' THEN 'AWAITING_CLIENT_APPROVAL'
                   WHEN sub_s.status='RETURNED' THEN 'REWORK'
                   WHEN pss.status IN ('ACTIVE','IN_PROGRESS') THEN 'IN_PROGRESS'
                   ELSE 'PENDING' END displayStatus
       FROM project_sub_stages pss
       LEFT JOIN departments d ON d.id = pss.department_id
       LEFT JOIN stage_completion_submissions sub_s ON sub_s.id = (
         SELECT x.id FROM stage_completion_submissions x WHERE x.project_sub_stage_id = pss.id ORDER BY x.submitted_at DESC LIMIT 1
       )
       WHERE pss.project_id = ?
       ORDER BY pss.sequence`,
    ).bind(projectId).all<any>();

    const subStagesByStage = new Map<string, any[]>();
    for (const sub of subStages.results ?? []) {
      if (!subStagesByStage.has(sub.projectStageId)) {
        subStagesByStage.set(sub.projectStageId, []);
      }
      subStagesByStage.get(sub.projectStageId)!.push(sub);
    }

    const enrichedStages = (stages.results ?? []).map((s: any) => ({
      ...s,
      subStages: subStagesByStage.get(s.id) ?? [],
    }));

    const history = await context.env.DB.prepare(
      `SELECT s.id,s.project_stage_id projectStageId,s.project_sub_stage_id projectSubStageId,
              ps.name_snapshot stageName,pss.name_snapshot subStageName,s.status,
              s.actual_completion_date actualCompletionDate,s.remarks,s.submitted_at submittedAt,
              submitter.display_name submittedBy,s.reviewed_at reviewedAt,reviewer.display_name reviewedBy,
              s.review_remarks reviewRemarks,s.return_reason returnReason
    FROM stage_completion_submissions s
    JOIN project_stages ps ON ps.id=s.project_stage_id
    LEFT JOIN project_sub_stages pss ON pss.id=s.project_sub_stage_id
    JOIN users submitter ON submitter.id=s.submitted_by
    LEFT JOIN users reviewer ON reviewer.id=s.reviewed_by
    WHERE s.project_id=? ORDER BY s.submitted_at DESC`,
    )
      .bind(projectId)
      .all();
    await ensureStageProgressTables(context.env.DB);

    const evidence = await context.env.DB.prepare(
      `SELECT e.id, e.submission_id submissionId, s.project_stage_id projectStageId, s.project_sub_stage_id projectSubStageId,
              s.status submissionStatus, s.actual_completion_date actualCompletionDate, s.remarks submissionRemarks,
              s.submitted_at submittedAt, u.display_name submittedByName,
              e.file_name fileName, e.content_type contentType, e.size_bytes sizeBytes, e.created_at createdAt
       FROM stage_completion_evidence e
       LEFT JOIN stage_completion_submissions s ON s.id = e.submission_id
       LEFT JOIN users u ON u.id = s.submitted_by
       WHERE e.project_id=? ORDER BY e.created_at DESC`,
    )
      .bind(projectId)
      .all();

    const progressUpdates = await context.env.DB.prepare(
      `SELECT u.id, u.project_id projectId, u.project_stage_id projectStageId, u.project_sub_stage_id projectSubStageId,
              u.submitted_by userId, u.description, u.remarks, u.status, u.submitted_at createdAt,
                usr.display_name submittedBy
         FROM stage_progress_updates u
         JOIN users usr ON usr.id = u.submitted_by
         WHERE u.project_id = ?
         ORDER BY u.submitted_at DESC`
    ).bind(projectId).all().catch(() => ({ results: [] }));

    const progressPhotos = await context.env.DB.prepare(
      `SELECT p.id, p.project_id projectId, p.project_stage_id projectStageId, p.project_sub_stage_id projectSubStageId,
              p.progress_update_id progressUpdateId, p.submission_id submissionId, p.file_name fileName,
              p.content_type contentType, p.size_bytes sizeBytes, p.is_approved isApproved, p.created_at createdAt
       FROM stage_progress_photos p
       WHERE p.project_id = ?
       ORDER BY p.created_at DESC`
    ).bind(projectId).all().catch(() => ({ results: [] }));

    const total =
      stages.results?.filter((row: any) => row.status !== "SKIPPED").length ??
      0;
    const completed =
      stages.results?.filter((row: any) => row.status === "COMPLETED").length ??
      0;
    return context.json({
      project,
      progressPercent: total ? Math.round((completed * 100) / total) : 0,
      stages: enrichedStages,
      history: history.results,
      evidence: evidence.results,
      progressUpdates: progressUpdates.results ?? [],
      photos: progressPhotos.results ?? [],
    });
  },
);

siteOperationsRoutes.get(
  "/stages/:projectId/:stageId/completion-summary",
  requirePermission("project_stages.submit_completion"),
  async (context) => {
    await ensureStageProgressTables(context.env.DB);
    const projectId = context.req.param("projectId");
    const stageId = context.req.param("stageId");
    const stage = await validateStage(context, projectId, stageId, true);
    await requireStageSubmissionEligibility(context, projectId, stageId);
    const today = getKolkataDateParts();

    const [taskSummary, workingDays, employees, labourers, stageMetadata, pending] = await Promise.all([
      context.env.DB.prepare(
        `SELECT COUNT(*) totalTasks,
                SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END) completedTasks,
                SUM(CASE WHEN status!='COMPLETED' THEN 1 ELSE 0 END) pendingTasks,
                MIN(created_at) startDate
         FROM project_tasks WHERE project_id=? AND project_stage_id=?`,
      ).bind(projectId, stageId).first<any>(),
      context.env.DB.prepare(
        "SELECT COUNT(DISTINCT submission_date) count FROM daily_task_updates WHERE project_id=? AND project_stage_id=?",
      ).bind(projectId, stageId).first<any>(),
      context.env.DB.prepare(
        `SELECT COUNT(DISTINCT employee_id) count FROM (
           SELECT pta.employee_id employee_id
           FROM project_task_assignments pta
           JOIN project_tasks t ON t.id=pta.task_id
           WHERE t.project_id=? AND t.project_stage_id=?
           UNION
           SELECT assigned_employee_id employee_id FROM project_tasks
           WHERE project_id=? AND project_stage_id=? AND assigned_employee_id IS NOT NULL
           UNION
           SELECT employee_id FROM daily_task_updates
           WHERE project_id=? AND project_stage_id=? AND employee_id IS NOT NULL
         )`,
      ).bind(projectId, stageId, projectId, stageId, projectId, stageId).first<any>(),
      context.env.DB.prepare(
        `SELECT COUNT(DISTINCT labour_id) count FROM (
           SELECT ptla.labour_id labour_id
           FROM project_task_labour_assignments ptla
           JOIN project_tasks t ON t.id=ptla.task_id
           WHERE t.project_id=? AND t.project_stage_id=?
           UNION
           SELECT assigned_labour_id labour_id FROM project_tasks
           WHERE project_id=? AND project_stage_id=? AND assigned_labour_id IS NOT NULL
         )`,
      ).bind(projectId, stageId, projectId, stageId).first<any>(),
      context.env.DB.prepare(
        `SELECT GROUP_CONCAT(DISTINCT d.name) names,
                ps.created_at createdAt,
                ps.completed_at completedAt
         FROM project_stages ps
         LEFT JOIN stage_template_departments std ON std.stage_template_id=ps.stage_template_id
         LEFT JOIN departments d ON d.id=std.department_id
         WHERE ps.id=? AND ps.project_id=?`,
      ).bind(stageId, projectId).first<any>(),
      context.env.DB.prepare(
        `SELECT id FROM stage_completion_submissions
         WHERE project_stage_id=? AND status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL') LIMIT 1`,
      ).bind(stageId).first<any>(),
    ]);
    const approvalPolicy = await resolveDesignatedProjectClientPermissions(context.env.DB, projectId);

    return context.json({
      stageName: stage.name,
      departmentName: stageMetadata?.names || "General",
      startDate: taskSummary?.startDate || stageMetadata?.createdAt || null,
      endDate: stageMetadata?.completedAt || formatDateIso(today.year, today.month, today.day),
      totalWorkingDays: Number(workingDays?.count ?? 0),
      totalTasks: Number(taskSummary?.totalTasks ?? 0),
      completedTasks: Number(taskSummary?.completedTasks ?? 0),
      pendingTasks: Number(taskSummary?.pendingTasks ?? 0),
      totalEmployees: Number(employees?.count ?? 0),
      totalLabourers: Number(labourers?.count ?? 0),
      hasPendingRequest: Boolean(pending),
      clientStageApprovalRequired: approvalPolicy.permissions.stage_approval.enabled,
    });
  },
);

siteOperationsRoutes.post(
  "/stages/:projectId/:stageId/submissions",
  requirePermission("project_stages.submit_completion"),
  async (context) => {
    await ensureStageProgressTables(context.env.DB);
    const projectId = context.req.param("projectId"),
      stageId = context.req.param("stageId");
    const user = context.get("user");
    const stage = await validateStage(context, projectId, stageId, true);
    const form = await context.req.formData();
    const rawSubStageId = form.get("subStageId");
    await requireStageSubmissionEligibility(context, projectId, stageId, rawSubStageId ? String(rawSubStageId) : null);
    await assertNoIncompleteStageTasks(context.env.DB, projectId, stageId);
    const actualCompletionDate = date.parse(
      String(form.get("actualCompletionDate") ?? ""),
    );
    assertNotFuture(actualCompletionDate, "Actual completion date");
    const remarks = z
      .string()
      .trim()
      .min(2)
      .max(4000)
      .parse(String(form.get("remarks") ?? ""));
    const idempotencyKey = id.parse(String(form.get("idempotencyKey") ?? ""));
    let adminCompletionAction = String(form.get("adminCompletionAction") ?? "");
    const isAdminCompletion = ["APPROVE_ON_BEHALF", "SEND_TO_CLIENT"].includes(adminCompletionAction);
    if (isAdminCompletion && (!isAdministrativeRole(user.role) || !user.permissions.includes("project_stages.approve"))) {
      throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can complete a stage directly");
    }
    const designated = adminCompletionAction === "SEND_TO_CLIENT"
      ? await resolveDesignatedProjectClientPermissions(context.env.DB, projectId)
      : null;
    const completionStatus = adminCompletionAction === "APPROVE_ON_BEHALF"
      ? "APPROVED"
      : adminCompletionAction === "SEND_TO_CLIENT"
        ? "AWAITING_CLIENT_APPROVAL"
        : "AWAITING_APPROVAL";
    const stageCompletionStatus = adminCompletionAction === "APPROVE_ON_BEHALF"
      ? "COMPLETED"
      : adminCompletionAction === "SEND_TO_CLIENT"
        ? "AWAITING_CLIENT_APPROVAL"
        : "AWAITING_ADMIN_APPROVAL";
    let targetSubStageId: string | null = null;
    let targetSubStageName: string | null = null;

    const subStagesCount = await context.env.DB.prepare(
      "SELECT COUNT(*) count FROM project_sub_stages WHERE project_stage_id=?",
    ).bind(stageId).first<any>();

    if (Number(subStagesCount?.count ?? 0) > 0) {
      if (rawSubStageId) {
        const parsedSubStageId = id.parse(String(rawSubStageId));
        const sub = await context.env.DB.prepare(
          "SELECT id, sequence, status, name_snapshot name FROM project_sub_stages WHERE id=? AND project_stage_id=? AND project_id=?",
        ).bind(parsedSubStageId, stageId, projectId).first<any>();
        if (!sub) {
          throw new ApiError(422, "SUB_STAGE_NOT_FOUND", "The specified sub-stage was not found in this stage");
        }
        if (!["ACTIVE", "IN_PROGRESS", "REWORK", "AWAITING_ADMIN_APPROVAL"].includes(sub.status)) {
          throw new ApiError(409, "SUB_STAGE_NOT_ACTIVE", "Only the active sub-stage can be submitted for completion");
        }
        targetSubStageId = sub.id;
        targetSubStageName = sub.name;
      } else {
        const activeSub = await context.env.DB.prepare(
          "SELECT id, sequence, status, name_snapshot name FROM project_sub_stages WHERE project_stage_id=? AND status='ACTIVE' ORDER BY sequence LIMIT 1",
        ).bind(stageId).first<any>();
        if (activeSub) {
          targetSubStageId = activeSub.id;
          targetSubStageName = activeSub.name;
        } else {
          const reworkReady = await context.env.DB.prepare(`
            SELECT 1 FROM activity_logs a
            WHERE a.project_id=? AND a.target_id=? AND a.action_type='PROJECT_STAGE_REWORKED'
              AND NOT EXISTS (
                SELECT 1 FROM project_sub_stages WHERE project_stage_id=? AND status NOT IN ('COMPLETED','SKIPPED')
              )
          `).bind(projectId, stageId, stageId).first();
          if (!reworkReady) throw new ApiError(409, "NO_ACTIVE_SUB_STAGE", "No active sub-stage found to submit");
        }
      }
    }

    // Check duplicate pending completion request
    const existingPending = await context.env.DB.prepare(
      "SELECT id FROM stage_completion_submissions WHERE project_stage_id=? AND status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL')"
    ).bind(stageId).first();
    if (existingPending) {
      throw new ApiError(409, "DUPLICATE_SUBMISSION", "A completion request is already pending approval for this stage");
    }

    const files = form
      .getAll("evidence")
      .filter(
        (value): value is File => value instanceof File && value.size > 0,
      );

    const rawExistingPhotoIds = form.get("existingPhotoIds");
    let existingPhotoIds: string[] = [];
    if (rawExistingPhotoIds) {
      try {
        const parsed = JSON.parse(String(rawExistingPhotoIds));
        if (Array.isArray(parsed)) existingPhotoIds = parsed;
      } catch {
        existingPhotoIds = String(rawExistingPhotoIds).split(",").map(s => s.trim()).filter(Boolean);
      }
    }

    const hasPhotoFields = form.has("evidence") || form.has("photos") || form.has("existingPhotoIds");
    if (hasPhotoFields && files.length === 0 && existingPhotoIds.length === 0) {
      throw new ApiError(422, "PHOTO_REQUIRED", "At least one site photograph is required to request stage completion");
    }
    if (existingPhotoIds.length) {
      const reworked = await context.env.DB.prepare(
        "SELECT 1 FROM activity_logs WHERE project_id=? AND target_id=? AND action_type='PROJECT_STAGE_REWORKED'",
      ).bind(projectId, stageId).first();
      if (reworked) {
        throw new ApiError(422, "FRESH_EVIDENCE_REQUIRED", "Upload new photographs for a reworked stage");
      }
    }

    const submissionId = crypto.randomUUID();
    const stored = await putFiles(
      context,
      files,
      `stage-completions/${submissionId}`,
      projectId,
      user.id,
      stageAttachmentTypes,
    );
    const engineers = await assignedEngineerUsers(context, projectId);
    const clientIds = adminCompletionAction === "SEND_TO_CLIENT" ? [designated!.userId] : [];
    if (adminCompletionAction === "SEND_TO_CLIENT" && !clientIds.length) {
      await deleteStored(context, stored);
      throw new ApiError(409, "CLIENT_APPROVER_MISSING", "No active client is assigned to this project");
    }
    const stageDesc = targetSubStageName ? `${stage.name} - ${targetSubStageName}` : stage.name;
    const masterCompletionStatus = adminCompletionAction === "APPROVE_ON_BEHALF" && targetSubStageId ? "ACTIVE" : stageCompletionStatus;
    const nextSubStage = targetSubStageId ? await context.env.DB.prepare(
      "SELECT id FROM project_sub_stages WHERE project_stage_id=? AND sequence=(SELECT sequence+1 FROM project_sub_stages WHERE id=?) AND status='LOCKED'",
    ).bind(stageId, targetSubStageId).first<{ id: string }>() : null;
    const nextStage = await context.env.DB.prepare(
      "SELECT id FROM project_stages WHERE project_id=? AND sequence=(SELECT sequence+1 FROM project_stages WHERE id=?) AND status='LOCKED'",
    ).bind(projectId, stageId).first<{ id: string }>();
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'SUBMIT_STAGE_COMPLETION',?,?)",
        ).bind(idempotencyKey, user.id, idempotencyKey),
        context.env.DB.prepare(
          "INSERT INTO stage_completion_submissions (id,project_id,project_stage_id,project_sub_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks) VALUES (?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='APPROVED' THEN CURRENT_TIMESTAMP ELSE NULL END,?)",
        ).bind(
          submissionId,
          projectId,
          stageId,
          targetSubStageId,
          user.id,
          actualCompletionDate,
          remarks,
          idempotencyKey,
          completionStatus,
          isAdminCompletion ? user.id : null,
          completionStatus,
          isAdminCompletion ? remarks : null,
        ),
        ...(adminCompletionAction === "APPROVE_ON_BEHALF" ? [context.env.DB.prepare(
          "INSERT INTO stage_completion_records (submission_id,project_id,completed_by,completion_source) VALUES (?,?,?,'DIRECT_ADMIN')",
        ).bind(submissionId, projectId, user.id)] : []),
        context.env.DB.prepare(
          "UPDATE project_stages SET status=?,completed_at=CASE WHEN ?='COMPLETED' THEN ? ELSE NULL END,completed_by=CASE WHEN ?='COMPLETED' THEN ? ELSE NULL END,completion_notes=CASE WHEN ?='COMPLETED' THEN ? ELSE completion_notes END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','IN_PROGRESS','REWORK')",
        ).bind(masterCompletionStatus, masterCompletionStatus, actualCompletionDate, masterCompletionStatus, user.id, masterCompletionStatus, remarks, stageId),
        ...(targetSubStageId ? [context.env.DB.prepare(
          "UPDATE project_sub_stages SET status=?,completed_at=CASE WHEN ?='COMPLETED' THEN ? ELSE NULL END,completed_by=CASE WHEN ?='COMPLETED' THEN ? ELSE NULL END,completion_notes=CASE WHEN ?='COMPLETED' THEN ? ELSE completion_notes END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','IN_PROGRESS','REWORK')",
        ).bind(stageCompletionStatus, stageCompletionStatus, actualCompletionDate, stageCompletionStatus, user.id, stageCompletionStatus, remarks, targetSubStageId)] : []),
        ...stored.map((item) =>
          context.env.DB.prepare(
            "INSERT INTO stage_completion_evidence (id,submission_id,project_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)",
          ).bind(
            item.id,
            submissionId,
            projectId,
            item.key,
            item.file.name,
            item.file.type,
            item.file.size,
            item.checksum,
            user.id,
          ),
        ),
        ...stored.map((item) =>
          context.env.DB.prepare(
            "INSERT INTO stage_progress_photos (id,project_id,project_stage_id,project_sub_stage_id,submission_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by,is_approved) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          ).bind(
            item.id,
            projectId,
            stageId,
            targetSubStageId,
            submissionId,
            item.key,
            item.file.name,
            item.file.type,
            item.file.size,
            item.checksum,
            user.id,
            adminCompletionAction === "APPROVE_ON_BEHALF" && designated?.permissions.gallery_images.enabled ? 1 : 0,
          ),
        ),
        ...existingPhotoIds.map((photoId) =>
          context.env.DB.prepare(
            "UPDATE stage_progress_photos SET submission_id=? WHERE id=? AND project_stage_id=?",
          ).bind(submissionId, photoId, stageId),
        ),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,?,'STAGE_COMPLETION_SUBMISSION',?,?,?)",
        ).bind(crypto.randomUUID(), projectId, user.id, adminCompletionAction === "APPROVE_ON_BEHALF" ? "STAGE_APPROVED_ON_BEHALF_OF_CLIENT" : "STAGE_COMPLETION_SUBMITTED", submissionId, remarks, JSON.stringify({ status: completionStatus, approvalType: adminCompletionAction === "APPROVE_ON_BEHALF" ? "ADMIN_ON_BEHALF_OF_CLIENT" : "ADMIN" })),
        ...(adminCompletionAction === "APPROVE_ON_BEHALF" ? [context.env.DB.prepare(
          "UPDATE projects SET construction_completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_stages WHERE project_id=? AND status NOT IN ('COMPLETED','SKIPPED'))",
        ).bind(projectId, projectId)] : []),
        ...(adminCompletionAction === "APPROVE_ON_BEHALF" && nextSubStage ? [context.env.DB.prepare(
          "UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'",
        ).bind(nextSubStage.id)] : []),
        ...(adminCompletionAction === "APPROVE_ON_BEHALF" && targetSubStageId && !nextSubStage ? [
          context.env.DB.prepare("UPDATE project_stages SET status='COMPLETED',completed_at=?,completed_by=?,completion_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_sub_stages WHERE project_stage_id=? AND status NOT IN ('COMPLETED','SKIPPED'))").bind(actualCompletionDate, user.id, remarks, stageId, stageId),
          ...(nextStage ? [context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(nextStage.id), context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED'").bind(nextStage.id, nextStage.id)] : []),
          context.env.DB.prepare("UPDATE projects SET construction_completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_stages WHERE project_id=? AND status NOT IN ('COMPLETED','SKIPPED'))").bind(projectId, projectId),
        ] : []),
        ...(adminCompletionAction === "APPROVE_ON_BEHALF" && !targetSubStageId && nextStage ? [context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(nextStage.id), context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED'").bind(nextStage.id, nextStage.id)] : []),
        ...(adminCompletionAction === "SEND_TO_CLIENT" ? notificationStatements(
          context,
          clientIds,
          projectId,
          "STAGE_CLIENT_APPROVAL_REQUIRED",
          "Stage Completion Awaiting Your Approval",
          `${user.displayName} completed ${stageDesc} and sent it for your approval.`,
          "/client-approvals",
        ) : adminCompletionAction === "APPROVE_ON_BEHALF" ? [] : notificationStatements(
          context,
          engineers,
          projectId,
          "STAGE_APPROVAL_REQUIRED",
          "Stage Awaiting Approval",
          `${user.displayName} submitted ${stageDesc} for approval.`,
          "/site-reviews",
        )),
      ]);
    } catch {
      await deleteStored(context, stored);
      throw new ApiError(
        409,
        "STAGE_SUBMISSION_CONFLICT",
        "This active stage already has a pending submission or the request was retried",
      );
    }
    return context.json({ id: submissionId, status: completionStatus }, 201);
  },
);

siteOperationsRoutes.get(
  "/stage-evidence/:evidenceId",
  requirePermission("project_stages.read"),
  async (context) => {
    const user = context.get("user");
    if (user.role === "CLIENT") {
      throw new ApiError(404, "EVIDENCE_NOT_FOUND", "Evidence not found");
    }
    const evidence = await context.env.DB.prepare(
      "SELECT * FROM stage_completion_evidence WHERE id=?",
    )
      .bind(context.req.param("evidenceId"))
      .first<any>();
    if (!evidence)
      throw new ApiError(404, "EVIDENCE_NOT_FOUND", "Evidence not found");
    if (user.role === "SITE_SUPERVISOR") {
      await requireSupervisor(context, evidence.project_id);
    } else if (user.role === "CIVIL_ENGINEER") {
      await assertActiveProjectAssignment(
        context,
        evidence.project_id,
        "CIVIL_ENGINEER",
      );
    } else {
      await assertProjectAccess(context, evidence.project_id);
    }
    const object = await context.env.DOCUMENTS.get(evidence.r2_key);
    if (!object)
      throw new ApiError(404, "FILE_NOT_FOUND", "Stored file is unavailable");
    return new Response(object.body, {
      headers: {
        "Content-Type": evidence.content_type,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(evidence.file_name)}`,
        "Cache-Control": "private, no-store",
      },
    });
  },
);

siteOperationsRoutes.put(
  "/stages/submissions/:submissionId",
  async (context) => {
    const submissionId = context.req.param("submissionId");
    const user = context.get("user");
    const submission = await context.env.DB.prepare(
      `SELECT id,project_id,project_stage_id,project_sub_stage_id,submitted_by,status,actual_completion_date
       FROM stage_completion_submissions WHERE id=?`,
    ).bind(submissionId).first<any>();
    if (!submission) throw new ApiError(404, "SUBMISSION_NOT_FOUND", "Stage submission not found");
    if (submission.submitted_by !== user.id) {
      throw new ApiError(403, "FORBIDDEN", "Only the requesting employee can edit this request");
    }
    if (!['AWAITING_APPROVAL', 'AWAITING_CLIENT_APPROVAL'].includes(submission.status)) {
      throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This completion request is no longer pending");
    }

    const form = await context.req.formData();
    const remarks = z.string().trim().min(2).max(4000).parse(String(form.get("remarks") ?? ""));
    const actualCompletionDate = date.parse(String(form.get("actualCompletionDate") || submission.actual_completion_date));
    assertNotFuture(actualCompletionDate, "Actual completion date");
    await assertNoIncompleteStageTasks(context.env.DB, submission.project_id, submission.project_stage_id);

    const files = form.getAll("evidence").filter((value): value is File => value instanceof File && value.size > 0);
    let retainedEvidenceIds: string[] = [];
    try {
      const parsed = JSON.parse(String(form.get("retainedEvidenceIds") ?? "[]"));
      if (Array.isArray(parsed)) retainedEvidenceIds = parsed.map(String);
    } catch {
      throw new ApiError(422, "INVALID_EVIDENCE", "The retained evidence selection is invalid");
    }
    const existing = await context.env.DB.prepare(
      "SELECT id,r2_key r2Key FROM stage_completion_evidence WHERE submission_id=?",
    ).bind(submissionId).all<any>();
    const existingRows = existing.results ?? [];
    const existingIds = new Set(existingRows.map((row: any) => row.id));
    if (retainedEvidenceIds.some((evidenceId) => !existingIds.has(evidenceId))) {
      throw new ApiError(422, "INVALID_EVIDENCE", "One or more retained pictures do not belong to this request");
    }
    if (retainedEvidenceIds.length + files.length === 0) {
      throw new ApiError(422, "PHOTO_REQUIRED", "At least one site photograph is required to request stage completion");
    }

    const stored = await putFiles(context, files, `stage-completions/${submissionId}`, submission.project_id, user.id, stageAttachmentTypes);
    const removed = existingRows.filter((row: any) => !retainedEvidenceIds.includes(row.id));
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          `UPDATE stage_completion_submissions SET actual_completion_date=?,remarks=?
           WHERE id=? AND submitted_by=? AND status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL')`,
        ).bind(actualCompletionDate, remarks, submissionId, user.id),
        ...removed.map((row: any) => context.env.DB.prepare("DELETE FROM stage_completion_evidence WHERE id=? AND submission_id=?").bind(row.id, submissionId)),
        ...removed.map((row: any) => context.env.DB.prepare("DELETE FROM stage_progress_photos WHERE id=? AND submission_id=?").bind(row.id, submissionId)),
        ...stored.map((item) => context.env.DB.prepare(
          "INSERT INTO stage_completion_evidence (id,submission_id,project_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)",
        ).bind(item.id, submissionId, submission.project_id, item.key, item.file.name, item.file.type, item.file.size, item.checksum, user.id)),
        ...stored.map((item) => context.env.DB.prepare(
          "INSERT INTO stage_progress_photos (id,project_id,project_stage_id,project_sub_stage_id,submission_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by,is_approved) VALUES (?,?,?,?,?,?,?,?,?,?,?,0)",
        ).bind(item.id, submission.project_id, submission.project_stage_id, submission.project_sub_stage_id, submissionId, item.key, item.file.name, item.file.type, item.file.size, item.checksum, user.id)),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,'STAGE_COMPLETION_UPDATED','STAGE_COMPLETION_SUBMISSION',?,?)",
        ).bind(crypto.randomUUID(), submission.project_id, user.id, submissionId, remarks),
      ]);
    } catch {
      await deleteStored(context, stored);
      throw new ApiError(409, "STAGE_SUBMISSION_CONFLICT", "The pending completion request could not be updated");
    }
    await deleteStored(context, removed.map((row: any) => ({ key: row.r2Key }))).catch(() => undefined);
    return context.json({ id: submissionId, status: submission.status });
  },
);

siteOperationsRoutes.get(
  "/reviews/stages",
  requirePermission("project_stages.approve"),
  async (context) => {
    const user = context.get("user");
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "FORBIDDEN", "Only administrators can review stage completion requests");
    }
    const scope = "1=1";
    const rows = await context.env.DB.prepare(
      `SELECT s.id,s.project_id projectId,p.name projectName,s.project_stage_id projectStageId,s.project_sub_stage_id projectSubStageId,ps.name_snapshot stageName,pss.name_snapshot subStageName,s.actual_completion_date actualCompletionDate,s.remarks,s.submitted_at submittedAt,u.display_name submittedBy,s.status workflowStatus,s.return_reason clientRedoReason FROM stage_completion_submissions s JOIN projects p ON p.id=s.project_id JOIN project_stages ps ON ps.id=s.project_stage_id LEFT JOIN project_sub_stages pss ON pss.id=s.project_sub_stage_id JOIN users u ON u.id=s.submitted_by WHERE s.status IN ('AWAITING_APPROVAL','PENDING_REDO_REVIEW') AND ${scope} ORDER BY s.submitted_at`,
    )
      .all();
    const items = await Promise.all(
      (rows.results ?? []).map(async (row: any) => {
        const evidence = await context.env.DB.prepare(
          "SELECT id,file_name fileName,content_type contentType,size_bytes sizeBytes FROM stage_completion_evidence WHERE submission_id=? ORDER BY created_at",
        )
          .bind(row.id)
          .all();
        return { ...row, evidence: evidence.results };
      }),
    );
    return context.json({ items });
  },
);

siteOperationsRoutes.get(
  "/stages/submissions/:submissionId/details",
  async (context) => {
    const submissionId = context.req.param("submissionId");
    const user = context.get("user");
    const submission = await context.env.DB.prepare(
      `SELECT s.id,s.project_id projectId,s.project_stage_id projectStageId,s.project_sub_stage_id projectSubStageId,
              s.status,s.actual_completion_date actualCompletionDate,s.remarks,s.submitted_at submittedAt,
              s.submitted_by submittedById,submitter.display_name submittedByName,s.reviewed_at reviewedAt,
              reviewer.display_name reviewedByName,s.review_remarks reviewRemarks,s.return_reason returnReason,
              p.name projectName,p.project_code projectCode,ps.name_snapshot stageName,ps.created_at stageCreatedAt,
              ps.completed_at stageCompletedAt,pss.name_snapshot subStageName,
              COALESCE((SELECT GROUP_CONCAT(DISTINCT d.name) FROM stage_template_departments std
                        JOIN departments d ON d.id=std.department_id WHERE std.stage_template_id=ps.stage_template_id),'General') departmentName
       FROM stage_completion_submissions s
       JOIN projects p ON p.id=s.project_id JOIN project_stages ps ON ps.id=s.project_stage_id
       LEFT JOIN project_sub_stages pss ON pss.id=s.project_sub_stage_id
       JOIN users submitter ON submitter.id=s.submitted_by LEFT JOIN users reviewer ON reviewer.id=s.reviewed_by
       WHERE s.id=?`,
    ).bind(submissionId).first<any>();
    if (!submission) throw new ApiError(404, "SUBMISSION_NOT_FOUND", "Stage submission not found");
    if (!isAdministrativeRole(user.role)) await assertProjectAccess(context, submission.projectId);
    if (user.role === "CLIENT") {
      await requireClientPortalPermission(context, "stage_progress", submission.projectId);
      if (!( ["APPROVED", "AWAITING_CLIENT_APPROVAL", "PENDING_REDO_REVIEW"] as string[]).includes(submission.status)) {
        throw new ApiError(404, "SUBMISSION_NOT_FOUND", "Stage completion details are not available to this client");
      }
    }

    const [taskSummary, workingDays, employees, labourers, evidence, redoEvents] = await Promise.all([
      context.env.DB.prepare(
        `SELECT COUNT(*) totalTasks,SUM(CASE WHEN status='COMPLETED' THEN 1 ELSE 0 END) completedTasks,
                SUM(CASE WHEN status!='COMPLETED' THEN 1 ELSE 0 END) pendingTasks,MIN(created_at) startDate
         FROM project_tasks WHERE project_id=? AND project_stage_id=?`,
      ).bind(submission.projectId, submission.projectStageId).first<any>(),
      context.env.DB.prepare(
        "SELECT COUNT(DISTINCT submission_date) count FROM daily_task_updates WHERE project_id=? AND project_stage_id=? AND submission_date<=?",
      ).bind(submission.projectId, submission.projectStageId, submission.actualCompletionDate).first<any>(),
      context.env.DB.prepare(
        `SELECT COUNT(DISTINCT employee_id) count FROM (
           SELECT pta.employee_id employee_id FROM project_task_assignments pta JOIN project_tasks t ON t.id=pta.task_id
           WHERE t.project_id=? AND t.project_stage_id=?
           UNION SELECT assigned_employee_id FROM project_tasks WHERE project_id=? AND project_stage_id=? AND assigned_employee_id IS NOT NULL
           UNION SELECT employee_id FROM daily_task_updates WHERE project_id=? AND project_stage_id=? AND employee_id IS NOT NULL
         )`,
      ).bind(submission.projectId, submission.projectStageId, submission.projectId, submission.projectStageId, submission.projectId, submission.projectStageId).first<any>(),
      context.env.DB.prepare(
        `SELECT COUNT(DISTINCT labour_id) count FROM (
           SELECT ptla.labour_id labour_id FROM project_task_labour_assignments ptla JOIN project_tasks t ON t.id=ptla.task_id
           WHERE t.project_id=? AND t.project_stage_id=?
           UNION SELECT assigned_labour_id FROM project_tasks WHERE project_id=? AND project_stage_id=? AND assigned_labour_id IS NOT NULL
         )`,
      ).bind(submission.projectId, submission.projectStageId, submission.projectId, submission.projectStageId).first<any>(),
      context.env.DB.prepare(
        "SELECT id,file_name fileName,content_type contentType,size_bytes sizeBytes,created_at createdAt FROM stage_completion_evidence WHERE submission_id=? ORDER BY created_at",
      ).bind(submissionId).all<any>(),
      context.env.DB.prepare(
        `SELECT a.id,a.action_type actionType,a.notes,a.created_at createdAt,
                u.display_name actorName,u.id actorId
         FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id
         WHERE a.target_id IN (
           SELECT history.id FROM stage_completion_submissions history
           WHERE history.project_id=? AND history.project_stage_id=? AND history.project_sub_stage_id IS ?
         ) AND a.action_type IN ('CLIENT_STAGE_REDO_REQUESTED','CLIENT_REDO_ACCEPTED','CLIENT_REDO_REJECTED')
         ORDER BY a.created_at,a.rowid`,
      ).bind(submission.projectId, submission.projectStageId, submission.projectSubStageId).all<any>(),
    ]);
    const redoHistory: any[] = [];
    for (const event of redoEvents.results ?? []) {
      if (event.actionType === "CLIENT_STAGE_REDO_REQUESTED") {
        redoHistory.push({
          requestNumber: redoHistory.length + 1,
          requestedBy: event.actorName || "Client",
          clientUserId: event.actorId,
          reason: event.notes,
          requestedAt: event.createdAt,
          decision: "PENDING",
          decisionNotes: null,
          reviewedBy: null,
          reviewedAt: null,
        });
      } else {
        const activeRequest = [...redoHistory].reverse().find((entry) => entry.decision === "PENDING");
        if (activeRequest) {
          activeRequest.decision = event.actionType === "CLIENT_REDO_ACCEPTED" ? "ACCEPTED" : "REJECTED";
          activeRequest.decisionNotes = event.notes;
          activeRequest.reviewedBy = event.actorName || "Administrator";
          activeRequest.reviewedAt = event.createdAt;
        }
      }
    }
    const pendingRedo = [...redoHistory].reverse().find((entry) => entry.decision === "PENDING") ?? null;
    const clientSummary = user.role === "CLIENT" ? {
      startDate: taskSummary?.startDate || submission.stageCreatedAt || null,
      endDate: submission.actualCompletionDate || submission.stageCompletedAt || null,
      totalWorkingDays: Number(workingDays?.count ?? 0),
      completedTasks: Number(taskSummary?.completedTasks ?? 0),
    } : null;
    return context.json({
      ...submission,
      clientRedoRequest: submission.status === "PENDING_REDO_REVIEW" && pendingRedo ? {
        clientName: pendingRedo.requestedBy,
        clientUserId: pendingRedo.clientUserId,
        reason: pendingRedo.reason,
        requestedAt: pendingRedo.requestedAt,
      } : null,
      redoHistory,
      summary: clientSummary ?? {
        startDate: taskSummary?.startDate || submission.stageCreatedAt || null,
        endDate: submission.actualCompletionDate || submission.stageCompletedAt || null,
        totalWorkingDays: Number(workingDays?.count ?? 0),
        totalTasks: Number(taskSummary?.totalTasks ?? 0),
        completedTasks: Number(taskSummary?.completedTasks ?? 0),
        pendingTasks: Number(taskSummary?.pendingTasks ?? 0),
        totalEmployees: Number(employees?.count ?? 0),
        totalLabourers: Number(labourers?.count ?? 0),
      },
      evidence: evidence.results ?? [],
    });
  },
);

siteOperationsRoutes.post(
  "/stages/submissions/:submissionId/cancel",
  async (context) => {
    const submissionId = context.req.param("submissionId");
    const user = context.get("user");
    const submission = await context.env.DB.prepare(
      `SELECT id,project_id,project_stage_id,project_sub_stage_id,submitted_by,status
       FROM stage_completion_submissions WHERE id=?`,
    ).bind(submissionId).first<any>();
    if (!submission) throw new ApiError(404, "SUBMISSION_NOT_FOUND", "Stage submission not found");
    if (submission.submitted_by !== user.id) {
      throw new ApiError(403, "FORBIDDEN", "Only the requesting employee can cancel this request");
    }
    await requireStageSubmissionEligibility(context, submission.project_id, submission.project_stage_id, submission.project_sub_stage_id);
    if (!['AWAITING_APPROVAL', 'AWAITING_CLIENT_APPROVAL'].includes(submission.status)) {
      throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This completion request is no longer pending");
    }

    const statements = [
      context.env.DB.prepare(
        `UPDATE stage_completion_submissions SET status='CANCELLED',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,review_remarks='Cancelled by requester'
         WHERE id=? AND submitted_by=? AND status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL')`,
      ).bind(user.id, submissionId, user.id),
      context.env.DB.prepare(
        `UPDATE project_stages SET status='IN_PROGRESS',completed_at=NULL,completed_by=NULL,updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND status IN ('AWAITING_ADMIN_APPROVAL','AWAITING_CLIENT_APPROVAL')`,
      ).bind(submission.project_stage_id),
      context.env.DB.prepare(
        "UPDATE stage_progress_photos SET is_approved=0 WHERE submission_id=?",
      ).bind(submissionId),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'STAGE_COMPLETION_CANCELLED','STAGE_COMPLETION_SUBMISSION',?,'Completion request cancelled by requester',?)",
      ).bind(crypto.randomUUID(), submission.project_id, user.id, submissionId, JSON.stringify({ status: "CANCELLED" })),
    ];
    if (submission.project_sub_stage_id) {
      statements.splice(2, 0, context.env.DB.prepare(
        `UPDATE project_sub_stages SET status='IN_PROGRESS',completed_at=NULL,completed_by=NULL,updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND status IN ('AWAITING_ADMIN_APPROVAL','AWAITING_CLIENT_APPROVAL')`,
      ).bind(submission.project_sub_stage_id));
    }
    const result = await context.env.DB.batch(statements);
    if (!result[0]?.meta.changes) throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This completion request is no longer pending");
    return context.json({ id: submissionId, status: "CANCELLED" });
  },
);

siteOperationsRoutes.post(
  "/reviews/stages/:submissionId/withdraw-client-approval",
  requirePermission("project_stages.approve"),
  async (context) => {
    const submissionId = context.req.param("submissionId");
    const user = context.get("user") as AuthUser;
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can withdraw client approval requests");
    }
    const submission = await context.env.DB.prepare(
      `SELECT s.id, s.project_id projectId, s.project_stage_id projectStageId, s.project_sub_stage_id projectSubStageId
       FROM stage_completion_submissions s JOIN project_stages ps ON ps.id=s.project_stage_id
       WHERE s.id=? AND s.status='AWAITING_CLIENT_APPROVAL' AND ps.status='AWAITING_CLIENT_APPROVAL'`,
    ).bind(submissionId).first<any>();
    if (!submission) throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This submission is no longer awaiting client approval");

    const result = await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE stage_completion_submissions
         SET status='AWAITING_APPROVAL', reviewed_by=NULL, reviewed_at=NULL, review_remarks=NULL
         WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'`,
      ).bind(submissionId),
      context.env.DB.prepare(
        `UPDATE project_stages SET status='AWAITING_ADMIN_APPROVAL', updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'`,
      ).bind(submission.projectStageId),
      ...(submission.projectSubStageId ? [context.env.DB.prepare(
        `UPDATE project_sub_stages SET status='AWAITING_ADMIN_APPROVAL', updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND status='AWAITING_CLIENT_APPROVAL'`,
      ).bind(submission.projectSubStageId)] : []),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'STAGE_CLIENT_APPROVAL_WITHDRAWN','STAGE_COMPLETION_SUBMISSION',?,'Client approval request withdrawn by administrator',?)",
      ).bind(crypto.randomUUID(), submission.projectId, user.id, submissionId, JSON.stringify({ status: "AWAITING_APPROVAL" })),
    ]);
    if (!result[0]?.meta.changes || !result[1]?.meta.changes) {
      throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This submission changed before the client approval request could be withdrawn");
    }
    return context.json({ id: submissionId, status: "AWAITING_APPROVAL" });
  },
);

siteOperationsRoutes.post(
  "/reviews/stages/:submissionId/client-redo-decision",
  requirePermission("project_stages.approve"),
  async (context) => {
    const user = context.get("user") as AuthUser;
    if (!isAdministrativeRole(user.role)) throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can review client redo requests");
    const submissionId = context.req.param("submissionId");
    const input = await parseJson(context, clientRedoDecisionSchema);
    const submission = await context.env.DB.prepare(
      `SELECT s.*,p.name project_name FROM stage_completion_submissions s JOIN projects p ON p.id=s.project_id WHERE s.id=? AND s.status='PENDING_REDO_REVIEW'`,
    ).bind(submissionId).first<any>();
    if (!submission) throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This client redo request is no longer pending");
    const accept = input.decision === "ACCEPT";
    const assignedRecipients = await getProjectAssignedUserIds(context.env.DB, submission.project_id);
    const clientRows = await context.env.DB.prepare("SELECT u.id FROM project_clients pc JOIN clients c ON c.id=pc.client_id JOIN users u ON u.id=c.user_id WHERE pc.project_id=? AND u.is_active=1").bind(submission.project_id).all<{ id: string }>();
    const recipients = [...new Set([...assignedRecipients, ...(clientRows.results ?? []).map((row) => row.id)])];
    const decisionLogId = crypto.randomUUID();
    const statements = [
      context.env.DB.prepare(`UPDATE stage_completion_submissions SET status=?,review_remarks=? WHERE id=? AND status='PENDING_REDO_REVIEW'`).bind(accept ? "REDO_REQUIRED" : "AWAITING_CLIENT_APPROVAL", input.remarks, submissionId),
      context.env.DB.prepare("INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) SELECT ?,?,?,?,'STAGE_COMPLETION_SUBMISSION',?,?,? WHERE changes()=1").bind(decisionLogId, submission.project_id, user.id, accept ? "CLIENT_REDO_ACCEPTED" : "CLIENT_REDO_REJECTED", submissionId, input.remarks, JSON.stringify({ status: accept ? "REDO_REQUIRED" : "AWAITING_CLIENT_APPROVAL", clientReason: submission.return_reason })),
      (accept
        ? context.env.DB.prepare("UPDATE project_stages SET status='IN_PROGRESS',completed_at=NULL,completed_by=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING_REDO_REVIEW' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)")
        : context.env.DB.prepare("UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING_REDO_REVIEW' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)")
      ).bind(submission.project_stage_id, decisionLogId),
      ...(submission.project_sub_stage_id ? [(accept
        ? context.env.DB.prepare("UPDATE project_sub_stages SET status='IN_PROGRESS',completed_at=NULL,completed_by=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING_REDO_REVIEW' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)")
        : context.env.DB.prepare("UPDATE project_sub_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING_REDO_REVIEW' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)")
      ).bind(submission.project_sub_stage_id, decisionLogId)] : []),
      ...(accept ? [context.env.DB.prepare("UPDATE stage_progress_photos SET is_approved=0 WHERE submission_id=? AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(submissionId, decisionLogId)] : []),
      context.env.DB.prepare("INSERT INTO idempotency_records (key,operation,actor_id,request_hash) SELECT ?,'DECIDE_CLIENT_STAGE_REDO',?,? WHERE EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(input.idempotencyKey, user.id, `${submissionId}:${input.idempotencyKey}`, decisionLogId),
      ...notificationStatements(context, recipients, submission.project_id, accept ? "STAGE_REDO_REQUIRED" : "STAGE_REDO_REJECTED", accept ? "Client Redo Request Accepted" : "Client Redo Request Rejected", `${submission.project_name}: ${input.remarks}`, "/project-stages", decisionLogId),
    ];
    try { const result = await context.env.DB.batch(statements); if (!result[0]?.meta.changes) throw new Error(); }
    catch { throw new ApiError(409, "STAGE_DECISION_CONFLICT", "This redo request was already reviewed or retried"); }
    return context.json({ id: submissionId, status: accept ? "REDO_REQUIRED" : "AWAITING_CLIENT_APPROVAL" });
  },
);

siteOperationsRoutes.post(
  "/reviews/stages/:submissionId",
  async (context) => {
    await ensureStageProgressTables(context.env.DB);
    const submissionId = context.req.param("submissionId"),
      user = context.get("user"),
      input = await parseJson(context, completionDecisionSchema);
    const submission = await context.env.DB.prepare(
      "SELECT s.*,ps.sequence,ps.status stage_status,p.name project_name FROM stage_completion_submissions s JOIN project_stages ps ON ps.id=s.project_stage_id JOIN projects p ON p.id=s.project_id WHERE s.id=?",
    )
      .bind(submissionId)
      .first<any>();
    if (!submission)
      throw new ApiError(
        404,
        "SUBMISSION_NOT_FOUND",
        "Stage submission not found",
      );
    const isClient = user.role === "CLIENT";
    const isAdmin = isAdministrativeRole(user.role);
    const isOnBehalfFinalApproval = isAdmin && input.onBehalfOfClient;
    let designated: Awaited<ReturnType<typeof resolveDesignatedProjectClientPermissions>> | null = null;
    try {
      designated = await resolveDesignatedProjectClientPermissions(context.env.DB, submission.project_id);
    } catch (error) {
      const recoverableApproverGap = error instanceof ApiError
        && ["CLIENT_APPROVER_MISSING", "CLIENT_APPROVER_AMBIGUOUS"].includes(error.code);
      if (!isOnBehalfFinalApproval || submission.status !== "AWAITING_CLIENT_APPROVAL" || !recoverableApproverGap) throw error;
    }
    if (isClient) {
      await assertProjectAccess(context, submission.project_id);
      if (!designated || designated.userId !== user.id) throw new ApiError(403, "CLIENT_APPROVER_FORBIDDEN", "Only the designated primary client may review this completion");
      const requestsRework = input.decision !== "APPROVE";
      if (requestsRework ? !designated.permissions.stage_redo_request.enabled : !designated.permissions.stage_approval.enabled) {
        throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", requestsRework ? "Stage redo requests are not enabled for this project" : "Stage approval is not enabled for this project");
      }
    } else if (!isAdmin || !user.permissions.includes("project_stages.approve")) {
      throw new ApiError(403, "FORBIDDEN", "You are not authorized to review stage completion requests");
    }
    if (isAdmin && submission.submitted_by === user.id && !(input.decision === "APPROVE" &&
      (input.onBehalfOfClient || designated?.permissions.stage_approval.enabled === false)))
      throw new ApiError(
        403,
        "SELF_APPROVAL_FORBIDDEN",
        "You cannot approve your own submission",
      );
    if (input.onBehalfOfClient && (!isAdmin || isClient)) {
      throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can approve on behalf of clients");
    }
    const expectedStageStatusBySubmissionStatus: Record<string, string> = {
      AWAITING_APPROVAL: "AWAITING_ADMIN_APPROVAL",
      AWAITING_CLIENT_APPROVAL: "AWAITING_CLIENT_APPROVAL",
    };
    const expectedSubmissionStatus = submission.status;
    const expectedStageStatus = expectedStageStatusBySubmissionStatus[submission.status];
    const isCompletedStageRedo = isClient && input.decision === "REDO" && submission.status === "APPROVED" && submission.stage_status === "COMPLETED";
    if ((!expectedStageStatus || submission.stage_status !== expectedStageStatus) && !isCompletedStageRedo) {
      throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This submission is no longer pending for the active stage");
    }
    if (isClient && input.decision !== "REDO" && submission.status !== "AWAITING_CLIENT_APPROVAL") {
      throw new ApiError(
        409,
        "STAGE_AWAITING_ADMIN_APPROVAL",
        "This submission is awaiting administrator approval",
      );
    }
    if (isClient && input.decision === "REDO") {
      const existingPendingRedo = await context.env.DB.prepare(
        "SELECT id FROM stage_completion_submissions WHERE project_stage_id=? AND status='PENDING_REDO_REVIEW' AND id!=?",
      ).bind(submission.project_stage_id, submissionId).first<{ id: string }>();
      if (existingPendingRedo) throw new ApiError(409, "STAGE_REDO_CONFLICT", "A redo request is already pending for this stage");
      const adminRows = await context.env.DB.prepare("SELECT id FROM users WHERE role IN ('ADMIN','SUPER_ADMIN') AND is_active=1").all<{ id: string }>();
      const recipients = (adminRows.results ?? []).map((row) => row.id);
      const requestLogId = crypto.randomUUID();
      const statements = [
        context.env.DB.prepare(`UPDATE stage_completion_submissions SET status='PENDING_REDO_REVIEW',return_reason=? WHERE id=? AND status IN (${isCompletedStageRedo ? "'APPROVED'" : "'AWAITING_CLIENT_APPROVAL'"})`).bind(input.remarks, submissionId),
        context.env.DB.prepare("INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) SELECT ?,?,?,'CLIENT_STAGE_REDO_REQUESTED','STAGE_COMPLETION_SUBMISSION',?,?,? WHERE changes()=1").bind(requestLogId, submission.project_id, user.id, submissionId, input.remarks, JSON.stringify({ status: "PENDING_REDO_REVIEW" })),
        context.env.DB.prepare("UPDATE project_stages SET status='PENDING_REDO_REVIEW',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('AWAITING_CLIENT_APPROVAL','COMPLETED') AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(submission.project_stage_id, requestLogId),
      ...(submission.project_sub_stage_id ? [context.env.DB.prepare(`UPDATE project_sub_stages SET status='PENDING_REDO_REVIEW',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN (${isCompletedStageRedo ? "'COMPLETED'" : "'AWAITING_CLIENT_APPROVAL'"}) AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)`).bind(submission.project_sub_stage_id, requestLogId)] : []),
        context.env.DB.prepare("INSERT INTO idempotency_records (key,operation,actor_id,request_hash) SELECT ?,'REQUEST_CLIENT_STAGE_REDO',?,? WHERE EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(input.idempotencyKey, user.id, `${submissionId}:${input.idempotencyKey}`, requestLogId),
        ...notificationStatements(context, recipients, submission.project_id, "CLIENT_STAGE_REDO_REQUESTED", "Client Requested Stage Redo", `${submission.project_name}: ${input.remarks}`, "/approvals", requestLogId),
      ];
      try { const result = await context.env.DB.batch(statements); if (!result[0]?.meta.changes) throw new Error(); }
      catch { throw new ApiError(409, "STAGE_DECISION_CONFLICT", "A redo request or approval was already submitted"); }
      return context.json({ id: submissionId, status: "PENDING_REDO_REVIEW" });
    }
    if (!isClient && input.decision === "APPROVE" && !isOnBehalfFinalApproval && submission.status !== "AWAITING_APPROVAL")
      throw new ApiError(
        409,
        "STAGE_AWAITING_CLIENT_APPROVAL",
        "This submission is already awaiting client approval",
      );

    if (!isClient && input.decision === "APPROVE" && !input.onBehalfOfClient && designated!.permissions.stage_approval.enabled) {
      const result = await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'ADMIN_APPROVE_STAGE_COMPLETION',?,?)",
        // A withdrawn client-approval request returns the same submission to the
        // admin queue. Keep the idempotency key as the retry guard, but make the
        // operation target unique per send attempt so an intentional resend does
        // not collide with the historical first send.
        ).bind(input.idempotencyKey, user.id, `${submissionId}:${input.idempotencyKey}`),
        context.env.DB.prepare(
          "UPDATE stage_completion_submissions SET status='AWAITING_CLIENT_APPROVAL',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,review_remarks=? WHERE id=? AND status='AWAITING_APPROVAL'",
        ).bind(user.id, input.remarks, submissionId),
        context.env.DB.prepare(
          "UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='AWAITING_ADMIN_APPROVAL'",
        ).bind(submission.project_stage_id),
        ...(submission.project_sub_stage_id ? [context.env.DB.prepare(
          "UPDATE project_sub_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='AWAITING_ADMIN_APPROVAL'",
        ).bind(submission.project_sub_stage_id)] : []),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,'STAGE_ADMIN_APPROVED','STAGE_COMPLETION_SUBMISSION',?,?,?)",
        ).bind(crypto.randomUUID(), submission.project_id, user.id, submissionId, input.remarks,
          JSON.stringify({ status: "AWAITING_CLIENT_APPROVAL", approvalType: "ADMIN" })),
        ...notificationStatements(context, [designated!.userId], submission.project_id, "STAGE_CLIENT_APPROVAL_REQUIRED",
          "Stage Completion Awaiting Your Approval", `${submission.project_name}: ${submission.remarks}`, "/client-approvals"),
      ]);
      if (!result[1]?.meta.changes) throw new ApiError(409, "STALE_STAGE_SUBMISSION", "This submission was already reviewed");
      return context.json({ id: submissionId, status: "AWAITING_CLIENT_APPROVAL" });
    }
    const next = await context.env.DB.prepare(
      "SELECT id FROM project_stages WHERE project_id=? AND sequence=? AND status='LOCKED'",
    )
      .bind(submission.project_id, Number(submission.sequence) + 1)
      .first<any>();
    
    let subStage: any = null;
    let nextSubStage: any = null;
    if (submission.project_sub_stage_id) {
      subStage = await context.env.DB.prepare(
        "SELECT id, sequence, status FROM project_sub_stages WHERE id=? AND project_stage_id=?",
      ).bind(submission.project_sub_stage_id, submission.project_stage_id).first<any>();
      if (subStage) {
        nextSubStage = await context.env.DB.prepare(
          "SELECT id FROM project_sub_stages WHERE project_stage_id=? AND sequence=? AND status='LOCKED'",
        ).bind(submission.project_stage_id, Number(subStage.sequence) + 1).first<any>();
      }
    }

    const status = input.decision === "APPROVE" ? "APPROVED" : isClient ? "RETURNED" : "REDO_REQUIRED";
    if (input.decision === "APPROVE" && (!submission.project_sub_stage_id || !nextSubStage)) {
      await assertNoIncompleteStageTasks(
        context.env.DB,
        submission.project_id,
        submission.project_stage_id,
      );
    }
    const statements = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'DECIDE_STAGE_COMPLETION',?,?)",
      ).bind(input.idempotencyKey, user.id, `${submissionId}:${input.idempotencyKey}`),
      context.env.DB.prepare(
        `UPDATE stage_completion_submissions SET status=?,reviewed_by=COALESCE(reviewed_by,?),reviewed_at=COALESCE(reviewed_at,CURRENT_TIMESTAMP),review_remarks=?,return_reason=?
         WHERE id=? AND status=?`,
      ).bind(
        status,
        user.id,
        input.remarks,
        input.decision !== "APPROVE" ? input.remarks : null,
        submissionId,
        expectedSubmissionStatus,
      ),
    ];
    if (input.decision === "APPROVE") {
      statements.push(context.env.DB.prepare(
        "INSERT OR IGNORE INTO stage_completion_records (submission_id,project_id,completed_by,completion_source) VALUES (?,?,?,?)",
      ).bind(submissionId, submission.project_id, user.id, input.onBehalfOfClient ? "ADMIN_OVERRIDE" : isClient ? "CLIENT" : "INTERNAL"));
      if (submission.project_sub_stage_id) {
        statements.push(
          context.env.DB.prepare(
            "UPDATE project_sub_stages SET status='COMPLETED',completed_at=?,completed_by=?,completion_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
          ).bind(
            submission.actual_completion_date,
            user.id,
            submission.remarks,
            submission.project_sub_stage_id,
          ),
        );
        // Check if other sub-stages under this stage are finished
        const pendingSubs = (await context.env.DB.prepare(
          "SELECT COUNT(*) count FROM project_sub_stages WHERE project_stage_id=? AND id!=? AND status NOT IN ('COMPLETED', 'SKIPPED')",
        ).bind(submission.project_stage_id, submission.project_sub_stage_id).first()) as any;

        if (Number(pendingSubs?.count ?? 0) === 0) {
          statements.push(
            context.env.DB.prepare(
              "UPDATE project_stages SET status='COMPLETED',completed_at=?,completed_by=?,completion_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
            ).bind(
              submission.actual_completion_date,
              user.id,
              submission.remarks,
              submission.project_stage_id,
            ),
          );
          if (next) statements.push(
            context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(next.id),
            context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED'").bind(next.id, next.id),
          );
        } else if (nextSubStage) {
          statements.push(
            context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('AWAITING_ADMIN_APPROVAL','AWAITING_CLIENT_APPROVAL')").bind(submission.project_stage_id),
            context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(nextSubStage.id),
          );
        }
      } else {
        statements.push(
          context.env.DB.prepare(
            "UPDATE project_stages SET status='COMPLETED',completed_at=?,completed_by=?,completion_notes=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
          ).bind(
            submission.actual_completion_date,
            user.id,
            submission.remarks,
            submission.project_stage_id,
          ),
          context.env.DB.prepare(
            "UPDATE project_sub_stages SET status='COMPLETED',completed_at=?,completed_by=?,completion_notes=?,updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND status NOT IN ('SKIPPED','COMPLETED')",
          ).bind(
            submission.actual_completion_date,
            user.id,
            submission.remarks,
            submission.project_stage_id,
          ),
        );
        if (next) statements.push(
          context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(next.id),
          context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED'").bind(next.id, next.id),
        );
      }

      // Gallery visibility remains independent from completion approval.
      if (designated?.permissions.gallery_images.enabled) statements.push(
        context.env.DB.prepare(
          `UPDATE stage_progress_photos
           SET is_approved=1
           WHERE project_stage_id=? AND (submission_id=? OR submission_id IS NULL)`,
        ).bind(submission.project_stage_id, submissionId),
      );

      // Complete project if all stages are completed
      statements.push(
        context.env.DB.prepare(
          "UPDATE projects SET construction_completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_stages WHERE project_id=? AND id!=? AND status NOT IN ('COMPLETED','SKIPPED'))",
        ).bind(submission.project_id, submission.project_id, submission.project_stage_id),
      );
    } else {
      statements.push(
        context.env.DB.prepare(
          "UPDATE project_stages SET status='REWORK', completed_at=NULL, completed_by=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?",
        ).bind(submission.project_stage_id, expectedStageStatus),
        context.env.DB.prepare(
          "UPDATE stage_progress_photos SET is_approved=0 WHERE submission_id=?",
        ).bind(submissionId),
      );
      if (submission.project_sub_stage_id) statements.push(
        context.env.DB.prepare(
          "UPDATE project_sub_stages SET status='REWORK', completed_at=NULL, completed_by=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=?",
        ).bind(submission.project_sub_stage_id),
      );
    }
    const decisionRecipients = [submission.submitted_by];
    statements.push(
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) VALUES (?,?,?,?,'STAGE_COMPLETION_SUBMISSION',?,?,?)",
      ).bind(
        crypto.randomUUID(),
        submission.project_id,
        user.id,
        input.decision === "APPROVE"
          ? (input.onBehalfOfClient ? "STAGE_APPROVED_ON_BEHALF_OF_CLIENT" : isClient ? "STAGE_CLIENT_APPROVED" : "STAGE_COMPLETION_APPROVED")
          : "STAGE_COMPLETION_REDO_REQUIRED",
        submissionId,
        input.remarks,
        JSON.stringify({ status, approvalType: input.onBehalfOfClient ? "ADMIN_ON_BEHALF_OF_CLIENT" : isClient ? "CLIENT" : "ADMIN" }),
      ),
      ...notificationStatements(
        context,
        decisionRecipients,
        submission.project_id,
        input.decision === "APPROVE" ? "STAGE_APPROVED" : "STAGE_REDO_REQUIRED",
        input.decision === "APPROVE" ? "Stage Approved" : "Stage Redo",
        `${submission.project_name}: ${input.remarks}`,
        "/project-stages",
      ),
    );
    try {
      const result = await context.env.DB.batch(statements);
      if (!result[1]?.meta.changes) throw new Error("STALE_STAGE_SUBMISSION");
    } catch {
      throw new ApiError(
        409,
        "STAGE_DECISION_CONFLICT",
        "This submission was already reviewed or the request was retried",
      );
    }
    return context.json({ id: submissionId, status });
  },
);

siteOperationsRoutes.get(
  "/expenses/:projectId",
  requireAnyPermission(
    "site_expenses.read_own",
    "site_reimbursements.read_own",
  ),
  async (context) => {
    const projectId = context.req.param("projectId");
    await requireSupervisor(context, projectId);
    const user = context.get("user");
    const [account, expenses, reimbursements, requests, transfers] =
      await Promise.all([
        context.env.DB.prepare(
          "SELECT id,name,available_paise availablePaise,reserved_paise reservedPaise FROM financial_accounts WHERE (project_id=? OR project_id IS NULL) AND holder_employee_id=? AND holder_type='EMPLOYEE' ORDER BY (project_id IS NULL) DESC LIMIT 1",
        )
          .bind(projectId, user.employeeId)
          .first(),
        context.env.DB.prepare(
          "SELECT e.id, e.project_stage_id projectStageId, ps.name_snapshot stageName, e.expense_type_id expenseTypeId, et.name expenseTypeName, e.vendor_id vendorId, v.name vendorName, e.settlement_type settlementType, e.category, e.description, e.amount_paise amountPaise, e.amount_paid_paise amountPaidPaise, e.payment_status paymentStatus, e.expense_date expenseDate, e.payee_name payeeName, e.reference, e.receipt_file_name receiptFileName, e.created_at createdAt FROM expenses e LEFT JOIN project_stages ps ON ps.id=e.project_stage_id LEFT JOIN expense_types et ON et.id=e.expense_type_id LEFT JOIN vendors v ON v.id=e.vendor_id WHERE e.project_id=? AND e.created_by=? ORDER BY e.created_at DESC",
        )
          .bind(projectId, user.id)
          .all(),
        context.env.DB.prepare(
          "SELECT r.id, r.project_stage_id projectStageId, ps.name_snapshot stageName, r.expense_type_id expenseTypeId, et.name expenseTypeName, r.expense_id expenseId, r.category, r.description, r.amount_paise amountPaise, r.amount_reimbursed_paise amountReimbursedPaise, (r.amount_paise - r.amount_reimbursed_paise) outstandingPaise, r.expense_date expenseDate, r.status, r.reimbursement_status reimbursementStatus, r.receipt_file_name receiptFileName, r.review_remarks reviewRemarks, r.created_at createdAt FROM reimbursement_claims r LEFT JOIN project_stages ps ON ps.id=r.project_stage_id LEFT JOIN expense_types et ON et.id=r.expense_type_id WHERE r.project_id=? AND r.requester_user_id=? ORDER BY r.created_at DESC",
        )
          .bind(projectId, user.id)
          .all(),
        context.env.DB.prepare(
          "SELECT id,amount_paise amountPaise,purpose,description,status,decision_reason decisionReason,created_at createdAt FROM payment_requests WHERE project_id=? AND requester_user_id=? ORDER BY created_at DESC",
        )
          .bind(projectId, user.id)
          .all(),
        context.env.DB.prepare(
          "SELECT t.id,t.amount_paise amountPaise,t.transfer_date transferDate,t.status,t.reference,t.notes,t.created_at createdAt,source.name fromAccount FROM fund_transfers t JOIN financial_accounts target ON target.id=t.to_account_id JOIN financial_accounts source ON source.id=t.from_account_id WHERE t.project_id=? AND target.holder_employee_id=? ORDER BY t.created_at DESC",
        )
          .bind(projectId, user.employeeId)
          .all(),
      ]);
    const walletEnabled = (await getActivePlan(context)).features.includes("money_management");
    return context.json({
      account: walletEnabled ? account : null,
      expenses: expenses.results,
      reimbursements: reimbursements.results,
      fundRequests: walletEnabled ? requests.results : [],
      incomingTransfers: walletEnabled ? transfers.results : [],
    });
  },
);

siteOperationsRoutes.post(
  "/expenses/:projectId",
  requirePermission("site_expenses.create"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await requireSupervisor(context, projectId);
    const user = context.get("user"),
      form = await context.req.formData();
    const amountPaise = z.coerce
      .number()
      .int()
      .positive()
      .parse(form.get("amountPaise"));
    const rawExpenseTypeId = form.get("expenseTypeId");
    let expenseTypeId = typeof rawExpenseTypeId === "string" && rawExpenseTypeId.trim() ? rawExpenseTypeId.trim() : null;
    let category = form.get("category") ? String(form.get("category")).trim() : "";

    const rawSettlementType = form.get("settlementType");
    const settlementType =
      typeof rawSettlementType === "string" &&
      ["SITE_FUNDS", "SUPERVISOR_PERSONAL", "UNPAID_VENDOR"].includes(rawSettlementType.trim())
        ? rawSettlementType.trim()
        : "SITE_FUNDS";

    const rawVendorId = form.get("vendorId");
    const vendorId =
      typeof rawVendorId === "string" && rawVendorId.trim() ? rawVendorId.trim() : null;

    let vendorRecord: any = null;
    if (vendorId) {
      vendorRecord = await context.env.DB.prepare(
        "SELECT id, name, vendor_type, is_active isActive FROM vendors WHERE id = ?",
      ).bind(vendorId).first();

      if (!vendorRecord) {
        throw new ApiError(404, "VENDOR_NOT_FOUND", "The selected vendor was not found");
      }
      if (!vendorRecord.isActive) {
        throw new ApiError(422, "VENDOR_INACTIVE", "The selected vendor is inactive");
      }
    }

    if (settlementType === "UNPAID_VENDOR" && !vendorId) {
      throw new ApiError(422, "VENDOR_REQUIRED", "A vendor is required for unpaid vendor bills");
    }

    if (expenseTypeId) {
      const et = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE id = ?",
      ).bind(expenseTypeId).first<{ id: string; name: string; code: string; isActive: number }>();

      if (!et) throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
      if (!et.isActive) throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");

      if (!isAdministrativeRole(user.role) && user.role !== "ACCOUNTS") {
        const deptRows = await context.env.DB.prepare(
          "SELECT department_id FROM expense_type_departments WHERE expense_type_id = ?",
        ).bind(expenseTypeId).all<{ department_id: string }>();

        if (deptRows.results && deptRows.results.length > 0) {
          const allowedDeptIds = deptRows.results.map((r) => r.department_id);
          if (!user.departmentId || !allowedDeptIds.includes(user.departmentId)) {
            throw new ApiError(
              403,
              "EXPENSE_TYPE_DEPARTMENT_MISMATCH",
              "The selected expense type is not permitted for your department",
            );
          }
        }
      }

      if (!category) category = et.code || et.name;
    } else if (category) {
      const matched = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1",
      ).bind(category, category).first<{ id: string; name: string; code: string; isActive: number }>();
      if (matched) {
        if (!matched.isActive) throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");
        if (!isAdministrativeRole(user.role) && user.role !== "ACCOUNTS") {
          const deptRows = await context.env.DB.prepare(
            "SELECT department_id FROM expense_type_departments WHERE expense_type_id = ?",
          ).bind(matched.id).all<{ department_id: string }>();

          if (deptRows.results && deptRows.results.length > 0) {
            const allowedDeptIds = deptRows.results.map((r) => r.department_id);
            if (user.departmentId && !allowedDeptIds.includes(user.departmentId)) {
              throw new ApiError(
                403,
                "EXPENSE_TYPE_DEPARTMENT_MISMATCH",
                "The selected expense type is not permitted for your department",
              );
            }
          }
        }
        expenseTypeId = matched.id;
      }
    }
    const description = z
      .string()
      .trim()
      .min(2)
      .max(2000)
      .parse(form.get("description"));
    const expenseDate = date.parse(form.get("expenseDate"));
    assertNotFuture(expenseDate, "Expense date");
    const stageId = z
      .string()
      .uuid()
      .nullable()
      .parse(form.get("projectStageId") || null);
    await validateStage(context, projectId, stageId);
    let payee = z
      .string()
      .trim()
      .max(160)
      .parse(String(form.get("payeeName") ?? ""));
    if (!payee && vendorRecord) {
      payee = vendorRecord.name;
    }
    const reference = z
      .string()
      .trim()
      .max(120)
      .parse(String(form.get("reference") ?? ""));
    const idempotencyKey = id.parse(String(form.get("idempotencyKey") ?? ""));
    const receipt = form.get("receipt");
    const files = receipt instanceof File && receipt.size ? [receipt] : [];
    const expenseId = crypto.randomUUID();
    const stored = await putFiles(
      context,
      files,
      `expense-receipts/${expenseId}`,
      projectId,
      user.id,
      receiptTypes,
    );

    const engineers = await assignedEngineerUsers(context, projectId);

    // ==========================================
    // OPTION B: SUPERVISOR PERSONAL MONEY
    // ==========================================
    if (settlementType === "SUPERVISOR_PERSONAL") {
      const claimId = crypto.randomUUID();
      try {
        await context.env.DB.batch([
          context.env.DB.prepare(
            "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'CREATE_SITE_EXPENSE',?,?)",
          ).bind(idempotencyKey, user.id, expenseId),
          context.env.DB.prepare(`
            INSERT INTO expenses (
              id, project_id, project_stage_id, account_id, expense_type_id, vendor_id,
              settlement_type, category, description, amount_paise, amount_paid_paise,
              payment_status, reimbursement_claim_id, expense_date, payee_name, reference,
              receipt_r2_key, receipt_file_name, created_by
            ) VALUES (?, ?, ?, NULL, ?, ?, 'SUPERVISOR_PERSONAL', ?, ?, ?, 0, 'PAID', NULL, ?, ?, ?, ?, ?, ?)
          `).bind(
            expenseId,
            projectId,
            stageId,
            expenseTypeId,
            vendorId,
            category,
            description,
            amountPaise,
            expenseDate,
            payee || user.displayName,
            reference,
            stored[0]?.key ?? null,
            stored[0]?.file.name ?? null,
            user.id,
          ),
          context.env.DB.prepare(`
            INSERT INTO reimbursement_claims (
              id, project_id, project_stage_id, expense_type_id, expense_id, requester_user_id,
              category, description, amount_paise, amount_reimbursed_paise, reimbursement_status,
              expense_date, status, receipt_r2_key, receipt_file_name, receipt_content_type,
              receipt_size_bytes, idempotency_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING', ?, 'PENDING', ?, ?, ?, ?, ?)
          `).bind(
            claimId,
            projectId,
            stageId,
            expenseTypeId,
            expenseId,
            user.id,
            category,
            description,
            amountPaise,
            expenseDate,
            stored[0]?.key ?? "",
            stored[0]?.file.name ?? "",
            stored[0]?.file.type ?? "",
            stored[0]?.file.size ?? 0,
            idempotencyKey + "-claim",
          ),
          context.env.DB.prepare(
            "UPDATE expenses SET reimbursement_claim_id = ? WHERE id = ?",
          ).bind(claimId, expenseId),
          context.env.DB.prepare(
            "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,'SITE_EXPENSE_RECORDED','EXPENSE',?,?)",
          ).bind(
            crypto.randomUUID(),
            projectId,
            user.id,
            expenseId,
            `Supervisor personal money: ${description}`,
          ),
          ...notificationStatements(
            context,
            engineers,
            projectId,
            "REIMBURSEMENT_REQUIRED",
            "New Reimbursement Claim",
            `${user.displayName} recorded personal site expense of ${formatCurrencyInr(amountPaise)}.`,
            "/site-reviews",
          ),
        ]);
      } catch (err) {
        console.error("Option B batch error:", err);
        await deleteStored(context, stored);
        throw new ApiError(
          409,
          "EXPENSE_CONFLICT",
          "Expense submission was retried or could not be posted",
        );
      }
      return context.json(
        {
          id: expenseId,
          status: "PAID",
          settlementType: "SUPERVISOR_PERSONAL",
          reimbursementClaimId: claimId,
        },
        201,
      );
    }

    // ==========================================
    // OPTION C: UNPAID VENDOR EXPENSE
    // ==========================================
    if (settlementType === "UNPAID_VENDOR") {
      try {
        await context.env.DB.batch([
          context.env.DB.prepare(
            "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'CREATE_SITE_EXPENSE',?,?)",
          ).bind(idempotencyKey, user.id, expenseId),
          context.env.DB.prepare(`
            INSERT INTO expenses (
              id, project_id, project_stage_id, account_id, expense_type_id, vendor_id,
              settlement_type, category, description, amount_paise, amount_paid_paise,
              payment_status, expense_date, payee_name, reference,
              receipt_r2_key, receipt_file_name, created_by
            ) VALUES (?, ?, ?, NULL, ?, ?, 'UNPAID_VENDOR', ?, ?, ?, 0, 'UNPAID', ?, ?, ?, ?, ?, ?)
          `).bind(
            expenseId,
            projectId,
            stageId,
            expenseTypeId,
            vendorId,
            category,
            description,
            amountPaise,
            expenseDate,
            payee || (vendorRecord ? vendorRecord.name : null),
            reference,
            stored[0]?.key ?? null,
            stored[0]?.file.name ?? null,
            user.id,
          ),
          context.env.DB.prepare(
            "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,'SITE_EXPENSE_RECORDED','EXPENSE',?,?)",
          ).bind(
            crypto.randomUUID(),
            projectId,
            user.id,
            expenseId,
            `Unpaid vendor bill: ${description}`,
          ),
        ]);
      } catch {
        await deleteStored(context, stored);
        throw new ApiError(
          409,
          "EXPENSE_CONFLICT",
          "Expense submission was retried or could not be posted",
        );
      }
      return context.json(
        {
          id: expenseId,
          status: "UNPAID",
          settlementType: "UNPAID_VENDOR",
          vendorId,
        },
        201,
      );
    }

    // ==========================================
    // OPTION A: SITE FUNDS (DEFAULT)
    // ==========================================
    if (!(await getActivePlan(context)).features.includes("money_management")) {
      try {
        await context.env.DB.batch([
          context.env.DB.prepare(`INSERT INTO idempotency_records (key,operation,actor_id,request_hash)
            VALUES (?,'CREATE_SITE_EXPENSE',?,?)`).bind(idempotencyKey,user.id,expenseId),
          context.env.DB.prepare(`INSERT INTO expenses (id,project_id,project_stage_id,expense_type_id,vendor_id,
            category,description,amount_paise,amount_paid_paise,payment_status,expense_date,payee_name,reference,
            receipt_r2_key,receipt_file_name,created_by)
            VALUES (?,?,?,?,?,?,?,?,?,'PAID',?,?,?,?,?,?)`).bind(expenseId,projectId,stageId,expenseTypeId,vendorId,
              category,description,amountPaise,amountPaise,expenseDate,payee || null,reference,
              stored[0]?.key ?? null,stored[0]?.file.name ?? null,user.id),
        ]);
      } catch (error) {
        await deleteStored(context,stored);
        if (String(error).includes("idempotency_records")) throw new ApiError(409,"EXPENSE_CONFLICT","This expense was already recorded.");
        throw error;
      }
      return context.json({ id: expenseId, status: "PAID", settlementType: "SITE_FUNDS" },201);
    }
    const account = await context.env.DB.prepare(
      `SELECT id, available_paise FROM financial_accounts WHERE holder_type = 'EMPLOYEE'
       AND holder_employee_id = ? AND (project_id IS NULL OR ? OR project_id = ?) ORDER BY (project_id IS NULL) DESC, available_paise DESC LIMIT 1`,
    )
      .bind(user.employeeId, Number(usesCommonCompanyWallet(context.env)), projectId)
      .first<{id: string; available_paise: number}>();
    if (!account) {
      await deleteStored(context, stored);
      throw new ApiError(
        422,
        "ACCOUNT_NOT_FOUND",
        "Your project account is unavailable",
      );
    }
    if (account.available_paise < amountPaise) {
      await deleteStored(context, stored);
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        "Available balance is insufficient",
      );
    }
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'CREATE_SITE_EXPENSE',?,?)",
        ).bind(idempotencyKey, user.id, expenseId),
        context.env.DB.prepare(
          `INSERT INTO expenses (
            id, project_id, project_stage_id, account_id, expense_type_id, vendor_id,
            settlement_type, category, description, amount_paise, amount_paid_paise,
            payment_status, expense_date, payee_name, reference,
            receipt_r2_key, receipt_file_name, created_by
          ) SELECT ?, ?, ?, ?, ?, ?, 'SITE_FUNDS', ?, ?, ?, ?, 'PAID', ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND available_paise>=?)`,
        ).bind(
          expenseId,
          projectId,
          stageId,
          account.id,
          expenseTypeId,
          vendorId,
          category,
          description,
          amountPaise,
          amountPaise,
          expenseDate,
          payee || null,
          reference,
          stored[0]?.key ?? null,
          stored[0]?.file.name ?? null,
          user.id,
          account.id,
          amountPaise,
        ),
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise=available_paise-?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS (SELECT 1 FROM expenses WHERE id=?)",
        ).bind(amountPaise, account.id, expenseId),
        context.env.DB.prepare(
          "INSERT INTO ledger_entries (id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by) SELECT ?,?,?, 'SITE_EXPENSE','DEBIT',?,'EXPENSE',?,?,? WHERE EXISTS (SELECT 1 FROM expenses WHERE id=?)",
        ).bind(
          crypto.randomUUID(),
          projectId,
          account.id,
          amountPaise,
          expenseId,
          description,
          user.id,
          expenseId,
        ),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) SELECT ?,?,?,'SITE_EXPENSE_RECORDED','EXPENSE',?,? WHERE EXISTS (SELECT 1 FROM expenses WHERE id=?)",
        ).bind(
          crypto.randomUUID(),
          projectId,
          user.id,
          expenseId,
          description,
          expenseId,
        ),
      ]);
    } catch {
      await deleteStored(context, stored);
      throw new ApiError(
        409,
        "EXPENSE_CONFLICT",
        "Expense submission was retried or could not be posted",
      );
    }
    const created = await context.env.DB.prepare(
      "SELECT id FROM expenses WHERE id=?",
    )
      .bind(expenseId)
      .first();
    if (!created) {
      await deleteStored(context, stored);
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        "Available balance is insufficient",
      );
    }
    return context.json({ id: expenseId, status: "PAID", settlementType: "SITE_FUNDS" }, 201);
  },
);

siteOperationsRoutes.post(
  "/reimbursements/:projectId",
  requirePermission("site_reimbursements.create"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await requireSupervisor(context, projectId);
    const user = context.get("user"),
      form = await context.req.formData();
    const amountPaise = z.coerce
      .number()
      .int()
      .positive()
      .parse(form.get("amountPaise"));
    const rawExpenseTypeId = form.get("expenseTypeId");
    let expenseTypeId = typeof rawExpenseTypeId === "string" && rawExpenseTypeId.trim() ? rawExpenseTypeId.trim() : null;
    let category = form.get("category") ? String(form.get("category")).trim() : "";

    if (expenseTypeId) {
      const et = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE id = ?",
      ).bind(expenseTypeId).first<{ id: string; name: string; code: string; isActive: number }>();

      if (!et) throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
      if (!et.isActive) throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");

      if (!isAdministrativeRole(user.role) && user.role !== "ACCOUNTS") {
        const deptRows = await context.env.DB.prepare(
          "SELECT department_id FROM expense_type_departments WHERE expense_type_id = ?",
        ).bind(expenseTypeId).all<{ department_id: string }>();

        if (deptRows.results && deptRows.results.length > 0) {
          const allowedDeptIds = deptRows.results.map((r) => r.department_id);
          if (!user.departmentId || !allowedDeptIds.includes(user.departmentId)) {
            throw new ApiError(
              403,
              "EXPENSE_TYPE_DEPARTMENT_MISMATCH",
              "The selected expense type is not permitted for your department",
            );
          }
        }
      }

      if (!category) category = et.code || et.name;
    } else if (category) {
      const matched = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1",
      ).bind(category, category).first<{ id: string; name: string; code: string; isActive: number }>();
      if (matched) {
        if (!matched.isActive) throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");
        if (!isAdministrativeRole(user.role) && user.role !== "ACCOUNTS") {
          const deptRows = await context.env.DB.prepare(
            "SELECT department_id FROM expense_type_departments WHERE expense_type_id = ?",
          ).bind(matched.id).all<{ department_id: string }>();

          if (deptRows.results && deptRows.results.length > 0) {
            const allowedDeptIds = deptRows.results.map((r) => r.department_id);
            if (user.departmentId && !allowedDeptIds.includes(user.departmentId)) {
              throw new ApiError(
                403,
                "EXPENSE_TYPE_DEPARTMENT_MISMATCH",
                "The selected expense type is not permitted for your department",
              );
            }
          }
        }
        expenseTypeId = matched.id;
      }
    }
    const description = z
      .string()
      .trim()
      .min(2)
      .max(2000)
      .parse(form.get("description"));
    const expenseDate = date.parse(form.get("expenseDate"));
    assertNotFuture(expenseDate, "Expense date");
    const stageId = z
      .string()
      .uuid()
      .nullable()
      .parse(form.get("projectStageId") || null);
    await validateStage(context, projectId, stageId);
    const idempotencyKey = id.parse(String(form.get("idempotencyKey") ?? ""));
    const receipt = form.get("receipt");
    if (!(receipt instanceof File) || !receipt.size)
      throw new ApiError(422, "RECEIPT_REQUIRED", "A receipt is required");
    const claimId = crypto.randomUUID(),
      stored = await putFiles(
        context,
        [receipt],
        `reimbursements/${claimId}`,
        projectId,
        user.id,
        receiptTypes,
      ),
      engineers = await assignedEngineerUsers(context, projectId);
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'CREATE_REIMBURSEMENT',?,?)",
        ).bind(idempotencyKey, user.id, claimId),
        context.env.DB.prepare(
          "INSERT INTO reimbursement_claims (id,project_id,project_stage_id,expense_type_id,requester_user_id,category,description,amount_paise,expense_date,receipt_r2_key,receipt_file_name,receipt_content_type,receipt_size_bytes,idempotency_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        ).bind(
          claimId,
          projectId,
          stageId,
          expenseTypeId,
          user.id,
          category,
          description,
          amountPaise,
          expenseDate,
          stored[0]!.key,
          receipt.name,
          receipt.type,
          receipt.size,
          idempotencyKey,
        ),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,'REIMBURSEMENT_SUBMITTED','REIMBURSEMENT',?,?)",
        ).bind(crypto.randomUUID(), projectId, user.id, claimId, description),
        ...notificationStatements(
          context,
          engineers,
          projectId,
          "REIMBURSEMENT_REQUIRED",
          "New Reimbursement Request",
          `${user.displayName} submitted a reimbursement claim.`,
          "/site-reviews",
        ),
      ]);
    } catch {
      await deleteStored(context, stored);
      throw new ApiError(
        409,
        "REIMBURSEMENT_CONFLICT",
        "Claim was already submitted or retried",
      );
    }
    return context.json({ id: claimId, status: "PENDING" }, 201);
  },
);

siteOperationsRoutes.get(
  "/reviews/reimbursements",
  requireAnyPermission(
    "site_reimbursements.approve",
    "site_reimbursements.pay",
  ),
  async (context) => {
    const user = context.get("user");
    const join = isAdministrativeRole(user.role)
      ? ""
      : user.role === "CIVIL_ENGINEER"
        ? "JOIN project_employee_assignments a ON a.project_id=r.project_id AND a.employee_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL"
        : "JOIN project_employee_assignments a ON a.project_id=r.project_id AND a.employee_id=? AND a.removed_at IS NULL";
    const walletEnabled = (await getActivePlan(context)).features.includes("money_management");
    const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
    const commonWallet = walletEnabled && walletMode.company;
    const custodyOnly = walletEnabled && walletMode.common && !commonWallet;
    const rows = await context.env.DB.prepare(
      `SELECT r.id,r.project_id projectId,p.name projectName,r.category,r.description,r.amount_paise amountPaise,r.amount_reimbursed_paise amountReimbursedPaise,r.expense_date expenseDate,r.status,r.receipt_file_name receiptFileName,r.created_at createdAt,u.display_name requestedBy,(SELECT fa.id FROM financial_accounts fa WHERE fa.project_id=r.project_id AND fa.holder_type='COMPANY' LIMIT 1) payerAccountId FROM reimbursement_claims r JOIN projects p ON p.id=r.project_id JOIN users u ON u.id=r.requester_user_id ${join} ORDER BY r.created_at`,
    )
      .bind(...(isAdministrativeRole(user.role) ? [] : [user.employeeId]))
      .all();
    const wallet = commonWallet ? await readCompanyWallet(context.env.DB) : null;
    const custody = custodyOnly ? await context.env.DB.prepare(`
      SELECT id FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=? AND available_paise>0
      ORDER BY available_paise DESC, id LIMIT 1
    `).bind(user.employeeId ?? "").first<string>("id") : null;
    const items = !walletEnabled ? rows.results.map(row => ({ ...row, payerAccountId:null, expenseOnly:true }))
      : commonWallet || custodyOnly
      ? (rows.results ?? []).map((row) => ({ ...row, payerAccountId: commonWallet ? wallet?.id ?? null : custody }))
      : rows.results;
    return context.json({ items });
  },
);

siteOperationsRoutes.post(
  "/reviews/reimbursements/:claimId",
  requirePermission("site_reimbursements.approve"),
  async (context) => {
    const user = context.get("user"),
      claimId = context.req.param("claimId"),
      input = await parseJson(context, reimbursementDecisionSchema);
    const claim = await context.env.DB.prepare(
      "SELECT * FROM reimbursement_claims WHERE id=?",
    )
      .bind(claimId)
      .first<any>();
    if (!claim) throw new ApiError(404, "CLAIM_NOT_FOUND", "Claim not found");
    if (!isAdministrativeRole(user.role))
      await assertActiveProjectAssignment(
        context,
        claim.project_id,
        "CIVIL_ENGINEER",
      );
    if (claim.requester_user_id === user.id)
      throw new ApiError(
        403,
        "SELF_APPROVAL_FORBIDDEN",
        "You cannot approve your own claim",
      );
    if (claim.status !== "PENDING")
      throw new ApiError(
        409,
        "CLAIM_ALREADY_REVIEWED",
        "Claim already reviewed",
      );
    const title =
      input.decision === "APPROVED"
        ? "Reimbursement Approved"
        : "Reimbursement Rejected";
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'DECIDE_REIMBURSEMENT',?,?)",
        ).bind(input.idempotencyKey, user.id, claimId),
        context.env.DB.prepare(
          "UPDATE reimbursement_claims SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,review_remarks=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'",
        ).bind(input.decision, user.id, input.remarks, claimId),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,?, 'REIMBURSEMENT',?,?)",
        ).bind(
          crypto.randomUUID(),
          claim.project_id,
          user.id,
          `REIMBURSEMENT_${input.decision}`,
          claimId,
          input.remarks,
        ),
        ...notificationStatements(
          context,
          [claim.requester_user_id],
          claim.project_id,
          `REIMBURSEMENT_${input.decision}`,
          title,
          input.remarks,
          "/site-expenses",
        ),
      ]);
    } catch {
      throw new ApiError(
        409,
        "CLAIM_DECISION_CONFLICT",
        "Claim was already reviewed or the request was retried",
      );
    }
    return context.json({ id: claimId, status: input.decision });
  },
);

siteOperationsRoutes.post(
  "/reviews/reimbursements/:claimId/pay",
  requirePermission("site_reimbursements.pay"),
  async (context) => {
    const user = context.get("user"),
      claimId = context.req.param("claimId"),
      input = await parseJson(context, paymentSchema);
    const claim = await context.env.DB.prepare(
      "SELECT * FROM reimbursement_claims WHERE id=?",
    )
      .bind(claimId)
      .first<any>();
    if (!claim) throw new ApiError(404, "CLAIM_NOT_FOUND", "Claim not found");
    if (claim.status !== "APPROVED")
      throw new ApiError(
        409,
        "CLAIM_NOT_PAYABLE",
        "Only an approved claim can be paid",
      );
    if (claim.requester_user_id === user.id && !isAdministrativeRole(user.role))
      throw new ApiError(
        403,
        "SELF_REIMBURSEMENT_FORBIDDEN",
        "You cannot disburse reimbursement to yourself",
      );

    const outstanding = Number(claim.amount_paise) - Number(claim.amount_reimbursed_paise || 0);
    if (outstanding <= 0) {
      throw new ApiError(409, "CLAIM_ALREADY_PAID", "This reimbursement claim is already fully reimbursed");
    }

    const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
    const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
    if (!expenseOnly) requireOperationalWalletActor(user, walletMode.canonical);
    const commonWallet = !expenseOnly && walletMode.company;
    const custodyOnly = !expenseOnly && walletMode.common && !commonWallet;
    const wallet = commonWallet ? await requireCompanyWallet(context.env.DB) : null;
    const source = expenseOnly ? null : wallet
      ? { id: wallet.id, available_paise: wallet.availablePaise, holder_employee_id: null }
      : custodyOnly
        ? await context.env.DB.prepare(`
          SELECT id, available_paise, holder_employee_id FROM financial_accounts
          WHERE holder_type='EMPLOYEE' AND holder_employee_id=? AND available_paise>=?
          ORDER BY (id=?) DESC, available_paise DESC, id LIMIT 1
        `).bind(user.employeeId ?? "", input.amountPaise ?? outstanding, input.sourceAccountId ?? "").first<any>()
        : await context.env.DB.prepare("SELECT * FROM financial_accounts WHERE id=? AND project_id=?")
          .bind(input.sourceAccountId ?? "", claim.project_id).first<any>();
    if (!expenseOnly && !source) throw new ApiError(422, "ACCOUNT_NOT_FOUND", "Payment source account is unavailable.");
    if (
      !isAdministrativeRole(user.role) &&
      user.role !== "ACCOUNTS" &&
      source && source.holder_employee_id !== user.employeeId
    ) {
      throw new ApiError(403, "SOURCE_ACCOUNT_FORBIDDEN", "You cannot pay from this account");
    }
    if (await context.env.DB.prepare(
      "SELECT 1 FROM fund_transfers WHERE reimbursement_claim_id = ? AND status = 'PENDING_RECEIPT'",
    ).bind(claim.id).first()) {
      throw new ApiError(409, "REIMBURSEMENT_PAYMENT_PENDING", "A payment for this claim is awaiting receipt confirmation.");
    }

    // ==========================================
    // PARTIAL OR DIRECT REIMBURSEMENT DISBURSEMENT
    // ==========================================
    const amountPaise = input.amountPaise ?? (commonWallet || expenseOnly ? outstanding : undefined);
    if (amountPaise !== undefined) {
      if (amountPaise > outstanding) {
        throw new ApiError(
          422,
          "OVERPAYMENT_NOT_ALLOWED",
          `Reimbursement amount of ${formatCurrencyInr(amountPaise)} exceeds outstanding balance of ${formatCurrencyInr(outstanding)}`,
        );
      }
      if (source && Number(source.available_paise) < amountPaise) {
        throw new ApiError(
          409,
          "INSUFFICIENT_FUNDS",
          "Available balance is insufficient",
        );
      }
      const paymentId = crypto.randomUUID();
      const newReimbursed = Number(claim.amount_reimbursed_paise || 0) + amountPaise;
      const isFull = newReimbursed >= Number(claim.amount_paise);
      const newStatus = isFull ? "PAID" : "APPROVED";
      const newReimbStatus = isFull ? "FULLY_REIMBURSED" : "PARTIALLY_REIMBURSED";

      try {
        await context.env.DB.batch([
          context.env.DB.prepare(
            "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'PAY_REIMBURSEMENT',?,?)",
          ).bind(input.idempotencyKey, user.id, paymentId),
          ...(source ? [context.env.DB.prepare(
            "UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND available_paise >= ?",
          ).bind(amountPaise, source.id, amountPaise)] : []),
          context.env.DB.prepare(`
            UPDATE reimbursement_claims SET amount_reimbursed_paise = amount_reimbursed_paise + ?,
              reimbursement_status = ?, status = ?, paid_by = ?, paid_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'APPROVED'
              AND COALESCE(amount_reimbursed_paise, 0) = ? AND amount_paise - COALESCE(amount_reimbursed_paise, 0) >= ?
              AND NOT EXISTS (SELECT 1 FROM fund_transfers WHERE reimbursement_claim_id = ? AND status = 'PENDING_RECEIPT')
              AND changes() = 1
          `).bind(amountPaise, newReimbStatus, newStatus, user.id, claim.id,
            Number(claim.amount_reimbursed_paise || 0), amountPaise, claim.id),
          context.env.DB.prepare(`
            INSERT INTO reimbursement_payments (
              id, reimbursement_claim_id, project_id, source_account_id,
              amount_paise, payment_date, payment_mode, reference, notes,
              recorded_by, idempotency_key
            ) VALUES (?, ?, ?, ?, CASE WHEN changes() = 1 THEN ? END, ?, ?, ?, ?, ?, ?)
          `).bind(
            paymentId, claim.id, claim.project_id, source?.id ?? null, amountPaise, input.transferDate,
            input.paymentMode, input.reference, input.remarks, user.id, input.idempotencyKey,
          ),
          ...(source ? [context.env.DB.prepare(`
            INSERT INTO ledger_entries (
              id, project_id, account_id, transaction_type, direction,
              amount_paise, reference_type, reference_id, description, created_by
            ) VALUES (?, ?, ?, 'SUPERVISOR_REIMBURSEMENT', 'DEBIT', ?, 'REIMBURSEMENT_PAYMENT', ?, ?, ?)
          `).bind(
            crypto.randomUUID(),
            claim.project_id,
            source.id,
            amountPaise,
            paymentId,
            `Supervisor reimbursement payout: ${claim.description}`,
            user.id,
          )] : []),
          context.env.DB.prepare(
            "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,'REIMBURSEMENT_PAID','REIMBURSEMENT',?,?)",
          ).bind(
            crypto.randomUUID(),
            claim.project_id,
            user.id,
            claim.id,
            `Reimbursed ${formatCurrencyInr(amountPaise)} (${newReimbStatus})`,
          ),
          ...notificationStatements(
            context,
            [claim.requester_user_id],
            claim.project_id,
            "REIMBURSEMENT_PAID",
            "Reimbursement Payment Received",
            `A reimbursement payment of ${formatCurrencyInr(amountPaise)} was processed.`,
            "/site-expenses",
          ),
        ]);
      } catch (err) {
        if (String(err).includes("reimbursement_payments.amount_paise")) {
          throw new ApiError(409, "REIMBURSEMENT_PAYMENT_CONFLICT", "The claim or available funds changed. Refresh and retry.");
        }
        throw new ApiError(
          409,
          "REIMBURSEMENT_PAYMENT_CONFLICT",
          "The payment was already submitted or could not be recorded.",
        );
      }

      const claimPayload = {
        id: paymentId,
        claimId: claim.id,
        amountPaise,
        amountReimbursedPaise: newReimbursed,
        outstandingPaise: Number(claim.amount_paise) - newReimbursed,
        reimbursementStatus: newReimbStatus,
        status: newStatus,
      };

      return context.json(
        {
          ...claimPayload,
          claim: claimPayload,
        },
        201,
      );
    }

    // ==========================================
    // FULL AMOUNT VIA INTERNAL TRANSFER (LEGACY FLOW)
    // ==========================================
    if (!source) throw new ApiError(409,"ACCOUNT_NOT_FOUND","Payment source account is unavailable.");
    const target = await context.env.DB.prepare(
      "SELECT fa.id FROM financial_accounts fa JOIN employees e ON e.id=fa.holder_employee_id WHERE (fa.project_id=? OR fa.project_id IS NULL) AND fa.holder_type='EMPLOYEE' AND e.user_id=? ORDER BY (fa.project_id IS NULL) DESC LIMIT 1",
    ).bind(claim.project_id, claim.requester_user_id).first<{ id: string }>();
    if (!target) throw new ApiError(422, "ACCOUNT_NOT_FOUND", "The recipient project account is unavailable.");
    const transferId = crypto.randomUUID();
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO fund_transfers (id,project_id,from_account_id,to_account_id,amount_paise,transfer_date,payment_mode,reference,notes,status,transfer_type,initiated_by,idempotency_key,reimbursement_claim_id) SELECT ?,?,?,?,?,?,?,?,?, 'PENDING_RECEIPT','INTERNAL',?,?,? WHERE EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND available_paise>=?) AND EXISTS (SELECT 1 FROM reimbursement_claims WHERE id=? AND status='APPROVED' AND amount_paise - COALESCE(amount_reimbursed_paise, 0)=?)",
        ).bind(
          transferId,
          claim.project_id,
          source.id,
          target.id,
          outstanding,
          input.transferDate,
          input.paymentMode,
          input.reference,
          input.remarks,
          user.id,
          input.idempotencyKey,
          claimId,
          source.id,
          outstanding,
          claim.id,
          outstanding,
        ),
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) SELECT ?,'PAY_REIMBURSEMENT',?,? FROM fund_transfers WHERE id=?",
        ).bind(input.idempotencyKey, user.id, claimId, transferId),
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise=available_paise-?,reserved_paise=reserved_paise+?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=?)",
        ).bind(outstanding, outstanding, source.id, transferId),
      ]);
    } catch {
      throw new ApiError(
        409,
        "REIMBURSEMENT_PAYMENT_CONFLICT",
        "Payment already exists or was retried",
      );
    }
    const created = await context.env.DB.prepare(
      "SELECT id FROM fund_transfers WHERE id=?",
    )
      .bind(transferId)
      .first();
    if (!created)
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        "Available balance is insufficient",
      );
    return context.json({ id: transferId, status: "PENDING_RECEIPT" }, 201);
  },
);

siteOperationsRoutes.get(
  "/reports",
  requireAnyPermission("site_reports.read_own", "site_reports.review"),
  async (context) => {
    const user = context.get("user");
    let sql = `SELECT r.id,r.project_id projectId,p.name projectName,r.project_stage_id projectStageId,ps.name_snapshot stageName,r.report_date reportDate,r.work_completed workCompleted,r.work_in_progress workInProgress,r.labour_count labourCount,r.workforce_summary workforceSummary,r.materials_notes materialsNotes,r.equipment_notes equipmentNotes,r.issues_delays issuesDelays,r.next_day_plan nextDayPlan,r.status,r.review_comments reviewComments,r.return_reason returnReason,r.created_at createdAt,r.submitted_at submittedAt,r.reviewed_at reviewedAt,u.display_name createdBy FROM daily_site_reports r JOIN projects p ON p.id=r.project_id JOIN users u ON u.id=r.created_by LEFT JOIN project_stages ps ON ps.id=r.project_stage_id `;
    const params: any[] = [];
    if (user.role === "SITE_SUPERVISOR") {
      sql +=
        "JOIN project_employee_assignments a ON a.project_id=r.project_id AND a.employee_id=? AND a.role='SITE_SUPERVISOR' AND a.removed_at IS NULL WHERE r.created_by=?";
      params.push(user.employeeId, user.id);
    } else if (!isAdministrativeRole(user.role)) {
      sql +=
        "JOIN project_employee_assignments a ON a.project_id=r.project_id AND a.employee_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL WHERE r.status!='DRAFT'";
      params.push(user.employeeId);
    } else sql += "WHERE 1=1";
    sql += " ORDER BY r.report_date DESC,r.created_at DESC";
    const rows = await context.env.DB.prepare(sql)
      .bind(...params)
      .all();
    const items = await Promise.all(
      (rows.results ?? []).map(async (row: any) => {
        const photos = await context.env.DB.prepare(
          "SELECT id,file_name fileName,content_type contentType,size_bytes sizeBytes FROM site_report_photos WHERE report_id=? ORDER BY created_at",
        )
          .bind(row.id)
          .all();
        return { ...row, photos: photos.results };
      }),
    );
    return context.json({ items });
  },
);

siteOperationsRoutes.post(
  "/reports",
  requirePermission("site_reports.create"),
  async (context) => {
    const user = context.get("user"),
      input = await parseJson(context, reportSchema);
    assertNotFuture(input.reportDate, "Report date");
    await requireSupervisor(context, input.projectId);
    await validateStage(context, input.projectId, input.projectStageId);
    if (input.supersedesReportId) {
      const prior = await context.env.DB.prepare(
        "SELECT status FROM daily_site_reports WHERE id=? AND project_id=? AND created_by=?",
      )
        .bind(input.supersedesReportId, input.projectId, user.id)
        .first<any>();
      if (!prior || prior.status !== "RETURNED")
        throw new ApiError(
          409,
          "REPORT_CORRECTION_INVALID",
          "Only a returned report can be corrected",
        );
    }
    const reportId = crypto.randomUUID(),
      engineers =
        input.status === "SUBMITTED"
          ? await assignedEngineerUsers(context, input.projectId)
          : [];
    await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT INTO daily_site_reports (id,project_id,project_stage_id,report_date,work_completed,work_in_progress,labour_count,workforce_summary,materials_notes,equipment_notes,issues_delays,next_day_plan,status,created_by,supersedes_report_id,submitted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,${input.status === "SUBMITTED" ? "CURRENT_TIMESTAMP" : "NULL"})`,
      ).bind(
        reportId,
        input.projectId,
        input.projectStageId ?? null,
        input.reportDate,
        input.workCompleted,
        input.workInProgress,
        input.labourCount,
        input.workforceSummary,
        input.materialsNotes,
        input.equipmentNotes,
        input.issuesDelays,
        input.nextDayPlan,
        input.status,
        user.id,
        input.supersedesReportId ?? null,
      ),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,?,'SITE_REPORT',?,?)",
      ).bind(
        crypto.randomUUID(),
        input.projectId,
        user.id,
        input.status === "SUBMITTED"
          ? "SITE_REPORT_SUBMITTED"
          : "SITE_REPORT_DRAFTED",
        reportId,
        input.workCompleted,
      ),
      ...notificationStatements(
        context,
        engineers,
        input.projectId,
        "SITE_REPORT_SUBMITTED",
        "New Daily Site Report",
        `${user.displayName} submitted a daily site report.`,
        "/site-reviews",
      ),
    ]);
    return context.json({ id: reportId, status: input.status }, 201);
  },
);

siteOperationsRoutes.patch(
  "/reports/:reportId",
  requirePermission("site_reports.create"),
  async (context) => {
    const reportId = context.req.param("reportId"),
      user = context.get("user"),
      input = await parseJson(context, reportSchema);
    assertNotFuture(input.reportDate, "Report date");
    const current = await context.env.DB.prepare(
      "SELECT * FROM daily_site_reports WHERE id=?",
    )
      .bind(reportId)
      .first<any>();
    if (!current)
      throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found");
    await requireSupervisor(context, current.project_id);
    if (current.created_by !== user.id || current.status !== "DRAFT")
      throw new ApiError(
        409,
        "REPORT_NOT_EDITABLE",
        "Only your draft report can be edited",
      );
    if (input.projectId !== current.project_id)
      throw new ApiError(
        422,
        "PROJECT_CHANGE_FORBIDDEN",
        "A report cannot be moved to another project",
      );
    await validateStage(context, input.projectId, input.projectStageId);
    const engineers =
      input.status === "SUBMITTED"
        ? await assignedEngineerUsers(context, input.projectId)
        : [];
    await context.env.DB.batch([
      context.env.DB.prepare(
        "UPDATE daily_site_reports SET project_stage_id=?,report_date=?,work_completed=?,work_in_progress=?,labour_count=?,workforce_summary=?,materials_notes=?,equipment_notes=?,issues_delays=?,next_day_plan=?,status=?,submitted_at=CASE WHEN ?='SUBMITTED' THEN CURRENT_TIMESTAMP ELSE NULL END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='DRAFT'",
      ).bind(
        input.projectStageId ?? null,
        input.reportDate,
        input.workCompleted,
        input.workInProgress,
        input.labourCount,
        input.workforceSummary,
        input.materialsNotes,
        input.equipmentNotes,
        input.issuesDelays,
        input.nextDayPlan,
        input.status,
        input.status,
        reportId,
      ),
      ...notificationStatements(
        context,
        engineers,
        input.projectId,
        "SITE_REPORT_SUBMITTED",
        "New Daily Site Report",
        `${user.displayName} submitted a daily site report.`,
        "/site-reviews",
      ),
    ]);
    return context.json({ id: reportId, status: input.status });
  },
);

siteOperationsRoutes.post(
  "/reports/:reportId/review",
  requirePermission("site_reports.review"),
  async (context) => {
    const reportId = context.req.param("reportId"),
      user = context.get("user"),
      input = await parseJson(context, reviewReportSchema),
      report = await context.env.DB.prepare(
        "SELECT * FROM daily_site_reports WHERE id=?",
      )
        .bind(reportId)
        .first<any>();
    if (!report)
      throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found");
    if (!isAdministrativeRole(user.role))
      await assertActiveProjectAssignment(
        context,
        report.project_id,
        "CIVIL_ENGINEER",
      );
    if (report.status !== "SUBMITTED")
      throw new ApiError(
        409,
        "REPORT_NOT_REVIEWABLE",
        "Only a submitted report can be reviewed",
      );
    await context.env.DB.batch([
      context.env.DB.prepare(
        "UPDATE daily_site_reports SET status=?,reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,review_comments=?,return_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='SUBMITTED'",
      ).bind(
        input.decision,
        user.id,
        input.comments,
        input.decision === "RETURNED" ? input.comments : null,
        reportId,
      ),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes) VALUES (?,?,?,?,'SITE_REPORT',?,?)",
      ).bind(
        crypto.randomUUID(),
        report.project_id,
        user.id,
        `SITE_REPORT_${input.decision}`,
        reportId,
        input.comments,
      ),
      ...notificationStatements(
        context,
        [report.created_by],
        report.project_id,
        `SITE_REPORT_${input.decision}`,
        input.decision === "REVIEWED"
          ? "Site Report Reviewed"
          : "Site Report Returned",
        input.comments,
        "/site-reports",
      ),
    ]);
    return context.json({ id: reportId, status: input.decision });
  },
);

siteOperationsRoutes.post(
  "/reports/:reportId/photos",
  requirePermission("site_reports.create"),
  async (context) => {
    const reportId = context.req.param("reportId"),
      user = context.get("user"),
      report = await context.env.DB.prepare(
        "SELECT * FROM daily_site_reports WHERE id=?",
      )
        .bind(reportId)
        .first<any>();
    if (!report)
      throw new ApiError(404, "REPORT_NOT_FOUND", "Report not found");
    await requireSupervisor(context, report.project_id);
    if (
      report.created_by !== user.id ||
      !["DRAFT", "RETURNED"].includes(report.status)
    )
      throw new ApiError(
        409,
        "REPORT_PHOTOS_LOCKED",
        "Photos can only be added to your draft or returned report",
      );
    const form = await context.req.formData(),
      files = form
        .getAll("photos")
        .filter((x): x is File => x instanceof File && x.size > 0),
      stored = await putFiles(
        context,
        files,
        `site-reports/${reportId}`,
        report.project_id,
        user.id,
        imageTypes,
      );
    try {
      await context.env.DB.batch(
        stored.map((item) =>
          context.env.DB.prepare(
            "INSERT INTO site_report_photos (id,report_id,project_id,project_stage_id,r2_key,file_name,content_type,size_bytes,checksum,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?,?)",
          ).bind(
            item.id,
            reportId,
            report.project_id,
            report.project_stage_id,
            item.key,
            item.file.name,
            item.file.type,
            item.file.size,
            item.checksum,
            user.id,
          ),
        ),
      );
    } catch (e) {
      await deleteStored(context, stored);
      throw e;
    }
    return context.json(
      { items: stored.map((x) => ({ id: x.id, fileName: x.file.name })) },
      201,
    );
  },
);

siteOperationsRoutes.get("/files/:kind/:fileId", async (context) => {
  const kind = context.req.param("kind"),
    fileId = context.req.param("fileId"),
    user = context.get("user");
  if (!new Set(["receipt", "reimbursement", "report"]).has(kind))
    throw new ApiError(404, "FILE_NOT_FOUND", "File not found");
  let file: any;
  if (kind === "receipt")
    file = await context.env.DB.prepare(
      "SELECT id,project_id,receipt_r2_key r2_key,receipt_file_name file_name,'application/octet-stream' content_type,created_by owner FROM expenses WHERE id=?",
    )
      .bind(fileId)
      .first();
  else if (kind === "reimbursement")
    file = await context.env.DB.prepare(
      "SELECT id,project_id,receipt_r2_key r2_key,receipt_file_name file_name,receipt_content_type content_type,requester_user_id owner FROM reimbursement_claims WHERE id=?",
    )
      .bind(fileId)
      .first();
  else if (kind === "report")
    file = await context.env.DB.prepare(
      "SELECT p.id,p.project_id,p.r2_key,p.file_name,p.content_type,r.created_by owner FROM site_report_photos p JOIN daily_site_reports r ON r.id=p.report_id WHERE p.id=?",
    )
      .bind(fileId)
      .first();
  if (!file) throw new ApiError(404, "FILE_NOT_FOUND", "File not found");
  if (user.role === "SITE_SUPERVISOR") {
    await requireSupervisor(context, file.project_id);
    if (file.owner !== user.id)
      throw new ApiError(404, "FILE_NOT_FOUND", "File not found");
  } else if (!isAdministrativeRole(user.role)) {
    if (
      kind === "reimbursement" &&
      user.permissions.includes("site_reimbursements.pay")
    ) {
      await assertProjectAccess(context, file.project_id);
    } else {
      await assertActiveProjectAssignment(
        context,
        file.project_id,
        "CIVIL_ENGINEER",
      );
    }
  }
  const object = await context.env.DOCUMENTS.get(file.r2_key);
  if (!object)
    throw new ApiError(404, "FILE_NOT_FOUND", "Stored file is unavailable");
  return new Response(object.body, {
    headers: {
      "Content-Type": file.content_type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.file_name)}`,
      "Cache-Control": "private, no-store",
    },
  });
});

siteOperationsRoutes.get("/notifications", async (context) => {
  const user = context.get("user");
  const [rows, unreadRes, totalRes] = await Promise.all([
    context.env.DB.prepare(
      `SELECT
        n.id,
        n.project_id as projectId,
        p.name as projectName,
        p.project_code as projectCode,
        n.type,
        n.title,
        n.message,
        n.target_path as targetPath,
        n.read_at as readAt,
        n.created_at as createdAt
       FROM notifications n
       LEFT JOIN projects p ON p.id = n.project_id
       WHERE n.user_id = ?
       ORDER BY n.created_at DESC
       LIMIT 50`,
    )
      .bind(user.id)
      .all(),
    context.env.DB.prepare(
      "SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read_at IS NULL",
    )
      .bind(user.id)
      .first<{ c: number }>(),
    context.env.DB.prepare(
      "SELECT COUNT(*) as c FROM notifications WHERE user_id = ?",
    )
      .bind(user.id)
      .first<{ c: number }>(),
  ]);
  return context.json({
    items: rows.results ?? [],
    unreadCount: unreadRes?.c ?? 0,
    totalCount: totalRes?.c ?? 0,
  });
});
siteOperationsRoutes.post(
  "/notifications/:notificationId/read",
  async (context) => {
    await context.env.DB.prepare(
      "UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND read_at IS NULL",
    )
      .bind(context.req.param("notificationId"), context.get("user").id)
      .run();
    return context.json({ success: true }, 200);
  },
);
siteOperationsRoutes.post(
  "/notifications/read-all",
  async (context) => {
    const user = context.get("user");
    const result = await context.env.DB.prepare(
      "UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL",
    )
      .bind(user.id)
      .run();
    return context.json({ success: true, markedCount: result.meta?.changes ?? 0 }, 200);
  },
);

siteOperationsRoutes.get("/dashboard", async (context) => {
  const user = context.get("user");
  if (user.role !== "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "SITE_SUPERVISOR_REQUIRED",
      "A Site Supervisor account is required",
    );
  const projects = await context.env.DB.prepare(
    "SELECT COUNT(DISTINCT project_id) count FROM project_employee_assignments WHERE employee_id=? AND role='SITE_SUPERVISOR' AND removed_at IS NULL",
  )
    .bind(user.employeeId)
    .first<any>();
  const stages = await context.env.DB.prepare(
    "SELECT SUM(CASE WHEN ps.status='ACTIVE' THEN 1 ELSE 0 END) activeStages,SUM(CASE WHEN s.status='AWAITING_APPROVAL' THEN 1 ELSE 0 END) awaitingApproval,SUM(CASE WHEN s.status IN ('REDO_REQUIRED','RETURNED') THEN 1 ELSE 0 END) returned FROM project_employee_assignments a JOIN project_stages ps ON ps.project_id=a.project_id LEFT JOIN stage_completion_submissions s ON s.id=(SELECT x.id FROM stage_completion_submissions x WHERE x.project_stage_id=ps.id ORDER BY x.submitted_at DESC LIMIT 1) WHERE a.employee_id=? AND a.role='SITE_SUPERVISOR' AND a.removed_at IS NULL",
  )
    .bind(user.employeeId)
    .first<any>();
  const accounts = await context.env.DB.prepare(
    `SELECT fa.project_id projectId,COALESCE(p.name,fa.name) projectName,fa.available_paise availablePaise
      FROM financial_accounts fa LEFT JOIN projects p ON p.id=fa.project_id
      WHERE fa.holder_employee_id=? AND fa.holder_type='EMPLOYEE'
        AND (fa.project_id IS NULL OR (
          NOT EXISTS (SELECT 1 FROM financial_accounts c WHERE c.project_id IS NULL
            AND c.holder_type='EMPLOYEE' AND c.holder_employee_id=fa.holder_employee_id)
          AND EXISTS (SELECT 1 FROM project_employee_assignments a WHERE a.project_id=fa.project_id
            AND a.employee_id=fa.holder_employee_id AND a.role='SITE_SUPERVISOR' AND a.removed_at IS NULL)))
      ORDER BY projectName`,
  ).bind(user.employeeId).all();
  const recentExpenses = await context.env.DB.prepare(
    "SELECT e.id,p.name projectName,e.description,e.amount_paise amountPaise,e.expense_date expenseDate FROM expenses e JOIN projects p ON p.id=e.project_id WHERE e.created_by=? ORDER BY e.created_at DESC LIMIT 5",
  )
    .bind(user.id)
    .all();
  const pending = await context.env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM reimbursement_claims WHERE requester_user_id=? AND status='PENDING') reimbursements,(SELECT COUNT(*) FROM fund_transfers t JOIN financial_accounts fa ON fa.id=t.to_account_id WHERE fa.holder_employee_id=? AND t.status='PENDING_RECEIPT') transfers",
  )
    .bind(user.id, user.employeeId)
    .first();
  const reports = await context.env.DB.prepare(
    "SELECT r.id,p.name projectName,r.report_date reportDate,r.status FROM daily_site_reports r JOIN projects p ON p.id=r.project_id WHERE r.created_by=? ORDER BY r.created_at DESC LIMIT 5",
  )
    .bind(user.id)
    .all();
  const walletEnabled = (await getActivePlan(context)).features.includes("money_management");
  return context.json({
    assignedProjects: Number(projects?.count ?? 0),
    activeStages: Number(stages?.activeStages ?? 0),
    awaitingApproval: Number(stages?.awaitingApproval ?? 0),
    returnedStages: Number(stages?.returned ?? 0),
    accounts: walletEnabled ? accounts.results : [],
    recentExpenses: recentExpenses.results,
    pendingReimbursements: Number((pending as any)?.reimbursements ?? 0),
    pendingTransfers: walletEnabled ? Number((pending as any)?.transfers ?? 0) : 0,
    latestReports: reports.results,
  });
});

// ==========================================
// SITE REPORT & REIMBURSEMENT DELETION HANDLERS
// ==========================================

// Delete Site Report
siteOperationsRoutes.delete("/reports/:reportId", requireRole("SUPER_ADMIN"), async (context) => {
  const reportId = context.req.param("reportId");
  const report = await context.env.DB.prepare("SELECT id, project_id, report_date FROM daily_site_reports WHERE id = ?").bind(reportId).first<{ id: string; project_id: string; report_date: string }>();
  if (!report) throw new ApiError(404, "REPORT_NOT_FOUND", "Site report not found");

  const photos = await context.env.DB.prepare("SELECT r2_key FROM site_report_photos WHERE report_id = ?").bind(reportId).all<{ r2_key: string }>();
  if (context.env.DOCUMENTS) {
    for (const p of photos.results ?? []) {
      if (p.r2_key) await context.env.DOCUMENTS.delete(p.r2_key).catch(() => {});
    }
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM site_report_photos WHERE report_id = ?").bind(reportId),
    context.env.DB.prepare("DELETE FROM daily_site_reports WHERE id = ?").bind(reportId),
  ]);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "SITE_REPORT_DELETED",
    targetType: "SITE_REPORT",
    targetId: reportId,
    context: { projectId: report.project_id, date: report.report_date },
  });

  return context.json({ success: true, message: "Site report deleted successfully" });
});

// Delete Reimbursement Claim
siteOperationsRoutes.delete("/reimbursements/:id", requireRole("SUPER_ADMIN"), async (context) => {
  const id = context.req.param("id");
  const claim = await context.env.DB.prepare("SELECT id, status, description, receipt_r2_key FROM reimbursement_claims WHERE id = ?").bind(id).first<{ id: string; status: string; description: string; receipt_r2_key?: string }>();
  if (!claim) throw new ApiError(404, "CLAIM_NOT_FOUND", "Reimbursement claim not found");

  if (claim.status === "APPROVED" || claim.status === "PAID") {
    throw new ApiError(400, "CANNOT_DELETE_APPROVED_CLAIM", "Approved or paid reimbursement claims cannot be deleted. Completed financial records must be preserved.");
  }

  const payments = await context.env.DB.prepare("SELECT count(*) as c FROM reimbursement_payments WHERE reimbursement_claim_id = ?").bind(id).first<{ c: number }>();
  if ((payments?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_APPROVED_CLAIM", "Claim has associated reimbursement payment records.");
  }

  if (claim.receipt_r2_key && context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.delete(claim.receipt_r2_key).catch(() => {});
  }

  await context.env.DB.prepare("DELETE FROM reimbursement_claims WHERE id = ?").bind(id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "REIMBURSEMENT_CLAIM_DELETED",
    targetType: "REIMBURSEMENT_CLAIM",
    targetId: id,
    context: { description: claim.description },
  });

  return context.json({ success: true, message: `Reimbursement claim "${claim.description}" deleted successfully` });
});

siteOperationsRoutes.get(
  "/construction-stages",
  requirePermission("project_stages.read"),
  async (context) => {
    await ensureStageProgressTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    const projectFilter = context.req.query("projectId");
    const statusFilter = context.req.query("status");
    const search = context.req.query("search")?.trim().toLowerCase();

    let projectIds: string[] = [];
    if (isAdministrativeRole(user.role)) {
      const allProjects = await context.env.DB.prepare(
        "SELECT id, name, project_code projectCode FROM projects WHERE status != 'CANCELLED' ORDER BY updated_at DESC"
      ).all<any>();
      projectIds = (allProjects.results ?? []).map((p: any) => p.id);
    } else {
      const assignedProjects = await context.env.DB.prepare(
        `SELECT DISTINCT p.id, p.name, p.project_code projectCode
         FROM projects p
         JOIN project_employee_assignments a ON a.project_id = p.id
         WHERE a.removed_at IS NULL AND (a.employee_id = ? OR a.employee_id = (SELECT id FROM employees WHERE user_id = ?))
         ORDER BY p.updated_at DESC`
      ).bind(user.employeeId ?? "", user.id).all<any>();
      projectIds = (assignedProjects.results ?? []).map((p: any) => p.id);
    }

    if (projectFilter && projectFilter !== "ALL") {
      projectIds = projectIds.filter((id) => id === projectFilter);
    }

    if (projectIds.length === 0) {
      return context.json({
        items: [],
        projects: [],
        pendingApprovalsCount: 0,
        stats: { total: 0, active: 0, pendingApproval: 0, completed: 0 },
      });
    }

    const projectsList = await context.env.DB.prepare(
      `SELECT id, name, project_code projectCode FROM projects WHERE id IN (${projectIds.map(() => "?").join(",")}) ORDER BY name ASC`
    ).bind(...projectIds).all<any>();

    const stagesRows = await context.env.DB.prepare(
      `SELECT
        ps.id, ${legacyStageAssignmentSql} assignedToStage,
        ps.project_id projectId,
        p.name projectName,
        p.project_code projectCode,
        COALESCE(c.full_name, 'No Client') clientName,
        ps.name_snapshot stageName,
        ps.description_snapshot stageDescription,
        ps.sequence,
        ps.status,
        ps.completed_at completedAt,
        ps.completion_notes completionNotes,
        u.display_name completedByName
      FROM project_stages ps
      JOIN projects p ON p.id = ps.project_id
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      LEFT JOIN users u ON u.id = ps.completed_by
      WHERE ps.project_id IN (${projectIds.map(() => "?").join(",")})
      ORDER BY p.name ASC, ps.sequence ASC`
    ).bind(user.id, ...projectIds).all<any>();

    const subStagesRows = await context.env.DB.prepare(
      `SELECT
        pss.id,
        pss.project_id projectId,
        pss.project_stage_id projectStageId,
        pss.name_snapshot name,
        pss.description_snapshot description,
        pss.sequence,
        pss.status,
        pss.department_id departmentId,
        d.name departmentName,
        pss.completed_at completedAt,
        pss.completion_notes completionNotes,
        u.display_name completedByName
      FROM project_sub_stages pss
      LEFT JOIN departments d ON d.id = pss.department_id
      LEFT JOIN users u ON u.id = pss.completed_by
      WHERE pss.project_id IN (${projectIds.map(() => "?").join(",")})
      ORDER BY pss.sequence ASC`
    ).bind(...projectIds).all<any>();

    const subStagesByStage = new Map<string, any[]>();
    for (const sub of subStagesRows.results ?? []) {
      if (!subStagesByStage.has(sub.projectStageId)) subStagesByStage.set(sub.projectStageId, []);
      subStagesByStage.get(sub.projectStageId)!.push(sub);
    }

    const pendingSubmissions = await context.env.DB.prepare(
      `SELECT
        s.id,
        s.project_id projectId,
        s.project_stage_id projectStageId,
        s.project_sub_stage_id projectSubStageId,
        s.status,
        s.actual_completion_date actualCompletionDate,
        s.remarks,
        s.submitted_at submittedAt,
        s.submitted_by submittedById,
        u.display_name submittedByName
      FROM stage_completion_submissions s
      JOIN users u ON u.id = s.submitted_by
      WHERE s.project_id IN (${projectIds.map(() => "?").join(",")}) AND s.status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL')
      ORDER BY s.submitted_at DESC`
    ).bind(...projectIds).all<any>();

    const pendingByStage = new Map<string, any>();
    for (const sub of pendingSubmissions.results ?? []) {
      if (!pendingByStage.has(sub.projectStageId)) {
        pendingByStage.set(sub.projectStageId, sub);
      }
    }

    const latestUpdates = await context.env.DB.prepare(
      `SELECT
        u.id,
        u.project_id projectId,
        u.project_stage_id projectStageId,
        u.project_sub_stage_id projectSubStageId,
        u.description,
        u.remarks,
        u.status,
        u.submitted_at createdAt,
        usr.display_name submittedByName
      FROM stage_progress_updates u
      JOIN users usr ON usr.id = u.submitted_by
      WHERE u.project_id IN (${projectIds.map(() => "?").join(",")})
      ORDER BY u.submitted_at DESC`
    ).bind(...projectIds).all<any>().catch(() => ({ results: [] }));

    const updateByStage = new Map<string, any>();
    for (const upd of latestUpdates.results ?? []) {
      if (!updateByStage.has(upd.projectStageId)) {
        updateByStage.set(upd.projectStageId, upd);
      }
    }

    const photoCounts = await context.env.DB.prepare(
      `SELECT project_stage_id projectStageId, COUNT(*) count
       FROM stage_progress_photos
       WHERE project_id IN (${projectIds.map(() => "?").join(",")})
       GROUP BY project_stage_id`
    ).bind(...projectIds).all<any>().catch(() => ({ results: [] }));

    const countByStage = new Map<string, number>();
    for (const c of photoCounts.results ?? []) {
      countByStage.set(c.projectStageId, Number(c.count || 0));
    }

    const evidenceCounts = await context.env.DB.prepare(
      `SELECT s.project_stage_id projectStageId, COUNT(*) count
       FROM stage_completion_evidence e
       JOIN stage_completion_submissions s ON s.id = e.submission_id
       WHERE s.project_id IN (${projectIds.map(() => "?").join(",")})
       GROUP BY s.project_stage_id`
    ).bind(...projectIds).all<any>().catch(() => ({ results: [] }));
    for (const ec of evidenceCounts.results ?? []) {
      const current = countByStage.get(ec.projectStageId) ?? 0;
      countByStage.set(ec.projectStageId, Math.max(current, Number(ec.count || 0)));
    }

    const assignments = await context.env.DB.prepare(
      `SELECT a.project_id projectId, e.full_name fullName, a.role, d.name departmentName
       FROM project_employee_assignments a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE a.removed_at IS NULL AND a.project_id IN (${projectIds.map(() => "?").join(",")})`
    ).bind(...projectIds).all<any>().catch(() => ({ results: [] }));

    const staffByProject = new Map<string, any[]>();
    for (const a of assignments.results ?? []) {
      if (!staffByProject.has(a.projectId)) staffByProject.set(a.projectId, []);
      staffByProject.get(a.projectId)!.push(a);
    }

    const canApproveBase = isAdministrativeRole(user.role) && user.permissions.includes("project_stages.approve");

    let items = (stagesRows.results ?? []).map((s: any) => {
      const pendingSub = pendingByStage.get(s.id);
      const latestUpd = updateByStage.get(s.id);
      const photoCount = countByStage.get(s.id) ?? 0;
      const subStages = subStagesByStage.get(s.id) ?? [];
      const assignedStaff = staffByProject.get(s.projectId) ?? [];

      let stageDisplayStatus = s.status;
      if (s.status === "COMPLETED") {
        stageDisplayStatus = "COMPLETED";
      } else if (pendingSub) {
        stageDisplayStatus = "AWAITING_APPROVAL";
      } else if (latestUpd) {
        stageDisplayStatus = "IN_PROGRESS";
      } else if (s.status === "ACTIVE") {
        stageDisplayStatus = "ACTIVE";
      }

      const canUpdate = s.status !== "COMPLETED" && (isAdministrativeRole(user.role) || Boolean(s.assignedToStage));
      const canApprove = Boolean(canApproveBase && pendingSub);

      return {
        ...s,
        displayStatus: stageDisplayStatus,
        subStages,
        assignedStaff,
        latestProgressUpdate: latestUpd ?? null,
        photoCount,
        pendingSubmission: pendingSub ?? null,
        canUpdate,
        canApprove,
      };
    });

    if (statusFilter && statusFilter !== "ALL") {
      items = items.filter((item: any) => item.displayStatus === statusFilter || item.status === statusFilter);
    }

    if (search) {
      items = items.filter((item: any) =>
        item.stageName?.toLowerCase().includes(search) ||
        item.projectName?.toLowerCase().includes(search) ||
        item.clientName?.toLowerCase().includes(search)
      );
    }

    const pendingApprovalsCount = (pendingSubmissions.results ?? []).length;
    const totalCount = stagesRows.results?.length ?? 0;
    const activeCount = items.filter((i: any) => i.displayStatus === "ACTIVE" || i.displayStatus === "IN_PROGRESS").length;
    const completedCount = items.filter((i: any) => i.status === "COMPLETED").length;

    return context.json({
      items,
      projects: projectsList.results ?? [],
      pendingApprovalsCount,
      stats: {
        total: totalCount,
        active: activeCount,
        pendingApproval: pendingApprovalsCount,
        completed: completedCount,
      },
    });
  }
);

siteOperationsRoutes.post(
  "/stages/:projectId/:stageId/progress",
  requirePermission("project_stages.submit_completion"),
  async (context) => {
    await ensureStageProgressTables(context.env.DB);
    const projectId = context.req.param("projectId");
    const stageId = context.req.param("stageId");
    const user = context.get("user") as AuthUser;

    const form = await context.req.formData();
    const rawSubStageId = form.get("subStageId");
    const subStageId = rawSubStageId ? String(rawSubStageId) : null;
    const description = z.string().trim().min(2).max(4000).parse(String(form.get("description") ?? ""));
    const remarks = form.get("remarks") ? String(form.get("remarks")).trim() : null;

    await requireStageSubmissionEligibility(context, projectId, stageId, subStageId);
    const stage = await validateStage(context, projectId, stageId, false);
    if (!stage) throw new ApiError(404, "STAGE_NOT_FOUND", "Stage not found");
    if (stage.status === "COMPLETED") {
      throw new ApiError(409, "STAGE_ALREADY_COMPLETED", "This stage has already been completed");
    }

    const files = form.getAll("photos").filter((v): v is File => v instanceof File && v.size > 0);
    const progressId = crypto.randomUUID();

    const stored = await putFiles(
      context,
      files,
      `stage-progress/${progressId}`,
      projectId,
      user.id,
      stageAttachmentTypes,
    );

    const statements: any[] = [
      context.env.DB.prepare(
        `INSERT INTO stage_progress_updates (
          id, project_id, project_stage_id, project_sub_stage_id, submitted_by, description, remarks, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW')`
      ).bind(
        progressId,
        projectId,
        stageId,
        subStageId,
        user.id,
        description,
        remarks ?? '',
      ),
      ...stored.map((item) =>
        context.env.DB.prepare(
          `INSERT INTO stage_progress_photos (
            id, project_id, project_stage_id, project_sub_stage_id, progress_update_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by, is_approved
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
        ).bind(
          item.id,
          projectId,
          stageId,
          subStageId,
          progressId,
          item.key,
          item.file.name,
          item.file.type,
          item.file.size,
          item.checksum,
          user.id,
        )
      ),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'STAGE_PROGRESS_UPDATED', 'STAGE_PROGRESS', ?, ?)"
      ).bind(crypto.randomUUID(), projectId, user.id, progressId, description),
    ];

    await context.env.DB.batch(statements);

    return context.json({
      id: progressId,
      status: "PENDING_REVIEW",
      photosCount: stored.length,
      message: "Progress update submitted successfully",
    }, 201);
  }
);

siteOperationsRoutes.get(
  "/stage-photos/:photoId",
  requirePermission("project_stages.read"),
  async (context) => {
    const user = context.get("user");
    if (user.role === "CLIENT") {
      throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found");
    }
    await ensureStageProgressTables(context.env.DB);
    const photoId = context.req.param("photoId");
    const photo = await context.env.DB.prepare(
      "SELECT * FROM stage_progress_photos WHERE id=?"
    ).bind(photoId).first<any>();

    if (!photo) {
      const evidence = await context.env.DB.prepare(
        "SELECT * FROM stage_completion_evidence WHERE id=?"
      ).bind(photoId).first<any>();
      if (!evidence) throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found");
      if (!isAdministrativeRole(user.role)) {
        await assertProjectAccess(context, evidence.project_id);
      }
      const object = await context.env.DOCUMENTS.get(evidence.r2_key);
      if (!object) throw new ApiError(404, "FILE_NOT_FOUND", "Stored photo file is unavailable");
      return new Response(object.body, {
        headers: {
          "Content-Type": evidence.content_type,
          "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(evidence.file_name)}`,
          "Cache-Control": "private, no-store",
        },
      });
    }

    if (!isAdministrativeRole(user.role)) {
      await assertProjectAccess(context, photo.project_id);
    }
    const object = await context.env.DOCUMENTS.get(photo.r2_key);
    if (!object) throw new ApiError(404, "FILE_NOT_FOUND", "Stored photo file is unavailable");
    return new Response(object.body, {
      headers: {
        "Content-Type": photo.content_type,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(photo.file_name)}`,
        "Cache-Control": "private, no-store",
      },
    });
  }
);
