import { assertStageMutationAccess } from "../lib/project-stage-access";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError } from "../lib/http";
import {
  requirePermission,
  assertProjectAccess,
} from "../middleware/auth";
import { isAdministrativeRole } from "../lib/permissions";
import { createNotification, getEmployeeUserId } from "../lib/notifications";
import { prepareR2Upload } from "../lib/image-processing";
import {
  createTaskSchema,
  getKolkataTodayIso,
  updateTaskSchema,
} from "@tavattam/shared";
import type { AppBindings, AuthUser } from "../types";

export const taskRoutes = new Hono<AppBindings>();

export async function ensureTaskTables(db: any) {
  try {
    await db.batch([
      db.prepare(`
        CREATE TABLE IF NOT EXISTS project_tasks (
          id TEXT PRIMARY KEY NOT NULL,
          project_id TEXT NOT NULL,
          project_stage_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          due_date TEXT,
          priority TEXT NOT NULL DEFAULT 'MEDIUM',
          status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
          created_by TEXT NOT NULL,
          assigned_to_type TEXT NOT NULL DEFAULT 'EMPLOYEE',
          assigned_employee_id TEXT,
          assigned_labour_id TEXT,
          completed_at TEXT,
          completed_by TEXT,
          reopened_at TEXT,
          reopened_by TEXT,
          reopened_reason TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS project_task_assignments (
          id TEXT PRIMARY KEY NOT NULL,
          task_id TEXT NOT NULL,
          employee_id TEXT NOT NULL,
          assigned_by TEXT NOT NULL,
          assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TEXT,
          completed_by TEXT
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS daily_task_updates (
          id TEXT PRIMARY KEY NOT NULL,
          project_id TEXT NOT NULL,
          project_stage_id TEXT NOT NULL,
          task_id TEXT,
          employee_id TEXT NOT NULL,
          employee_name TEXT NOT NULL,
          title TEXT NOT NULL,
          remarks TEXT NOT NULL DEFAULT '',
          submission_date TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS daily_task_photos (
          id TEXT PRIMARY KEY NOT NULL,
          daily_task_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          r2_key TEXT NOT NULL,
          file_name TEXT NOT NULL,
          content_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          checksum TEXT NOT NULL,
          uploaded_by TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS task_activity_logs (
          id TEXT PRIMARY KEY NOT NULL,
          task_id TEXT NOT NULL,
          action TEXT NOT NULL,
          actor_id TEXT NOT NULL,
          actor_name TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`CREATE INDEX IF NOT EXISTS project_tasks_project_idx ON project_tasks (project_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS project_tasks_stage_idx ON project_tasks (project_stage_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS project_tasks_status_idx ON project_tasks (status)`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS project_task_assignment_unique ON project_task_assignments (task_id, employee_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS project_task_assignments_emp_idx ON project_task_assignments (employee_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_updates_project_idx ON daily_task_updates (project_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_updates_stage_idx ON daily_task_updates (project_stage_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_updates_task_idx ON daily_task_updates (task_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_updates_employee_idx ON daily_task_updates (employee_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_updates_date_idx ON daily_task_updates (submission_date)`),
      db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS daily_task_photos_r2_unique ON daily_task_photos (r2_key)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS daily_task_photos_task_idx ON daily_task_photos (daily_task_id)`),
      db.prepare(`CREATE INDEX IF NOT EXISTS task_activity_logs_task_idx ON task_activity_logs (task_id, created_at)`),
    ]);
  } catch {
    // Tables already initialized
  }

  // Idempotent column additions for existing tables
  try { await db.prepare("ALTER TABLE project_task_assignments ADD COLUMN completed_at TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_task_assignments ADD COLUMN completed_by TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN reopened_at TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN reopened_by TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN reopened_reason TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN assigned_to_type TEXT NOT NULL DEFAULT 'EMPLOYEE'").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN assigned_employee_id TEXT").run(); } catch { }
  try { await db.prepare("ALTER TABLE project_tasks ADD COLUMN assigned_labour_id TEXT").run(); } catch { }
  try { await db.prepare("CREATE INDEX IF NOT EXISTS project_tasks_assigned_emp_idx ON project_tasks (assigned_employee_id)").run(); } catch { }
  try { await db.prepare("CREATE INDEX IF NOT EXISTS project_tasks_assigned_labour_idx ON project_tasks (assigned_labour_id)").run(); } catch { }
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS project_task_labour_assignments (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL,
        labour_id TEXT NOT NULL,
        assigned_by TEXT NOT NULL,
        assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `).run();
  } catch { }
  try { await db.prepare("CREATE INDEX IF NOT EXISTS project_task_labour_task_idx ON project_task_labour_assignments (task_id)").run(); } catch { }
  try { await db.prepare("CREATE INDEX IF NOT EXISTS project_task_labour_labour_idx ON project_task_labour_assignments (labour_id)").run(); } catch { }
  // Safely normalize any legacy PENDING tasks to IN_PROGRESS
  try { await db.prepare("UPDATE project_tasks SET status = 'IN_PROGRESS' WHERE status = 'PENDING'").run(); } catch { }
}

export async function logTaskActivity(
  db: any,
  taskId: string,
  action: string,
  actorId: string,
  actorName: string,
  details: string = ""
) {
  try {
    await db.prepare(
      `INSERT INTO task_activity_logs (id, task_id, action, actor_id, actor_name, details)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(crypto.randomUUID(), taskId, action, actorId, actorName, details).run();
  } catch {
    // Non-fatal if activity cannot be written
  }
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

async function putTaskPhotos(
  context: any,
  files: File[],
  dailyTaskId: string,
  projectId: string,
  ownerId: string,
) {
  const stored: Array<{
    id: string;
    key: string;
    file: File;
    checksum: string;
  }> = [];
  for (const file of files) {
    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      throw new ApiError(
        422,
        "INVALID_PHOTO",
        "Attachments must be JPG, JPEG, PNG, WebP or PDF files under 10 MB",
      );
    }
    const fileId = crypto.randomUUID();
    const allowed = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream", "application/zip"]);
    const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/daily-tasks/${dailyTaskId}/${fileId}-${file.name}`);
    if (!prepared.convertedImage && !allowed.has(file.type.toLowerCase()) && !allowed.has(prepared.contentType.toLowerCase())) throw new ApiError(422, "INVALID_PHOTO", "Only JPG, JPEG, PNG, WebP, PDF, DOC and DOCX attachments are supported");
    const checksum = await sha256(prepared.body);
    const convertedFile = new File([prepared.body], prepared.fileName, { type: prepared.contentType });
    if (context.env?.DOCUMENTS?.put) {
      await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
        customMetadata: { projectId, ownerId, checksum },
      });
    }
    stored.push({ id: fileId, key: prepared.r2Key, file: convertedFile, checksum });
  }
  return stored;
}

function formatTitleDate(d: Date = new Date()): string {
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}-${month}-${year}`;
}

function getTodayIsoDate(d: Date = new Date()): string {
  return getKolkataTodayIso(d);
}

async function getAuthenticatedEmployee(
  context: any,
  user: AuthUser,
): Promise<{ id: string; fullName: string; isEmployeeRecord: boolean }> {
  let employeeId = user.employeeId;

  if (employeeId) {
    const emp = (await context.env.DB.prepare(
      "SELECT id, full_name fullName FROM employees WHERE id = ?"
    ).bind(employeeId).first()) as { id: string; fullName: string } | null;
    if (emp) return { ...emp, isEmployeeRecord: true };
  }

  const empByUser = (await context.env.DB.prepare(
    "SELECT id, full_name fullName FROM employees WHERE user_id = ?"
  ).bind(user.id).first()) as { id: string; fullName: string } | null;
  if (empByUser) return { ...empByUser, isEmployeeRecord: true };

  return { id: user.id, fullName: user.displayName, isEmployeeRecord: false };
}

async function assertProjectIsActive(db: D1Database, projectId: string) {
  const project = await db.prepare("SELECT status FROM projects WHERE id = ?").bind(projectId).first<{ status: string }>();
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  if (project.status !== "ACTIVE") {
    throw new ApiError(409, "PROJECT_NOT_ACTIVE", "Construction activities can begin once the project is approved.");
  }
}

// ---------------------------------------------------------------------------
// GET /api/tasks/projects
// Authorized projects for task management and daily updates
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/projects",
  requirePermission("tasks.read"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    let projects: Array<{ id: string; name: string; projectCode: string; status: string }> = [];

    if (isAdministrativeRole(user.role)) {
      const res = await context.env.DB.prepare(
        `SELECT id, name, project_code AS projectCode, status
         FROM projects
         WHERE status = 'ACTIVE'
         ORDER BY name ASC`
      ).all<any>();
      projects = res.results ?? [];
    } else {
      const emp = await getAuthenticatedEmployee(context, user);
      const res = await context.env.DB.prepare(
        `SELECT DISTINCT p.id, p.name, p.project_code AS projectCode, p.status
         FROM projects p
         JOIN project_employee_assignments pea ON pea.project_id = p.id
         WHERE pea.removed_at IS NULL
           AND (pea.employee_id = ? OR pea.employee_id = ? OR pea.employee_id = (SELECT id FROM employees WHERE user_id = ?))
           AND p.status = 'ACTIVE'
         ORDER BY p.name ASC`
      ).bind(emp.id, user.employeeId ?? "", user.id).all<any>();
      projects = res.results ?? [];
    }

    return context.json({ items: projects });
  }
);

// ---------------------------------------------------------------------------
// GET /api/tasks/assignee-options
// Load role-based task assignment options (Admin -> stage employees; Employee -> myself + project labourers)
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/assignee-options",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    if (!user || user.role === "CLIENT") {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission for this action");
    }

    const projectId = context.req.query("projectId");
    const stageId = context.req.query("stageId");
    if (!projectId || !stageId) {
      throw new ApiError(400, "BAD_REQUEST", "projectId and stageId are required");
    }

    await assertProjectAccess(context, projectId);

    const isAdmin = isAdministrativeRole(user.role);
    const authEmp = await getAuthenticatedEmployee(context, user);

    const stage = await context.env.DB.prepare(
      "SELECT id, stage_template_id stageTemplateId FROM project_stages WHERE id = ? AND project_id = ?"
    ).bind(stageId, projectId).first<{ id: string; stageTemplateId: string | null }>();

    if (isAdmin) {
      // List active employees assigned to this project and construction stage
      let employeesRes: { results?: any[] };
      if (stage?.stageTemplateId) {
        employeesRes = await context.env.DB.prepare(
          `SELECT DISTINCT
             e.id,
             e.full_name AS fullName,
             e.employee_code AS employeeCode,
             e.designation,
             pea.role AS projectRole
           FROM project_employee_assignments pea
           JOIN employees e ON e.id = pea.employee_id
           JOIN employee_stage_assignments esa ON esa.employee_id = e.id
           JOIN project_stages ps ON ps.stage_template_id = esa.stage_template_id
           WHERE pea.project_id = ?
             AND ps.id = ?
             AND pea.removed_at IS NULL
             AND esa.sub_stage_template_id IS NULL
             AND e.employment_status = 'ACTIVE'
           ORDER BY e.full_name ASC`
        ).bind(projectId, stageId).all<any>();
      } else {
        employeesRes = await context.env.DB.prepare(
          `SELECT DISTINCT
             e.id,
             e.full_name AS fullName,
             e.employee_code AS employeeCode,
             e.designation,
             pea.role AS projectRole
           FROM project_employee_assignments pea
           JOIN employees e ON e.id = pea.employee_id
           WHERE pea.project_id = ?
             AND pea.removed_at IS NULL
             AND e.employment_status = 'ACTIVE'
           ORDER BY e.full_name ASC`
        ).bind(projectId).all<any>();
      }

      return context.json({
        isAdmin: true,
        myself: null,
        employees: employeesRes.results ?? [],
        labourers: [],
      });
    }

    // For employee: verify authorization for the selected stage
    if (stage?.stageTemplateId) {
      if (!authEmp.isEmployeeRecord) throw new ApiError(403, "STAGE_INELIGIBLE", "You are not assigned to this project and stage");
      await assertStageMutationAccess(context.env.DB, context.get("user"), projectId, stageId);
    } else {
      const projectAssignment = await context.env.DB.prepare(
        `SELECT 1 FROM project_employee_assignments
         WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL`
      ).bind(projectId, authEmp.id).first();
      if (!authEmp.isEmployeeRecord || !projectAssignment) {
        throw new ApiError(403, "STAGE_INELIGIBLE", "You are not assigned to this project");
      }
    }

    // List all active labourers assigned to the current project
    const labourersRes = await context.env.DB.prepare(
      `SELECT DISTINCT
         l.id,
         l.name,
         l.phone_number AS phoneNumber,
         lr.name AS roleName
       FROM labour_project_assignments lpa
       JOIN labours l ON l.id = lpa.labour_id
       LEFT JOIN labour_roles lr ON lr.id = l.role_id
       WHERE lpa.project_id = ?
         AND lpa.is_active = 1
         AND l.status = 'ACTIVE'
       ORDER BY l.name ASC`
    ).bind(projectId).all<any>();

    return context.json({
      isAdmin: false,
      myself: {
        id: authEmp.id,
        name: authEmp.fullName || user.displayName || "Myself",
      },
      employees: [],
      labourers: labourersRes.results ?? [],
    });
  }
);

// ---------------------------------------------------------------------------
// GET /api/tasks/project-context/:projectId
// Context helper: loads stages and project-assigned employees
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/project-context/:projectId",
  requirePermission("tasks.read"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);

    const [stagesRes, employeesRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT ps.id,
                COALESCE(NULLIF(ps.name_snapshot, ''), st.name, 'Stage ' || ps.sequence) AS name,
                ps.sequence,
                ps.status
         FROM project_stages ps
         LEFT JOIN stage_templates st ON st.id = ps.stage_template_id
         WHERE ps.project_id = ? AND ps.status != 'SKIPPED'
         ORDER BY ps.sequence ASC`
      ).bind(projectId).all<any>(),
      context.env.DB.prepare(
        `SELECT e.id,
                e.full_name fullName,
                e.employee_code employeeCode,
                e.designation,
                COALESCE(d.name, '') departmentName,
                pea.role
         FROM project_employee_assignments pea
         JOIN employees e ON e.id = pea.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE pea.project_id = ? AND pea.removed_at IS NULL
         ORDER BY e.full_name ASC`
      ).bind(projectId).all<any>(),
    ]);

    return context.json({
      stages: stagesRes.results ?? [],
      employees: employeesRes.results ?? [],
    });
  }
);

// ---------------------------------------------------------------------------
// GET /api/tasks
// List tasks with filtering, assigned staff, and latest daily update
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/",
  requirePermission("tasks.read"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    const projectFilter = context.req.query("projectId");
    const stageFilter = context.req.query("stageId");
    const statusFilter = context.req.query("status");
    const assignedToMe = context.req.query("assignedToMe") === "true";
    const search = context.req.query("search")?.trim().toLowerCase();
    const dateFilter = context.req.query("date")?.trim();
    const fromDate = context.req.query("fromDate")?.trim();
    const toDate = context.req.query("toDate")?.trim();

    let visibleProjectIds: string[] = [];
    if (isAdministrativeRole(user.role)) {
      const allProjects = await context.env.DB.prepare(
        "SELECT id FROM projects WHERE status != 'CANCELLED'"
      ).all<any>();
      visibleProjectIds = (allProjects.results ?? []).map((p: any) => p.id);
    } else {
      const assigned = await context.env.DB.prepare(
        `SELECT DISTINCT p.id
         FROM projects p
         JOIN project_employee_assignments a ON a.project_id = p.id
         WHERE a.removed_at IS NULL AND (a.employee_id = ? OR a.employee_id = (SELECT id FROM employees WHERE user_id = ?))`
      ).bind(user.employeeId ?? "", user.id).all<any>();
      visibleProjectIds = (assigned.results ?? []).map((p: any) => p.id);
    }

    if (projectFilter && projectFilter !== "ALL") {
      visibleProjectIds = visibleProjectIds.filter((id) => id === projectFilter);
    }

    if (visibleProjectIds.length === 0) {
      return context.json({ items: [] });
    }

    const authenticatedEmp = await getAuthenticatedEmployee(context, user);

    // Build tasks query
    const whereClauses: string[] = [
      `t.project_id IN (${visibleProjectIds.map(() => "?").join(",")})`
    ];
    const bindings: any[] = [...visibleProjectIds];

    if (stageFilter && stageFilter !== "ALL") {
      whereClauses.push("t.project_stage_id = ?");
      bindings.push(stageFilter);
    }

    // Only filter status in SQL when dateFilter is not active; when dateFilter is present,
    // status is evaluated historically (e.g. task completed in the future was incomplete on dateFilter).
    if (statusFilter && statusFilter !== "ALL" && !dateFilter) {
      whereClauses.push("t.status = ?");
      bindings.push(statusFilter);
    }

    // Date-wise carry-forward filter:
    // 1. Task assigned on or before dateFilter
    // 2. Task was NOT completed before dateFilter (completed tasks do not carry forward)
    if (dateFilter) {
      whereClauses.push("COALESCE(t.due_date, SUBSTR(t.created_at, 1, 10)) <= ?");
      bindings.push(dateFilter);
      whereClauses.push("(t.status != 'COMPLETED' OR t.completed_at IS NULL OR DATE(t.completed_at, '+5 hours', '+30 minutes') >= ?)");
      bindings.push(dateFilter);
    } else if (fromDate || toDate) {
      // Inclusive date range filter: include tasks active, assigned, completed, or updated within [fromDate, toDate]
      if (toDate) {
        whereClauses.push(`(
          COALESCE(t.due_date, SUBSTR(t.created_at, 1, 10)) <= ?
          OR EXISTS (
            SELECT 1 FROM daily_task_updates d
            WHERE d.task_id = t.id AND d.submission_date <= ?
          )
        )`);
        bindings.push(toDate, toDate);
      }
      if (fromDate) {
        whereClauses.push(`(
          t.status != 'COMPLETED'
          OR t.completed_at IS NULL
          OR DATE(t.completed_at, '+5 hours', '+30 minutes') >= ?
          OR COALESCE(t.due_date, SUBSTR(t.created_at, 1, 10)) >= ?
          OR EXISTS (
            SELECT 1 FROM daily_task_updates d
            WHERE d.task_id = t.id AND d.submission_date >= ?
          )
        )`);
        bindings.push(fromDate, fromDate, fromDate);
      }
    }

    // Stage details show the whole stage. Personal task feeds keep their assignment filter.
    const isManager = isAdministrativeRole(user.role) || user.permissions.includes("tasks.create");
    const projectStageView = Boolean(projectFilter && projectFilter !== "ALL" && stageFilter && stageFilter !== "ALL");
    if (assignedToMe || (!isManager && !projectStageView)) {
      whereClauses.push(`(
        EXISTS (
          SELECT 1 FROM project_task_assignments pta
          WHERE pta.task_id = t.id AND (pta.employee_id = ? OR pta.employee_id = ?)
        )
        OR (
          t.created_by = ?
          AND NOT EXISTS (SELECT 1 FROM project_task_assignments legacy_pta WHERE legacy_pta.task_id = t.id)
        )
      )`);
      bindings.push(authenticatedEmp.id, user.employeeId ?? "", user.id);
    }

    const query = `
      SELECT
        t.id,
        t.project_id projectId,
        p.name projectName,
        p.project_code projectCode,
        t.project_stage_id projectStageId,
        ps.name_snapshot stageName,
        t.title,
        t.description,
        t.due_date dueDate,
        t.priority,
        t.status,
        t.created_by createdBy,
        uCreate.display_name createdByName,
        COALESCE(t.assigned_to_type, 'EMPLOYEE') assignedToType,
        t.assigned_employee_id assignedEmployeeId,
        t.assigned_labour_id assignedLabourId,
        l.name assignedLabourName,
        t.completed_at completedAt,
        t.completed_by completedBy,
        t.reopened_at reopenedAt,
        t.reopened_reason reopenedReason,
        uComp.display_name completedByName,
        t.created_at createdAt,
        t.updated_at updatedAt
      FROM project_tasks t
      JOIN projects p ON p.id = t.project_id
      JOIN project_stages ps ON ps.id = t.project_stage_id
      JOIN users uCreate ON uCreate.id = t.created_by
      LEFT JOIN users uComp ON uComp.id = t.completed_by
      LEFT JOIN labours l ON l.id = t.assigned_labour_id
      WHERE ${whereClauses.join(" AND ")}
      ORDER BY t.created_at DESC
    `;

    const tasksRes = await context.env.DB.prepare(query).bind(...bindings).all<any>();
    let tasks = tasksRes.results ?? [];

    if (search) {
      tasks = tasks.filter((t: any) =>
        t.title.toLowerCase().includes(search) ||
        (t.description && t.description.toLowerCase().includes(search)) ||
        t.stageName.toLowerCase().includes(search) ||
        t.projectName.toLowerCase().includes(search)
      );
    }

    if (tasks.length === 0) {
      return context.json({ items: [] });
    }

    const taskIds = tasks.map((t: any) => t.id);

    // Fetch assignments for all returned tasks
    const assignmentsRes = await context.env.DB.prepare(
      `SELECT
        pta.task_id taskId,
        e.id employeeId,
        e.user_id userId,
        e.full_name fullName,
        e.employee_code employeeCode,
        e.designation,
        pta.completed_at completedAt,
        pta.completed_by completedBy
       FROM project_task_assignments pta
       JOIN employees e ON e.id = pta.employee_id
       WHERE pta.task_id IN (${taskIds.map(() => "?").join(",")})`
    ).bind(...taskIds).all<any>();

    const assignmentsByTask = new Map<string, any[]>();
    for (const a of assignmentsRes.results ?? []) {
      if (!assignmentsByTask.has(a.taskId)) assignmentsByTask.set(a.taskId, []);
      assignmentsByTask.get(a.taskId)!.push({
        id: a.employeeId,
        employeeId: a.employeeId,
        userId: a.userId ?? null,
        fullName: a.fullName,
        employeeCode: a.employeeCode,
        designation: a.designation,
        completedAt: a.completedAt ?? null,
        completedBy: a.completedBy ?? null,
      });
    }

    // Fetch labour assignments for all returned tasks
    let labourAssignmentsRes: { results?: any[] } = { results: [] };
    try {
      labourAssignmentsRes = await context.env.DB.prepare(
        `SELECT
          ptla.task_id taskId,
          l.id labourId,
          l.name labourName
         FROM project_task_labour_assignments ptla
         JOIN labours l ON l.id = ptla.labour_id
         WHERE ptla.task_id IN (${taskIds.map(() => "?").join(",")})`
      ).bind(...taskIds).all<any>();
    } catch {
      labourAssignmentsRes = { results: [] };
    }

    const labourAssignmentsByTask = new Map<string, any[]>();
    for (const la of labourAssignmentsRes.results ?? []) {
      if (!labourAssignmentsByTask.has(la.taskId)) labourAssignmentsByTask.set(la.taskId, []);
      labourAssignmentsByTask.get(la.taskId)!.push(la);
    }

    // Fetch latest daily update for each task (respecting dateFilter or date range if provided)
    const updateDateClauses: string[] = [`d.task_id IN (${taskIds.map(() => "?").join(",")})`];
    const updatesBindings: any[] = [...taskIds];
    if (dateFilter) {
      updateDateClauses.push("d.submission_date <= ?");
      updatesBindings.push(dateFilter);
    } else {
      if (fromDate) {
        updateDateClauses.push("d.submission_date >= ?");
        updatesBindings.push(fromDate);
      }
      if (toDate) {
        updateDateClauses.push("d.submission_date <= ?");
        updatesBindings.push(toDate);
      }
    }

    const updatesQuery = `SELECT
        d.id,
        d.task_id taskId,
        d.title,
        d.remarks,
        d.employee_name employeeName,
        d.submission_date submissionDate,
        d.created_at createdAt
       FROM daily_task_updates d
       WHERE ${updateDateClauses.join(" AND ")}
       ORDER BY d.created_at DESC`;

    const latestUpdatesRes = await context.env.DB.prepare(updatesQuery).bind(...updatesBindings).all<any>();

    const updateIdsForAttachments = (latestUpdatesRes.results ?? []).map((update: any) => update.id);
    const attachmentsByTask = new Map<string, any[]>();
    if (updateIdsForAttachments.length > 0) {
      const attachmentRows = await context.env.DB.prepare(
        `SELECT p.id, d.task_id taskId, p.daily_task_id dailyTaskId, p.file_name fileName,
                p.content_type contentType, p.size_bytes sizeBytes, p.created_at createdAt
         FROM daily_task_photos p
         JOIN daily_task_updates d ON d.id = p.daily_task_id
         WHERE p.daily_task_id IN (${updateIdsForAttachments.map(() => "?").join(",")})
         ORDER BY p.created_at DESC`,
      ).bind(...updateIdsForAttachments).all<any>();
      for (const attachment of attachmentRows.results ?? []) {
        if (!attachment.taskId) continue;
        const list = attachmentsByTask.get(attachment.taskId) ?? [];
        list.push({ ...attachment, url: `/api/tasks/photos/${attachment.id}` });
        attachmentsByTask.set(attachment.taskId, list);
      }
    }

    const updateByTask = new Map<string, any>();
    for (const u of latestUpdatesRes.results ?? []) {
      if (!updateByTask.has(u.taskId)) {
        updateByTask.set(u.taskId, u);
      }
    }

    const todayIso = getKolkataTodayIso();
    const referenceDate = dateFilter || (toDate && toDate < todayIso ? toDate : todayIso);
    let items = tasks.map((t: any) => {
      const assigned = assignmentsByTask.get(t.id) ?? [];
      const completedCount = assigned.filter((a: any) => Boolean(a.completedAt)).length;
      const assignedDate = t.dueDate || (t.createdAt ? t.createdAt.slice(0, 10) : "");
      const completedInstant = t.completedAt
        ? new Date(/[zZ]$|[+-]\d{2}:\d{2}$/.test(t.completedAt)
          ? t.completedAt
          : `${String(t.completedAt).replace(" ", "T")}Z`)
        : null;
      const completedDate = completedInstant && !Number.isNaN(completedInstant.getTime())
        ? getKolkataTodayIso(completedInstant)
        : (t.completedAt ? String(t.completedAt).slice(0, 10) : null);
      const completedAfterDateFilter = Boolean(dateFilter && t.status === "COMPLETED" && completedDate && completedDate > dateFilter);
      const effectiveStatus = completedAfterDateFilter || t.status === "PENDING" ? "IN_PROGRESS" : t.status;
      const taskDate = t.status === "COMPLETED" && completedDate && completedDate <= referenceDate
        ? completedDate
        : assignedDate && assignedDate > referenceDate
          ? assignedDate
          : referenceDate;
      const isCarriedForward = Boolean(assignedDate && taskDate && assignedDate < taskDate);

      const isLabour = t.assignedToType === "LABOUR";
      const taskLabourList = labourAssignmentsByTask.get(t.id) ?? [];
      const labourAssignedNames = taskLabourList.length > 0
        ? taskLabourList.map((l: any) => `${l.labourName} (Labour)`)
        : (t.assignedLabourName ? [`${t.assignedLabourName} (Labour)`] : ["Labour"]);
      const employeeNames = assigned.map((a: any) => a.fullName).filter(Boolean);
      const assignedNames = isLabour ? labourAssignedNames : employeeNames;
      const assignedLabourName = taskLabourList.length > 0
        ? taskLabourList.map((l: any) => l.labourName).join(", ")
        : t.assignedLabourName;

      return {
        ...t,
        status: effectiveStatus,
        originalStatus: t.status,
        isCarriedForward,
        originalAssignedDate: assignedDate,
        taskDate,
        assignedEmployees: assigned,
        assignedLabourIds: taskLabourList.map((l: any) => l.labourId),
        assignedLabourName,
        assignedNames,
        completedAssigneesCount: isLabour ? (t.status === "COMPLETED" ? 1 : 0) : completedCount,
        totalAssigneesCount: isLabour ? (taskLabourList.length > 0 ? taskLabourList.length : 1) : assigned.length,
        latestUpdate: updateByTask.get(t.id) ?? null,
        photos: attachmentsByTask.get(t.id) ?? [],
        photoCount: (attachmentsByTask.get(t.id) ?? []).length,
      };
    });

    if (dateFilter) {
      items = items.filter((t: any) => t.taskDate === dateFilter);
    } else if (fromDate || toDate) {
      items = items.filter((t: any) =>
        (!fromDate || t.taskDate >= fromDate) && (!toDate || t.taskDate <= toDate)
      );
    }

    if (dateFilter && statusFilter && statusFilter !== "ALL") {
      items = items.filter((t: any) => t.status === statusFilter);
    }

    return context.json({ items });
  }
);

// ---------------------------------------------------------------------------
// POST /api/tasks
// Create task and assign to project employees
// ---------------------------------------------------------------------------
taskRoutes.post(
  "/",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    if (!user || user.role === "CLIENT") {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission for this action");
    }

    const body = await context.req.json();
    const data = createTaskSchema.parse(body);

    await assertProjectAccess(context, data.projectId);
    await assertProjectIsActive(context.env.DB, data.projectId);

    // Fetch authenticated employee record
    const authEmp = await getAuthenticatedEmployee(context, user);

    // Verify stage belongs to project and is eligible
    const stage = await context.env.DB.prepare(
      "SELECT id, name_snapshot name, status, stage_template_id stageTemplateId FROM project_stages WHERE id = ? AND project_id = ?"
    ).bind(data.projectStageId, data.projectId).first<{ id: string; name: string; status: string; stageTemplateId: string | null }>();

    if (!stage) {
      throw new ApiError(404, "STAGE_NOT_FOUND", "The selected construction stage does not belong to this project");
    }

    await assertStageMutationAccess(context.env.DB, user, data.projectId, data.projectStageId);

    const pendingStageSubmission = await context.env.DB.prepare(
      `SELECT status FROM stage_completion_submissions
       WHERE project_id = ? AND project_stage_id = ?
         AND status IN ('AWAITING_APPROVAL', 'AWAITING_CLIENT_APPROVAL')
       LIMIT 1`,
    ).bind(data.projectId, data.projectStageId).first<{ status: string }>();
    const stageAwaitingApproval =
      ["AWAITING_APPROVAL", "AWAITING_ADMIN_APPROVAL", "AWAITING_CLIENT_APPROVAL"].includes(stage.status) ||
      Boolean(pendingStageSubmission);
    if (stageAwaitingApproval) {
      throw new ApiError(409, "STAGE_AWAITING_APPROVAL", "Cannot add tasks while this stage completion is awaiting approval");
    }
    if (stage.status === "COMPLETED" || stage.status === "SKIPPED") {
      throw new ApiError(400, "STAGE_INELIGIBLE", "Cannot add tasks to a completed or skipped stage");
    }

    // Determine role-based assignment
    const isAdmin = isAdministrativeRole(user.role);
    const incomingLabourIds = data.assignedLabourIds && data.assignedLabourIds.length > 0
      ? data.assignedLabourIds
      : (data.assignedLabourId ? [data.assignedLabourId] : []);

    const assignedType = data.assignedType || (incomingLabourIds.length > 0 ? "LABOUR" : "EMPLOYEE");

    let assignedToType: "EMPLOYEE" | "LABOUR" = "EMPLOYEE";
    let assignedEmployeeId: string | null = null;
    let assignedLabourId: string | null = null;
    let assignedEmployeeIds: string[] = [];
    let labourName: string | null = null;
    let validatedLabourIds: string[] = [];

    if (assignedType === "LABOUR" && incomingLabourIds.length > 0) {
      const validLabours = await context.env.DB.prepare(
        `SELECT l.id, l.name
         FROM labour_project_assignments lpa
         JOIN labours l ON l.id = lpa.labour_id
         WHERE lpa.project_id = ? AND lpa.is_active = 1 AND l.status = 'ACTIVE'
           AND l.id IN (${incomingLabourIds.map(() => "?").join(",")})`
      ).bind(data.projectId, ...incomingLabourIds).all<{ id: string; name: string }>();

      const validLaboursList = validLabours.results ?? [];
      const validMap = new Map(validLaboursList.map((l: any) => [l.id, l.name]));
      const invalidIds = incomingLabourIds.filter((id) => !validMap.has(id));

      if (invalidIds.length > 0 || validLaboursList.length === 0) {
        throw new ApiError(422, "LABOUR_NOT_ASSIGNED_TO_PROJECT", "One or more selected labourers are not actively assigned to this project");
      }
      assignedToType = "LABOUR";
      validatedLabourIds = incomingLabourIds;
      assignedLabourId = incomingLabourIds[0] ?? null;
      labourName = incomingLabourIds.map((id) => validMap.get(id)).filter(Boolean).join(", ");
    }

    // Labourers are task metadata only. Every task keeps an employee owner.
    if (!isAdmin) {
        // Employee is only allowed to assign to themselves
        if (data.assignedEmployeeId && data.assignedEmployeeId !== authEmp.id && data.assignedEmployeeId !== user.employeeId) {
          throw new ApiError(403, "FORBIDDEN", "Employees cannot assign tasks to other employees");
        }
        if (data.employeeIds && data.employeeIds.length > 0) {
          const disallowed = data.employeeIds.some((id) => id !== authEmp.id && id !== user.employeeId);
          if (disallowed) {
            throw new ApiError(403, "FORBIDDEN", "Employees cannot assign tasks to other employees");
          }
        }
        assignedEmployeeIds = [authEmp.id];
        assignedEmployeeId = authEmp.id;
    } else {
        // Admin assignment
        if (data.assignedEmployeeId) {
          assignedEmployeeIds = [data.assignedEmployeeId];
        } else if (data.employeeIds && data.employeeIds.length > 0) {
          assignedEmployeeIds = data.employeeIds;
        } else {
          // Fallback auto-assign logic for admin
          const activeAssignments = await context.env.DB.prepare(
            `SELECT employee_id employeeId FROM project_employee_assignments
             WHERE project_id = ? AND removed_at IS NULL`
          ).bind(data.projectId).all<any>();
          const activeEmpIds = (activeAssignments.results ?? []).map((r: any) => r.employeeId as string);

          if (authEmp.id && activeEmpIds.includes(authEmp.id)) {
            assignedEmployeeIds = [authEmp.id];
          } else if (activeEmpIds.length > 0) {
            assignedEmployeeIds = activeEmpIds;
          } else if (authEmp.id) {
            assignedEmployeeIds = [authEmp.id];
          } else if (user.employeeId) {
            assignedEmployeeIds = [user.employeeId];
          } else {
            assignedEmployeeIds = [user.id];
          }
        }

        const validAssignments = await context.env.DB.prepare(
          `SELECT employee_id employeeId FROM project_employee_assignments
           WHERE project_id = ? AND removed_at IS NULL AND employee_id IN (${assignedEmployeeIds.map(() => "?").join(",")})`
        ).bind(data.projectId, ...assignedEmployeeIds).all<any>();

        const validSet = new Set((validAssignments.results ?? []).map((r: any) => r.employeeId));
        const invalidIds = assignedEmployeeIds.filter((id) => !validSet.has(id));

        if (invalidIds.length > 0) {
          throw new ApiError(
            422,
            "EMPLOYEE_NOT_ASSIGNED_TO_PROJECT",
            "One or more selected employees are not assigned to this project.",
          );
        }
        assignedEmployeeId = assignedEmployeeIds[0] ?? null;
    }

    const taskId = crypto.randomUUID();
    const batchStatements = [
      context.env.DB.prepare(
        `INSERT INTO project_tasks (
          id, project_id, project_stage_id, title, description, due_date, priority, status, created_by,
          assigned_to_type, assigned_employee_id, assigned_labour_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'IN_PROGRESS', ?, ?, ?, ?)`
      ).bind(
        taskId,
        data.projectId,
        data.projectStageId,
        data.title,
        data.description || "",
        data.dueDate ?? null,
        data.priority,
        user.id,
        assignedToType,
        assignedEmployeeId,
        assignedLabourId,
      ),
    ];

    for (const empId of assignedEmployeeIds) {
      batchStatements.push(
        context.env.DB.prepare(
          `INSERT INTO project_task_assignments (id, task_id, employee_id, assigned_by)
           VALUES (?, ?, ?, ?)`
        ).bind(crypto.randomUUID(), taskId, empId, user.id)
      );
    }
    if (assignedToType === "LABOUR") {
      for (const labId of validatedLabourIds) {
        batchStatements.push(
          context.env.DB.prepare(
            `INSERT INTO project_task_labour_assignments (id, task_id, labour_id, assigned_by)
             VALUES (?, ?, ?, ?)`
          ).bind(crypto.randomUUID(), taskId, labId, user.id)
        );
      }
    }

    batchStatements.push(context.env.DB.prepare(
      `UPDATE project_stages SET status = 'IN_PROGRESS', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND project_id = ? AND status IN ('LOCKED','ACTIVE')
         AND NOT EXISTS (
           SELECT 1 FROM stage_completion_submissions
           WHERE project_stage_id = project_stages.id AND status = 'AWAITING_APPROVAL'
         )`,
    ).bind(data.projectStageId, data.projectId));
    batchStatements.push(context.env.DB.prepare(
      `UPDATE project_sub_stages SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP
       WHERE id=(SELECT id FROM project_sub_stages
                 WHERE project_stage_id=? AND status='LOCKED'
                 ORDER BY sequence LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM project_tasks WHERE project_stage_id=? AND id!=?)`,
    ).bind(data.projectStageId, data.projectStageId, taskId));
    await context.env.DB.batch(batchStatements);

    // Notify assigned employees if applicable
    if (assignedEmployeeIds.length > 0) {
      const projRow = await context.env.DB.prepare(
        "SELECT name FROM projects WHERE id = ?"
      ).bind(data.projectId).first<any>();
      const projectName = projRow?.name || "Project";
      const stageName = (stage as any)?.name || "Stage";

      for (const empId of assignedEmployeeIds) {
        const uId = await getEmployeeUserId(context.env.DB, empId);
        if (uId && uId !== user.id) {
          await createNotification(context.env.DB, {
            userId: uId,
            projectId: data.projectId,
            type: "TASK_ASSIGNED",
            title: `New Task Assigned: ${data.title}`,
            message: `You have been assigned to task "${data.title}" in ${projectName} (${stageName})${data.priority ? `, Priority: ${data.priority}` : ""}${data.dueDate ? `, Due: ${data.dueDate}` : ""}.`,
            targetPath: `/update-task?taskId=${taskId}`,
            dedupeKey: `task_asgn_${taskId}_${empId}`,
          });
        }
      }
    }

    const logMessage =
      assignedToType === "LABOUR"
        ? `Task "${data.title}" created and assigned to labourer ${labourName || "Labour"}`
        : `Task "${data.title}" created with ${assignedEmployeeIds.length} assigned member(s)`;

    await logTaskActivity(
      context.env.DB,
      taskId,
      "CREATED",
      user.id,
      user.displayName,
      logMessage,
    );

    return context.json({
      id: taskId,
      status: "IN_PROGRESS",
      title: data.title,
      message: "Task successfully created and assigned",
    }, 201);
  }
);

// ---------------------------------------------------------------------------
// POST /api/tasks/daily-updates
// Submit today's task update with photographic evidence
// ---------------------------------------------------------------------------
taskRoutes.post(
  "/daily-updates",
  requirePermission("tasks.submit_update"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;

    const form = await context.req.formData();
    const projectId = String(form.get("projectId") ?? "").trim();
    const projectStageId = String(form.get("projectStageId") ?? "").trim();
    const rawTaskId = form.get("taskId");
    const taskId = rawTaskId ? String(rawTaskId).trim() : null;
    const rawTitle = form.get("title");
    const titleInput = rawTitle ? String(rawTitle).trim() : "";
    const remarks = form.get("remarks") ? String(form.get("remarks")).trim() : "";

    if (!projectId || !projectStageId) {
      throw new ApiError(422, "MISSING_REQUIRED_FIELDS", "Project ID and Construction Stage ID are required.");
    }

    // Derive authenticated employee (prevents spoofing another employee)
    const emp = await getAuthenticatedEmployee(context, user);

    // Verify stage submission eligibility
    await assertProjectAccess(context, projectId);
    await assertStageMutationAccess(context.env.DB, user, projectId, projectStageId);
    await assertProjectIsActive(context.env.DB, projectId);

    // Validate photos (At least one photo required)
    const files = form.getAll("photos").filter((v): v is File => v instanceof File && v.size > 0);
    if (files.length === 0) {
      throw new ApiError(
        422,
        "PHOTO_REQUIRED",
        "At least one photograph is required to submit a daily task update.",
      );
    }

    // Generate automatic title if not provided: Employee Name - DD-MM-YYYY
    const autoTitle = `${emp.fullName} - ${formatTitleDate()}`;
    const taskTitle = titleInput.length > 0 ? titleInput : autoTitle;

    // Verify assigned task if provided
    let updateTaskEmployeeId: string | null = null;
    let updatedTaskStatus: string | undefined;

    if (taskId) {
      const assignedTask = await context.env.DB.prepare(
        "SELECT id, project_id projectId, project_stage_id projectStageId, status, title, created_by createdBy, assigned_employee_id assignedEmployeeId FROM project_tasks WHERE id = ?"
      ).bind(taskId).first<any>();

      if (!assignedTask || assignedTask.projectId !== projectId || assignedTask.projectStageId !== projectStageId) {
        throw new ApiError(404, "TASK_NOT_FOUND", "The assigned task was not found on this project and stage.");
      }

      if (assignedTask.status === "COMPLETED") {
        throw new ApiError(
          409,
          "TASK_ALREADY_COMPLETED",
          "This task is already completed and cannot receive new progress updates.",
        );
      }

      updatedTaskStatus = "IN_PROGRESS";

      // Fetch all assignments for this task
      const taskAssignmentsRes = await context.env.DB.prepare(
        `SELECT pta.id, pta.employee_id employeeId, e.user_id userId, pta.completed_at completedAt, e.full_name fullName
         FROM project_task_assignments pta
         JOIN employees e ON e.id = pta.employee_id
         WHERE pta.task_id = ?`
      ).bind(taskId).all<any>();
      const taskAssignments = taskAssignmentsRes.results ?? [];

      const isManager =
        isAdministrativeRole(user.role) ||
        user.permissions.includes("tasks.complete");

      // Verify that the submitting employee is assigned to this task (or a manager)
      const myAssignment = taskAssignments.find(
        (a: any) =>
          a.employeeId === emp.id ||
          (user.employeeId && a.employeeId === user.employeeId) ||
          (a.userId && a.userId === user.id),
      );
      const isLegacyEmployeeOwner = taskAssignments.length === 0 && (
        assignedTask.assignedEmployeeId === emp.id ||
        assignedTask.assignedEmployeeId === user.employeeId ||
        assignedTask.createdBy === user.id
      );
      if (!myAssignment && !isLegacyEmployeeOwner && !isManager) {
        throw new ApiError(
          403,
          "NOT_ASSIGNED_TO_TASK",
          "You are not assigned to this task and cannot submit updates against it.",
        );
      }

      updateTaskEmployeeId = myAssignment
        ? myAssignment.employeeId
        : taskAssignments[0]?.employeeId ?? (emp.isEmployeeRecord ? emp.id : null);
    }

    const dailyUpdateId = crypto.randomUUID();
    const submissionDate = getTodayIsoDate();

    // Store photos in R2
    const stored = await putTaskPhotos(
      context,
      files,
      dailyUpdateId,
      projectId,
      user.id,
    );

    const updateEmployeeId = emp.isEmployeeRecord
      ? emp.id
      : updateTaskEmployeeId || emp.id;

    const batchStatements: any[] = [
      context.env.DB.prepare(
        `INSERT INTO daily_task_updates (
          id, project_id, project_stage_id, task_id, employee_id, employee_name, title, remarks, submission_date, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        dailyUpdateId,
        projectId,
        projectStageId,
        taskId,
        updateEmployeeId,
        emp.fullName,
        taskTitle,
        remarks,
        submissionDate,
        user.id,
      ),
      ...stored.map((photo) =>
        context.env.DB.prepare(
          `INSERT INTO daily_task_photos (
            id, daily_task_id, project_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          photo.id,
          dailyUpdateId,
          projectId,
          photo.key,
          photo.file.name,
          photo.file.type,
          photo.file.size,
          photo.checksum,
          user.id,
        )
      ),
    ];

    // Uploading a progress photo keeps an active task IN_PROGRESS without completing it
    if (taskId) {
      batchStatements.push(
        context.env.DB.prepare(
          `UPDATE project_tasks
             SET status = 'IN_PROGRESS', updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'PENDING'`
        ).bind(taskId)
      );
    }

    await context.env.DB.batch(batchStatements);

    if (taskId) {
      await logTaskActivity(
        context.env.DB,
        taskId,
        "DAILY_UPDATE_SUBMITTED",
        user.id,
        emp.fullName,
        `Submitted daily work update: "${taskTitle}" (${stored.length} photo(s))`,
      );
    }

    return context.json({
      id: dailyUpdateId,
      taskId,
      title: taskTitle,
      employeeName: emp.fullName,
      submissionDate,
      photoCount: stored.length,
      taskStatus: updatedTaskStatus,
      isTaskCompleted: updatedTaskStatus === "COMPLETED",
      message: "Daily task update recorded successfully",
    }, 201);
  }
);

// ---------------------------------------------------------------------------
// GET /api/tasks/daily-updates
// Get daily task history with chronological ordering and filters
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/daily-updates",
  requirePermission("tasks.history"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const user = context.get("user") as AuthUser;
    const projectFilter = context.req.query("projectId");
    const stageFilter = context.req.query("stageId");
    const stageGallery = context.req.query("stageGallery") === "true";
    const employeeFilter = context.req.query("employeeId");
    const dateFilter = context.req.query("date");
    const fromDate = context.req.query("fromDate")?.trim();
    const toDate = context.req.query("toDate")?.trim();
    const taskIdFilter = context.req.query("taskId");
    const search = context.req.query("search")?.trim().toLowerCase();

    let visibleProjectIds: string[] = [];
    if (isAdministrativeRole(user.role)) {
      const allProjects = await context.env.DB.prepare(
        "SELECT id FROM projects WHERE status != 'CANCELLED'"
      ).all<any>();
      visibleProjectIds = (allProjects.results ?? []).map((p: any) => p.id);
    } else {
      const assigned = await context.env.DB.prepare(
        `SELECT DISTINCT p.id
         FROM projects p
         JOIN project_employee_assignments a ON a.project_id = p.id
         WHERE a.removed_at IS NULL AND (a.employee_id = ? OR a.employee_id = (SELECT id FROM employees WHERE user_id = ?))`
      ).bind(user.employeeId ?? "", user.id).all<any>();
      visibleProjectIds = (assigned.results ?? []).map((p: any) => p.id);
    }

    if (projectFilter && projectFilter !== "ALL") {
      visibleProjectIds = visibleProjectIds.filter((id) => id === projectFilter);
    }

    if (visibleProjectIds.length === 0) {
      return context.json({ items: [] });
    }

    const whereClauses: string[] = [
      `d.project_id IN (${visibleProjectIds.map(() => "?").join(",")})`
    ];
    const bindings: any[] = [...visibleProjectIds];

    if (stageFilter && stageFilter !== "ALL") {
      whereClauses.push("d.project_stage_id = ?");
      bindings.push(stageFilter);
    }

    const isManager = isAdministrativeRole(user.role) || user.permissions.includes("tasks.create");
    const projectStageView = Boolean(projectFilter && projectFilter !== "ALL" && stageFilter && stageFilter !== "ALL");
    if (stageGallery && !projectStageView) {
      throw new ApiError(400, "BAD_REQUEST", "Project and stage are required for the stage gallery");
    }
    if (!projectStageView && !isManager) {
      const emp = await getAuthenticatedEmployee(context, user);
      whereClauses.push(
        "(d.employee_id = ? OR d.created_by = ? OR (d.task_id IS NOT NULL AND EXISTS (SELECT 1 FROM project_task_assignments pta WHERE pta.task_id = d.task_id AND pta.employee_id = ?)))",
      );
      bindings.push(emp.id, user.id, emp.id);
    } else if (employeeFilter && employeeFilter !== "ALL") {
      whereClauses.push("d.employee_id = ?");
      bindings.push(employeeFilter);
    }

    if (taskIdFilter) {
      whereClauses.push("d.task_id = ?");
      bindings.push(taskIdFilter);
    }

    if (dateFilter) {
      whereClauses.push("d.submission_date = ?");
      bindings.push(dateFilter);
    } else {
      if (fromDate) {
        whereClauses.push("d.submission_date >= ?");
        bindings.push(fromDate);
      }
      if (toDate) {
        whereClauses.push("d.submission_date <= ?");
        bindings.push(toDate);
      }
    }

    const query = `
      SELECT
        d.id,
        d.project_id projectId,
        p.name projectName,
        p.project_code projectCode,
        d.project_stage_id projectStageId,
        ps.name_snapshot stageName,
        d.task_id taskId,
        t.title taskTitle,
        d.employee_id employeeId,
        d.employee_name employeeName,
        d.title,
        d.remarks,
        d.submission_date submissionDate,
        d.created_at createdAt,
        d.created_by createdBy,
        u.display_name createdByName
      FROM daily_task_updates d
      JOIN projects p ON p.id = d.project_id
      JOIN project_stages ps ON ps.id = d.project_stage_id
      LEFT JOIN project_tasks t ON t.id = d.task_id
      LEFT JOIN users u ON u.id = d.created_by
      WHERE ${whereClauses.join(" AND ")}
      ORDER BY d.created_at DESC
    `;

    const res = await context.env.DB.prepare(query).bind(...bindings).all<any>();
    let updates = res.results ?? [];

    if (search) {
      updates = updates.filter((u: any) =>
        u.title.toLowerCase().includes(search) ||
        (u.remarks && u.remarks.toLowerCase().includes(search)) ||
        u.employeeName.toLowerCase().includes(search) ||
        u.stageName.toLowerCase().includes(search) ||
        (u.taskTitle && u.taskTitle.toLowerCase().includes(search))
      );
    }

    if (updates.length === 0) {
      return context.json({ items: [] });
    }

    const updateIds = updates.map((u: any) => u.id);
    const photosRes = await context.env.DB.prepare(
      `SELECT id, daily_task_id dailyTaskId, file_name fileName, content_type contentType, size_bytes sizeBytes, created_at createdAt
       FROM daily_task_photos
       WHERE daily_task_id IN (${updateIds.map(() => "?").join(",")})`
    ).bind(...updateIds).all<any>();

    const photosByUpdate = new Map<string, any[]>();
    for (const p of photosRes.results ?? []) {
      if (!photosByUpdate.has(p.dailyTaskId)) photosByUpdate.set(p.dailyTaskId, []);
      photosByUpdate.get(p.dailyTaskId)!.push(p);
    }

    const items = updates.map((u: any) => ({
      ...u,
      photos: photosByUpdate.get(u.id) ?? [],
    }));

    return context.json({ items });
  }
);

// ---------------------------------------------------------------------------
// GET /api/tasks/photos/:photoId
// Serve daily task photo from Cloudflare R2
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/photos/:photoId",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const photoId = context.req.param("photoId");
    const user = context.get("user");

    const photo = await context.env.DB.prepare(
      `SELECT p.id, p.project_id projectId, p.r2_key r2Key, p.file_name fileName, p.content_type contentType
       FROM daily_task_photos p
       WHERE p.id = ?`
    ).bind(photoId).first<any>();

    if (!photo) {
      throw new ApiError(404, "PHOTO_NOT_FOUND", "Task photo not found");
    }

    if (user.role === "CLIENT") {
      throw new ApiError(404, "PHOTO_NOT_FOUND", "Task photo not found");
    }
    if (!user.permissions?.includes("tasks.read") && !isAdministrativeRole(user.role)) {
      throw new ApiError(403, "FORBIDDEN", "Missing required permission: tasks.read");
    }
    await assertProjectAccess(context, photo.projectId);
    if (!context.env.DOCUMENTS) {
      throw new ApiError(500, "STORAGE_ERROR", "Photo storage bucket is not configured");
    }

    const object = await context.env.DOCUMENTS.get(photo.r2Key);
    if (!object) {
      throw new ApiError(404, "FILE_NOT_FOUND", "Stored photo file is unavailable");
    }

    return new Response(object.body, {
      headers: {
        "Content-Type": photo.contentType || "image/jpeg",
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(photo.fileName)}`,
        "Cache-Control": "private, max-age=86400",
      },
    });
  }
);

taskRoutes.delete(
  "/photos/:photoId",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const photoId = context.req.param("photoId");
    const user = context.get("user") as AuthUser;
    const photo = await context.env.DB.prepare(
      `SELECT p.id, p.r2_key r2Key, p.project_id projectId, p.uploaded_by uploadedBy,
              d.task_id taskId, d.project_stage_id projectStageId
       FROM daily_task_photos p
       JOIN daily_task_updates d ON d.id = p.daily_task_id
       WHERE p.id = ?`,
    ).bind(photoId).first<any>();
    if (!photo) throw new ApiError(404, "PHOTO_NOT_FOUND", "Task attachment not found");
    await assertProjectAccess(context, photo.projectId);
    await assertStageMutationAccess(context.env.DB, user, photo.projectId, photo.projectStageId);
    const task = photo.taskId
      ? await context.env.DB.prepare("SELECT status FROM project_tasks WHERE id=?").bind(photo.taskId).first<{ status: string }>()
      : null;
    const stage = await context.env.DB.prepare("SELECT status FROM project_stages WHERE id=? AND project_id=?").bind(photo.projectStageId, photo.projectId).first<{ status: string }>();
    const allowed = isAdministrativeRole(user.role) || photo.uploadedBy === user.id || user.permissions.includes("tasks.create");
    if (!allowed) throw new ApiError(403, "FORBIDDEN", "You do not have permission to remove this attachment");
    if (task?.status === "COMPLETED" || ["COMPLETED", "SKIPPED"].includes(stage?.status ?? "")) {
      throw new ApiError(409, "ATTACHMENT_LOCKED", "Attachments cannot be removed after the task or stage is completed");
    }
    const result = await context.env.DB.prepare("DELETE FROM daily_task_photos WHERE id=?").bind(photoId).run();
    if (!result.meta.changes) throw new ApiError(409, "ATTACHMENT_CONFLICT", "Attachment could not be removed");
    await context.env.DOCUMENTS?.delete(photo.r2Key).catch(() => undefined);
    return context.json({ id: photoId, removed: true });
  },
);

// ---------------------------------------------------------------------------
// GET /api/tasks/:taskId
// Get task details, assigned employees, and update history
// ---------------------------------------------------------------------------
taskRoutes.get(
  "/:taskId",
  requirePermission("tasks.read"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const taskId = context.req.param("taskId");

    let task = await context.env.DB.prepare(
      `SELECT
        t.id,
        t.project_id projectId,
        p.name projectName,
        p.project_code projectCode,
        t.project_stage_id projectStageId,
        ps.name_snapshot stageName,
        t.title,
        t.description,
        t.due_date dueDate,
        t.priority,
        t.status,
        t.created_by createdBy,
        uCreate.display_name createdByName,
        COALESCE(t.assigned_to_type, 'EMPLOYEE') assignedToType,
        t.assigned_employee_id assignedEmployeeId,
        t.assigned_labour_id assignedLabourId,
        l.name assignedLabourName,
        t.completed_at completedAt,
        t.completed_by completedBy,
        uComp.display_name completedByName,
        t.created_at createdAt,
        t.updated_at updatedAt
      FROM project_tasks t
      JOIN projects p ON p.id = t.project_id
      JOIN project_stages ps ON ps.id = t.project_stage_id
      LEFT JOIN users uCreate ON uCreate.id = t.created_by
      LEFT JOIN users uComp ON uComp.id = t.completed_by
      LEFT JOIN labours l ON l.id = t.assigned_labour_id
      WHERE t.id = ?`
    ).bind(taskId).first<any>();

    let isIndependentUpdate = false;
    if (!task) {
      // Check if taskId is an independent daily update ID
      const dailyUpdate = await context.env.DB.prepare(
        `SELECT
          d.id,
          d.project_id projectId,
          p.name projectName,
          p.project_code projectCode,
          d.project_stage_id projectStageId,
          ps.name_snapshot stageName,
          d.title,
          d.remarks description,
          d.submission_date dueDate,
          'MEDIUM' priority,
          'COMPLETED' status,
          d.created_by createdBy,
          u.display_name createdByName,
          d.created_at completedAt,
          d.created_by completedBy,
          u.display_name completedByName,
          d.created_at createdAt,
          d.created_at updatedAt
        FROM daily_task_updates d
        JOIN projects p ON p.id = d.project_id
        JOIN project_stages ps ON ps.id = d.project_stage_id
        LEFT JOIN users u ON u.id = d.created_by
        WHERE d.id = ?`
      ).bind(taskId).first<any>();

      if (!dailyUpdate) {
        throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
      }
      task = dailyUpdate;
      isIndependentUpdate = true;
    }

    await assertProjectAccess(context, task.projectId);

    // Fetch assigned employees with completion status
    const assignmentsRes = isIndependentUpdate
      ? { results: [] }
      : await context.env.DB.prepare(
        `SELECT
          e.id employeeId,
          e.full_name fullName,
          e.employee_code employeeCode,
          e.designation,
          d.name departmentName,
          pta.completed_at completedAt,
          pta.completed_by completedBy,
          uComp.display_name completedByName
         FROM project_task_assignments pta
         JOIN employees e ON e.id = pta.employee_id
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN users uComp ON uComp.id = pta.completed_by
         WHERE pta.task_id = ?
         ORDER BY e.full_name ASC`
      ).bind(taskId).all<any>();

    const assignedEmployees = assignmentsRes.results ?? [];
    const completedCount = assignedEmployees.filter((a: any) => Boolean(a.completedAt)).length;

    // Fetch update history for this task
    const updatesRes = await context.env.DB.prepare(
      `SELECT
        d.id,
        d.task_id taskId,
        d.project_id projectId,
        d.project_stage_id projectStageId,
        d.title,
        d.remarks,
        d.employee_id employeeId,
        d.employee_name employeeName,
        d.submission_date submissionDate,
        d.created_at createdAt,
        u.display_name createdByName
       FROM daily_task_updates d
       LEFT JOIN users u ON u.id = d.created_by
       WHERE d.task_id = ? OR d.id = ?
       ORDER BY d.created_at DESC`
    ).bind(taskId, taskId).all<any>();

    const updateIds = (updatesRes.results ?? []).map((u: any) => u.id);
    let photosByUpdate = new Map<string, any[]>();
    const photoQueryIds = Array.from(new Set([...updateIds, taskId]));

    if (photoQueryIds.length > 0) {
      const photosRes = await context.env.DB.prepare(
        `SELECT id, daily_task_id dailyTaskId, file_name fileName, content_type contentType, size_bytes sizeBytes, created_at createdAt
         FROM daily_task_photos
         WHERE daily_task_id IN(${photoQueryIds.map(() => "?").join(",")})`
      ).bind(...photoQueryIds).all<any>();

      for (const p of photosRes.results ?? []) {
        if (!photosByUpdate.has(p.dailyTaskId)) photosByUpdate.set(p.dailyTaskId, []);
        photosByUpdate.get(p.dailyTaskId)!.push(p);
      }
    }

    const dailyUpdates = (updatesRes.results ?? []).map((u: any) => ({
      ...u,
      photos: photosByUpdate.get(u.id) ?? photosByUpdate.get(taskId) ?? [],
    }));

    // Fetch chronological activity history
    const activityRes = await context.env.DB.prepare(
      `SELECT id, action, actor_id actorId, actor_name actorName, details, created_at createdAt
       FROM task_activity_logs
       WHERE task_id = ?
      ORDER BY created_at DESC`
    ).bind(taskId).all<any>();

    const isLabour = task.assignedToType === "LABOUR";
    let taskLabourList: any[] = [];
    if (isLabour) {
      try {
        const labourRes = await context.env.DB.prepare(
          `SELECT l.id labourId, l.name labourName
           FROM project_task_labour_assignments ptla
           JOIN labours l ON l.id = ptla.labour_id
           WHERE ptla.task_id = ?`
        ).bind(taskId).all<any>();
        taskLabourList = labourRes.results ?? [];
      } catch {
        taskLabourList = [];
      }
    }
    const labourAssignedNames = taskLabourList.length > 0
      ? taskLabourList.map((l: any) => `${l.labourName} (Labour)`)
      : (task.assignedLabourName ? [`${task.assignedLabourName} (Labour)`] : ["Labour"]);
    const assignedLabourName = taskLabourList.length > 0
      ? taskLabourList.map((l: any) => l.labourName).join(", ")
      : task.assignedLabourName;
    const employeeNames = assignedEmployees.map((a: any) => a.fullName).filter(Boolean);
    const assignedNames = isLabour ? labourAssignedNames : employeeNames;

    return context.json({
      task: {
        ...task,
        assignedLabourName,
        status: task.status === "PENDING" ? "IN_PROGRESS" : task.status,
        assignedEmployees,
        assignedNames,
        completedAssigneesCount: isLabour ? (task.status === "COMPLETED" ? 1 : 0) : completedCount,
        totalAssigneesCount: isLabour ? (taskLabourList.length > 0 ? taskLabourList.length : 1) : assignedEmployees.length,
      },
      dailyUpdates,
      activityHistory: activityRes.results ?? [],
    });
  }
);

// ---------------------------------------------------------------------------
// Manage labour delegation independently of employee task assignments.
taskRoutes.on(["GET", "PUT"], "/:taskId/labour-assignments", async (context) => {
  await ensureTaskTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const taskId = context.req.param("taskId");
  const task = await context.env.DB.prepare(
    "SELECT id, project_id projectId, project_stage_id projectStageId, title, status, created_by createdBy, assigned_to_type assignedToType, assigned_employee_id assignedEmployeeId, assigned_labour_id assignedLabourId FROM project_tasks WHERE id = ?"
  ).bind(taskId).first<any>();
  if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
  await assertProjectAccess(context, task.projectId);
  if (task.status === "COMPLETED") throw new ApiError(409, "TASK_ALREADY_COMPLETED", "Completed tasks cannot be edited");
  const canManageAnyTask = isAdministrativeRole(user.role) || user.permissions.includes("tasks.complete");
  if (!canManageAnyTask) {
    const employee = await getAuthenticatedEmployee(context, user);
    const assignmentCount = await context.env.DB.prepare(
      "SELECT COUNT(*) count FROM project_task_assignments WHERE task_id = ?"
    ).bind(taskId).first<{ count: number }>();
    const assigned = employee.isEmployeeRecord && await context.env.DB.prepare(
      "SELECT 1 FROM project_task_assignments WHERE task_id = ? AND employee_id = ?"
    ).bind(taskId, employee.id).first();
    const isLegacyOwner = Number(assignmentCount?.count ?? 0) === 0 && (
      task.createdBy === user.id || (employee.isEmployeeRecord && task.assignedEmployeeId === employee.id)
    );
    if (!assigned && !isLegacyOwner) {
      throw new ApiError(403, "FORBIDDEN", "Only an assigned employee or administrator can manage labour assignments");
    }
  }
  const labourers = await context.env.DB.prepare(
    `SELECT DISTINCT l.id, l.name, lr.name roleName FROM labour_project_assignments lpa
     JOIN labours l ON l.id = lpa.labour_id LEFT JOIN labour_roles lr ON lr.id = l.role_id
     WHERE lpa.project_id = ? AND lpa.is_active = 1 AND l.status = 'ACTIVE' ORDER BY l.name`
  ).bind(task.projectId).all<any>();
  if (context.req.method === "GET") {
    const assigned = await context.env.DB.prepare("SELECT labour_id id FROM project_task_labour_assignments WHERE task_id = ?").bind(taskId).all<any>();
    const assignedIds = (assigned.results ?? []).map((row: any) => row.id);
    if (assignedIds.length === 0 && task.assignedLabourId) assignedIds.push(task.assignedLabourId);
    return context.json({ title: task.title, labourers: labourers.results ?? [], assignedIds });
  }
  await assertStageMutationAccess(context.env.DB, user, task.projectId, task.projectStageId);
  await assertProjectIsActive(context.env.DB, task.projectId);
  const body = await context.req.json().catch(() => null);
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  if (!title || title.length > 200) {
    throw new ApiError(422, "INVALID_TASK_TITLE", "Task title is required and must be 200 characters or fewer");
  }
  if (!Array.isArray(body?.labourIds) || body.labourIds.some((id: unknown) => typeof id !== "string")) {
    throw new ApiError(422, "INVALID_LABOUR_IDS", "Select valid labourers");
  }
  const ids = [...new Set<string>(body.labourIds)];
  const eligible = new Set((labourers.results ?? []).map((row: any) => row.id));
  if (ids.some((id) => !eligible.has(id))) throw new ApiError(422, "LABOUR_NOT_ASSIGNED_TO_PROJECT", "Selected labourers must be active and assigned to this project");
  if (task.assignedToType === "LABOUR" && ids.length === 0) {
    throw new ApiError(422, "LABOUR_REQUIRED", "A labour-assigned task must retain at least one labourer");
  }
  const updateTask = task.assignedToType === "LABOUR"
    ? context.env.DB.prepare("UPDATE project_tasks SET title = ?, assigned_labour_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(title, ids[0], taskId)
    : context.env.DB.prepare("UPDATE project_tasks SET title = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(title, taskId);
  await context.env.DB.batch([
    updateTask,
    context.env.DB.prepare("DELETE FROM project_task_labour_assignments WHERE task_id = ?").bind(taskId),
    ...ids.map((id) => context.env.DB.prepare("INSERT INTO project_task_labour_assignments (id, task_id, labour_id, assigned_by) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), taskId, id, user.id)),
  ]);
  return context.json({ title, assignedIds: ids });
});

// PATCH /api/tasks/:taskId
// Edit task details, status, or reassign employees
// ---------------------------------------------------------------------------
taskRoutes.patch(
  "/:taskId",
  requirePermission("tasks.edit"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const taskId = context.req.param("taskId");
    const user = context.get("user") as AuthUser;
    const body = await context.req.json();
    const data = updateTaskSchema.parse(body);

    const task = await context.env.DB.prepare(
      "SELECT id, project_id projectId, project_stage_id projectStageId, status, title, created_by createdBy, assigned_employee_id assignedEmployeeId FROM project_tasks WHERE id = ?"
    ).bind(taskId).first<any>();

    if (!task) {
      throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
    }

    await assertProjectAccess(context, task.projectId);
    await assertStageMutationAccess(context.env.DB, user, task.projectId, task.projectStageId);
    await assertProjectIsActive(context.env.DB, task.projectId);

    const canManageAnyTask = isAdministrativeRole(user.role) || user.permissions.includes("tasks.complete");
    if (!canManageAnyTask) {
      const employee = await getAuthenticatedEmployee(context, user);
      const assignmentCount = await context.env.DB.prepare(
        "SELECT COUNT(*) count FROM project_task_assignments WHERE task_id = ?"
      ).bind(taskId).first<{ count: number }>();
      const assigned = employee.isEmployeeRecord && await context.env.DB.prepare(
        "SELECT 1 FROM project_task_assignments WHERE task_id = ? AND employee_id = ?"
      ).bind(taskId, employee.id).first();
      const isLegacyOwner = Number(assignmentCount?.count ?? 0) === 0 && (
        task.createdBy === user.id || (employee.isEmployeeRecord && task.assignedEmployeeId === employee.id)
      );
      if (!assigned && !isLegacyOwner) {
        throw new ApiError(403, "NOT_ASSIGNED_TO_TASK", "You are not assigned to this task and cannot edit it.");
      }
    }

    const statements: any[] = [];

    // If reassigning employees
    if (data.employeeIds && data.employeeIds.length > 0) {
      const validAssignments = await context.env.DB.prepare(
        `SELECT employee_id employeeId FROM project_employee_assignments
         WHERE project_id = ? AND removed_at IS NULL AND employee_id IN(${data.employeeIds.map(() => "?").join(",")})`
      ).bind(task.projectId, ...data.employeeIds).all<any>();

      const validSet = new Set((validAssignments.results ?? []).map((r: any) => r.employeeId));
      const invalidIds = data.employeeIds.filter((id) => !validSet.has(id));

      if (invalidIds.length > 0) {
        throw new ApiError(
          422,
          "EMPLOYEE_NOT_ASSIGNED_TO_PROJECT",
          "One or more selected employees are not assigned to this project.",
        );
      }

      statements.push(
        context.env.DB.prepare("DELETE FROM project_task_assignments WHERE task_id = ?").bind(taskId)
      );

      for (const empId of data.employeeIds) {
        statements.push(
          context.env.DB.prepare(
            `INSERT INTO project_task_assignments(id, task_id, employee_id, assigned_by)
    VALUES(?, ?, ?, ?)`
          ).bind(crypto.randomUUID(), taskId, empId, user.id)
        );
      }
    }

    // Prepare updates to project_tasks
    const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
    const bindings: any[] = [];

    if (data.title !== undefined) {
      updates.push("title = ?");
      bindings.push(data.title);
    }
    if (data.description !== undefined) {
      updates.push("description = ?");
      bindings.push(data.description);
    }
    if (data.dueDate !== undefined) {
      updates.push("due_date = ?");
      bindings.push(data.dueDate);
    }
    if (data.priority !== undefined) {
      updates.push("priority = ?");
      bindings.push(data.priority);
    }
    if (data.status !== undefined) {
      if (task.status === "COMPLETED" && data.status !== "COMPLETED" && !canReopenTask(user)) {
        throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can reopen completed tasks.");
      }
      if (data.status === "COMPLETED" && task.status !== "COMPLETED") {
        await assertTaskHasPhotoEvidence(context.env.DB, taskId);
      }
      updates.push("status = ?");
      bindings.push(data.status);
      if (data.status === "COMPLETED") {
        updates.push("completed_at = CURRENT_TIMESTAMP");
        updates.push("completed_by = ?");
        bindings.push(user.id);
      } else {
        updates.push("completed_at = NULL");
        updates.push("completed_by = NULL");
      }
    }

    bindings.push(taskId);
    statements.push(
      context.env.DB.prepare(
        `UPDATE project_tasks SET ${updates.join(", ")} WHERE id = ? `
      ).bind(...bindings)
    );

    await context.env.DB.batch(statements);

    await logTaskActivity(
      context.env.DB,
      taskId,
      "TASK_EDITED",
      user.id,
      user.displayName,
      `Task details updated by ${user.displayName} `,
    );



    return context.json({ success: true, message: "Task updated successfully" });
  }
);

// ---------------------------------------------------------------------------
// POST /api/tasks/:taskId/complete
// Explicit completion action (supports per-employee & team completion)
// ---------------------------------------------------------------------------
taskRoutes.post(
  "/:taskId/complete",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const taskId = context.req.param("taskId");
    const user = context.get("user") as AuthUser;

    const task = await context.env.DB.prepare(
      `SELECT
        id,
        project_id projectId,
        project_stage_id projectStageId,
        status,
        title,
        created_by,
        COALESCE(assigned_to_type, 'EMPLOYEE') assignedToType,
        assigned_employee_id assignedEmployeeId,
        assigned_labour_id assignedLabourId
       FROM project_tasks WHERE id = ?`
    ).bind(taskId).first<any>();

    if (!task) {
      throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
    }

    await assertProjectAccess(context, task.projectId);
    await assertStageMutationAccess(context.env.DB, user, task.projectId, task.projectStageId);
    await assertProjectIsActive(context.env.DB, task.projectId);

    const emp = await getAuthenticatedEmployee(context, user);
    const isManager =
      isAdministrativeRole(user.role) ||
      user.permissions.includes("tasks.complete");

    const assignmentsRes = await context.env.DB.prepare(
        `SELECT pta.id, pta.employee_id employeeId, e.user_id userId, pta.completed_at completedAt, e.full_name fullName
         FROM project_task_assignments pta
         JOIN employees e ON e.id = pta.employee_id
         WHERE pta.task_id = ? `
      ).bind(taskId).all<any>();
    const assignments = assignmentsRes.results ?? [];
    const myAssignment = assignments.find(
        (a: any) =>
          a.employeeId === emp.id ||
          (user.employeeId && a.employeeId === user.employeeId) ||
          (a.userId && a.userId === user.id),
      );
    const isLegacyOwner = assignments.length === 0 && (
      task.created_by === user.id || task.assignedEmployeeId === emp.id || task.assignedEmployeeId === user.employeeId
    );
    if (!myAssignment && !isLegacyOwner && !isManager) {
      throw new ApiError(403, "NOT_ASSIGNED_TO_TASK", "You are not assigned to this task and cannot complete it.");
    }

    if (task.status === "COMPLETED") {
      throw new ApiError(409, "TASK_ALREADY_COMPLETED", "Task is already completed.");
    }

    await assertTaskHasPhotoEvidence(context.env.DB, taskId);

    // Atomically transition shared task status from active -> COMPLETED
    const taskUpdate = await context.env.DB.prepare(
      `UPDATE project_tasks
       SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP, completed_by = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status != 'COMPLETED'`
    ).bind(user.id, taskId).run();

    if (!taskUpdate.meta?.changes) {
      throw new ApiError(409, "TASK_ALREADY_COMPLETED", "Task is already completed.");
    }

    await context.env.DB.prepare(
        `UPDATE project_task_assignments
         SET completed_at = CURRENT_TIMESTAMP, completed_by = ?
         WHERE task_id = ? AND completed_at IS NULL`
      ).bind(user.id, taskId).run();

    const completedByName = emp.fullName || user.displayName;
    await logTaskActivity(
      context.env.DB,
      taskId,
      "TASK_COMPLETED",
      user.id,
      completedByName,
      `Task marked Completed by ${completedByName}`,
    );

    const allCompletedNow = true;
    const completedCount = assignments.length || 1;
    const totalCount = assignments.length || 1;

    // Notify task creator and project managers of task progress / completion
    const projRow = await context.env.DB.prepare(
      "SELECT name FROM projects WHERE id = ?"
    ).bind(task.projectId).first<any>();
    const projectName = projRow?.name || "Project";

    if (task.created_by && task.created_by !== user.id) {
      await createNotification(context.env.DB, {
        userId: task.created_by,
        projectId: task.projectId,
        type: "TASK_COMPLETED",
        title: `Task Completed: ${task.title} `,
        message: `${emp.fullName || user.displayName} completed work on task "${task.title}" in ${projectName}.`,
        targetPath: `/update-task?taskId=${taskId}`,
        dedupeKey: `task_comp_${taskId}_${emp.id}`,
      });
    }

    return context.json({
      id: taskId,
      status: "COMPLETED",
      isFullyCompleted: true,
      completedCount,
      totalCount,
      completedByName,
      message: "Task completed successfully",
    });
  }
);

// ---------------------------------------------------------------------------
// POST /api/tasks/:taskId/reopen
// Reopen a completed task with mandatory or optional reason
// ---------------------------------------------------------------------------
function canReopenTask(user: AuthUser) {
  return isAdministrativeRole(user.role) && user.permissions.includes("tasks.edit");
}

taskRoutes.post(
  "/:taskId/reopen",
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const taskId = context.req.param("taskId");
    const user = context.get("user") as AuthUser;

    if (!canReopenTask(user)) {
      throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can reopen completed tasks.");
    }

    const task = await context.env.DB.prepare(
      "SELECT id, project_id projectId, status, title, assigned_employee_id assignedEmployeeId FROM project_tasks WHERE id = ?"
    ).bind(taskId).first<any>();

    if (!task) {
      throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
    }

    await assertProjectAccess(context, task.projectId);
    await assertProjectIsActive(context.env.DB, task.projectId);
    if (task.status !== "COMPLETED") {
      throw new ApiError(409, "TASK_NOT_COMPLETED", "Only completed tasks can be reopened.");
    }

    let body: any = {};
    try {
      body = await context.req.json();
    } catch { }

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";

    // Reset task status to IN_PROGRESS, record reopened fields, reset assignments
    await context.env.DB.batch([
      context.env.DB.prepare(
        `UPDATE project_tasks
         SET status = 'IN_PROGRESS',
      due_date = ?,
      completed_at = NULL,
      completed_by = NULL,
      reopened_at = CURRENT_TIMESTAMP,
      reopened_by = ?,
      reopened_reason = ?,
      updated_at = CURRENT_TIMESTAMP
         WHERE id = ? `
      ).bind(getKolkataTodayIso(), user.id, reason, taskId),
      context.env.DB.prepare(
        `UPDATE project_task_assignments
         SET completed_at = NULL, completed_by = NULL
         WHERE task_id = ? `
      ).bind(taskId),
    ]);

    await logTaskActivity(
      context.env.DB,
      taskId,
      "REOPENED",
      user.id,
      user.displayName,
      `Task reopened by ${user.displayName}${reason ? `: "${reason}"` : ""} `,
    );

    // Notify assigned employees
    const asgns = await context.env.DB.prepare(
      "SELECT employee_id FROM project_task_assignments WHERE task_id = ?"
    ).bind(taskId).all<any>();
    const projRow = await context.env.DB.prepare(
      "SELECT name FROM projects WHERE id = ?"
    ).bind(task.projectId).first<any>();
    const projectName = projRow?.name || "Project";

    const assigneeIds = new Set<string>((asgns.results ?? []).map((a: any) => a.employee_id));
    if (task.assignedEmployeeId) assigneeIds.add(task.assignedEmployeeId);
    for (const employeeId of assigneeIds) {
      const uId = await getEmployeeUserId(context.env.DB, employeeId);
      if (uId && uId !== user.id) {
        await createNotification(context.env.DB, {
          userId: uId,
          projectId: task.projectId,
          type: "TASK_REOPENED",
          title: `Task Reopened: ${task.title} `,
          message: `Task "${task.title}" in ${projectName} was reopened by ${user.displayName}.${reason ? ` Reason: ${reason}` : ""} `,
          targetPath: `/projects/${task.projectId}?tab=stages`,
          dedupeKey: `task_reop_${taskId}_${employeeId}`,
        });
      }
    }

    return context.json({
      id: taskId,
      status: "IN_PROGRESS",
      message: "Task reopened successfully",
    });
  }
);

// ---------------------------------------------------------------------------
// DELETE /api/tasks/:taskId
// Administrators may remove only incomplete tasks.
// ---------------------------------------------------------------------------
taskRoutes.delete(
  "/:taskId",
  requirePermission("tasks.edit"),
  async (context) => {
    await ensureTaskTables(context.env.DB);
    const taskId = context.req.param("taskId");
    const user = context.get("user") as AuthUser;
    if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN" && user.role !== "OWNER") {
      throw new ApiError(403, "FORBIDDEN", "Only administrators can delete tasks.");
    }

    const task = await context.env.DB.prepare(
      "SELECT id, project_id projectId, status FROM project_tasks WHERE id=?",
    ).bind(taskId).first<any>();
    if (!task) throw new ApiError(404, "TASK_NOT_FOUND", "Task not found");
    await assertProjectAccess(context, task.projectId);
    await assertProjectIsActive(context.env.DB, task.projectId);
    if (task.status === "COMPLETED") {
      throw new ApiError(409, "COMPLETED_TASK_DELETE_FORBIDDEN", "Completed tasks must be reopened instead of deleted.");
    }

    await context.env.DB.batch([
      context.env.DB.prepare("DELETE FROM daily_task_photos WHERE daily_task_id IN (SELECT id FROM daily_task_updates WHERE task_id=?)").bind(taskId),
      context.env.DB.prepare("DELETE FROM daily_task_updates WHERE task_id=?").bind(taskId),
      context.env.DB.prepare("DELETE FROM project_task_assignments WHERE task_id=?").bind(taskId),
      context.env.DB.prepare("DELETE FROM project_task_labour_assignments WHERE task_id=?").bind(taskId),
      context.env.DB.prepare("DELETE FROM task_activity_logs WHERE task_id=?").bind(taskId),
      context.env.DB.prepare("DELETE FROM project_tasks WHERE id=? AND status!='COMPLETED'").bind(taskId),
    ]);
    return context.json({ id: taskId, deleted: true });
  },
);

/**
 * Ensure at least one photo evidence record exists for the task before allowing completion.
 */
async function assertTaskHasPhotoEvidence(
  db: D1Database,
  taskId: string,
): Promise<void> {
  const existingPhoto = await db
    .prepare(
      `SELECT p.id
       FROM daily_task_photos p
       JOIN daily_task_updates u ON u.id = p.daily_task_id
       WHERE u.task_id = ?
       LIMIT 1`,
    )
    .bind(taskId)
    .first<{ id: string }>();
  if (!existingPhoto) {
    throw new ApiError(
      422,
      "PHOTO_REQUIRED",
      "At least one photograph is required as evidence before completing this task.",
    );
  }
}

/**
 * Return authoritative incomplete regular tasks for a project stage.
 * Historical carried-forward views are computed on read and never stored as duplicate rows.
 */
export async function getIncompleteStageTasks(
  db: D1Database,
  projectId: string,
  stageId: string,
): Promise<Array<{ id: string; title: string; status: string }>> {
  await ensureTaskTables(db);
  const res = await db
    .prepare(
      `SELECT id, title, status
       FROM project_tasks
       WHERE project_id = ? AND project_stage_id = ? AND status != 'COMPLETED'
       ORDER BY created_at ASC`,
    )
    .bind(projectId, stageId)
    .all<{ id: string; title: string; status: string }>();
  return res.results ?? [];
}

/**
 * Throw 409 STAGE_TASKS_PENDING if any regular task in the stage is not COMPLETED.
 */
export async function assertNoIncompleteStageTasks(
  db: D1Database,
  projectId: string,
  stageId: string,
): Promise<void> {
  const incomplete = await getIncompleteStageTasks(db, projectId, stageId);
  if (incomplete.length > 0) {
    const previewTitles = incomplete
      .slice(0, 5)
      .map((t) => t.title)
      .join(", ");
    const suffix =
      incomplete.length > 5 ? `, and ${incomplete.length - 5} more` : "";
    throw new ApiError(
      409,
      "STAGE_TASKS_PENDING",
      `Complete all pending tasks before requesting stage completion. (${incomplete.length} incomplete task${incomplete.length === 1 ? "" : "s"}: ${previewTitles}${suffix})`,
      {
        incompleteCount: incomplete.length,
        incompleteTasks: incomplete.map((t) => ({
          id: t.id,
          title: t.title,
          status: t.status,
        })),
      },
    );
  }
}
