import { assertStageMutationAccess, legacyStageAssignmentSql, stageAssignmentSql } from "../lib/project-stage-access";
import { currentEmployeeFundingAccount, hasCommonEmployeeWallets, requireEmployeeWallet } from "../services/employee-wallet.service";
import { assertFinancialProject, decideLinkedPayment, linkedPaymentForTransfer, originalReceipt, paymentRetry, projectRequestCapacitySql, receiptDuplicateQuery } from "../services/payment-safety.service";
import { hasLabourFines } from "../services/labour-fines.service";
import { hasLabourWageAllocations } from "../services/labour-wage-settlement.service";
import { companyWalletAccountId, prepareCompanyWalletCollection, requireCompanyWallet, requireCompanyWalletFunds, readCompanyWallet, operationalWalletMode, requireOperationalWalletActor, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { hasWorkspaceModule, type ErpModuleId } from "@tavattam/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  addDaysToIso,
  calculateDateRange,
  dateRangePresetSchema,
  decisionSchema,
  expenseCreateSchema,
  walletExpenseCreateSchema,
  formatDateIso,
  getCategoryDisplayName,
  getKolkataDateParts,
  paymentDecisionSchema,
  paymentRequestDecisionSchema,
  paymentRequestSchema,
  paymentSubmissionSchema,
  projectCreateSchema,
  projectUpdateSchema,
  reversalSchema,
  rupeesToPaise,
  formatCurrencyInr,
  formatInr,
  stageCompletionSchema,
  subStageCompletionSchema,
  transferCreateSchema,
  type DateRangePreset,
} from "@tavattam/shared";
import { generateTemporaryPassword, hashPassword, makeCode, sha256 } from "../lib/crypto";
import { createNotification, createNotifications, getAdminUserIds, getEmployeeUserId, getProjectClientUserIds } from "../lib/notifications";
import { ApiError, jsonObject, parseJson } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { isAdministrativeRole } from "../lib/permissions";
import { writeSecurityAudit } from "../lib/security-audit";
import { assertNoIncompleteStageTasks } from "./tasks";
import {
  assertActiveProjectAssignment,
  assertProjectAccess,
  hasModulePermission,
  requirePermission,
  requireRole,
} from "../middleware/auth";
import { FinancialReportsService } from "../services/financial-reports.service";
import { createPasswordResetToken } from "../services/password-reset.service";
import { getActivePlan, requirePlanFeature } from "../services/plan-validator.service";
import {
  getClientPortalCapabilities,
  prepareNewClientPermissionStatements,
  requireClientPortalPermission,
  resolveDesignatedProjectClientPermissions,
  resolveClientPortalPermission,
  resolveClientPortalPermissions,
} from "../services/client-portal-permissions.service";
import { activateProject } from "../services/project-activation.service";
import { ensureTaskTables } from "./tasks";
import type { AppBindings, AuthUser } from "../types";

export const projectRoutes = new Hono<AppBindings>();

const reworkAllowedProject = "status NOT IN ('DRAFT','AWAITING_CLIENT_APPROVAL','COMPLETED','CANCELLED')";
const reworkCycleSql = (submission: string) => `NOT EXISTS (
  SELECT 1 FROM activity_logs a, json_each(a.after_json, '$.previousSubmissionIds') previous
  WHERE a.project_id = ${submission}.project_id AND a.target_id = ${submission}.project_stage_id
    AND a.action_type = 'PROJECT_STAGE_REWORKED' AND previous.value = ${submission}.id
)`;
const clientProjectDetailsSql = `COALESCE(
  (SELECT o.enabled FROM project_client_permission_overrides o
   WHERE o.project_id=p.id AND o.client_id=scope.client_id AND o.permission_key='project_details'),
  (SELECT d.enabled FROM client_portal_permissions d
   WHERE d.client_id=scope.client_id AND d.permission_key='project_details'), 1
)=1`;

async function hasClientPortalPermissionTables(db: D1Database): Promise<boolean> {
  const row = await db.prepare(
    "SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name IN ('client_portal_permissions','project_client_permission_overrides')",
  ).first<{ count: number }>();
  const count = Number(row?.count ?? 0);
  if (count === 1) throw new ApiError(503, "CLIENT_PERMISSION_SCHEMA_INCOMPLETE", "Client permission storage is incomplete");
  return count === 2;
}

projectRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");

  if (!["GET", "HEAD", "OPTIONS"].includes(context.req.method)) {
    const projectSubroute = context.req.path.match(/\/projects\/([^/]+)\/.+/);
    const projectId = projectSubroute?.[1];
    if (projectId && projectId !== "drafts") {
      const project = await context.env.DB.prepare(
        "SELECT status FROM projects WHERE id = ?",
      ).bind(projectId).first<{ status: string }>();
      if (project?.status === "INACTIVE") {
        throw new ApiError(
          409,
          "PROJECT_INACTIVE",
          "New operational activity is disabled while this project is inactive.",
        );
      }
    }
  }

  if (user.role === "CLIENT") return await next();

  if (/\/projects\/[^/]+\/gallery(?:\/|$)/.test(context.req.path)) {
    if (!hasWorkspaceModule(user, "gallery")) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "Gallery access is required.");
    }
    return await next();
  }

  const isApprovalDecision = context.req.method !== "GET" &&
    /\/projects\/[^/]+\/(?:admin-approve|approve-by-admin|approvals\/[^/]+\/decision)\/?$/.test(context.req.path);
  if (isApprovalDecision) {
    if (!hasWorkspaceModule(user, "approvals")) throw new ApiError(403, "MODULE_ACCESS_DENIED", "Approvals access is required.");
    if (user.modules?.includes("approvals")) return await next();
  }

  const isListProjects =
    context.req.method === "GET" &&
    (context.req.path === "/" ||
      context.req.path === "" ||
      context.req.path === "/api/projects" ||
      context.req.path === "/api/projects/");
  if (isListProjects) {
    if (
      hasModulePermission(user, "projects") ||
      hasModulePermission(user, "labour_management") ||
      hasModulePermission(user, "labour_attendance") ||
      hasModulePermission(user, "money_management") ||
      hasModulePermission(user, "financial_reports") ||
      hasModulePermission(user, "update_task") ||
      (["gallery", "labour_register", "labour_records", "labour_payments"] as const).some((id) => hasWorkspaceModule(user, id))
    ) {
      return await next();
    }
  }

  const isAttendanceOrLabourSubroute =
    context.req.path.includes("attendance") ||
    context.req.path.includes("labour");
  if (
    isAttendanceOrLabourSubroute &&
    (hasModulePermission(user, "labour_attendance") ||
      hasModulePermission(user, "labour_management") ||
      (["labour_register", "labour_records", "labour_payments"] as const).some((id) => hasWorkspaceModule(user, id)))
  ) {
    return await next();
  }

  if (!hasModulePermission(user, "projects")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
  }
  await next();
});
async function ensureProjectDraftsTable(db: D1Database): Promise<void> {
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS project_drafts (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT DEFAULT 'Untitled Project' NOT NULL,
        project_code TEXT NOT NULL,
        step INTEGER DEFAULT 0 NOT NULL,
        form_data TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL
      )
    `).run();
  } catch {
    // Non-fatal if already exists
  }
}

projectRoutes.get("/clients", requirePermission("projects.create"), async (context) => {
  const clients = await context.env.DB.prepare(
    `SELECT c.id, c.client_code AS clientCode, c.full_name AS fullName, c.email, c.contact_number AS contactNumber, c.user_id AS userId
     FROM clients c
     ORDER BY c.full_name`
  ).all<any>();
  return context.json({ items: clients.results ?? [] });
});

projectRoutes.get("/drafts", requirePermission("projects.read"), async (context) => {
  await ensureProjectDraftsTable(context.env.DB);
  const drafts = await context.env.DB.prepare(
    `SELECT d.*, u.display_name AS created_by_name
     FROM project_drafts d
     LEFT JOIN users u ON u.id = d.created_by
     ORDER BY d.updated_at DESC`
  ).all<any>();
  const items = (drafts.results ?? []).map((d) => {
    let formData = {};
    try { formData = JSON.parse(d.form_data); } catch { }
    return {
      id: d.id,
      name: d.name,
      projectCode: d.project_code,
      step: d.step,
      formData,
      createdBy: d.created_by,
      createdByName: d.created_by_name,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    };
  });
  return context.json({ items });
});

projectRoutes.get("/drafts/:draftId", requirePermission("projects.read"), async (context) => {
  await ensureProjectDraftsTable(context.env.DB);
  const draftId = context.req.param("draftId");
  const draft = await context.env.DB.prepare(
    `SELECT * FROM project_drafts WHERE id = ? LIMIT 1`
  ).bind(draftId).first<any>();
  if (!draft) throw new ApiError(404, "DRAFT_NOT_FOUND", "Project draft not found");
  let formData = {};
  try { formData = JSON.parse(draft.form_data); } catch { }
  return context.json({
    draft: {
      id: draft.id,
      name: draft.name,
      projectCode: draft.project_code,
      step: draft.step,
      formData,
      createdBy: draft.created_by,
      createdAt: draft.created_at,
      updatedAt: draft.updated_at,
    },
  });
});

projectRoutes.post("/drafts", requirePermission("projects.create"), async (context) => {
  await ensureProjectDraftsTable(context.env.DB);
  const user = context.get("user");
  const body = (await context.req.json().catch(() => ({}))) as { step?: number; formData?: any; name?: string };
  const draftId = crypto.randomUUID();
  const formData = body.formData || {};
  const name = (formData.name || body.name || "").trim() || "Untitled Project";
  const step = Number(body.step) || 0;
  const projectCode = makeCode("TAV-DRAFT", name, draftId);

  await context.env.DB.prepare(
    `INSERT INTO project_drafts (id, name, project_code, step, form_data, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
  ).bind(draftId, name, projectCode, step, JSON.stringify(formData), user.id).run();

  return context.json({ id: draftId, message: "Draft saved successfully" }, 201);
});

projectRoutes.put("/drafts/:draftId", requirePermission("projects.create"), async (context) => {
  await ensureProjectDraftsTable(context.env.DB);
  const draftId = context.req.param("draftId");
  const body = (await context.req.json().catch(() => ({}))) as { step?: number; formData?: any; name?: string };
  const existing = await context.env.DB.prepare(
    "SELECT id FROM project_drafts WHERE id = ? LIMIT 1"
  ).bind(draftId).first<{ id: string }>();
  if (!existing) throw new ApiError(404, "DRAFT_NOT_FOUND", "Project draft not found");

  const formData = body.formData || {};
  const name = (formData.name || body.name || "").trim() || "Untitled Project";
  const step = Number(body.step) || 0;

  await context.env.DB.prepare(
    `UPDATE project_drafts
     SET name = ?, step = ?, form_data = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?`
  ).bind(name, step, JSON.stringify(formData), draftId).run();

  return context.json({ id: draftId, message: "Draft saved successfully" });
});

function canDeleteProjectDraft(user: AuthUser, creatorId: string) {
  return user.role !== "CLIENT" &&
    (user.role === "SUPER_ADMIN" || user.permissions.includes("projects.update")) &&
    (isAdministrativeRole(user.role) || user.id === creatorId);
}

projectRoutes.delete("/drafts/:draftId", async (context) => {
  const user = context.get("user");
  if (!canDeleteProjectDraft(user, user.id)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete drafts");
  }
  await ensureProjectDraftsTable(context.env.DB);
  const draftId = context.req.param("draftId");
  const deleted = await context.env.DB.prepare(
    "DELETE FROM project_drafts WHERE id = ? AND (? OR created_by = ?) RETURNING id",
  ).bind(draftId, Number(isAdministrativeRole(user.role)), user.id).first<{ id: string }>();
  if (!deleted) throw new ApiError(404, "DRAFT_NOT_FOUND", "Project draft not found");
  return context.json({ success: true, message: "Draft deleted successfully" });
});

projectRoutes.get("/types", async (context) => {
  const types = await context.env.DB.prepare(
    "SELECT id, name, code, description FROM project_types WHERE is_active = 1 ORDER BY name",
  ).all<any>();

  const items = (types.results ?? []).map((t) => ({
    ...t,
    stages: [],
    stageTemplateIds: [],
  }));

  return context.json({ items });
});

export async function handleClientDashboard(context: Context<AppBindings>) {
  const user = context.get("user");
  if (user.role !== "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Only client accounts can access the client dashboard");
  }

  if (!user.clientId) {
    return context.json({
      projectSummary: {
        totalProjects: 0,
        activeProjects: 0,
        completedProjects: 0,
        awaitingApprovalProjects: 0,
      },
      financialSummary: {
        totalApprovedContractValuePaise: 0,
        totalConfirmedPaidPaise: 0,
        outstandingContractualPaise: 0,
        pendingPaymentRequestsCount: 0,
        pendingPaymentRequestsPaise: 0,
      },
      projects: [],
      pendingActions: [],
      recentPayments: [],
    });
  }

  const projectsRows = await context.env.DB.prepare(`
    SELECT
      p.id,
      p.project_code AS projectCode,
      p.name,
      p.project_type AS projectType,
      p.address,
      p.status,
      p.agreed_value_paise AS agreedValuePaise,
      p.expected_start_date AS expectedStartDate,
      p.expected_completion_date AS expectedCompletionDate,
      p.created_at AS createdAt,
      EXISTS(SELECT 1 FROM activity_logs a WHERE a.project_id=p.id AND a.target_id=p.id AND a.action_type='PROJECT_ADMIN_APPROVED') AS adminApproved
    FROM projects p
    JOIN project_clients pc ON pc.project_id = p.id AND pc.client_id = ?
    WHERE p.status != 'DRAFT'
    ORDER BY p.created_at DESC
  `).bind(user.clientId).all<any>();

  const capabilityEntries = await Promise.all((projectsRows.results ?? []).map(async (project: any) => [
    project.id,
    await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId!, projectId: project.id }),
  ] as const));
  const capabilitiesByProject = new Map(capabilityEntries);
  const projectsList = (projectsRows.results ?? []).filter((project: any) => capabilitiesByProject.get(project.id)?.project_details.enabled);
  const projectIds = projectsList.map((p) => p.id);

  if (projectIds.length === 0) {
    return context.json({
      projectSummary: {
        totalProjects: 0,
        activeProjects: 0,
        completedProjects: 0,
        awaitingApprovalProjects: 0,
      },
      financialSummary: {
        totalApprovedContractValuePaise: 0,
        totalConfirmedPaidPaise: 0,
        outstandingContractualPaise: 0,
        pendingPaymentRequestsCount: 0,
        pendingPaymentRequestsPaise: 0,
      },
      projects: [],
      pendingActions: [],
      recentPayments: [],
    });
  }

  const stagesCounts = await context.env.DB.prepare(`
    SELECT
      project_id AS projectId,
      COUNT(*) AS totalStages,
      COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) AS completedStages
    FROM project_stages
    WHERE project_id IN (SELECT project_id FROM project_clients WHERE client_id = ?)
    GROUP BY project_id
  `).bind(user.clientId).all<{ projectId: string; totalStages: number; completedStages: number }>();

  const stageMap = new Map<string, { totalStages: number; completedStages: number }>();
  for (const row of stagesCounts.results ?? []) {
    stageMap.set(row.projectId, {
      totalStages: Number(row.totalStages || 0),
      completedStages: Number(row.completedStages || 0),
    });
  }

  const confirmedRows = await context.env.DB.prepare(`
    SELECT
      project_id AS projectId,
      SUM(amount_paise) AS totalConfirmedPaise
    FROM client_payment_submissions
    WHERE status = 'CONFIRMED'
      AND project_id IN (SELECT project_id FROM project_clients WHERE client_id = ?)
    GROUP BY project_id
  `).bind(user.clientId).all<{ projectId: string; totalConfirmedPaise: number }>();

  const confirmedMap = new Map<string, number>();
  for (const row of confirmedRows.results ?? []) {
    confirmedMap.set(row.projectId, Number(row.totalConfirmedPaise || 0));
  }

  const pendingRequestsRows = await context.env.DB.prepare(`
    SELECT
      pr.id,
      pr.project_id AS projectId,
      pr.amount_paise AS amountPaise,
      COALESCE(pr.fulfilled_amount_paise, 0) AS fulfilledAmountPaise,
      pr.purpose,
      pr.status,
      COALESCE(pr.due_date, pr.created_at) AS date,
      pr.created_at AS createdAt,
      p.name AS projectName,
      p.project_code AS projectCode
    FROM payment_requests pr
    JOIN projects p ON p.id = pr.project_id
    WHERE pr.target_role = 'CLIENT'
      AND pr.status IN ('PENDING', 'PARTIALLY_FULFILLED')
      AND pr.project_id IN (SELECT project_id FROM project_clients WHERE client_id = ?)
    ORDER BY pr.created_at DESC
  `).bind(user.clientId).all<any>();

  const pendingRequests = (pendingRequestsRows.results ?? []).filter((request: any) =>
    capabilitiesByProject.get(request.projectId)?.view_payment_requests.enabled);
  let pendingRequestsCount = pendingRequests.length;
  let pendingRequestsPaise = 0;
  for (const req of pendingRequests) {
    const unfulfilled = Math.max(0, Number(req.amountPaise) - Number(req.fulfilledAmountPaise));
    pendingRequestsPaise += unfulfilled;
  }

  const recentSubmissions = await context.env.DB.prepare(`
    SELECT
      cps.id,
      cps.project_id AS projectId,
      cps.amount_paise AS amountPaise,
      cps.payment_date AS date,
      cps.status,
      cps.notes,
      cps.created_at AS createdAt,
      p.name AS projectName,
      p.project_code AS projectCode
    FROM client_payment_submissions cps
    JOIN projects p ON p.id = cps.project_id
    WHERE cps.client_id = ?
    ORDER BY cps.created_at DESC
    LIMIT 10
  `).bind(user.clientId).all<any>();

  const approvalRequestsRows = await context.env.DB.prepare(`
    SELECT
      ar.id,
      ar.project_id AS projectId,
      ar.type,
      ar.status,
      ar.notes,
      ar.created_at AS createdAt,
      p.name AS projectName,
      p.project_code AS projectCode,
      d.title AS documentTitle
    FROM approval_requests ar
    JOIN projects p ON p.id = ar.project_id
    LEFT JOIN document_versions dv ON dv.id = ar.document_version_id
    LEFT JOIN project_documents d ON d.id = dv.document_id
    WHERE ar.assigned_approver_id = ?
      AND ar.status = 'PENDING'
      AND p.status != 'DRAFT'
      AND EXISTS (SELECT 1 FROM project_clients pc WHERE pc.project_id = p.id AND pc.client_id = ?)
    ORDER BY ar.created_at DESC
  `).bind(user.id, user.clientId).all<any>();

  const approvalRequests = (approvalRequestsRows.results ?? []).filter((request: any) =>
    request.type === "INITIAL_PROJECT_APPROVAL" && !request.documentTitle &&
    capabilitiesByProject.get(request.projectId)?.project_approval.enabled);

  const pendingActions: Array<{
    id: string;
    actionType: "PROJECT_APPROVAL" | "PAYMENT_REQUEST" | "APPROVAL_REQUEST";
    projectId: string;
    projectCode: string;
    projectName: string;
    title: string;
    description: string;
    amountPaise: number | null;
    date: string;
    status: string;
    targetId?: string;
  }> = [];

  for (const p of projectsList) {
    if (p.status === "AWAITING_CLIENT_APPROVAL" && capabilitiesByProject.get(p.id)?.project_approval.enabled) {
      pendingActions.push({
        id: `proj-appr-${p.id}`,
        actionType: "PROJECT_APPROVAL",
        projectId: p.id,
        projectCode: p.projectCode,
        projectName: p.name,
        title: `Project Approval: ${p.name}`,
        description: "Review agreed budget and approve project to activate construction stages.",
        amountPaise: capabilitiesByProject.get(p.id)?.financial_summary.enabled ? Number(p.agreedValuePaise || 0) : null,
        date: p.createdAt,
        status: "AWAITING_CLIENT_APPROVAL",
        targetId: p.id,
      });
    }
  }

  for (const pr of pendingRequests) {
    const unfulfilled = Math.max(0, Number(pr.amountPaise) - Number(pr.fulfilledAmountPaise));
    pendingActions.push({
      id: `pay-req-${pr.id}`,
      actionType: "PAYMENT_REQUEST",
      projectId: pr.projectId,
      projectCode: pr.projectCode,
      projectName: pr.projectName,
      title: `Payment Request: ${pr.purpose || "Payment Required"}`,
      description: pr.purpose ? `${pr.purpose} — Pending payment` : "Client payment request awaiting payment submission.",
      amountPaise: unfulfilled,
      date: pr.date,
      status: pr.status,
      targetId: pr.id,
    });
  }

  for (const ar of approvalRequests) {
    pendingActions.push({
      id: `appr-req-${ar.id}`,
      actionType: "APPROVAL_REQUEST",
      projectId: ar.projectId,
      projectCode: ar.projectCode,
      projectName: ar.projectName,
      title: ar.documentTitle ? `Review & Approve: ${ar.documentTitle}` : `Review Request: ${String(ar.type || "").replaceAll("_", " ")}`,
      description: ar.notes || "Awaiting your review and approval.",
      amountPaise: null,
      date: ar.createdAt,
      status: ar.status,
      targetId: ar.id,
    });
  }

  pendingActions.sort((a, b) => (b.date > a.date ? 1 : -1));

  const combinedActivity = [
    ...(recentSubmissions.results ?? []).filter((s: any) => capabilitiesByProject.get(s.projectId)?.payment_history.enabled).map((s: any) => ({
      id: s.id,
      projectId: s.projectId,
      projectName: s.projectName,
      projectCode: s.projectCode,
      amountPaise: Number(s.amountPaise),
      date: s.date,
      status: s.status,
      activityType: "SUBMISSION" as const,
      description: s.notes || "Client Payment Submission",
      createdAt: s.createdAt,
    })),
    ...pendingRequests.map((r: any) => ({
      id: r.id,
      projectId: r.projectId,
      projectName: r.projectName,
      projectCode: r.projectCode,
      amountPaise: Math.max(0, Number(r.amountPaise) - Number(r.fulfilledAmountPaise)),
      date: r.date,
      status: r.status,
      activityType: "REQUEST" as const,
      description: r.purpose || "Payment Request",
      createdAt: r.createdAt,
    })),
  ].sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1)).slice(0, 10);

  let totalContractValuePaise = 0;
  let totalConfirmedPaidPaise = 0;
  let outstandingContractualPaise = 0;
  let activeProjectsCount = 0;
  let completedProjectsCount = 0;
  let awaitingApprovalCount = 0;

  const projectsOverview = projectsList.map((p: any) => {
    const capabilities = capabilitiesByProject.get(p.id)!;
    const agreedValue = Number(p.agreedValuePaise || 0);
    const confirmedPaid = confirmedMap.get(p.id) || 0;
    const stages = stageMap.get(p.id) || { totalStages: 0, completedStages: 0 };
    const progressPercent = stages.totalStages > 0
      ? Math.round((stages.completedStages / stages.totalStages) * 100)
      : 0;

    if (capabilities.financial_summary.enabled) {
      totalContractValuePaise += agreedValue;
      totalConfirmedPaidPaise += confirmedPaid;
    }

    if (capabilities.outstanding_payments.enabled) outstandingContractualPaise += Math.max(0, agreedValue - confirmedPaid);

    if (p.status === "COMPLETED") {
      completedProjectsCount++;
    } else if (p.status === "AWAITING_CLIENT_APPROVAL") {
      awaitingApprovalCount++;
    } else if (["ACTIVE", "APPROVED", "IN_PROGRESS"].includes(p.status)) {
      activeProjectsCount++;
    }

    return {
      id: p.id,
      projectCode: p.projectCode,
      name: p.name,
      projectType: p.projectType,
      address: p.address,
      status: p.status,
      ...(capabilities.project_progress.enabled ? { totalStages: stages.totalStages, completedStages: stages.completedStages, progressPercent } : {}),
      ...(capabilities.financial_summary.enabled ? { agreedValuePaise: agreedValue, confirmedPaidPaise: confirmedPaid } : {}),
      capabilities: Object.fromEntries(Object.entries(capabilities).map(([key, value]) => [key, value.enabled])),
    };
  });

  const progressProjects = projectsOverview.filter((project: any) => capabilitiesByProject.get(project.id)?.project_progress.enabled);
  const totalStagesCount = progressProjects.reduce((sum: number, project: any) => sum + Number(project.totalStages || 0), 0);
  const completedStagesCount = progressProjects.reduce((sum: number, project: any) => sum + Number(project.completedStages || 0), 0);
  const stageProgressPercent = totalStagesCount > 0 ? Math.round((completedStagesCount * 100) / totalStagesCount) : 0;

  const recentlyApprovedRows = await context.env.DB.prepare(`
    SELECT
      ps.id,
      ps.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      ps.name_snapshot AS stageName,
      ps.completed_at AS completedAt
    FROM project_stages ps
    JOIN projects p ON p.id = ps.project_id
    WHERE ps.project_id IN (SELECT project_id FROM project_clients WHERE client_id = ?)
      AND (ps.status = 'COMPLETED' OR EXISTS (
        SELECT 1 FROM stage_completion_submissions s
        WHERE s.project_id = ps.project_id AND s.project_stage_id = ps.id AND s.status = 'APPROVED'
          AND ${reworkCycleSql("s")}
      ))
    ORDER BY ps.completed_at DESC
    LIMIT 10
  `).bind(user.clientId).all().catch(() => ({ results: [] }));

  const recentStagesWithPhotos = await Promise.all(((recentlyApprovedRows.results ?? []) as any[])
    .filter((st: any) => capabilitiesByProject.get(st.projectId)?.stage_progress.enabled)
    .map(async (st: any) => {
    const canViewGallery = Boolean(capabilitiesByProject.get(st.projectId)?.gallery_images.enabled);
    const sub = await context.env.DB.prepare(
      `SELECT s.reviewed_at AS approvalDate, s.actual_completion_date AS completionDate,
              pss.name_snapshot AS subStageName
       FROM stage_completion_submissions s
       LEFT JOIN project_sub_stages pss ON pss.id = s.project_sub_stage_id
       WHERE s.project_stage_id = ? AND s.status = 'APPROVED' AND ${reworkCycleSql("s")}
       ORDER BY s.reviewed_at DESC LIMIT 1`
    ).bind(st.id).first<any>().catch(() => null);

    const progressPhotos = await context.env.DB.prepare(
      `SELECT id, file_name AS fileName, content_type AS contentType, size_bytes AS sizeBytes
       FROM stage_progress_photos spp
       WHERE project_stage_id = ? AND project_id = ? AND ${clientStagePhotoVisibility}
       ORDER BY created_at ASC`
    ).bind(st.id, st.projectId).all<any>().catch(() => ({ results: [] }));

    const legacyEvidence = await context.env.DB.prepare(
      `SELECT e.id, e.file_name AS fileName, e.content_type AS contentType, e.size_bytes AS sizeBytes
       FROM stage_completion_evidence e
       JOIN stage_completion_submissions s ON s.id = e.submission_id
       WHERE s.project_stage_id = ? AND s.project_id = ? AND e.project_id = s.project_id AND s.status = 'APPROVED'
         AND ${reworkCycleSql("s")}
       ORDER BY e.created_at ASC`
    ).bind(st.id, st.projectId).all<any>().catch(() => ({ results: [] }));

    const combinedPhotos: Array<{
      id: string;
      fileName: string;
      contentType: string;
      sizeBytes: number;
      url: string;
    }> = [];

    const seenIds = new Set<string>();
    for (const ph of (progressPhotos.results ?? [])) {
      seenIds.add(ph.id);
      combinedPhotos.push({
        id: ph.id,
        fileName: ph.fileName,
        contentType: ph.contentType,
        sizeBytes: Number(ph.sizeBytes || 0),
        url: `/api/projects/${st.projectId}/stage-photos/${ph.id}`,
      });
    }

    for (const ev of (legacyEvidence.results ?? [])) {
      if (!seenIds.has(ev.id)) {
        seenIds.add(ev.id);
        combinedPhotos.push({
          id: ev.id,
          fileName: ev.fileName,
          contentType: ev.contentType,
          sizeBytes: Number(ev.sizeBytes || 0),
          url: `/api/projects/${st.projectId}/stage-photos/${ev.id}`,
        });
      }
    }

    return {
      id: st.id,
      projectId: st.projectId,
      projectName: st.projectName,
      projectCode: st.projectCode,
      stageName: st.stageName,
      subStageName: sub?.subStageName ?? null,
      status: "Completed",
      completionDate: st.completedAt ?? sub?.completionDate,
      approvalDate: sub?.approvalDate ?? st.completedAt,
      photos: canViewGallery ? combinedPhotos : [],
      approvedPhotosCount: canViewGallery ? combinedPhotos.length : 0,
    };
  }));

  return context.json({
    projectSummary: {
      totalProjects: projectsList.length,
      activeProjects: activeProjectsCount,
      completedProjects: completedProjectsCount,
      awaitingApprovalProjects: awaitingApprovalCount,
    },
    financialSummary: {
      totalApprovedContractValuePaise: totalContractValuePaise,
      totalConfirmedPaidPaise: totalConfirmedPaidPaise,
      outstandingContractualPaise,
      pendingPaymentRequestsCount: pendingRequestsCount,
      pendingPaymentRequestsPaise: pendingRequestsPaise,
    },
    constructionProgress: {
      totalStages: totalStagesCount,
      completedStages: completedStagesCount,
      progressPercent: stageProgressPercent,
      projectProgress: progressProjects.map((p) => ({
        projectId: p.id,
        projectCode: p.projectCode,
        projectName: p.name,
        totalStages: p.totalStages,
        completedStages: p.completedStages,
        progressPercent: p.progressPercent,
        status: p.status,
      })),
      recentlyApprovedStages: recentStagesWithPhotos,
    },
    projects: projectsOverview,
    pendingActions,
    recentPayments: combinedActivity,
  });
}

projectRoutes.get("/client-dashboard", handleClientDashboard);

projectRoutes.get("/client-capabilities", async (context) => {
  const user = context.get("user");
  if (user.role !== "CLIENT" || !user.clientId) {
    throw new ApiError(403, "FORBIDDEN", "Client portal capabilities are only available to clients");
  }
  context.header("Cache-Control", "private, no-store");
  return context.json(await getClientPortalCapabilities(context.env.DB, user.clientId));
});

projectRoutes.get("/client-approvals", async (context) => {
  const user = context.get("user");
  if (user.role !== "CLIENT") throw new ApiError(403, "FORBIDDEN", "Client approval access is required");
  context.header("Cache-Control", "private, no-store");
  const result = await context.env.DB.prepare(`
    WITH owned AS (
      SELECT p.id, p.name, p.status, p.created_at, p.approved_at, p.agreed_value_paise,
        EXISTS (
          SELECT 1 FROM activity_logs a
          WHERE a.project_id=p.id AND a.target_id=p.id
            AND a.action_type='PROJECT_ADMIN_APPROVED'
        ) AS adminApproved,
        (SELECT u.display_name FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id
         WHERE a.project_id=p.id AND a.action_type IN ('PROJECT_APPROVED', 'PROJECT_ACTIVATED')
         ORDER BY a.created_at DESC LIMIT 1) AS approvedBy,
        (SELECT a.after_json FROM activity_logs a
         WHERE a.project_id=p.id AND a.action_type IN ('PROJECT_APPROVED', 'PROJECT_ACTIVATED')
         ORDER BY a.created_at DESC LIMIT 1) AS approvalMetadata,
        (SELECT a.notes FROM activity_logs a
         WHERE a.project_id=p.id AND a.action_type IN ('PROJECT_APPROVED', 'PROJECT_ACTIVATED')
         ORDER BY a.created_at DESC LIMIT 1) AS approvalReason
      FROM projects p
      WHERE p.status != 'DRAFT' AND EXISTS (
        SELECT 1 FROM project_clients pc WHERE pc.project_id = p.id AND pc.client_id = ?
      )
    ), requests AS (
      SELECT ar.id, p.id AS projectId, p.name AS projectName, ar.type,
        COALESCE(d.title, ar.type) AS title, ar.notes, ar.status, ar.created_at AS date,
        p.agreed_value_paise AS contractValuePaise,
        CASE WHEN ar.type='INITIAL_PROJECT_APPROVAL' AND ar.status='PENDING' AND p.status='AWAITING_CLIENT_APPROVAL' THEN 1 ELSE 0 END AS canApprove,
        ar.decided_at AS approvalDate, p.approvedBy,
        CASE
          WHEN COALESCE(json_extract(p.approvalMetadata, '$.approvalSource'), json_extract(p.approvalMetadata, '$.source')) IN ('ADMIN', 'ADMIN_ON_BEHALF_OF_CLIENT') THEN 'ADMIN_ON_BEHALF_OF_CLIENT'
          WHEN COALESCE(json_extract(p.approvalMetadata, '$.approvalSource'), json_extract(p.approvalMetadata, '$.source'))='CLIENT' THEN 'CLIENT'
          ELSE NULL
        END AS approvalMethod,
        ar.decision_notes AS approvalReason
      FROM approval_requests ar JOIN owned p ON p.id = ar.project_id
      LEFT JOIN document_versions dv ON dv.id = ar.document_version_id
      LEFT JOIN project_documents d ON d.id = dv.document_id AND d.project_id = p.id
      WHERE ar.assigned_approver_id = ?
        AND ar.type='INITIAL_PROJECT_APPROVAL' AND ar.document_version_id IS NULL
    )
    SELECT * FROM requests
    UNION ALL
    SELECT p.id, p.id, p.name, 'PROJECT_ACTIVATION', p.name, '',
      CASE WHEN p.status='AWAITING_CLIENT_APPROVAL' THEN 'PENDING' ELSE 'APPROVED' END,
      p.created_at, p.agreed_value_paise,
      CASE WHEN p.status='AWAITING_CLIENT_APPROVAL' THEN 1 ELSE 0 END,
      p.approved_at, p.approvedBy,
      CASE
        WHEN COALESCE(json_extract(p.approvalMetadata, '$.approvalSource'), json_extract(p.approvalMetadata, '$.source')) IN ('ADMIN', 'ADMIN_ON_BEHALF_OF_CLIENT') THEN 'ADMIN_ON_BEHALF_OF_CLIENT'
        WHEN COALESCE(json_extract(p.approvalMetadata, '$.approvalSource'), json_extract(p.approvalMetadata, '$.source'))='CLIENT' THEN 'CLIENT'
        ELSE NULL
      END, p.approvalReason
    FROM owned p WHERE (p.status = 'AWAITING_CLIENT_APPROVAL' OR p.approved_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM approval_requests existing
        WHERE existing.project_id=p.id AND existing.type='INITIAL_PROJECT_APPROVAL')
    ORDER BY date DESC
  `).bind(user.clientId, user.id).all();
  const stageRows = await context.env.DB.prepare(`
    SELECT s.id, s.project_id projectId, p.name projectName, 'STAGE_COMPLETION' type,
      ps.name_snapshot title, s.remarks notes,
      CASE
        WHEN s.status='AWAITING_CLIENT_APPROVAL' THEN 'PENDING'
        WHEN s.status='APPROVED' THEN 'APPROVED'
        WHEN s.status='PENDING_REDO_REVIEW' THEN 'PENDING_REDO_REVIEW'
        WHEN s.status='CANCELLED' THEN 'CANCELLED'
        ELSE 'REDO_REQUIRED'
      END status, s.submitted_at date,
      pss.name_snapshot subStageName, p.expected_start_date startingDate,
      s.actual_completion_date completionDate, ps.sequence stageNumber,
      s.return_reason clientRedoReason, s.review_remarks adminResponse,
      CASE WHEN s.status IN ('REDO_REQUIRED','RETURNED') AND EXISTS (
        SELECT 1 FROM stage_completion_submissions newer
        WHERE newer.project_stage_id = s.project_stage_id
          AND COALESCE(newer.project_sub_stage_id, '') = COALESCE(s.project_sub_stage_id, '')
          AND (newer.submitted_at > s.submitted_at OR (newer.submitted_at = s.submitted_at AND newer.id > s.id))
      ) THEN 1 ELSE 0 END redoResolved,
      COALESCE((SELECT GROUP_CONCAT(DISTINCT d.name) FROM stage_template_departments std JOIN departments d ON d.id=std.department_id WHERE std.stage_template_id=ps.stage_template_id),'General') departmentName,
      (SELECT MIN(t.created_at) FROM project_tasks t WHERE t.project_stage_id=ps.id) stageStartDate,
      (SELECT COUNT(*) FROM project_tasks t WHERE t.project_stage_id=ps.id AND t.status='COMPLETED') completedTasks,
      (SELECT COUNT(DISTINCT dtu.submission_date) FROM daily_task_updates dtu WHERE dtu.project_stage_id=ps.id AND dtu.submission_date<=s.actual_completion_date) totalWorkingDays
    FROM stage_completion_submissions s
    JOIN projects p ON p.id=s.project_id
    JOIN project_stages ps ON ps.id=s.project_stage_id
    LEFT JOIN project_sub_stages pss ON pss.id=s.project_sub_stage_id
    WHERE s.status IN ('AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW','APPROVED','REDO_REQUIRED','RETURNED','CANCELLED') AND EXISTS (
      SELECT 1 FROM project_clients pc WHERE pc.project_id=s.project_id AND pc.client_id=?
    ) ORDER BY s.submitted_at DESC
  `).bind(user.clientId).all<any>();
  const stages = await Promise.all((stageRows.results ?? []).map(async (row) => {
    const evidence = await context.env.DB.prepare(
      "SELECT id,file_name fileName,content_type contentType,size_bytes sizeBytes FROM stage_completion_evidence WHERE submission_id=? ORDER BY created_at",
    ).bind(row.id).all<any>();
    return { ...row, evidence: evidence.results ?? [] };
  }));
  const items = (await Promise.all([...(result.results ?? []), ...stages].map(async (item: any) => {
    const permissions = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId!, projectId: item.projectId });
    const stageItem = item.type === "STAGE_COMPLETION";
    if (stageItem
      ? !permissions.stage_progress.enabled
      : !permissions.project_approval.enabled) return null;
    const safe = { ...item };
    if (stageItem) delete safe.startingDate;
    const designated = await context.env.DB.prepare(`SELECT COUNT(*) AS count, MAX(c.user_id) AS userId
      FROM project_clients pc JOIN clients c ON c.id=pc.client_id JOIN users u ON u.id=c.user_id
      WHERE pc.project_id=? AND pc.is_primary=1 AND u.is_active=1`).bind(item.projectId).first<{ count: number; userId: string }>();
    const canDecide = designated?.count === 1 && designated.userId === user.id;
    safe.canApprove = Boolean(item.canApprove && canDecide);
    safe.stageApprovalAllowed = canDecide && permissions.stage_approval.enabled;
    safe.stageRedoAllowed = canDecide && permissions.stage_redo_request.enabled;
    if (stageItem && item.status === "PENDING" && !safe.stageApprovalAllowed && !safe.stageRedoAllowed) return null;
    if (!permissions.financial_summary.enabled) delete safe.contractValuePaise;
    return safe;
  }))).filter(Boolean);
  return context.json({ items });
});

projectRoutes.get("/client-stage-approvals/:submissionId/evidence/:evidenceId", requireRole("CLIENT"), async (context) => {
  const user = context.get("user");
  const { submissionId, evidenceId } = context.req.param();
  const evidence = await context.env.DB.prepare(`
    SELECT e.r2_key r2Key,e.file_name fileName,e.content_type contentType,s.project_id projectId
    FROM stage_completion_evidence e JOIN stage_completion_submissions s ON s.id=e.submission_id
    WHERE e.id=? AND e.submission_id=? AND s.status IN ('AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW','APPROVED')
      AND EXISTS (SELECT 1 FROM project_clients pc WHERE pc.project_id=s.project_id AND pc.client_id=?)
  `).bind(evidenceId, submissionId, user.clientId).first<any>();
  if (!evidence) throw new ApiError(404, "EVIDENCE_NOT_FOUND", "Completion photograph not found");
  await requireClientPortalPermission(context, "stage_progress", evidence.projectId);
  const object = await context.env.DOCUMENTS.get(evidence.r2Key);
  if (!object) throw new ApiError(404, "FILE_NOT_FOUND", "Stored completion photograph is unavailable");
  return new Response(object.body, { headers: {
    "Content-Type": evidence.contentType,
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(evidence.fileName)}`,
    "Cache-Control": "private, no-store",
  }});
});

projectRoutes.get("/stats", async (context) => {
  const user = context.get("user");
  const permissionTablesAvailable = user.role !== "CLIENT" || await hasClientPortalPermissionTables(context.env.DB);
  const { year, month, day } = getKolkataDateParts();
  const todayIso = formatDateIso(year, month, day);

  let joinScope = "";
  const scopeBindings: unknown[] = [];
  if (user.role === "CLIENT") {
    joinScope =
      "JOIN project_clients scope ON scope.project_id = p.id AND scope.client_id = ?";
    scopeBindings.push(user.clientId);
  } else if (!isAdministrativeRole(user.role)) {
    joinScope =
      "JOIN project_employee_assignments scope ON scope.project_id = p.id AND scope.employee_id = ? AND scope.removed_at IS NULL";
    scopeBindings.push(user.employeeId);
  }
  const bindings = [todayIso, ...scopeBindings];
  const pendingApprovalCondition = user.role === "CLIENT"
    ? `(p.status = 'AWAITING_CLIENT_APPROVAL'
        OR EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.project_id = p.id AND ar.status = 'PENDING' AND ar.assigned_approver_id = ?)
        OR EXISTS (SELECT 1 FROM stage_completion_submissions scs WHERE scs.project_id = p.id AND scs.status = 'AWAITING_CLIENT_APPROVAL'))`
    : `(p.status = 'AWAITING_CLIENT_APPROVAL'
        OR EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.project_id = p.id AND ar.status = 'PENDING')
        OR EXISTS (SELECT 1 FROM stage_completion_submissions scs WHERE scs.project_id = p.id AND scs.status IN ('AWAITING_APPROVAL','PENDING_REDO_REVIEW')))`;

  const stats = await context.env.DB.prepare(
    `
    SELECT
      COUNT(DISTINCT p.id) AS totalProjects,
      COUNT(DISTINCT CASE WHEN p.status IN ('APPROVED', 'ACTIVE') THEN p.id END) AS inProgress,
      COUNT(DISTINCT CASE WHEN p.status = 'COMPLETED' THEN p.id END) AS completed,
      COUNT(DISTINCT CASE WHEN ${pendingApprovalCondition} THEN p.id END) AS needApproval,
      COUNT(DISTINCT CASE WHEN p.status = 'ON_HOLD' THEN p.id END) AS onHold,
      COUNT(DISTINCT CASE WHEN (
        p.expected_completion_date IS NOT NULL AND
        p.expected_completion_date < ? AND
        p.status NOT IN ('COMPLETED', 'CANCELLED')
      ) THEN p.id END) AS overdue
    FROM projects p
    ${joinScope}
    WHERE ${user.role === "CLIENT" && permissionTablesAvailable ? clientProjectDetailsSql : "1=1"}
  `,
  )
    .bind(...(user.role === "CLIENT" ? [user.id] : []), ...bindings)
    .first<{
      totalProjects: number;
      inProgress: number;
      completed: number;
      needApproval: number;
      onHold: number;
      overdue: number;
    }>();

  return context.json({
    totalProjects: Number(stats?.totalProjects ?? 0),
    inProgress: Number(stats?.inProgress ?? 0),
    completed: Number(stats?.completed ?? 0),
    needApproval: Number(stats?.needApproval ?? 0),
    onHold: Number(stats?.onHold ?? 0),
    overdue: Number(stats?.overdue ?? 0),
  });
});

function draftAgreedValuePaise(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value !== "string" && typeof value !== "number") return null;
  const amount = String(value).trim();
  if (!amount) return 0;
  if (amount.includes(",") && !/^\d{1,3}(?:,\d{2})*,\d{3}(?:\.\d{0,2})?$/.test(amount)) return null;
  try {
    return rupeesToPaise(amount.replace(/,/g, ""));
  } catch {
    return null;
  }
}

projectRoutes.get("/", async (context) => {
  const user = context.get("user");
  if (user.role !== "CLIENT" && !hasModulePermission(user, "projects") &&
      !["labour_management", "labour_attendance", "money_management", "financial_reports", "update_task"]
        .some((id) => user.modules?.includes(id as ErpModuleId))) {
    const page = Math.max(1, Number(context.req.query("page")) || 1);
    const pageSize = Math.max(1, Math.min(100, Number(context.req.query("pageSize")) || 20));
    const scope = isAdministrativeRole(user.role) ? "" : `AND EXISTS (
      SELECT 1 FROM project_employee_assignments a WHERE a.project_id=p.id
      AND a.employee_id=? AND a.removed_at IS NULL)`;
    const bindings = isAdministrativeRole(user.role) ? [] : [user.employeeId ?? ""];
    const from = `FROM projects p WHERE p.status NOT IN ('DRAFT', 'CANCELLED') ${scope}`;
    const [items, count] = await Promise.all([
      context.env.DB.prepare(`SELECT p.id, p.name, p.project_code projectCode, p.status ${from}
        ORDER BY p.name LIMIT ? OFFSET ?`).bind(...bindings, pageSize, (page - 1) * pageSize).all(),
      context.env.DB.prepare(`SELECT COUNT(*) count ${from}`).bind(...bindings).first<{ count: number }>(),
    ]);
    return context.json({ items: items.results, totalPages: Math.ceil(Number(count?.count ?? 0) / pageSize) });
  }
  const permissionTablesAvailable = user.role !== "CLIENT" || await hasClientPortalPermissionTables(context.env.DB);
  const query = (context.req.query("q") ?? "").trim();
  const rawStatus = (context.req.query("status") ?? "").trim();
  const rawPreset =
    context.req.query("preset") || context.req.query("datePreset");
  const startDate = context.req.query("startDate");
  const endDate = context.req.query("endDate");
  let sortOption = (context.req.query("sort") ?? "NEWEST").trim().toUpperCase();
  if (
    user.role === "SITE_SUPERVISOR" &&
    ["HIGHEST_VALUE", "LOWEST_VALUE"].includes(sortOption)
  )
    sortOption = "RECENTLY_UPDATED";

  const page = Math.max(Number(context.req.query("page") ?? 1), 1);
  const pageSize = Math.min(
    Math.max(Number(context.req.query("pageSize") ?? 20), 1),
    100,
  );

  const { year, month, day } = getKolkataDateParts();
  const todayIso = formatDateIso(year, month, day);

  const clauses: string[] = [];
  const bindings: unknown[] = [];

  let joinScope = "";
  if (user.role === "CLIENT") {
    joinScope =
      "JOIN project_clients scope ON scope.project_id = p.id AND scope.client_id = ?";
    bindings.push(user.clientId);
    clauses.push("p.status != 'DRAFT'");
    if (permissionTablesAvailable) clauses.push(clientProjectDetailsSql);
  } else if (!isAdministrativeRole(user.role)) {
    joinScope =
      "JOIN project_employee_assignments scope ON scope.project_id = p.id AND scope.employee_id = ? AND scope.removed_at IS NULL";
    bindings.push(user.employeeId);
  }

  const pendingApprovalCondition = user.role === "CLIENT"
    ? `(p.status = 'AWAITING_CLIENT_APPROVAL'
        OR EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.project_id = p.id AND ar.status = 'PENDING' AND ar.assigned_approver_id = ?)
        OR EXISTS (SELECT 1 FROM stage_completion_submissions scs WHERE scs.project_id = p.id AND scs.status = 'AWAITING_CLIENT_APPROVAL'))`
    : `(p.status = 'AWAITING_CLIENT_APPROVAL'
        OR EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.project_id = p.id AND ar.status = 'PENDING')
        OR EXISTS (SELECT 1 FROM stage_completion_submissions scs WHERE scs.project_id = p.id AND scs.status IN ('AWAITING_APPROVAL','PENDING_REDO_REVIEW')))`;
  const pendingApprovalsCountSelect = user.role === "CLIENT"
    ? `(
        CASE WHEN p.status = 'AWAITING_CLIENT_APPROVAL' THEN 1 ELSE 0 END +
        (SELECT COUNT(*) FROM approval_requests ar
         WHERE ar.project_id = p.id AND ar.status = 'PENDING' AND ar.assigned_approver_id = ?
           AND NOT (ar.type = 'INITIAL_PROJECT_APPROVAL' AND p.status = 'AWAITING_CLIENT_APPROVAL')) +
        (SELECT COUNT(*) FROM stage_completion_submissions scs
         WHERE scs.project_id = p.id AND scs.status = 'AWAITING_CLIENT_APPROVAL')
      )`
    : `(
        CASE WHEN p.status = 'AWAITING_CLIENT_APPROVAL' THEN 1 ELSE 0 END +
        (SELECT COUNT(*) FROM approval_requests ar
         WHERE ar.project_id = p.id AND ar.status = 'PENDING'
           AND NOT (ar.type = 'INITIAL_PROJECT_APPROVAL' AND p.status = 'AWAITING_CLIENT_APPROVAL')) +
        (SELECT COUNT(*) FROM stage_completion_submissions scs
         WHERE scs.project_id = p.id AND scs.status = 'AWAITING_APPROVAL')
      )`;

  // 1. Text search
  if (query) {
    clauses.push(
      "(? = '' OR p.name LIKE '%' || ? || '%' OR p.project_code LIKE '%' || ? || '%' OR c.full_name LIKE '%' || ? || '%' OR p.address LIKE '%' || ? || '%')",
    );
    bindings.push(query, query, query, query, query);
  }

  // 2. Status filter
  const statusUpper = rawStatus.toUpperCase();
  if (statusUpper === "DRAFT") {
    if (user.role === "CLIENT") {
      return context.json({ items: [], totalItems: 0, totalPages: 1, page: 1, pageSize });
    }
    await ensureProjectDraftsTable(context.env.DB);
    let draftWhere = "1=1";
    const draftBindings: any[] = [];
    if (query) {
      draftWhere = "(d.name LIKE '%' || ? || '%' OR d.project_code LIKE '%' || ? || '%')";
      draftBindings.push(query, query);
    }
    const draftRows = await context.env.DB.prepare(
      `SELECT d.* FROM project_drafts d WHERE ${draftWhere} ORDER BY d.updated_at DESC`
    ).bind(...draftBindings).all<any>();
    const draftItems = (draftRows.results ?? []).map((d) => {
      let form: any = {};
      try { form = JSON.parse(d.form_data); } catch { }
      return {
        id: d.id,
        projectCode: d.project_code,
        name: d.name,
        projectType: form.projectType || "General Construction",
        address: form.address || "",
        status: "DRAFT",
        canDeleteDraft: canDeleteProjectDraft(user, d.created_by),
        agreedValuePaise: draftAgreedValuePaise(form.agreedValue),
        expectedStartDate: form.expectedStartDate || null,
        expectedCompletionDate: form.expectedCompletionDate || null,
        completedAt: null,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
        clientName: form.clientName || "",
        clientContact: form.clientContact || null,
        assignedLabourersCount: 0,
        receivedPaise: 0,
        spentPaise: 0,
        balancePaise: draftAgreedValuePaise(form.agreedValue),
        hasPendingApproval: false,
        pendingStageApprovalsCount: 0,
        isOverdue: false,
      };
    });
    return context.json({
      items: draftItems,
      totalItems: draftItems.length,
      totalPages: 1,
      page: 1,
      pageSize,
    });
  } else if (statusUpper === "NEED_APPROVAL" || statusUpper === "NEED APPROVAL") {
    clauses.push(pendingApprovalCondition);
    if (user.role === "CLIENT") bindings.push(user.id);
  } else if (statusUpper === "OVERDUE") {
    clauses.push(
      "(p.expected_completion_date IS NOT NULL AND p.expected_completion_date < ? AND p.status NOT IN ('COMPLETED', 'CANCELLED'))",
    );
    bindings.push(todayIso);
  } else if (statusUpper === "IN_PROGRESS" || statusUpper === "IN PROGRESS") {
    clauses.push("p.status IN ('APPROVED', 'ACTIVE')");
  } else if (statusUpper === "PLANNING") {
    clauses.push(
      user.role === "CLIENT"
        ? "p.status IN ('AWAITING_CLIENT_APPROVAL', 'CHANGES_REQUESTED')"
        : "p.status IN ('AWAITING_CLIENT_APPROVAL', 'CHANGES_REQUESTED')",
    );
  } else if (statusUpper === "COMPLETED") {
    clauses.push("p.status = 'COMPLETED'");
  } else if (statusUpper === "ON_HOLD" || statusUpper === "ON HOLD") {
    clauses.push("p.status = 'ON_HOLD'");
  } else if (statusUpper === "CANCELLED") {
    clauses.push("p.status = 'CANCELLED'");
  } else if (
    rawStatus &&
    statusUpper !== "ALL" &&
    statusUpper !== "ALL PROJECTS"
  ) {
    clauses.push("p.status = ?");
    bindings.push(rawStatus);
  }

  // 3. Date filter on project creation date
  if (rawPreset && rawPreset !== "ALL_TIME") {
    const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
    if (parsedPreset.success || (startDate && endDate)) {
      const preset: DateRangePreset = parsedPreset.success
        ? parsedPreset.data
        : "CUSTOM";
      const range = calculateDateRange(preset, startDate, endDate);
      const nextDay = addDaysToIso(range.endDate, 1);
      clauses.push("p.created_at >= ? AND p.created_at < ?");
      bindings.push(range.startDate + " 00:00:00", nextDay + " 00:00:00");
    }
  }

  const whereClause = clauses.length > 0 ? clauses.join(" AND ") : "1=1";

  // Sorting
  let orderByClause = "p.created_at DESC";
  if (sortOption === "OLDEST") {
    orderByClause = "p.created_at ASC";
  } else if (sortOption === "HIGHEST_VALUE") {
    orderByClause = "p.agreed_value_paise DESC";
  } else if (sortOption === "LOWEST_VALUE") {
    orderByClause = "p.agreed_value_paise ASC";
  } else if (sortOption === "RECENTLY_UPDATED") {
    orderByClause = "p.updated_at DESC";
  } else if (sortOption === "EXPECTED_COMPLETION") {
    orderByClause =
      "CASE WHEN p.expected_completion_date IS NULL THEN 1 ELSE 0 END, p.expected_completion_date ASC";
  }

  // Count query
  const countRow = await context.env.DB.prepare(
    `
    SELECT COUNT(DISTINCT p.id) AS total
    FROM projects p
    ${joinScope}
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    WHERE ${whereClause}
  `,
  )
    .bind(...bindings)
    .first<{ total: number }>();
  const totalItems = Number(countRow?.total ?? 0);
  const totalPages = Math.ceil(totalItems / pageSize) || 1;

  // Main select with financial aggregates and labour counts
  let lpaJoin = "";
  let lpaSelect = "0 AS assignedLabourersCount,";
  try {
    const hasLpa = await context.env.DB.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='labour_project_assignments'"
    ).first();
    if (hasLpa) {
      lpaSelect = "COALESCE(lpa_counts.cnt, 0) AS assignedLabourersCount,";
      lpaJoin = `
        LEFT JOIN (
          SELECT lpa.project_id, COUNT(DISTINCT l.id) AS cnt
          FROM labour_project_assignments lpa
          JOIN labours l ON l.id = lpa.labour_id AND l.status = 'ACTIVE'
          WHERE lpa.is_active = 1
          GROUP BY lpa.project_id
        ) lpa_counts ON lpa_counts.project_id = p.id
      `;
    }
  } catch {
    // fallback if table check fails
  }

  const queryBindings = [
    ...(user.role === "CLIENT" ? [user.id, user.id] : []),
    todayIso,
    ...bindings,
    pageSize,
    (page - 1) * pageSize,
  ];
  const result = await context.env.DB.prepare(
    `
    SELECT DISTINCT
      p.id,
      p.project_code AS projectCode,
      p.name,
      p.project_type AS projectType,
      p.address,
      p.status,
      p.agreed_value_paise AS agreedValuePaise,
      p.expected_start_date AS expectedStartDate,
      p.expected_completion_date AS expectedCompletionDate,
      p.completed_at AS completedAt,
      p.created_at AS createdAt,
      p.updated_at AS updatedAt,
      c.full_name AS clientName,
      c.contact_number AS clientContact,
      COALESCE(r.total_received, 0) AS receivedPaise,
      COALESCE(e.total_spent, 0) AS spentPaise,
      (p.agreed_value_paise - COALESCE(r.total_received, 0)) AS balancePaise,
      ${lpaSelect}
      CASE WHEN ${pendingApprovalCondition} THEN 1 ELSE 0 END AS hasPendingApproval,
      ${pendingApprovalsCountSelect} AS pendingApprovalsCount,
      COALESCE((
        SELECT COUNT(DISTINCT scs.project_stage_id)
        FROM stage_completion_submissions scs
        WHERE scs.project_id = p.id AND scs.status = 'AWAITING_APPROVAL'
      ), 0) AS pendingStageApprovalsCount,
      CASE WHEN (
        p.expected_completion_date IS NOT NULL AND
        p.expected_completion_date < ? AND
        p.status NOT IN ('COMPLETED', 'CANCELLED')
      ) THEN 1 ELSE 0 END AS isOverdue
    FROM projects p
    ${joinScope}
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    LEFT JOIN (
      SELECT project_id, SUM(amount_paise) AS total_received
      FROM client_payment_submissions
      WHERE status = 'CONFIRMED'
      GROUP BY project_id
    ) r ON r.project_id = p.id
    LEFT JOIN (
      SELECT project_id, SUM(amount_paise) AS total_spent
      FROM expenses
      WHERE payment_status = 'PAID' AND project_id IS NOT NULL
      GROUP BY project_id
    ) e ON e.project_id = p.id
    ${lpaJoin}
    WHERE ${whereClause}
    ORDER BY ${orderByClause}
    LIMIT ? OFFSET ?
  `,
  )
    .bind(...queryBindings)
    .all();

  const isClient = user.role === "CLIENT";
  const items = (result.results ?? [])
    .map((row: any) => ({
      ...row,
      assignedLabourersCount: Number(row.assignedLabourersCount ?? 0),
      hasPendingApproval: Boolean(row.hasPendingApproval),
      pendingClientApprovalsCount: isClient ? Number(row.pendingApprovalsCount ?? 0) : 0,
      pendingAdminApprovalsCount: isClient ? 0 : Number(row.pendingApprovalsCount ?? 0),
      pendingStageApprovalsCount: isClient ? 0 : Number(row.pendingStageApprovalsCount ?? 0),
      isOverdue: Boolean(row.isOverdue),
      spentPaise: isClient ? 0 : Number(row.spentPaise),
    }))
    .map((row: any) =>
      user.role === "SITE_SUPERVISOR"
        ? {
          id: row.id,
          projectCode: row.projectCode,
          name: row.name,
          projectType: row.projectType,
          clientName: row.clientName || "",
          assignedLabourersCount: Number(row.assignedLabourersCount ?? 0),
          address: row.address,
          status: row.status,
          expectedStartDate: row.expectedStartDate,
          expectedCompletionDate: row.expectedCompletionDate,
          completedAt: row.completedAt,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          pendingStageApprovalsCount: row.pendingStageApprovalsCount,
          isOverdue: row.isOverdue,
        }
        : row,
    );

  let allItems = items;
  let finalTotalItems = totalItems;
  if ((!rawStatus || statusUpper === "ALL" || statusUpper === "ALL PROJECTS") && page === 1 && !isClient) {
    await ensureProjectDraftsTable(context.env.DB);
    let draftWhere = "1=1";
    const draftBindings: any[] = [];
    if (query) {
      draftWhere = "(d.name LIKE '%' || ? || '%' OR d.project_code LIKE '%' || ? || '%')";
      draftBindings.push(query, query);
    }
    const draftRows = await context.env.DB.prepare(
      `SELECT d.* FROM project_drafts d WHERE ${draftWhere} ORDER BY d.updated_at DESC`
    ).bind(...draftBindings).all<any>();
    const draftItems = (draftRows.results ?? []).map((d) => {
      let form: any = {};
      try { form = JSON.parse(d.form_data); } catch { }
      return {
        id: d.id,
        projectCode: d.project_code,
        name: d.name,
        projectType: form.projectType || "General Construction",
        address: form.address || "",
        status: "DRAFT",
        canDeleteDraft: canDeleteProjectDraft(user, d.created_by),
        agreedValuePaise: draftAgreedValuePaise(form.agreedValue),
        expectedStartDate: form.expectedStartDate || null,
        expectedCompletionDate: form.expectedCompletionDate || null,
        completedAt: null,
        createdAt: d.created_at,
        updatedAt: d.updated_at,
        clientName: form.clientName || "",
        clientContact: form.clientContact || null,
        assignedLabourersCount: 0,
        receivedPaise: 0,
        spentPaise: 0,
        balancePaise: draftAgreedValuePaise(form.agreedValue),
        hasPendingApproval: false,
        pendingStageApprovalsCount: 0,
        isOverdue: false,
      };
    });
    allItems = [...draftItems, ...items];
    finalTotalItems += draftItems.length;
  }
  const finalTotalPages = Math.ceil(finalTotalItems / pageSize) || 1;

  const nonDraftProjectIds = allItems
    .filter((p: any) => p.status !== "DRAFT" && p.id)
    .map((p: any) => p.id);

  const stagesByProject = new Map<
    string,
    Array<{
      id: string;
      name: string;
      sequence: number;
      status: "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED";
    }>
  >();

  if (nonDraftProjectIds.length > 0) {
    const placeholders = nonDraftProjectIds.map(() => "?").join(",");

    const [
      stagesRes,
      completedTasksRes,
      completedAssigneesRes,
      dailyUpdatesRes,
      progressUpdatesRes,
      completionSubsRes,
      photosRes,
      subStagesRes,
    ] = await Promise.all([
      context.env.DB.prepare(
        `SELECT ps.id, ps.project_id AS projectId, ps.name_snapshot AS name, ps.sequence, ps.status, ps.completed_at AS completedAt
         FROM project_stages ps
         WHERE ps.project_id IN (${placeholders})
         ORDER BY ps.project_id, ps.sequence ASC`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM project_tasks
         WHERE project_id IN (${placeholders}) AND (status = 'COMPLETED' OR completed_at IS NOT NULL)
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT pt.project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM project_task_assignments pta
         JOIN project_tasks pt ON pt.id = pta.task_id
         WHERE pt.project_id IN (${placeholders}) AND pta.completed_at IS NOT NULL
         GROUP BY pt.project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM daily_task_updates
         WHERE project_id IN (${placeholders})
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM stage_progress_updates
         WHERE project_id IN (${placeholders})
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM stage_completion_submissions
         WHERE project_id IN (${placeholders})
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM stage_progress_photos
         WHERE project_id IN (${placeholders})
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),

      context.env.DB.prepare(
        `SELECT project_stage_id AS projectStageId, COUNT(*) AS cnt
         FROM project_sub_stages
         WHERE project_id IN (${placeholders}) AND (status = 'COMPLETED' OR completed_at IS NOT NULL)
         GROUP BY project_stage_id`
      ).bind(...nonDraftProjectIds).all<any>().catch(() => ({ results: [] })),
    ]);

    const activeStageIds = new Set<string>();
    for (const r of (completedTasksRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (completedAssigneesRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (dailyUpdatesRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (progressUpdatesRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (completionSubsRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (photosRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }
    for (const r of (subStagesRes.results ?? []) as any[]) {
      if (Number(r.cnt || 0) > 0 && r.projectStageId) activeStageIds.add(r.projectStageId);
    }

    for (const s of (stagesRes.results ?? []) as any[]) {
      let stageStatus: "COMPLETED" | "IN_PROGRESS" | "NOT_STARTED";
      if (s.status === "COMPLETED" || s.completedAt) {
        stageStatus = "COMPLETED";
      } else if (activeStageIds.has(s.id)) {
        stageStatus = "IN_PROGRESS";
      } else {
        stageStatus = "NOT_STARTED";
      }

      if (!stagesByProject.has(s.projectId)) {
        stagesByProject.set(s.projectId, []);
      }
      stagesByProject.get(s.projectId)!.push({
        id: s.id,
        name: s.name,
        sequence: s.sequence,
        status: stageStatus,
      });
    }
  }

  allItems = allItems.map((item: any) => ({
    ...item,
    stages: stagesByProject.get(item.id) ?? [],
  }));

  if (isClient && user.clientId) {
    allItems = await Promise.all(allItems.map(async (item: any) => {
      const capabilities = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId!, projectId: item.id });
      const safe = { ...item };
      if (!capabilities.financial_summary.enabled) {
        delete safe.agreedValuePaise;
        delete safe.receivedPaise;
        delete safe.spentPaise;
        delete safe.balancePaise;
      }
      if (!capabilities.stage_progress.enabled) safe.stages = [];
      if (!capabilities.project_progress.enabled) delete safe.progressPercent;
      delete safe.expectedStartDate;
      delete safe.expectedCompletionDate;
      delete safe.completedAt;
      delete safe.createdAt;
      delete safe.updatedAt;
      delete safe.isOverdue;
      safe.capabilities = Object.fromEntries(Object.entries(capabilities).map(([key, value]) => [key, value.enabled]));
      return safe;
    }));
  }

  return context.json({ items: allItems, totalItems: finalTotalItems, totalPages: finalTotalPages, page, pageSize });
});

async function ensureProjectsGpsColumns(db: D1Database): Promise<boolean> {
  try {
    const tableInfo = await db.prepare("PRAGMA table_info(projects)").all<{ name: string }>();
    const cols = new Set((tableInfo.results ?? []).map((col) => col.name));
    if (!cols.has("site_latitude")) {
      await db.prepare("ALTER TABLE projects ADD COLUMN site_latitude real").run();
    }
    if (!cols.has("site_longitude")) {
      await db.prepare("ALTER TABLE projects ADD COLUMN site_longitude real").run();
    }
    return true;
  } catch {
    return false;
  }
}

async function hasProjectsVendorColumn(db: D1Database): Promise<boolean> {
  try {
    const tableInfo = await db.prepare("PRAGMA table_info(projects)").all<{ name: string }>();
    return (tableInfo.results ?? []).some((col) => col.name === "vendor_id");
  } catch {
    return false;
  }
}

type ProjectStageAssignmentInput = {
  stageTemplateId: string;
  subStageTemplateId?: string | null;
  employeeIds?: string[];
  primaryEmployeeId?: string;
  memberEmployeeIds?: string[];
};

function getProjectStageEmployeeIds(assignment: ProjectStageAssignmentInput) {
  return [...new Set(assignment.employeeIds ?? [assignment.primaryEmployeeId, ...(assignment.memberEmployeeIds ?? [])].filter(Boolean) as string[])];
}

async function validateProjectStageAssignments(
  db: D1Database,
  stageTemplateIds: string[],
  assignments: ProjectStageAssignmentInput[],
) {
  const selected = new Set(stageTemplateIds);
  const masterCoverage = new Set<string>();
  const seen = new Set<string>();
  for (const assignment of assignments) {
    if (!selected.has(assignment.stageTemplateId)) {
      throw new ApiError(422, "STAGE_ASSIGNMENT_INVALID", "Every stage assignment must belong to a selected project stage.");
    }
    const unitKey = `${assignment.stageTemplateId}:${assignment.subStageTemplateId ?? ""}`;
    if (seen.has(unitKey)) throw new ApiError(422, "STAGE_ASSIGNMENT_DUPLICATE", "A project work unit cannot have duplicate assignment controls.");
    seen.add(unitKey);
    if (!assignment.subStageTemplateId) masterCoverage.add(assignment.stageTemplateId);

    if (assignment.subStageTemplateId) {
      const subStage = await db.prepare(
        `SELECT 1 FROM sub_stage_templates WHERE id=? AND master_stage_id=? AND is_active=1`,
      ).bind(assignment.subStageTemplateId, assignment.stageTemplateId).first();
      if (!subStage) throw new ApiError(422, "STAGE_ASSIGNMENT_INVALID", "A selected sub-stage does not belong to its project stage.");
    }

    const employeeIds = getProjectStageEmployeeIds(assignment);
    if (!employeeIds.length) throw new ApiError(422, "STAGE_ASSIGNMENT_REQUIRED", "Every required project stage must have at least one eligible employee.");
    for (const employeeId of employeeIds) {
      const eligible = assignment.subStageTemplateId
        ? await db.prepare(`SELECT 1 FROM employees e
            JOIN employee_stage_assignments esa ON esa.employee_id=e.id
            WHERE e.id=? AND e.employment_status='ACTIVE'
              AND esa.stage_template_id=?
              AND (esa.sub_stage_template_id IS NULL OR esa.sub_stage_template_id=?)`).bind(employeeId, assignment.stageTemplateId, assignment.subStageTemplateId).first()
        : await db.prepare(`SELECT 1 FROM employees e
            JOIN employee_stage_assignments esa ON esa.employee_id=e.id
            WHERE e.id=? AND e.employment_status='ACTIVE'
              AND esa.stage_template_id=? AND esa.sub_stage_template_id IS NULL`).bind(employeeId, assignment.stageTemplateId).first();
      if (!eligible) throw new ApiError(422, "STAGE_EMPLOYEE_INELIGIBLE", "One or more employees are not eligible for the selected project stage.");
    }
  }
  const missing = stageTemplateIds.filter((stageId) => !masterCoverage.has(stageId));
  if (missing.length) throw new ApiError(422, "STAGE_ASSIGNMENT_REQUIRED", "Every required project stage must have at least one eligible employee.");
  return [...new Set(assignments.flatMap(getProjectStageEmployeeIds))];
}

function projectStageAssignmentStatements(
  db: D1Database,
  projectId: string,
  stageTemplateToProjectStage: Map<string, string>,
  subStageTemplateToProjectSubStage: Map<string, string>,
  assignments: ProjectStageAssignmentInput[],
  actorId: string,
) {
  return assignments.flatMap((assignment) => {
    const projectStageId = stageTemplateToProjectStage.get(assignment.stageTemplateId);
    const projectSubStageId = assignment.subStageTemplateId ? subStageTemplateToProjectSubStage.get(assignment.subStageTemplateId) : null;
    if (!projectStageId || (assignment.subStageTemplateId && !projectSubStageId)) {
      throw new ApiError(422, "STAGE_ASSIGNMENT_INVALID", "A project stage assignment could not be matched to the saved project stage.");
    }
    return getProjectStageEmployeeIds(assignment).map((employeeId) => db.prepare(`INSERT INTO project_stage_employee_assignments
        (id, project_id, project_stage_id, project_sub_stage_id, employee_id, assignment_type, assigned_by)
        VALUES (?, ?, ?, ?, ?, 'MEMBER', ?)`)
        .bind(crypto.randomUUID(), projectId, projectStageId, projectSubStageId, employeeId, actorId));
  });
}

projectRoutes.post(
  "/",
  requirePermission("projects.create"),
  async (context) => {
    const input = await parseJson(context, projectCreateSchema);
    const actor = context.get("user");
    const projectId = crypto.randomUUID();

    const existingRecent = await context.env.DB.prepare(
      "SELECT id FROM projects WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND LOWER(TRIM(address)) = LOWER(TRIM(?)) AND created_at > datetime('now', '-2 minutes') LIMIT 1",
    ).bind(input.name, input.address).first<{ id: string }>();
    if (existingRecent) {
      throw new ApiError(409, "PROJECT_ALREADY_EXISTS", "A project with this name and address was recently created. Please check the projects list.");
    }

    if (input.departmentIds && input.departmentIds.length > 0) {
      const deptPlaceholders = input.departmentIds.map(() => "?").join(",");
      const validDepts = await context.env.DB.prepare(
        `SELECT COUNT(*) AS count FROM departments WHERE id IN (${deptPlaceholders})`,
      ).bind(...input.departmentIds).first<{ count: number }>();
      if (Number(validDepts?.count) !== input.departmentIds.length) {
        throw new ApiError(422, "DEPARTMENT_INVALID", "One or more selected departments are unavailable");
      }
    }

    const stagePlaceholders = input.stageTemplateIds.map(() => "?").join(",");
    const validStages = await context.env.DB.prepare(
      `SELECT COUNT(*) AS count FROM stage_templates WHERE is_active=1 AND id IN (${stagePlaceholders})`,
    )
      .bind(...input.stageTemplateIds)
      .first<{ count: number }>();
    if (Number(validStages?.count) !== input.stageTemplateIds.length)
      throw new ApiError(
        422,
        "STAGE_INVALID",
        "One or more selected stages are unavailable",
      );
    const employeeIds = [
      ...new Set(input.assignments.map((assignment) => assignment.employeeId)),
    ];
    const stageAssignmentEmployeeIds = input.stageAssignments
      ? await validateProjectStageAssignments(context.env.DB, input.stageTemplateIds, input.stageAssignments)
      : [];
    const projectMemberIds = new Set(employeeIds);
    if (stageAssignmentEmployeeIds.some((employeeId) => !projectMemberIds.has(employeeId))) {
      throw new ApiError(422, "STAGE_ASSIGNMENT_MEMBERSHIP_REQUIRED", "Stage-assigned employees must also be included in the project team.");
    }
    const employeePlaceholders = employeeIds.map(() => "?").join(",");
    const validEmployees = await context.env.DB.prepare(
      `SELECT COUNT(*) AS count FROM employees WHERE employment_status='ACTIVE' AND id IN (${employeePlaceholders})`,
    )
      .bind(...employeeIds)
      .first<{ count: number }>();
    if (Number(validEmployees?.count) !== employeeIds.length)
      throw new ApiError(
        422,
        "EMPLOYEE_INVALID",
        "One or more selected employees are unavailable",
      );
    let clientId = input.client.existingClientId;
    let isNewClientCreated = false;
    let newClientUserId: string | null = null;
    let newClientId: string | null = null;
    let newClientEmail: string | null = null;
    let newClientFullName: string | null = null;
    const statements: D1PreparedStatement[] = [];
    const clientEmail = input.client.email.trim().toLowerCase();

    if (clientId) {
      const existing = await context.env.DB.prepare(
        "SELECT id FROM clients WHERE id = ?",
      )
        .bind(clientId)
        .first<{ id: string }>();
      if (!existing)
        throw new ApiError(
          404,
          "CLIENT_NOT_FOUND",
          "The specified client does not exist",
        );
    } else {
      const existingClient = await context.env.DB.prepare(
        "SELECT id, user_id FROM clients WHERE LOWER(email) = ?",
      )
        .bind(clientEmail)
        .first<{ id: string; user_id: string }>();

      if (existingClient) {
        clientId = existingClient.id;
      } else {
        const existingUser = await context.env.DB.prepare(
          "SELECT id, role FROM users WHERE LOWER(email) = ?",
        )
          .bind(clientEmail)
          .first<{ id: string; role: string }>();

        if (existingUser) {
          if (existingUser.role === "CLIENT") {
            const clientByUser = await context.env.DB.prepare(
              "SELECT id, user_id FROM clients WHERE user_id = ?",
            ).bind(existingUser.id).first<{ id: string; user_id: string }>();
            if (clientByUser) {
              clientId = clientByUser.id;
            } else {
              clientId = crypto.randomUUID();
              newClientId = clientId;
              statements.push(
                context.env.DB.prepare(
                  "INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES (?, ?, ?, ?, ?, ?)",
                ).bind(
                  clientId,
                  makeCode("TAV", input.client.fullName, clientId),
                  existingUser.id,
                  input.client.fullName,
                  clientEmail,
                  input.client.contactNumber,
                ),
              );
            }
          } else {
            throw new ApiError(
              409,
              "CLIENT_EMAIL_CONFLICT",
              "This email address is already registered to an existing user account",
            );
          }
        } else {
          const tempPassword = (input.client as any).password || input.client.temporaryPassword || clientEmail;

          clientId = crypto.randomUUID();
          const clientUserId = crypto.randomUUID();
          const passwordHash = await hashPassword(tempPassword);
          isNewClientCreated = true;
          newClientUserId = clientUserId;
          newClientId = clientId;
          newClientEmail = clientEmail;
          newClientFullName = input.client.fullName;
          statements.push(
            context.env.DB.prepare(
              "INSERT INTO users (id, email, password_hash, role, display_name, must_change_password) VALUES (?, ?, ?, 'CLIENT', ?, 0)",
            ).bind(
              clientUserId,
              clientEmail,
              passwordHash,
              input.client.fullName,
            ),
            context.env.DB.prepare(
              "INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES (?, ?, ?, ?, ?, ?)",
            ).bind(
              clientId,
              makeCode("TAV", input.client.fullName, clientId),
              clientUserId,
              input.client.fullName,
              clientEmail,
              input.client.contactNumber,
            ),
          );
        }
      }
    }
    let projectTypeId = input.projectTypeId ?? null;
    if (projectTypeId) {
      const pt = await context.env.DB.prepare(
        "SELECT id, name FROM project_types WHERE id = ? AND is_active = 1",
      ).bind(projectTypeId).first<{ id: string; name: string }>();
      if (!pt) throw new ApiError(422, "PROJECT_TYPE_INVALID", "Selected project type is invalid or inactive");
    } else {
      const pt = await context.env.DB.prepare(
        "SELECT id FROM project_types WHERE (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?)) AND is_active = 1 LIMIT 1",
      ).bind(input.projectType, input.projectType).first<{ id: string }>();
      if (pt) projectTypeId = pt.id;
    }

    let vendorId = input.vendorId ?? null;
    if (vendorId) {
      const vendor = await context.env.DB.prepare(
        "SELECT id FROM vendors WHERE id = ? AND is_active = 1",
      ).bind(vendorId).first<{ id: string }>();
      if (!vendor) {
        throw new ApiError(422, "VENDOR_INVALID", "Selected vendor is invalid or inactive");
      }
    }

    const hasVendorCol = await hasProjectsVendorColumn(context.env.DB);
    if (hasVendorCol) {
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO projects (id, project_code, name, description, project_type, project_type_id, vendor_id, address, site_information, client_requirements, client_budget_paise, estimated_cost_paise, agreed_value_paise, expected_start_date, expected_completion_date, created_by, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_CLIENT_APPROVAL')`,
        ).bind(
          projectId,
          makeCode("TAV-P", input.name, projectId),
          input.name,
          input.description ?? "",
          input.projectType,
          projectTypeId ?? null,
          vendorId ?? null,
          input.address,
          input.siteInformation ?? "",
          input.clientRequirements ?? "",
          input.clientBudgetPaise ?? null,
          input.estimatedCostPaise ?? null,
          input.agreedValuePaise,
          input.expectedStartDate ?? null,
          input.expectedCompletionDate ?? null,
          actor.id,
        ),
      );
    } else {
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO projects (id, project_code, name, description, project_type, project_type_id, address, site_information, client_requirements, client_budget_paise, estimated_cost_paise, agreed_value_paise, expected_start_date, expected_completion_date, created_by, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AWAITING_CLIENT_APPROVAL')`,
        ).bind(
          projectId,
          makeCode("TAV-P", input.name, projectId),
          input.name,
          input.description ?? "",
          input.projectType,
          projectTypeId ?? null,
          input.address,
          input.siteInformation ?? "",
          input.clientRequirements ?? "",
          input.clientBudgetPaise ?? null,
          input.estimatedCostPaise ?? null,
          input.agreedValuePaise,
          input.expectedStartDate ?? null,
          input.expectedCompletionDate ?? null,
          actor.id,
        ),
      );
    }

    if (newClientId) {
      statements.push(...await prepareNewClientPermissionStatements(
        context.env.DB,
        newClientId,
        actor.id,
        input.client.permissions,
      ));
    }

    statements.push(
      context.env.DB.prepare(
        "INSERT INTO project_clients (project_id, client_id, is_primary) VALUES (?, ?, 1)",
      ).bind(projectId, clientId),
    );
    const walletEnabled = (await getActivePlan(context)).features.includes("money_management");
    if (walletEnabled) statements.push(context.env.DB.prepare(
        "INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name) VALUES (?, ?, 'COMPANY', NULL, 'Company account')",
      ).bind(crypto.randomUUID(), projectId),
    );

    if (input.siteLatitude !== undefined || input.siteLongitude !== undefined) {
      if (!isAdministrativeRole(actor.role)) {
        throw new ApiError(403, "FORBIDDEN", "Only administrators can modify authorized GPS locations.");
      }
      const lat = input.siteLatitude ?? null;
      const lng = input.siteLongitude ?? null;
      if ((lat === null) !== (lng === null)) {
        throw new ApiError(422, "GPS_COORDINATES_INCOMPLETE", "Both site latitude and longitude must be provided together.");
      }
      await ensureProjectsGpsColumns(context.env.DB);
      statements.push(
        context.env.DB.prepare(
          "UPDATE projects SET site_latitude = ?, site_longitude = ? WHERE id = ?",
        ).bind(lat, lng, projectId),
      );
    }

    const resolvedDeptIds = new Set<string>(input.departmentIds ?? []);
    if (resolvedDeptIds.size === 0) {
      const empDepts = await context.env.DB.prepare(
        `SELECT DISTINCT department_id FROM employees WHERE id IN (${employeePlaceholders}) AND department_id IS NOT NULL`,
      ).bind(...employeeIds).all<{ department_id: string }>();
      for (const d of empDepts.results ?? []) {
        if (d.department_id) resolvedDeptIds.add(d.department_id);
      }
    }

    for (const deptId of resolvedDeptIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO project_departments (project_id, department_id) VALUES (?, ?)",
        ).bind(projectId, deptId),
      );
    }
    const stageTemplateToProjectStage = new Map<string, string>();
    const subStageTemplateToProjectSubStage = new Map<string, string>();
    for (const [index, stageTemplateId] of input.stageTemplateIds.entries()) {
      const projectStageId = crypto.randomUUID();
      stageTemplateToProjectStage.set(stageTemplateId, projectStageId);
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, description_snapshot, sequence)
      SELECT ?, ?, id, name, description, ? FROM stage_templates WHERE id = ? AND is_active = 1`,
        ).bind(projectStageId, projectId, index + 1, stageTemplateId),
      );

      const subTemplates = await context.env.DB.prepare(
        `SELECT id, name, description, default_order, department_id
         FROM sub_stage_templates
         WHERE master_stage_id = ? AND is_active = 1
         ORDER BY default_order, name`,
      ).bind(stageTemplateId).all<{ id: string; name: string; description: string; default_order: number; department_id: string | null }>();

      for (const [subIndex, sub] of (subTemplates.results ?? []).entries()) {
        const projectSubStageId = crypto.randomUUID();
        subStageTemplateToProjectSubStage.set(sub.id, projectSubStageId);
        statements.push(
          context.env.DB.prepare(
            `INSERT INTO project_sub_stages (id, project_id, project_stage_id, sub_stage_template_id, name_snapshot, description_snapshot, sequence, status, department_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'LOCKED', ?)`,
          ).bind(
            projectSubStageId,
            projectId,
            projectStageId,
            sub.id,
            sub.name,
            sub.description,
            subIndex + 1,
            sub.department_id ?? null,
          ),
        );
      }
    }
    if (input.stageAssignments) {
      statements.push(...projectStageAssignmentStatements(
        context.env.DB,
        projectId,
        stageTemplateToProjectStage,
        subStageTemplateToProjectSubStage,
        input.stageAssignments,
        actor.id,
      ));
      statements.push(context.env.DB.prepare("UPDATE projects SET stage_assignment_mode='EXPLICIT' WHERE id=?").bind(projectId));
    }
    const canonicalWallets = await hasCommonEmployeeWallets(context.env.DB);
    const accountEmployees = new Set<string>();
    for (const assignment of input.assignments) {
      const assignmentId = crypto.randomUUID();
      statements.push(
        context.env.DB.prepare(
          "INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by) VALUES (?, ?, ?, ?, ?)",
        ).bind(
          assignmentId,
          projectId,
          assignment.employeeId,
          assignment.role,
          actor.id,
        ),
      );
      if (walletEnabled && !canonicalWallets && !accountEmployees.has(assignment.employeeId)) {
        accountEmployees.add(assignment.employeeId);
        statements.push(
          context.env.DB.prepare(
            "INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name) SELECT ?, ?, 'EMPLOYEE', id, full_name FROM employees WHERE id = ?",
          ).bind(crypto.randomUUID(), projectId, assignment.employeeId),
        );
      }
    }
    statements.push(
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, after_json) VALUES (?, ?, ?, 'PROJECT_CREATED', 'PROJECT', ?, ?)",
      ).bind(
        crypto.randomUUID(),
        projectId,
        actor.id,
        projectId,
        jsonObject({ status: "AWAITING_CLIENT_APPROVAL" }),
      ),
    );
    try {
      await context.env.DB.batch(statements);


    } catch (batchError: any) {
      console.error("Project creation batch failed:", batchError);
      const errMsg = String(batchError?.message ?? "");
      if (errMsg.includes("UNIQUE constraint failed")) {
        if (errMsg.includes("users.email") || errMsg.includes("clients.email")) {
          throw new ApiError(409, "CLIENT_EMAIL_CONFLICT", "This email address is already registered to an existing user account");
        }
        if (errMsg.includes("projects.project_code") || errMsg.includes("projects_code_unique")) {
          throw new ApiError(409, "PROJECT_CODE_CONFLICT", "A project with this code already exists. Please try again");
        }
        throw new ApiError(409, "CONFLICT", "A conflicting project record already exists in the system");
      }
      if (errMsg.includes("FOREIGN KEY constraint failed")) {
        throw new ApiError(422, "FOREIGN_KEY_VIOLATION", "One or more referenced records (client, vendor, department, or employee) could not be verified");
      }
      throw batchError;
    }
    if (input.draftId) {
      try {
        await context.env.DB.prepare("DELETE FROM project_drafts WHERE id = ?").bind(input.draftId).run();
      } catch (err) {
        console.warn("Failed to delete draft after project creation:", err);
      }
    }

    // Notify assigned employees
    for (const assignment of input.assignments) {
      const uId = await getEmployeeUserId(context.env.DB, assignment.employeeId);
      if (uId && uId !== actor.id) {
        await createNotification(context.env.DB, {
          userId: uId,
          projectId,
          type: "PROJECT_ASSIGNED",
          title: `Assigned to Project: ${input.name}`,
          message: `You have been assigned to project "${input.name}" as ${assignment.role.replace(/_/g, " ")}.`,
          targetPath: `/projects/${projectId}`,
          dedupeKey: `asgn_${projectId}_${assignment.employeeId}_${assignment.role}`,
        });
      }
    }

    let createdClient: { userId: string; clientId: string; email: string; fullName: string; setupToken?: string; setupUrl?: string } | null = null;
    if (isNewClientCreated && newClientUserId && newClientId && newClientEmail && newClientFullName) {
      let setupToken: string | undefined;
      let setupUrl: string | undefined;
      try {
        const tokenInfo = await createPasswordResetToken(context.env, newClientUserId, actor.id);
        setupToken = tokenInfo.token;
        setupUrl = `/reset-password?token=${tokenInfo.token}`;
      } catch {
        // non-fatal
      }
      createdClient = {
        userId: newClientUserId,
        clientId: newClientId,
        email: newClientEmail,
        fullName: newClientFullName,
        setupToken,
        setupUrl,
      };
    }

    return context.json({ id: projectId, createdClient }, 201);
  },
);

projectRoutes.get(
  "/:projectId/assignable-employees",
  requirePermission("projects.update"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const employees = await context.env.DB.prepare(
      `SELECT e.id, u.display_name fullName, e.designation,
      e.employment_status employmentStatus, u.role,
      COALESCE((SELECT json_group_array(DISTINCT esa.stage_template_id) FROM employee_stage_assignments esa WHERE esa.employee_id=e.id), '[]') stageTemplateIdsJson,
      COALESCE((SELECT json_group_array(DISTINCT esa.sub_stage_template_id) FROM employee_stage_assignments esa WHERE esa.employee_id=e.id AND esa.sub_stage_template_id IS NOT NULL), '[]') subStageTemplateIdsJson
     FROM employees e
     JOIN users u ON u.id = e.user_id
     WHERE e.employment_status = 'ACTIVE'
       OR EXISTS (
         SELECT 1 FROM project_employee_assignments a
         WHERE a.project_id = ? AND a.employee_id = e.id AND a.removed_at IS NULL
       )
     ORDER BY u.display_name`,
    )
      .bind(projectId)
      .all();
    return context.json({ items: (employees.results ?? []).map((employee: any) => ({
      ...employee,
      stageTemplateIds: JSON.parse(employee.stageTemplateIdsJson || "[]"),
      subStageTemplateIds: JSON.parse(employee.subStageTemplateIdsJson || "[]"),
      stageTemplateIdsJson: undefined,
      subStageTemplateIdsJson: undefined,
    })) });
  },
);

projectRoutes.get("/:projectId", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  await requireClientPortalPermission(context, "project_details", projectId);
  const clientCapabilities = user.role === "CLIENT" && user.clientId
    ? await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId, projectId })
    : null;
  let project: any;
  try {
    project = await context.env.DB.prepare(
      `SELECT p.*, c.full_name client_name, c.email client_email, c.contact_number client_contact, v.name vendor_name
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id=p.id AND pc.is_primary=1
      LEFT JOIN clients c ON c.id=pc.client_id
      LEFT JOIN vendors v ON v.id=p.vendor_id
      WHERE p.id=?`,
    )
      .bind(projectId)
      .first();
  } catch (err: any) {
    if (String(err?.message ?? "").includes("vendor_id") || String(err?.message ?? "").includes("no such table: vendors")) {
      project = await context.env.DB.prepare(
        `SELECT p.*, c.full_name client_name, c.email client_email, c.contact_number client_contact, NULL as vendor_name
        FROM projects p
        LEFT JOIN project_clients pc ON pc.project_id=p.id AND pc.is_primary=1
        LEFT JOIN clients c ON c.id=pc.client_id
        WHERE p.id=?`,
      )
        .bind(projectId)
        .first();
    } else {
      throw err;
    }
  }
  if (!project)
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  await context.env.DB.batch([
    context.env.DB.prepare(
      `UPDATE project_stages SET status='IN_PROGRESS', updated_at=CURRENT_TIMESTAMP
       WHERE project_id=? AND status='ACTIVE'
         AND EXISTS (SELECT 1 FROM project_tasks t WHERE t.project_stage_id=project_stages.id)`,
    ).bind(projectId),
    ...(project.status === "ACTIVE"
      ? [
          context.env.DB.prepare(
            `UPDATE project_stages SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP
             WHERE project_id=? AND status='IN_PROGRESS'
               AND NOT EXISTS (SELECT 1 FROM project_tasks t WHERE t.project_stage_id=project_stages.id)`,
          ).bind(projectId),
        ]
      : [
          context.env.DB.prepare(
            `UPDATE project_stages SET status='LOCKED', updated_at=CURRENT_TIMESTAMP
             WHERE project_id=? AND status IN ('ACTIVE','IN_PROGRESS')
               AND NOT EXISTS (SELECT 1 FROM project_tasks t WHERE t.project_stage_id=project_stages.id)`,
          ).bind(projectId),
          context.env.DB.prepare(
            `UPDATE project_sub_stages SET status='LOCKED', updated_at=CURRENT_TIMESTAMP
             WHERE project_id=? AND status='ACTIVE'
               AND project_stage_id IN (SELECT id FROM project_stages WHERE project_id=? AND status='LOCKED')`,
          ).bind(projectId, projectId),
        ]),
  ]);
  const reworkHistorySql = `EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = ps.project_id
    AND a.target_id = ps.id AND a.action_type = 'PROJECT_STAGE_REWORKED') requiresReapproval`;
  const taskCounts = user.role === "CLIENT" ? [] : (await context.env.DB.prepare(
    "SELECT project_stage_id AS stageId, COUNT(*) AS count FROM project_tasks WHERE project_id=? AND status!='COMPLETED' GROUP BY project_stage_id",
  ).bind(projectId).all<{ stageId: string; count: number }>().catch(() => null))?.results;
  const incompleteCounts = new Map(taskCounts?.map((row) => [row.stageId, row.count]));
  const canUseStageReviews = user.role !== "CLIENT" && (await getActivePlan(context)).features.includes("site_reviews");
  const stageActionMetadata = (stage: { id: string; status: string }) => ({
    incompleteTaskCount: taskCounts ? incompleteCounts.get(stage.id) ?? 0 : null,
    canRework: stage.status === "COMPLETED" && canUseStageReviews &&
      !["DRAFT", "AWAITING_CLIENT_APPROVAL", "COMPLETED", "CANCELLED"].includes(project.status) &&
      hasModulePermission(user, "projects") &&
      isAdministrativeRole(user.role) && user.permissions.includes("project_stages.approve"),
  });
  if (user.role === "SITE_SUPERVISOR") {
    const [stages, engineer, drawings, subStages] = await Promise.all([
      context.env.DB.prepare(
        `SELECT ps.id, ps.name_snapshot name, ps.description_snapshot description, ps.sequence, ps.status,
          (SELECT COUNT(*) FROM project_tasks t WHERE t.project_stage_id=ps.id) taskCount,
          (SELECT MIN(t.created_at) FROM project_tasks t WHERE t.project_stage_id=ps.id) startedAt,
          (SELECT latest.status FROM stage_completion_submissions latest WHERE latest.project_stage_id=ps.id ORDER BY latest.submitted_at DESC, latest.rowid DESC LIMIT 1) latestCompletionSubmissionStatus,
          ps.completed_at completedAt, ${legacyStageAssignmentSql} assignedToStage, ${reworkHistorySql},
          EXISTS (SELECT 1 FROM stage_completion_submissions s
                  WHERE s.project_stage_id = ps.id AND s.status = 'AWAITING_APPROVAL') hasPendingCompletionRequest
         FROM project_stages ps WHERE ps.project_id=? ORDER BY ps.sequence`,
      )
        .bind(user.id, projectId)
        .all(),
      context.env.DB.prepare(
        "SELECT e.full_name fullName,e.contact_number contactNumber FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL LIMIT 1",
      )
        .bind(projectId)
        .first(),
      context.env.DB.prepare(
        "SELECT id,title,category,current_version currentVersion FROM project_documents WHERE project_id=? AND category IN ('DRAWING','CONSTRUCTION_DRAWING','APPROVED_DRAWING') ORDER BY created_at DESC",
      )
        .bind(projectId)
        .all(),
      context.env.DB.prepare(
        `SELECT pss.id, pss.project_stage_id projectStageId, pss.name_snapshot name, pss.name_snapshot nameSnapshot, pss.description_snapshot description,
                pss.sequence, pss.status, pss.department_id departmentId, d.name departmentName,
                pss.completed_at completedAt, pss.completed_by completedBy, pss.completion_notes completionNotes
         FROM project_sub_stages pss
         LEFT JOIN departments d ON d.id = pss.department_id
         WHERE pss.project_id = ?
         ORDER BY pss.sequence`,
      )
        .bind(projectId)
        .all<any>(),
    ]);

    const subStagesByStage = new Map<string, any[]>();
    for (const sub of subStages.results ?? []) {
      if (!subStagesByStage.has(sub.projectStageId)) subStagesByStage.set(sub.projectStageId, []);
      subStagesByStage.get(sub.projectStageId)!.push(sub);
    }

    const enrichedSupervisorStages = (stages.results ?? []).map((s: any) => ({
      ...s,
      ...stageActionMetadata(s),
      subStages: subStagesByStage.get(s.id) ?? [],
    }));

    return context.json({
      project: {
        id: (project as any).id,
        projectCode: (project as any).project_code,
        name: (project as any).name,
        workDescription: (project as any).description,
        projectType: (project as any).project_type,
        siteAddress: (project as any).address,
        siteInstructions: (project as any).site_information,
        approvedScope: (project as any).client_requirements,
        plannedStartDate: (project as any).expected_start_date,
        plannedCompletionDate: (project as any).expected_completion_date,
        operationalStatus: (project as any).status,
        siteContactName: (project as any).client_name,
        siteContactNumber: (project as any).client_contact,
        civilEngineer: engineer,
      },
      stages: enrichedSupervisorStages,
      drawings: drawings.results,
      assignments: [],
      accounts: [],
      payments: [],
      transfers: [],
      expenses: [],
      paymentRequests: [],
      activity: [],
    });
  }
  const internalFinance = user.role !== "CLIENT";
  const activitySql =
    user.role === "CLIENT"
      ? "SELECT a.id, a.action_type actionType, a.target_type targetType, a.target_id targetId, a.notes, a.created_at createdAt, a.after_json afterJson, u.display_name actorName, u.role actorRole FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.project_id=? AND a.action_type IN ('PROJECT_CREATED','PROJECT_APPROVED','PROJECT_ACTIVATED','PROJECT_STAGE_COMPLETED','DOCUMENT_UPLOADED','DOCUMENT_REVISION_UPLOADED','APPROVAL_REQUESTED','APPROVAL_DECIDED','CLIENT_PAYMENT_SUBMITTED','CLIENT_PAYMENT_CONFIRMED','CLIENT_PAYMENT_REJECTED','PROJECT_UPDATED') ORDER BY a.created_at DESC LIMIT 100"
      : "SELECT a.id, a.action_type actionType, a.target_type targetType, a.target_id targetId, a.notes, a.created_at createdAt, a.after_json afterJson, u.display_name actorName, u.role actorRole FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.project_id=? ORDER BY a.created_at DESC LIMIT 100";
  const paymentRequestsSql =
    user.role === "CLIENT"
      ? "SELECT pr.id, pr.project_id projectId, pr.amount_paise amountPaise, pr.fulfilled_amount_paise fulfilledAmountPaise, pr.purpose, pr.description, pr.due_date dueDate, pr.status, pr.target_role targetRole, pr.created_at createdAt, u.display_name requesterName FROM payment_requests pr JOIN users u ON u.id=pr.requester_user_id WHERE pr.project_id=? AND pr.target_role='CLIENT' ORDER BY pr.created_at DESC LIMIT 100"
      : "SELECT pr.id, pr.project_id projectId, pr.target_role targetRole, pr.target_user_id targetUserId, pr.amount_paise amountPaise, pr.fulfilled_amount_paise fulfilledAmountPaise, pr.purpose, pr.description, pr.due_date dueDate, pr.status, pr.decision_reason decisionReason, pr.created_at createdAt, u.display_name requesterName, target.display_name targetUserName FROM payment_requests pr JOIN users u ON u.id=pr.requester_user_id LEFT JOIN users target ON target.id=pr.target_user_id WHERE pr.project_id=? ORDER BY pr.created_at DESC LIMIT 100";

  const [
    stages,
    assignments,
    accounts,
    payments,
    transfers,
    expenses,
    paymentRequests,
    activity,
    subStages,
  ] = await Promise.all([
    (async () => {
      try {
        return await context.env.DB.prepare(
      `SELECT ps.id, ps.stage_template_id stageTemplateId, ps.name_snapshot name, ps.description_snapshot description, ps.sequence, ps.status,
              (SELECT COUNT(*) FROM project_tasks t WHERE t.project_stage_id=ps.id) taskCount,
              (SELECT MIN(t.created_at) FROM project_tasks t WHERE t.project_stage_id=ps.id) startedAt,
              (SELECT latest.status FROM stage_completion_submissions latest WHERE latest.project_stage_id=ps.id ORDER BY latest.submitted_at DESC, latest.rowid DESC LIMIT 1) latestCompletionSubmissionStatus,
              ps.completed_at completedAt, ps.completion_notes completionNotes, ps.created_at createdAt, ps.updated_at updatedAt,
              ${stageAssignmentSql} assignedToStage, ${reworkHistorySql}
       FROM project_stages ps WHERE ps.project_id=? ORDER BY ps.sequence`,
    )
      .bind(user.id, projectId)
      .all();
      } catch (error) {
        if (!String((error as Error)?.message ?? error).includes("no such table: project_stage_employee_assignments")) throw error;
        return context.env.DB.prepare(
          `SELECT ps.id, ps.stage_template_id stageTemplateId, ps.name_snapshot name, ps.description_snapshot description, ps.sequence, ps.status,
                  (SELECT COUNT(*) FROM project_tasks t WHERE t.project_stage_id=ps.id) taskCount,
                  (SELECT MIN(t.created_at) FROM project_tasks t WHERE t.project_stage_id=ps.id) startedAt,
                  (SELECT latest.status FROM stage_completion_submissions latest WHERE latest.project_stage_id=ps.id ORDER BY latest.submitted_at DESC, latest.rowid DESC LIMIT 1) latestCompletionSubmissionStatus,
                  ps.completed_at completedAt, ps.completion_notes completionNotes, ps.created_at createdAt, ps.updated_at updatedAt,
                  ${legacyStageAssignmentSql} assignedToStage, ${reworkHistorySql}
           FROM project_stages ps WHERE ps.project_id=? ORDER BY ps.sequence`,
        ).bind(user.id, projectId).all();
      }
    })(),
    context.env.DB.prepare(
      `SELECT a.id, a.role, e.id employeeId, e.user_id userId, e.full_name fullName, e.designation,
              e.contact_number contactNumber, COALESCE(e.email, u.email) email,
              COALESCE(d.name, u.department) departmentName
       FROM project_employee_assignments a
       JOIN employees e ON e.id = a.employee_id
       LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN departments d ON d.id = e.department_id
       WHERE a.project_id = ? AND a.removed_at IS NULL
       ORDER BY e.full_name`,
    )
      .bind(projectId)
      .all(),
    internalFinance
      ? context.env.DB.prepare(
        `SELECT id, holder_type holderType, holder_type accountType, holder_employee_id holderEmployeeId, name,
          (SELECT u.role FROM employees e JOIN users u ON u.id=e.user_id WHERE e.id=fa.holder_employee_id) holderRole,
          CASE WHEN project_id IS NOT NULL OR ? OR holder_employee_id=? THEN available_paise ELSE 0 END availablePaise,
          CASE WHEN project_id IS NOT NULL OR ? OR holder_employee_id=? THEN reserved_paise ELSE 0 END reservedPaise
        FROM financial_accounts fa
        WHERE (project_id=? AND (holder_type<>'EMPLOYEE' OR NOT EXISTS (SELECT 1 FROM financial_accounts c
          WHERE c.project_id IS NULL AND c.holder_type='EMPLOYEE' AND c.holder_employee_id=fa.holder_employee_id)))
          OR (project_id IS NULL AND holder_type='EMPLOYEE' AND (? OR holder_employee_id=?) AND EXISTS (SELECT 1 FROM project_employee_assignments pea
            WHERE pea.project_id=? AND pea.employee_id=fa.holder_employee_id AND pea.removed_at IS NULL))
        ORDER BY name`,
      )
        .bind(Number(user.role === "SUPER_ADMIN"),user.employeeId ?? "",Number(user.role === "SUPER_ADMIN"),user.employeeId ?? "",projectId,
          Number(isAdministrativeRole(user.role) || user.role === "ACCOUNTS"),user.employeeId ?? "",projectId)
        .all()
      : Promise.resolve({ results: [] }),
    context.env.DB.prepare(
      "SELECT id, amount_paise amountPaise, payment_date paymentDate, payment_mode paymentMode, transaction_reference transactionReference, status, intended_recipient_type intendedRecipientType, intended_recipient_employee_id intendedRecipientEmployeeId, payment_request_id paymentRequestId, receipt_r2_key receiptR2Key, receipt_file_name receiptFileName, receiving_account_id receivingAccountId, created_at createdAt FROM client_payment_submissions WHERE project_id=? ORDER BY created_at DESC LIMIT 100",
    )
      .bind(projectId)
      .all(),
    internalFinance
      ? context.env.DB.prepare(
        "SELECT id, from_account_id fromAccountId, to_account_id toAccountId, amount_paise amountPaise, transfer_date transferDate, status, reference, transfer_type transferType, payment_request_id paymentRequestId, notes, created_at createdAt FROM fund_transfers WHERE project_id=? ORDER BY created_at DESC LIMIT 100",
      )
        .bind(projectId)
        .all()
      : Promise.resolve({ results: [] }),
    internalFinance
      ? context.env.DB.prepare(
        "SELECT e.id, e.project_stage_id projectStageId, e.account_id accountId, e.expense_type_id expenseTypeId, et.name expenseTypeName, e.category, e.description, e.amount_paise amountPaise, e.payment_status paymentStatus, e.expense_date expenseDate, e.payee_name payeeName, e.reference, e.corrected_by_id correctedById, e.receipt_r2_key receiptR2Key, e.receipt_file_name receiptFileName, ps.name_snapshot stageName FROM expenses e LEFT JOIN expense_types et ON et.id=e.expense_type_id LEFT JOIN project_stages ps ON ps.id=e.project_stage_id WHERE e.project_id=? ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 200",
      )
        .bind(projectId)
        .all()
      : Promise.resolve({ results: [] }),
    context.env.DB.prepare(paymentRequestsSql).bind(projectId).all(),
    internalFinance ? context.env.DB.prepare(activitySql).bind(projectId).all() : Promise.resolve({ results: [] }),
    context.env.DB.prepare(
      `SELECT pss.id, pss.project_stage_id projectStageId, pss.name_snapshot name, pss.name_snapshot nameSnapshot, pss.description_snapshot description,
              pss.sequence, pss.status, pss.department_id departmentId, d.name departmentName,
              pss.completed_at completedAt, pss.completed_by completedBy, pss.completion_notes completionNotes
       FROM project_sub_stages pss
       LEFT JOIN departments d ON d.id = pss.department_id
       WHERE pss.project_id = ?
       ORDER BY pss.sequence`,
    )
      .bind(projectId)
      .all<any>(),
  ]);

  const subStagesByStage = new Map<string, any[]>();
  for (const sub of subStages.results ?? []) {
    if (!subStagesByStage.has(sub.projectStageId)) subStagesByStage.set(sub.projectStageId, []);
    subStagesByStage.get(sub.projectStageId)!.push(sub);
  }

  const approvedPhotosRows = await context.env.DB.prepare(`
    SELECT id, project_stage_id projectStageId, project_sub_stage_id projectSubStageId, file_name fileName, content_type contentType, size_bytes sizeBytes, created_at createdAt
    FROM stage_progress_photos spp
    WHERE project_id = ? AND ${user.role === "CLIENT" ? clientStagePhotoVisibility : "spp.is_approved = 1"}
    ORDER BY created_at ASC`
  ).bind(projectId).all().catch(() => ({ results: [] }));

  const photosByStage = new Map<string, any[]>();
  for (const ph of ((approvedPhotosRows.results ?? []) as any[])) {
    if (!photosByStage.has(ph.projectStageId)) photosByStage.set(ph.projectStageId, []);
    photosByStage.get(ph.projectStageId)!.push({
      ...ph,
      url: `/api/projects/${projectId}/stage-photos/${ph.id}`,
    });
  }

  const evidenceRows = await context.env.DB.prepare(`
    SELECT e.id, s.project_stage_id projectStageId, s.project_sub_stage_id projectSubStageId, e.file_name fileName, e.content_type contentType, e.size_bytes sizeBytes, e.created_at createdAt
    FROM stage_completion_evidence e
    JOIN stage_completion_submissions s ON s.id = e.submission_id
    WHERE s.project_id = ? AND e.project_id = s.project_id AND s.status = 'APPROVED'
    ${user.role === "CLIENT" ? `AND ${reworkCycleSql("s")}` : ""}
    ORDER BY e.created_at ASC`
  ).bind(projectId).all().catch(() => ({ results: [] }));

  for (const ev of ((evidenceRows.results ?? []) as any[])) {
    if (!photosByStage.has(ev.projectStageId)) photosByStage.set(ev.projectStageId, []);
    const existing = photosByStage.get(ev.projectStageId)!;
    if (!existing.some((p: any) => p.id === ev.id)) {
      existing.push({
        ...ev,
        url: `/api/projects/${projectId}/stage-photos/${ev.id}`,
        approvedAt: ev.createdAt,
      });
    }
  }

  const approvedSubmissions = await context.env.DB.prepare(`
    SELECT s.id submissionId, s.project_stage_id projectStageId, s.actual_completion_date actualCompletionDate,
           s.submitted_at submittedAt, s.reviewed_at approvalDate, s.remarks submissionRemarks, s.review_remarks reviewRemarks
    FROM stage_completion_submissions s
    WHERE s.project_id = ? AND s.status = 'APPROVED'
    ${user.role === "CLIENT" ? `AND ${reworkCycleSql("s")}` : ""}
    ORDER BY s.reviewed_at DESC`
  ).bind(projectId).all().catch(() => ({ results: [] }));

  const subMap = new Map<string, any>();
  for (const sub of ((approvedSubmissions.results ?? []) as any[])) {
    if (!subMap.has(sub.projectStageId)) subMap.set(sub.projectStageId, sub);
  }

  const pendingSubmissions = await context.env.DB.prepare(`
          SELECT s.id, s.status, s.project_stage_id projectStageId, s.project_sub_stage_id projectSubStageId,
                 s.actual_completion_date actualCompletionDate, s.remarks, s.submitted_at submittedAt,
                 s.submitted_by submittedBy, u.display_name submittedByName,s.return_reason returnReason,s.review_remarks reviewRemarks
          FROM stage_completion_submissions s
          JOIN users u ON u.id = s.submitted_by
          WHERE s.project_id = ? AND s.status IN (${user.role === "CLIENT" ? "'AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW'" : "'AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW'"})
          ORDER BY s.submitted_at DESC`
      ).bind(projectId).all().catch(() => ({ results: [] }));

  const pendingSubMap = new Map<string, any>();
  for (const pSub of ((pendingSubmissions.results ?? []) as any[])) {
    if (!pendingSubMap.has(pSub.projectStageId)) pendingSubMap.set(pSub.projectStageId, pSub);
  }

  const latestProgressUpdates = await context.env.DB.prepare(`
    SELECT project_stage_id projectStageId, description
    FROM stage_progress_updates
    WHERE project_id = ?
    ORDER BY submitted_at DESC`
  ).bind(projectId).all().catch(() => ({ results: [] }));

  const progressDescMap = new Map<string, string>();
  for (const u of ((latestProgressUpdates.results ?? []) as any[])) {
    if (!progressDescMap.has(u.projectStageId)) progressDescMap.set(u.projectStageId, u.description);
  }

  const clientApprover = clientCapabilities
    ? await resolveDesignatedProjectClientPermissions(context.env.DB, projectId).catch((error: unknown) => {
      if (error instanceof ApiError && ["CLIENT_APPROVER_MISSING", "CLIENT_APPROVER_AMBIGUOUS"].includes(error.code)) return null;
      throw error;
    })
    : null;
  const canClientDecideStage = clientApprover?.userId === user.id;
  const clientStageCutoffs = clientCapabilities?.stage_progress.enabled
    ? Object.fromEntries((stages.results ?? []).map((stage: any) => [
        stage.id,
        (pendingSubMap.get(stage.id) ?? (stage.status === "COMPLETED" ? subMap.get(stage.id) : null))?.actualCompletionDate ?? null,
      ]))
    : null;
  const [clientWorkHistory, clientPendingEvidence] = await Promise.all([
    clientStageCutoffs
      ? context.env.DB.prepare(
          `SELECT ps.id stageId,
                  (SELECT COUNT(*) FROM project_tasks t
                   WHERE t.project_id=ps.project_id AND t.project_stage_id=ps.id AND t.status='COMPLETED') completedTasks,
                  MIN(d.submission_date) firstWorkingDate, COUNT(DISTINCT d.submission_date) workingDays
           FROM project_stages ps
           LEFT JOIN json_each(?) cutoff ON cutoff.key=ps.id
           LEFT JOIN daily_task_updates d ON d.project_id=ps.project_id AND d.project_stage_id=ps.id
             AND (cutoff.value IS NULL OR d.submission_date<=cutoff.value)
           WHERE ps.project_id=? GROUP BY ps.id`,
        ).bind(JSON.stringify(clientStageCutoffs), projectId)
          .all<{ stageId: string; completedTasks: number; firstWorkingDate: string | null; workingDays: number }>()
      : null,
    clientStageCutoffs && pendingSubMap.size > 0
      ? context.env.DB.prepare(
          `SELECT e.id, e.submission_id submissionId, e.file_name fileName, e.content_type contentType
           FROM stage_completion_evidence e
           JOIN stage_completion_submissions s ON s.id=e.submission_id AND s.project_id=e.project_id
           WHERE s.project_id=? AND s.status IN ('AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW')
           ORDER BY e.created_at`,
        ).bind(projectId).all<{ id: string; submissionId: string; fileName: string; contentType: string }>()
      : null,
  ]);
  const clientWorkByStage = new Map(clientWorkHistory?.results.map(row => [row.stageId, row]));
  const clientEvidenceBySubmission = new Map<string, Array<{ id: string; fileName: string; contentType: string; url: string }>>();
  for (const row of clientPendingEvidence?.results ?? []) {
    const entries = clientEvidenceBySubmission.get(row.submissionId) ?? [];
    entries.push({
      id: row.id, fileName: row.fileName, contentType: row.contentType,
      url: `/api/projects/client-stage-approvals/${row.submissionId}/evidence/${row.id}`,
    });
    clientEvidenceBySubmission.set(row.submissionId, entries);
  }

  const enrichedStages = (stages.results ?? []).map((s: any) => {
    const sub = subMap.get(s.id);
    const pendingSub = pendingSubMap.get(s.id) ?? null;
    const progDesc = progressDescMap.get(s.id);
    const stagePhotos = photosByStage.get(s.id) ?? [];

    if (user.role === "CLIENT") {
      const work = clientWorkByStage.get(s.id);
      const taskStart = s.startedAt ?? null;
      const firstWork = work?.firstWorkingDate ?? null;
      const startedAt = taskStart && firstWork ? (taskStart < firstWork ? taskStart : firstWork) : taskStart ?? firstWork;
      const awaitingClient = pendingSub?.status === "AWAITING_CLIENT_APPROVAL";
      const canApprove = awaitingClient && canClientDecideStage && clientCapabilities?.stage_approval.enabled;
      const canRequestRedo = awaitingClient && canClientDecideStage && clientCapabilities?.stage_redo_request.enabled;
      const inReviewOrRework = Boolean(pendingSub) ||
        ["AWAITING_APPROVAL", "AWAITING_ADMIN_APPROVAL", "AWAITING_CLIENT_APPROVAL", "PENDING_REDO_REVIEW", "REWORK", "REJECTED"].includes(s.status) ||
        ["AWAITING_APPROVAL", "PENDING_REDO_REVIEW", "REDO_REQUIRED", "RETURNED"].includes(s.latestCompletionSubmissionStatus);
      const completed = s.status === "COMPLETED" && !pendingSub;
      const status = canApprove ? "AWAITING_CLIENT_APPROVAL"
        : completed ? "COMPLETED"
        : startedAt || inReviewOrRework || progDesc || s.status === "IN_PROGRESS" ? "IN_PROGRESS"
        : "NOT_STARTED";
      const clientSubmission = pendingSub ?? sub;
      return {
        id: s.id, stageTemplateId: s.stageTemplateId, name: s.name, sequence: s.sequence, status, displayStatus: status,
        taskCount: Number(s.taskCount ?? 0), completedTaskCount: work?.completedTasks ?? null,
        startedAt, workingDaysCount: work?.workingDays || (status === "NOT_STARTED" ? 0 : null),
        completedAt: completed ? s.completedAt : null,
        completedSubmissionId: completed ? sub?.submissionId ?? null : null,
        completionRequestSubmittedAt: clientSubmission?.submittedAt ?? null,
        hasVisibleCompletionRequest: Boolean(clientSubmission),
        completionNotes: completed ? s.completionNotes ?? sub?.submissionRemarks ?? null : null,
        approvedAt: completed ? sub?.approvalDate ?? s.completedAt ?? null : null,
        ...(pendingSub ? { clientCompletionAttachments: clientEvidenceBySubmission.get(pendingSub.id) ?? [] } : {}),
        ...(canApprove || canRequestRedo ? {
          pendingCompletionSubmission: {
            id: pendingSub.id, status: pendingSub.status, submittedAt: pendingSub.submittedAt,
            actualCompletionDate: pendingSub.actualCompletionDate, remarks: pendingSub.remarks,
            submittedByName: pendingSub.submittedByName,
          },
        } : {}),
        approvedPhotos: completed ? stagePhotos : [],
      };
    }
    return {
      ...s,
      ...stageActionMetadata(s),
      approvalDate: sub?.approvalDate ?? s.completedAt ?? null,
      progressDescription: progDesc ?? sub?.submissionRemarks ?? s.description ?? null,
      approvedRemarks: sub?.reviewRemarks || s.completionNotes || null,
      hasPendingCompletionRequest: Boolean(pendingSub),
      pendingCompletionSubmission: pendingSub,
      subStages: subStagesByStage.get(s.id) ?? [],
      approvedPhotos: stagePhotos,
    };
  });

  const { year, month, day } = getKolkataDateParts();
  const todayIso = formatDateIso(year, month, day);

  const approvalReq = await context.env.DB.prepare(
    "SELECT COUNT(*) AS count FROM approval_requests WHERE project_id=? AND status='PENDING'",
  )
    .bind(projectId)
    .first<{ count: number }>();
  const hasPendingApproval =
    project.status === "AWAITING_CLIENT_APPROVAL" ||
    Number(approvalReq?.count ?? 0) > 0;
  const isOverdue = Boolean(
    project.expected_completion_date &&
    project.expected_completion_date < todayIso &&
    project.status !== "COMPLETED" &&
    project.status !== "CANCELLED",
  );

  const projectDepts = await context.env.DB.prepare(
    "SELECT pd.department_id departmentId, d.name departmentName, d.code departmentCode FROM project_departments pd JOIN departments d ON d.id=pd.department_id WHERE pd.project_id=?",
  ).bind(projectId).all<any>();
  const stageDepartments = await context.env.DB.prepare(
    `SELECT ps.id stageId, d.id departmentId, d.name departmentName
     FROM project_stages ps
     JOIN stage_template_departments std ON std.stage_template_id=ps.stage_template_id
     JOIN departments d ON d.id=std.department_id
     WHERE ps.project_id=?
     ORDER BY d.name, ps.sequence`,
  ).bind(projectId).all<any>();

  const confirmedClientPayments = clientCapabilities?.outstanding_payments.enabled
    ? await context.env.DB.prepare("SELECT COALESCE(SUM(amount_paise), 0) total FROM client_payment_submissions WHERE project_id=? AND status='CONFIRMED'").bind(projectId).first<{ total: number }>()
    : null;
  const projectFields = internalFinance ? project : {
    id: project.id,
    project_code: project.project_code,
    name: project.name,
    description: project.description,
    project_type: project.project_type,
    address: project.address,
    site_information: project.site_information,
    client_requirements: project.client_requirements,
    client_name: project.client_name,
    client_email: project.client_email,
    client_contact: project.client_contact,
    ...(clientCapabilities?.financial_summary.enabled ? {
      agreed_value_paise: project.agreed_value_paise,
      client_budget_paise: project.client_budget_paise,
    } : {}),
    ...(confirmedClientPayments ? { outstandingBalancePaise: Math.max(0, Number(project.agreed_value_paise) - confirmedClientPayments.total) } : {}),
    approved_at: project.approved_at,
    status: project.status,
  };
  let clientProjectApprovalRequired: boolean | null = null;
  let clientStageApprovalRequired: boolean | null = null;
  let clientDocumentApprovalRequired: boolean | null = null;
  let clientPaymentRequestsEnabled: boolean | null = null;
  let clientMakePaymentsEnabled: boolean | null = null;
  if (user.role !== "CLIENT") {
    const primaryClient = await context.env.DB.prepare("SELECT client_id clientId FROM project_clients WHERE project_id=? AND is_primary=1").bind(projectId).first<{ clientId: string }>();
    if (primaryClient) {
      const designatedPermissions = await resolveClientPortalPermissions(context.env.DB, { clientId: primaryClient.clientId, projectId });
      clientProjectApprovalRequired = designatedPermissions.project_approval.enabled;
      clientStageApprovalRequired = designatedPermissions.stage_approval.enabled;
      clientDocumentApprovalRequired = false;
      clientPaymentRequestsEnabled = designatedPermissions.view_payment_requests.enabled;
      clientMakePaymentsEnabled = designatedPermissions.make_payments_submit_proof.enabled;
    }
  }
  const planFeatures = (await getActivePlan(context)).features;
  const walletEnabled = planFeatures.includes("money_management");
  const paymentsEnabled = planFeatures.includes("payments");
  const walletMode = walletEnabled && internalFinance ? await operationalWalletMode(context.env.DB, context.env, user) : null;
  const companyWallet = walletMode?.canonical && walletMode.company ? await readCompanyWallet(context.env.DB) : null;
  const projectAccounts = walletMode?.canonical
    ? (accounts.results ?? []).filter(account => account.holderType === "EMPLOYEE" &&
      !["OWNER", "SUPER_ADMIN", "CLIENT"].includes(String(account.holderRole)))
    : accounts.results;
  if (companyWallet) projectAccounts?.unshift({ ...companyWallet, holderType: "COMPANY", accountType: "COMPANY", name: "Company Wallet" });
  let stageAssignments: { results?: unknown[] } = { results: [] };
  try {
    stageAssignments = await context.env.DB.prepare(`
      SELECT ps.stage_template_id stageTemplateId, pss.sub_stage_template_id subStageTemplateId,
             a.employee_id employeeId, a.assignment_type assignmentType
      FROM project_stage_employee_assignments a
      JOIN project_stages ps ON ps.id=a.project_stage_id AND ps.project_id=a.project_id
      LEFT JOIN project_sub_stages pss ON pss.id=a.project_sub_stage_id
      WHERE a.project_id=? AND a.removed_at IS NULL
      ORDER BY ps.sequence, a.assignment_type, a.employee_id`).bind(projectId).all();
  } catch (error) {
    if (!String((error as Error)?.message ?? error).includes("no such table: project_stage_employee_assignments")) throw error;
  }
  return context.json({
    project: {
      ...projectFields,
      approvedAt: project.approved_at,
      constructionCompletedAt: project.construction_completed_at,
      siteLatitude: project.site_latitude ?? null,
      siteLongitude: project.site_longitude ?? null,
      hasPendingApproval,
      isOverdue,
      approvalStatus: hasPendingApproval
        ? "NEED_APPROVAL"
        : project.approved_at
          ? "APPROVED"
          : "NONE",
      clientProjectApprovalRequired,
      clientCanDecide: user.role === "CLIENT" ? clientApprover?.userId === user.id : undefined,
      clientStageApprovalRequired,
      clientDocumentApprovalRequired,
      clientPaymentRequestsEnabled,
      clientMakePaymentsEnabled,
      departmentIds: (projectDepts.results ?? []).map((d: any) => d.departmentId),
      departments: projectDepts.results ?? [],
      stageAssignmentMode: project.stage_assignment_mode ?? "LEGACY",
    },
    stages: clientCapabilities && !clientCapabilities.stage_progress.enabled ? [] : enrichedStages.map((stage: any) =>
      clientCapabilities && !clientCapabilities.gallery_images.enabled ? { ...stage, approvedPhotos: [] } : stage),
    stageDepartments: clientCapabilities && !clientCapabilities.stage_progress.enabled ? [] : stageDepartments.results ?? [],
    assignments: assignments.results,
    stageAssignments: user.role === "CLIENT" ? [] : stageAssignments.results ?? [],
    accounts: walletEnabled && internalFinance ? projectAccounts : [],
    usesCommonCompanyWallet: Boolean(walletMode?.common),
    payments: !paymentsEnabled || (clientCapabilities && !clientCapabilities.payment_history.enabled) ? [] : payments.results,
    transfers: walletEnabled && user.role !== "CLIENT" ? transfers.results : [],
    expenses: expenses.results,
    paymentRequests: !paymentsEnabled || (clientCapabilities && !clientCapabilities.view_payment_requests.enabled) ? [] : paymentRequests.results,
    activity: activity.results,
    capabilities: clientCapabilities ? Object.fromEntries(Object.entries(clientCapabilities).map(([key, value]) => [key, value.enabled])) : undefined,
  });
});

projectRoutes.get("/:projectId/financial-overview", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "FINANCIAL_SCOPE_FORBIDDEN",
      "Site supervisors can only view their own project account activity",
    );

  if (user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Clients are not authorized to view internal financial reports",
    );
  }

  const rawPreset = context.req.query("preset");
  const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
  const preset: DateRangePreset = parsedPreset.success
    ? parsedPreset.data
    : "THIS_MONTH";
  const customStart = context.req.query("startDate");
  const customEnd = context.req.query("endDate");

  const filter = calculateDateRange(preset, customStart, customEnd);
  const service = new FinancialReportsService(context.env.DB, user);
  const details = await service.getProjectFinancialDetails(projectId, filter);
  return context.json(details);
});

projectRoutes.get("/:projectId/payments-breakdown", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  await requireClientPortalPermission(context, "payment_history", projectId);
  const user = context.get("user");
  const clientPermissions = user.role === "CLIENT" && user.clientId
    ? await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId, projectId })
    : null;
  if (user.role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "FINANCIAL_SCOPE_FORBIDDEN",
      "Site supervisors cannot view project payment history",
    );

  const rawPreset = context.req.query("preset");
  const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
  const preset: DateRangePreset = parsedPreset.success
    ? parsedPreset.data
    : "THIS_MONTH";
  const customStart = context.req.query("startDate");
  const customEnd = context.req.query("endDate");
  const filter = calculateDateRange(preset, customStart, customEnd);

  const sortOrder =
    (context.req.query("sort") ?? "DESC").toUpperCase() === "ASC"
      ? "ASC"
      : "DESC";

  const project = await context.env.DB.prepare(
    "SELECT agreed_value_paise FROM projects WHERE id = ?",
  )
    .bind(projectId)
    .first<{ agreed_value_paise: number }>();
  if (!project)
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  const agreedValuePaise = Number(project.agreed_value_paise);

  // Lifetime
  const lifetimeRow = await context.env.DB.prepare(
    "SELECT COALESCE(SUM(amount_paise), 0) AS total, COUNT(id) AS count FROM client_payment_submissions WHERE project_id = ? AND status = 'CONFIRMED'",
  )
    .bind(projectId)
    .first<{ total: number; count: number }>();
  const lifetimeReceivedPaise = Number(lifetimeRow?.total ?? 0);
  const lifetimeCount = Number(lifetimeRow?.count ?? 0);

  // Period
  let periodWhere = "WHERE cp.project_id = ? AND cp.status = 'CONFIRMED'";
  const periodParams: unknown[] = [projectId];
  if (preset !== "ALL_TIME") {
    periodWhere += " AND cp.payment_date >= ? AND cp.payment_date <= ?";
    periodParams.push(filter.startDate, filter.endDate);
  }
  const periodRow = await context.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_paise), 0) AS total, COUNT(id) AS count FROM client_payment_submissions cp ${periodWhere}`,
  )
    .bind(...periodParams)
    .first<{ total: number; count: number }>();
  const periodReceivedPaise = Number(periodRow?.total ?? 0);
  const periodCount = Number(periodRow?.count ?? 0);

  const outstandingReceivablePaise = agreedValuePaise - lifetimeReceivedPaise;

  // Transaction list
  const items = await context.env.DB.prepare(
    `
    SELECT
      cp.id,
      cp.payment_date AS paymentDate,
      cp.amount_paise AS amountPaise,
      cp.payment_mode AS paymentMode,
      cp.transaction_reference AS transactionReference,
      cp.status,
      cp.notes,
      cp.created_at AS createdAt,
      c.full_name AS clientName,
      p.name AS projectName,
      p.project_code AS projectCode,
      u.display_name AS submittedByName
    FROM client_payment_submissions cp
    JOIN projects p ON p.id = cp.project_id
    JOIN clients c ON c.id = cp.client_id
    LEFT JOIN users u ON u.id = cp.submitted_by
    ${periodWhere}
    ORDER BY cp.payment_date ${sortOrder}, cp.created_at ${sortOrder}
  `,
  )
    .bind(...periodParams)
    .all();

  return context.json({
    summary: {
      ...(!clientPermissions || clientPermissions.financial_summary.enabled ? { agreedValuePaise } : {}),
      lifetimeReceivedPaise,
      lifetimeCount,
      periodReceivedPaise,
      periodCount,
      ...(!clientPermissions || clientPermissions.outstanding_payments.enabled ? { outstandingReceivablePaise } : {}),
      ...(!clientPermissions || (clientPermissions.financial_summary.enabled && clientPermissions.outstanding_payments.enabled)
        ? { collectionPercentage: agreedValuePaise > 0 ? (lifetimeReceivedPaise / agreedValuePaise) * 100 : 0 }
        : {}),
    },
    period: filter,
    items: items.results,
  });
});

projectRoutes.get("/:projectId/expenses-breakdown", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "FINANCIAL_SCOPE_FORBIDDEN",
      "Site supervisors can only view expenses they submitted",
    );
  if (user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Clients are not authorized to view internal expenses",
    );
  }

  const rawPreset = context.req.query("preset");
  const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
  const preset: DateRangePreset = parsedPreset.success
    ? parsedPreset.data
    : "THIS_MONTH";
  const customStart = context.req.query("startDate");
  const customEnd = context.req.query("endDate");
  const filter = calculateDateRange(preset, customStart, customEnd);
  const selectedCategory = context.req.query("category");

  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  const paidAmount = expenseOnly ? "CASE WHEN e.payment_status='PAID' THEN e.amount_paise ELSE e.amount_paid_paise END" : "e.amount_paise";
  const paidStatus = expenseOnly ? "e.payment_status IN ('PAID','PARTIALLY_PAID')" : "e.payment_status='PAID'";
  // Lifetime spent
  const lifetimeRow = await context.env.DB.prepare(
    `SELECT COALESCE(SUM(${paidAmount}),0) AS total FROM expenses e WHERE project_id=? AND ${paidStatus} AND corrected_by_id IS NULL`,
  )
    .bind(projectId)
    .first<{ total: number }>();
  const lifetimeSpentPaise = Number(lifetimeRow?.total ?? 0);

  // Period spent
  let periodClause =
    `WHERE e.project_id = ? AND ${paidStatus} AND e.corrected_by_id IS NULL`;
  const periodParams: unknown[] = [projectId];
  if (preset !== "ALL_TIME") {
    periodClause += " AND e.expense_date >= ? AND e.expense_date <= ?";
    periodParams.push(filter.startDate, filter.endDate);
  }

  const periodRow = await context.env.DB.prepare(
    `SELECT COALESCE(SUM(${paidAmount}), 0) AS total FROM expenses e ${periodClause}`,
  )
    .bind(...periodParams)
    .first<{ total: number }>();
  const periodSpentPaise = Number(periodRow?.total ?? 0);

  // Category summary in period
  const catRows = await context.env.DB.prepare(
    `
    SELECT
      e.category,
      COALESCE(SUM(${paidAmount}), 0) AS amountPaise,
      COUNT(e.id) AS transactionCount
    FROM expenses e
    ${periodClause}
    GROUP BY e.category
    ORDER BY amountPaise DESC
  `,
  )
    .bind(...periodParams)
    .all<{ category: string; amountPaise: number; transactionCount: number }>();

  const categoryBreakdown = (catRows.results ?? []).map((row) => {
    const amount = Number(row.amountPaise);
    return {
      category: row.category,
      categoryLabel: getCategoryDisplayName(row.category),
      amountPaise: amount,
      transactionCount: Number(row.transactionCount),
      percentageOfTotal:
        periodSpentPaise > 0 ? (amount / periodSpentPaise) * 100 : 0,
    };
  });

  // Transaction items
  let txClause = periodClause;
  const txParams = [...periodParams];
  if (selectedCategory) {
    txClause += " AND e.category = ?";
    txParams.push(selectedCategory);
  }

  const items = await context.env.DB.prepare(
    `
    SELECT
      e.id,
      e.category,
      e.expense_date AS expenseDate,
      e.amount_paise AS amountPaise,
      e.payment_status AS paymentStatus,
      e.description,
      e.payee_name AS payeeName,
      e.reference,
      e.created_at AS createdAt,
      ps.name_snapshot AS stageName,
      fa.name AS accountName,
      u.display_name AS createdByName
    FROM expenses e
    LEFT JOIN project_stages ps ON ps.id = e.project_stage_id
    LEFT JOIN financial_accounts fa ON fa.id = e.account_id
    LEFT JOIN users u ON u.id = e.created_by
    ${txClause}
    ORDER BY e.expense_date DESC, e.created_at DESC
  `,
  )
    .bind(...txParams)
    .all();

  return context.json({
    summary: {
      lifetimeSpentPaise,
      periodSpentPaise,
      categoryBreakdown,
    },
    period: filter,
    items: items.results.map((r: any) => ({
      ...r,
      categoryLabel: getCategoryDisplayName(r.category),
    })),
  });
});

projectRoutes.get("/:projectId/cash-flow", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "FINANCIAL_SCOPE_FORBIDDEN",
      "Site supervisors cannot view project cash flow",
    );
  if (user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Clients are not authorized to view cash flow",
    );
  }

  const rawPreset = context.req.query("preset");
  const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
  const preset: DateRangePreset = parsedPreset.success
    ? parsedPreset.data
    : "THIS_MONTH";
  const customStart = context.req.query("startDate");
  const customEnd = context.req.query("endDate");
  const filter = calculateDateRange(preset, customStart, customEnd);

  // 1. Prior-to-period receipts & spending
  let openingCashPositionPaise = 0;
  if (preset !== "ALL_TIME") {
    const priorReceiptsRow = await context.env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise), 0) AS total FROM client_payment_submissions WHERE project_id = ? AND status = 'CONFIRMED' AND payment_date < ?",
    )
      .bind(projectId, filter.startDate)
      .first<{ total: number }>();
    const priorReceivedPaise = Number(priorReceiptsRow?.total ?? 0);

    const priorExpensesRow = await context.env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses WHERE project_id = ? AND payment_status = 'PAID' AND expense_date < ?",
    )
      .bind(projectId, filter.startDate)
      .first<{ total: number }>();
    const priorSpentPaise = Number(priorExpensesRow?.total ?? 0);

    openingCashPositionPaise = priorReceivedPaise - priorSpentPaise;
  }

  // 2. In-period receipts & spending
  let receiptsWhere = "WHERE project_id = ? AND status = 'CONFIRMED'";
  const receiptsParams: unknown[] = [projectId];
  let expensesWhere = "WHERE project_id = ? AND payment_status = 'PAID'";
  const expensesParams: unknown[] = [projectId];

  if (preset !== "ALL_TIME") {
    receiptsWhere += " AND payment_date >= ? AND payment_date <= ?";
    receiptsParams.push(filter.startDate, filter.endDate);
    expensesWhere += " AND expense_date >= ? AND expense_date <= ?";
    expensesParams.push(filter.startDate, filter.endDate);
  }

  const periodReceiptsRow = await context.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM client_payment_submissions ${receiptsWhere}`,
  )
    .bind(...receiptsParams)
    .first<{ total: number }>();
  const periodReceivedPaise = Number(periodReceiptsRow?.total ?? 0);

  const periodExpensesRow = await context.env.DB.prepare(
    `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses ${expensesWhere}`,
  )
    .bind(...expensesParams)
    .first<{ total: number }>();
  const periodSpentPaise = Number(periodExpensesRow?.total ?? 0);

  const netCashMovementPaise = periodReceivedPaise - periodSpentPaise;
  const closingCashPositionPaise =
    openingCashPositionPaise + netCashMovementPaise;

  // 3. Transactions for running balance table
  const receipts = await context.env.DB.prepare(
    `
    SELECT
      id,
      payment_date AS date,
      amount_paise AS amountPaise,
      'MONEY_IN' AS direction,
      'Client Payment: ' || payment_mode || CASE WHEN transaction_reference != '' THEN ' (' || transaction_reference || ')' ELSE '' END AS description,
      created_at AS createdAt
    FROM client_payment_submissions
    ${receiptsWhere}
  `,
  )
    .bind(...receiptsParams)
    .all<any>();

  const expList = await context.env.DB.prepare(
    `
    SELECT
      id,
      expense_date AS date,
      amount_paise AS amountPaise,
      'MONEY_OUT' AS direction,
      'Expense: ' || category || ' - ' || description AS description,
      created_at AS createdAt
    FROM expenses
    ${expensesWhere}
  `,
  )
    .bind(...expensesParams)
    .all<any>();

  // Merge & sort chronologically (date ASC, createdAt ASC)
  const allMovements = [
    ...(receipts.results ?? []).map((r) => ({
      ...r,
      amountPaise: Number(r.amountPaise),
    })),
    ...(expList.results ?? []).map((e) => ({
      ...e,
      amountPaise: Number(e.amountPaise),
    })),
  ].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return (a.createdAt || "").localeCompare(b.createdAt || "");
  });

  let currentBalance = openingCashPositionPaise;
  const entries = allMovements.map((tx) => {
    if (tx.direction === "MONEY_IN") {
      currentBalance += tx.amountPaise;
      return {
        id: tx.id,
        date: tx.date,
        description: tx.description,
        moneyInPaise: tx.amountPaise,
        moneyOutPaise: 0,
        runningBalancePaise: currentBalance,
      };
    } else {
      currentBalance -= tx.amountPaise;
      return {
        id: tx.id,
        date: tx.date,
        description: tx.description,
        moneyInPaise: 0,
        moneyOutPaise: tx.amountPaise,
        runningBalancePaise: currentBalance,
      };
    }
  });

  // 4. Daily timeline aggregation for chart
  const dateMap = new Map<
    string,
    { inflowPaise: number; outflowPaise: number }
  >();
  for (const tx of allMovements) {
    const existing = dateMap.get(tx.date) ?? {
      inflowPaise: 0,
      outflowPaise: 0,
    };
    if (tx.direction === "MONEY_IN") existing.inflowPaise += tx.amountPaise;
    else existing.outflowPaise += tx.amountPaise;
    dateMap.set(tx.date, existing);
  }

  const chartTimeline = [...dateMap.keys()].sort().map((date) => {
    const d = dateMap.get(date)!;
    return {
      date,
      inflowPaise: d.inflowPaise,
      outflowPaise: d.outflowPaise,
      netMovementPaise: d.inflowPaise - d.outflowPaise,
    };
  });

  return context.json({
    summary: {
      openingCashPositionPaise,
      periodReceivedPaise,
      periodSpentPaise,
      netCashMovementPaise,
      closingCashPositionPaise,
    },
    period: filter,
    chartTimeline,
    entries,
  });
});

// ==========================================
// MASTER FINANCIAL MANAGEMENT SYSTEM ENDPOINTS
// ==========================================

// 1. Payment Requests
projectRoutes.post("/:projectId/payment-requests", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Clients cannot initiate payment requests",
    );
  }
  if (!isAdministrativeRole(user.role)) {
    const hasPermission =
      user.permissions.includes("project_funds.request") ||
      user.role === "CIVIL_ENGINEER" ||
      user.role === "PROJECT_MANAGER" ||
      user.role === "SITE_SUPERVISOR" ||
      user.role === "ACCOUNTS";
    if (!hasPermission) {
      throw new ApiError(403, "FORBIDDEN", "You do not have permission to request project funds");
    }
  }
  const input = await parseJson(context, paymentRequestSchema);
  const retry = await paymentRetry(context.env.DB,"CREATE_PROJECT_PAYMENT_REQUEST",input.idempotencyKey,user.id,{projectId,...input});
  const prior = await retry?.replay();
  if (prior) return context.json(await context.env.DB.prepare("SELECT * FROM payment_requests WHERE id=?").bind(prior.id).first());

  if (user.role === "SITE_SUPERVISOR" || user.role === "SITE_ENGINEER" || user.role === "EMPLOYEE") {
    if (input.targetRole === "CLIENT") {
      throw new ApiError(
        403,
        "REQUEST_ROLE_INVALID",
        "Site staff must request funds from the assigned Civil Engineer or Company",
      );
    }
  }

  // Financial safety validation for client payment requests
  if (input.targetRole === "CLIENT") {
    const projectRow = await context.env.DB.prepare(
      "SELECT agreed_value_paise FROM projects WHERE id=?",
    ).bind(projectId).first<{ agreed_value_paise: number }>();
    const agreedPaise = Number(projectRow?.agreed_value_paise || 0);

    const confirmedRow = await context.env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise), 0) AS total_received FROM client_payment_submissions WHERE project_id=? AND status='CONFIRMED'",
    ).bind(projectId).first<{ total_received: number }>();
    const totalReceivedPaise = Number(confirmedRow?.total_received || 0);
    const outstandingBalancePaise = Math.max(0, agreedPaise - totalReceivedPaise);

    const pendingReqRow = await context.env.DB.prepare(
      "SELECT COALESCE(SUM(amount_paise - fulfilled_amount_paise), 0) AS total_pending FROM payment_requests WHERE project_id=? AND target_role='CLIENT' AND status IN ('PENDING', 'PARTIALLY_FULFILLED')",
    ).bind(projectId).first<{ total_pending: number }>();
    const pendingRequestsPaise = Number(pendingReqRow?.total_pending || 0);
    const maxRequestablePaise = Math.max(0, outstandingBalancePaise - pendingRequestsPaise);

    if (input.amountPaise > maxRequestablePaise) {
      throw new ApiError(
        422,
        "AMOUNT_EXCEEDS_OUTSTANDING_BALANCE",
        `Requested amount (${formatInr(input.amountPaise)}) exceeds the available requestable balance of ${formatInr(maxRequestablePaise)}.`,
      );
    }
  }

  let targetUserId = input.targetUserId ?? null;
  if (input.targetRole === "CIVIL_ENGINEER" && !targetUserId) {
    const engineer = await context.env.DB.prepare(
      "SELECT e.user_id FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL LIMIT 1",
    )
      .bind(projectId)
      .first<{ user_id: string }>();
    if (!engineer?.user_id)
      throw new ApiError(
        422,
        "NO_CIVIL_ENGINEER_ASSIGNED",
        "No Civil Engineer is assigned to this project",
      );
    targetUserId = engineer.user_id;
  }

  if (input.targetRole === "CLIENT" && !targetUserId) {
    let client = await context.env.DB.prepare(
      "SELECT c.user_id FROM project_clients pc JOIN clients c ON c.id=pc.client_id WHERE pc.project_id=? AND pc.is_primary=1 LIMIT 1",
    )
      .bind(projectId)
      .first<{ user_id: string }>();
    if (!client?.user_id) {
      client = await context.env.DB.prepare(
        "SELECT c.user_id FROM project_clients pc JOIN clients c ON c.id=pc.client_id WHERE pc.project_id=? LIMIT 1",
      )
        .bind(projectId)
        .first<{ user_id: string }>();
    }
    const clientRecord = await context.env.DB.prepare(
      "SELECT c.id FROM project_clients pc JOIN clients c ON c.id=pc.client_id WHERE pc.project_id=? LIMIT 1",
    ).bind(projectId).first<{ id: string }>();
    if (!clientRecord) {
      throw new ApiError(422, "NO_CLIENT_ASSIGNED", "No client is assigned to this project");
    }
    targetUserId = client?.user_id ?? null;
  }

  const id = crypto.randomUUID();
  const statements = [
    context.env.DB.prepare(
      `INSERT INTO payment_requests (id, project_id, requester_user_id, target_role, target_user_id, amount_paise, fulfilled_amount_paise, purpose, description, due_date, status)
      SELECT ?,?,?,?,?,?,0,?,?,?,'PENDING' WHERE ?<>'CLIENT' OR ? <= (
        SELECT MAX(0,p.agreed_value_paise
          -COALESCE((SELECT SUM(amount_paise) FROM client_payment_submissions WHERE project_id=p.id AND status='CONFIRMED'),0)
          -COALESCE((SELECT SUM(amount_paise-fulfilled_amount_paise) FROM payment_requests
            WHERE project_id=p.id AND target_role='CLIENT' AND status IN ('PENDING','PARTIALLY_FULFILLED')),0))
        FROM projects p WHERE p.id=?
      )`,
    ).bind(
      id,
      projectId,
      user.id,
      input.targetRole,
      targetUserId,
      input.amountPaise,
      input.purpose,
      input.description,
      input.dueDate ?? null,input.targetRole,input.amountPaise,projectId,
    ),
    ...(retry ? [retry.statement(id)] : []),
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes, after_json) SELECT ?,?,?,'PAYMENT_REQUEST_CREATED','PAYMENT_REQUEST',?,?,? WHERE EXISTS (SELECT 1 FROM payment_requests WHERE id=?)",
    ).bind(
      crypto.randomUUID(),
      projectId,
      user.id,
      id,
      input.purpose,
      jsonObject({
        amountPaise: input.amountPaise,
        targetRole: input.targetRole,
      }),id,
    ),
  ];
  if (input.targetRole === "CLIENT" && targetUserId) {
    const client = await context.env.DB.prepare("SELECT id FROM clients WHERE user_id=?").bind(targetUserId).first<{ id: string }>();
    let canViewPaymentRequests = true;
    if (client) {
      const perms = await resolveClientPortalPermissions(context.env.DB, { clientId: client.id, projectId });
      canViewPaymentRequests = perms.view_payment_requests.enabled;
    }
    if (canViewPaymentRequests) {
      const projectRow = await context.env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      const projName = projectRow?.name || "Project";
      const formattedAmount = formatInr(input.amountPaise);
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO notifications (id,user_id,project_id,type,title,message,target_path) SELECT ?,?,?,'MONEY_REQUEST',?,?,? WHERE EXISTS (SELECT 1 FROM payment_requests WHERE id=?)",
        ).bind(
          `notif_${id.slice(0, 20)}`,
          targetUserId,
          projectId,
          `Money Request: ${projName}`,
          `G2C Construction has requested ${formattedAmount} for your project "${projName}". (${input.purpose})`,
          `/payments?projectId=${projectId}&tab=requests`,id,
        ),
      );
    }
  } else if (user.role === "SITE_SUPERVISOR" && targetUserId) {
    statements.push(
      context.env.DB.prepare(
        "INSERT OR IGNORE INTO notifications (id,user_id,project_id,type,title,message,target_path) SELECT ?,?,?,'FUND_REQUEST_CREATED','New Fund Request',?,'/projects' WHERE EXISTS (SELECT 1 FROM payment_requests WHERE id=?)",
      ).bind(
        `notif_${id.slice(0, 20)}`,
        targetUserId,
        projectId,
        `${user.displayName}: ${input.purpose}`,id,
      ),
    );
  }
  try {
    const result = await context.env.DB.batch(statements);
    if (!result[0]?.meta.changes) throw new ApiError(409,"REQUEST_CAPACITY_CHANGED","The remaining requestable amount changed.");


  } catch (error) {
    const prior = await retry?.replay();
    if (prior) return context.json(await context.env.DB.prepare("SELECT * FROM payment_requests WHERE id=?").bind(prior.id).first());
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      409,
      "PAYMENT_REQUEST_CONFLICT",
      "Payment request already submitted or retried",
    );
  }

  const created = await context.env.DB.prepare(
    "SELECT * FROM payment_requests WHERE id=?",
  )
    .bind(id)
    .first();
  return context.json(created, 201);
});

projectRoutes.get("/:projectId/payment-requests", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  await requireClientPortalPermission(context, "view_payment_requests", projectId);
  const user = context.get("user");

  let query = `
    SELECT pr.*, requester.display_name AS requesterName, target.display_name AS targetUserName
    FROM payment_requests pr
    JOIN users requester ON requester.id = pr.requester_user_id
    LEFT JOIN users target ON target.id = pr.target_user_id
    WHERE pr.project_id = ?
  `;
  const params: unknown[] = [projectId];

  if (user.role === "CLIENT") {
    query += " AND pr.target_role = 'CLIENT'";
  } else if (user.role === "SITE_SUPERVISOR") {
    query += " AND pr.requester_user_id = ?";
    params.push(user.id);
  }

  query += " ORDER BY pr.created_at DESC LIMIT 100";
  const requests = await context.env.DB.prepare(query)
    .bind(...params)
    .all();
  return context.json({ items: requests.results });
});

projectRoutes.post(
  "/:projectId/payment-requests/:requestId/cancel",
  async (context) => {
    const projectId = context.req.param("projectId");
    const requestId = context.req.param("requestId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema);

    const request = await context.env.DB.prepare(
      "SELECT * FROM payment_requests WHERE id=? AND project_id=?",
    )
      .bind(requestId, projectId)
      .first<any>();
    if (!request)
      throw new ApiError(404, "REQUEST_NOT_FOUND", "Payment request not found");
    if (!["PENDING", "PARTIALLY_FULFILLED"].includes(request.status)) {
      throw new ApiError(
        409,
        "REQUEST_ALREADY_DECIDED",
        "Payment request is not in a cancellable state",
      );
    }
    if (
      !isAdministrativeRole(user.role) &&
      request.requester_user_id !== user.id
    ) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Only the requester or an administrator can cancel this request",
      );
    }

    await context.env.DB.batch([
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'CANCEL_PAYMENT_REQUEST', ?, ?)",
      ).bind(input.idempotencyKey, user.id, requestId),
      context.env.DB.prepare(
        "UPDATE payment_requests SET status='CANCELLED', decision_reason=?, decided_by=?, decided_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND project_id=?",
      ).bind(input.reason, user.id, requestId, projectId),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'PAYMENT_REQUEST_CANCELLED', 'PAYMENT_REQUEST', ?, ?)",
      ).bind(crypto.randomUUID(), projectId, user.id, requestId, input.reason),
    ]);

    return context.json({ id: requestId, status: "CANCELLED" });
  },
);

projectRoutes.post(
  "/:projectId/payment-requests/:requestId/reject",
  async (context) => {
    const projectId = context.req.param("projectId");
    const requestId = context.req.param("requestId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema);

    const request = await context.env.DB.prepare(
      "SELECT * FROM payment_requests WHERE id=? AND project_id=?",
    )
      .bind(requestId, projectId)
      .first<any>();
    if (!request)
      throw new ApiError(404, "REQUEST_NOT_FOUND", "Payment request not found");
    if (request.status !== "PENDING") {
      throw new ApiError(
        409,
        "REQUEST_ALREADY_DECIDED",
        "Payment request is not in a rejectable state",
      );
    }
    const isTarget =
      request.target_user_id === user.id ||
      (request.target_role === "COMPANY" &&
        (isAdministrativeRole(user.role) || user.role === "ACCOUNTS"));
    if (!isAdministrativeRole(user.role) && !isTarget)
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Only the intended recipient can reject this request",
      );

    const stmts: any[] = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'REJECT_PAYMENT_REQUEST', ?, ?)",
      ).bind(input.idempotencyKey, user.id, requestId),
      context.env.DB.prepare(
        "UPDATE payment_requests SET status='REJECTED', decision_reason=?, decided_by=?, decided_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND project_id=? AND status='PENDING'",
      ).bind(input.reason, user.id, requestId, projectId),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'PAYMENT_REQUEST_REJECTED', 'PAYMENT_REQUEST', ?, ?)",
      ).bind(crypto.randomUUID(), projectId, user.id, requestId, input.reason),
    ];

    if (request.requester_user_id && request.requester_user_id !== user.id) {
      const projectRow = await context.env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      stmts.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO notifications (id,user_id,project_id,type,title,message,target_path) VALUES (?,?,?,'PAYMENT_REQUEST_REJECTED',?,?,?)",
        ).bind(
          `notif_rej_${requestId.slice(0, 18)}`,
          request.requester_user_id,
          projectId,
          `Payment Request Rejected: ${projectRow?.name || "Project"}`,
          `Your payment request for "${request.purpose}" was rejected.${input.reason ? ` Reason: ${input.reason}` : ""}`,
          `/projects/${projectId}?tab=payments`,
        ),
      );
    }

    await context.env.DB.batch(stmts);

    return context.json({ id: requestId, status: "REJECTED" });
  },
);

// 2. Client Payment Submission
projectRoutes.post("/:projectId/payments", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  await requireClientPortalPermission(context, "make_payments_submit_proof", projectId);
  const user = context.get("user");
  if (!["CLIENT", "SUPER_ADMIN", "ADMIN", "OWNER", "ACCOUNTS"].includes(user.role))
    throw new ApiError(
      403,
      "CLIENT_PAYMENT_FORBIDDEN",
      "You cannot create client payments",
    );

  let clientId = user.clientId;
  if (!clientId) {
    if (user.role === "CLIENT") {
      throw new ApiError(
        403,
        "CLIENT_PROFILE_REQUIRED",
        "Client profile is unavailable",
      );
    }
    const projectClient = await context.env.DB.prepare(
      "SELECT client_id FROM project_clients WHERE project_id=? AND is_primary=1 LIMIT 1",
    )
      .bind(projectId)
      .first<{ client_id: string }>();
    if (!projectClient?.client_id) {
      throw new ApiError(
        422,
        "NO_CLIENT_ASSIGNED",
        "No client assigned to this project",
      );
    }
    clientId = projectClient.client_id;
  }

  const input = await parseJson(context, paymentSubmissionSchema);
  const retry = await paymentRetry(context.env.DB,"SUBMIT_PROJECT_CLIENT_PAYMENT",input.idempotencyKey,user.id,{projectId,...input});
  const prior = await retry?.replay();
  if (prior) {
    const row = await context.env.DB.prepare("SELECT status FROM client_payment_submissions WHERE id=?").bind(prior.id).first();
    return context.json({id:prior.id,status:row?.status,isDuplicate:true});
  }

  let recipientEmployeeId = input.intendedRecipientEmployeeId ?? null;
  if (input.intendedRecipientType === "CIVIL_ENGINEER") {
    if (!recipientEmployeeId) {
      const engineer = await context.env.DB.prepare(
        "SELECT a.employee_id FROM project_employee_assignments a WHERE a.project_id=? AND a.role='CIVIL_ENGINEER' AND a.removed_at IS NULL LIMIT 1",
      )
        .bind(projectId)
        .first<{ employee_id: string }>();
      if (!engineer?.employee_id) {
        throw new ApiError(
          422,
          "NO_CIVIL_ENGINEER_ASSIGNED",
          "No Civil Engineer is assigned to receive this payment",
        );
      }
      recipientEmployeeId = engineer.employee_id;
    } else {
      const valid = await context.env.DB.prepare(
        "SELECT 1 FROM project_employee_assignments WHERE project_id=? AND employee_id=? AND role='CIVIL_ENGINEER' AND removed_at IS NULL",
      )
        .bind(projectId, recipientEmployeeId)
        .first();
      if (!valid)
        throw new ApiError(
          422,
          "RECIPIENT_INVALID",
          "Specified recipient is not an assigned Civil Engineer on this project",
        );
    }
  }

  if (input.paymentRequestId) {
    const pr = await context.env.DB.prepare(
      "SELECT * FROM payment_requests WHERE id=? AND project_id=? AND target_role='CLIENT' AND (target_user_id IS NULL OR target_user_id=(SELECT user_id FROM clients WHERE id=?))",
    )
      .bind(input.paymentRequestId, projectId,clientId)
      .first<any>();
    if (!pr)
      throw new ApiError(
        422,
        "PAYMENT_REQUEST_INVALID",
        "Linked payment request not found or not addressed to client",
      );
    // Preserve a real receipt even when its request is full. Confirmation requires explicit reconciliation.
  }

  const id = crypto.randomUUID();
  try {
    await context.env.DB.batch([
    context.env.DB.prepare(
      `INSERT INTO client_payment_submissions (
      id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, notes,
      intended_recipient_type, intended_recipient_employee_id, payment_request_id, receipt_r2_key, receipt_file_name,
      status, submitted_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_CONFIRMATION', ?)`,
    ).bind(
      id,
      projectId,
      clientId,
      input.amountPaise,
      input.paymentDate,
      input.paymentMode,
      input.transactionReference,
      input.notes,
      input.intendedRecipientType,
      recipientEmployeeId,
      input.paymentRequestId ?? null,
      input.receiptR2Key ?? null,
      input.receiptFileName ?? null,
      user.id,
    ),
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, after_json) VALUES (?, ?, ?, 'CLIENT_PAYMENT_SUBMITTED', 'CLIENT_PAYMENT', ?, ?)",
    ).bind(
      crypto.randomUUID(),
      projectId,
      user.id,
      id,
      jsonObject({
        amountPaise: input.amountPaise,
        status: "PENDING_CONFIRMATION",
        intendedRecipientType: input.intendedRecipientType,
        paymentRequestId: input.paymentRequestId ?? null,
      }),
    ),
    ...(retry ? [retry.statement(id)] : []),
    ]);
  } catch (error) {
    const prior = await retry?.replay();
    if (prior) return context.json({id:prior.id,status:"PENDING_CONFIRMATION",isDuplicate:true});
    throw error;
  }

  // Notify authorized Admin/finance verification users
  const adminIds = await getAdminUserIds(context.env.DB);
  const projectRow = await context.env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
  const formattedAmount = formatCurrencyInr(input.amountPaise / 100);
  const paySubNotifications = adminIds
    .filter((uid) => uid !== user.id)
    .map((adminId) => ({
      userId: adminId,
      projectId,
      type: "PAYMENT_SUBMITTED",
      title: `Payment Submitted: ${projectRow?.name || "Project"}`,
      message: `${user.displayName} submitted payment of ${formattedAmount}${input.transactionReference ? ` (Ref: ${input.transactionReference})` : ""}.`,
      targetPath: `/projects/${projectId}?tab=payments&paymentId=${id}`,
      dedupeKey: `pay_sub_${id}`,
    }));
  await createNotifications(context.env.DB, paySubNotifications);

  return context.json({ id, status: "PENDING_CONFIRMATION" }, 201);
});

// 3. Payment Confirmation (Atomic Guarded)
projectRoutes.post(
  "/:projectId/payments/:paymentId/confirm",
  requirePermission("payments.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    const paymentId = context.req.param("paymentId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    if (user.role === "ADMIN") await assertFinancialProject(context.env.DB,user,projectId);
    const input = await parseJson(context, paymentDecisionSchema);

    const payment = await context.env.DB.prepare(
      "SELECT * FROM client_payment_submissions WHERE id=? AND project_id=?",
    )
      .bind(paymentId, projectId)
      .first<any>();
    if (!payment)
      throw new ApiError(404, "PAYMENT_NOT_FOUND", "Payment not found");
    const db = context.env.DB;
    const retry = await paymentRetry(db,"CONFIRM_CLIENT_RECEIPT",input.idempotencyKey,user.id,{projectId,paymentId,...input});
    const prior = await retry?.replay();
    if (prior) return context.json({id:prior.id,status:"CONFIRMED",isDuplicate:true});
    const receipt = {amount:Number(payment.amount_paise),date:String(payment.payment_date),method:String(payment.payment_mode)};
    const duplicate = receiptDuplicateQuery(payment.client_id,projectId,payment.transaction_reference,payment.receipt_r2_key,paymentId,receipt.method);
    const resolveDuplicate = async (id: string) => {
      await db.batch([
        db.prepare(`UPDATE client_payment_submissions SET status='REJECTED',decided_by=?,decided_at=CURRENT_TIMESTAMP,
          decision_reason=? WHERE id=? AND status='PENDING_CONFIRMATION'`).bind(user.id,`Duplicate of receipt ${id}`,paymentId),
        retry!.statement(id),
      ]).catch(async error => {
        if (!(await retry?.replay())) throw error;
      });
      return context.json({id,status:"CONFIRMED",isDuplicate:true});
    };
    const existing = await originalReceipt(db,duplicate,receipt);
    if (existing) return resolveDuplicate(existing);
    const requestId = payment.payment_request_id as string | null;
    const reconcile = Boolean(requestId && input.reconcileExcess);
    if (reconcile && !input.reason.trim()) throw new ApiError(422,"RECONCILIATION_REASON_REQUIRED","Enter a reason to record this receipt separately from its request.");
    const decisionReason = reconcile ? `Unallocated receipt for request ${requestId}. ${input.reason}` : input.reason;
    if (payment.status !== "PENDING_CONFIRMATION")
      throw new ApiError(
        409,
        "PAYMENT_ALREADY_DECIDED",
        "Payment has already been processed",
      );

    const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
    const canonical = !expenseOnly && await hasCommonEmployeeWallets(db);
    const commonWallet = !expenseOnly && (canonical || usesCommonCompanyWallet(context.env));
    if (commonWallet) await requireCompanyWallet(context.env.DB);
    let account: any = commonWallet && payment.intended_recipient_type === "COMPANY"
      ? { id: companyWalletAccountId, holder_type: "COMPANY" } : null;
    if (expenseOnly) {
      if (!isAdministrativeRole(user.role) && user.role !== "ACCOUNTS") {
        throw new ApiError(403,"CONFIRM_FORBIDDEN","Only authorized administrators and accounts users can confirm client receipts.");
      }
    } else {
    if (canonical && payment.intended_recipient_type === "CIVIL_ENGINEER" && payment.intended_recipient_employee_id) {
      const assignment = await db.prepare(`SELECT 1 FROM project_employee_assignments
        WHERE employee_id=? AND project_id=? AND removed_at IS NULL AND role='CIVIL_ENGINEER'`)
        .bind(payment.intended_recipient_employee_id,projectId).first();
      if (!assignment) throw new ApiError(403,"RECIPIENT_INVALID","The recipient is no longer assigned to the project.");
      const wallet = await requireEmployeeWallet(db,payment.intended_recipient_employee_id);
      const requested = input.receivingAccountId && await currentEmployeeFundingAccount(db,input.receivingAccountId);
      if (requested && requested !== wallet.id) throw new ApiError(422,"ACCOUNT_MISMATCH","The receiving wallet does not belong to the intended employee.");
      account = {...wallet,holder_type:"EMPLOYEE",holder_employee_id:payment.intended_recipient_employee_id};
    }
    if (!account && input.receivingAccountId) {
      account = await context.env.DB.prepare(
        "SELECT * FROM financial_accounts WHERE id=? AND project_id=?",
      )
        .bind(input.receivingAccountId, projectId)
        .first<any>();
    }

    if (!account) {
      if (payment.intended_recipient_type === "COMPANY") {
        account = await context.env.DB.prepare(
          "SELECT * FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'",
        )
          .bind(projectId)
          .first<any>();

        if (!account) {
          const newAccountId = crypto.randomUUID();
          await context.env.DB.prepare(
            "INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name) VALUES (?, ?, 'COMPANY', NULL, 'Company account')",
          )
            .bind(newAccountId, projectId)
            .run();
          account = await context.env.DB.prepare(
            "SELECT * FROM financial_accounts WHERE id=?",
          )
            .bind(newAccountId)
            .first<any>();
        }
      } else if (payment.intended_recipient_type === "CIVIL_ENGINEER") {
        if (payment.intended_recipient_employee_id) {
          account = await context.env.DB.prepare(
            "SELECT * FROM financial_accounts WHERE project_id=? AND holder_type='EMPLOYEE' AND holder_employee_id=?",
          )
            .bind(projectId, payment.intended_recipient_employee_id)
            .first<any>();

          if (!account) {
            const assignment = await context.env.DB.prepare(
              "SELECT a.*, e.full_name FROM project_employee_assignments a JOIN employees e ON e.id=a.employee_id WHERE a.project_id=? AND a.employee_id=? AND a.removed_at IS NULL",
            )
              .bind(projectId, payment.intended_recipient_employee_id)
              .first<any>();
            if (assignment) {
              const newAccountId = crypto.randomUUID();
              await context.env.DB.prepare(
                "INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name) VALUES (?, ?, 'EMPLOYEE', ?, ?)",
              )
                .bind(newAccountId, projectId, assignment.employee_id, assignment.full_name)
                .run();
              account = await context.env.DB.prepare(
                "SELECT * FROM financial_accounts WHERE id=?",
              )
                .bind(newAccountId)
                .first<any>();
            }
          }
        }
      }
    }

    if (!account)
      throw new ApiError(
        404,
        "ACCOUNT_NOT_FOUND",
        "No eligible project account found to receive this payment.",
      );

    if (payment.intended_recipient_type === "COMPANY") {
      if (account.holder_type !== "COMPANY") {
        throw new ApiError(
          422,
          "ACCOUNT_MISMATCH",
          "This payment was intended for the Company, so it must be confirmed into the Company account",
        );
      }
    } else if (payment.intended_recipient_type === "CIVIL_ENGINEER") {
      if (account.holder_type !== "EMPLOYEE") {
        throw new ApiError(
          422,
          "ACCOUNT_MISMATCH",
          "This payment was intended for the Civil Engineer, so it must be confirmed into an Engineer account",
        );
      }
      if (
        payment.intended_recipient_employee_id &&
        account.holder_employee_id !== payment.intended_recipient_employee_id
      ) {
        throw new ApiError(
          422,
          "ACCOUNT_MISMATCH",
          "Receiving account does not belong to the intended Civil Engineer",
        );
      }
      if (
        !isAdministrativeRole(user.role) &&
        user.role !== "ACCOUNTS" &&
        user.employeeId !== account.holder_employee_id
      ) {
        throw new ApiError(
          403,
          "CONFIRM_FORBIDDEN",
          "Only the assigned receiving Civil Engineer (or Accounts/Admin) can confirm receipt of this payment",
        );
      }
    }

    if (commonWallet && account.holder_type === "EMPLOYEE" &&
        account.holder_employee_id !== payment.intended_recipient_employee_id) {
      throw new ApiError(422, "ACCOUNT_MISMATCH", "Receiving account does not belong to the intended employee.");
    }

    }

    const collection = commonWallet ? prepareCompanyWalletCollection(db, {
      projectId, amountPaise: Number(payment.amount_paise), referenceType: "CLIENT_PAYMENT", referenceId: paymentId, actorId: user.id,
    }) : null;
    const postedGuard = collection
      ? "EXISTS (SELECT 1 FROM ledger_entries WHERE id=?)"
      : "EXISTS (SELECT 1 FROM idempotency_records WHERE key=?)";
    const postedId = collection?.ledgerId ?? input.idempotencyKey;
    const statements = [
      db.prepare(`UPDATE client_payment_submissions SET status='CONFIRMED', receiving_account_id=?, decided_by=?,
        decided_at=CURRENT_TIMESTAMP, decision_reason=?, payment_request_id=CASE WHEN ? THEN NULL ELSE payment_request_id END
        WHERE id=? AND project_id=? AND status='PENDING_CONFIRMATION'
          AND NOT EXISTS (${duplicate.sql}) AND ${projectRequestCapacitySql("receipt")}`)
        .bind(expenseOnly ? null : commonWallet ? companyWalletAccountId : account.id,user.id,decisionReason,Number(reconcile),paymentId,projectId,
          ...duplicate.params,reconcile ? null : requestId,requestId,projectId,receipt.amount),
      ...(collection ? collection.statements : []),
      retry!.statement(paymentId),
      ...(!expenseOnly && !collection ? [
        db.prepare(`UPDATE financial_accounts SET available_paise=available_paise+?,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND ${postedGuard}`).bind(receipt.amount,account.id,postedId),
        db.prepare(`INSERT INTO ledger_entries (id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,
          reference_id,description,created_by)
          SELECT ?,?,?,'CLIENT_COLLECTION','CREDIT',?,'CLIENT_PAYMENT',?,'Confirmed client collection',? WHERE ${postedGuard}`)
          .bind(crypto.randomUUID(),projectId,account.id,receipt.amount,paymentId,user.id,postedId),
      ] : []),
      context.env.DB.prepare(
        `INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes)
         SELECT ?, ?, ?, 'CLIENT_PAYMENT_CONFIRMED', 'CLIENT_PAYMENT', ?, ? WHERE ${postedGuard}`,
      ).bind(crypto.randomUUID(), projectId, user.id, paymentId, decisionReason, postedId),
    ];

    if (collection && account.holder_type === "EMPLOYEE") {
      const allocationId = crypto.randomUUID();
      statements.push(db.prepare(`
        INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date,
          payment_mode, reference, notes, status, transfer_type, initiated_by, decided_by, decided_at, idempotency_key)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'Client receipt allocated to custody', 'CONFIRMED', 'COMPANY_TO_ENGINEER', ?, ?, CURRENT_TIMESTAMP, ?
        WHERE ${postedGuard}
      `).bind(allocationId, projectId, companyWalletAccountId, account.id, payment.amount_paise,
        payment.payment_date, payment.payment_mode, paymentId, user.id, user.id, `receipt-allocation:${paymentId}`, postedId));
      for (const [direction, accountId, amount] of [
        ["DEBIT", companyWalletAccountId, -Number(payment.amount_paise)],
        ["CREDIT", account.id, Number(payment.amount_paise)],
      ] as const) {
        statements.push(
          db.prepare(`UPDATE financial_accounts SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ?)`).bind(amount, accountId, allocationId),
          db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise,
              reference_type, reference_id, description, created_by)
            SELECT ?, project_id, ?, 'INTERNAL_TRANSFER', ?, amount_paise, 'FUND_TRANSFER', id, notes, ?
            FROM fund_transfers WHERE id = ?`).bind(crypto.randomUUID(), accountId, direction, user.id, allocationId),
        );
      }
    }

    if (requestId && !reconcile) {
      statements.push(
        context.env.DB.prepare(
          `UPDATE payment_requests
        SET fulfilled_amount_paise = fulfilled_amount_paise + ?,
            status = CASE WHEN fulfilled_amount_paise + ? >= amount_paise THEN 'FULFILLED' ELSE 'PARTIALLY_FULFILLED' END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND ${postedGuard}`,
        ).bind(
          payment.amount_paise,
          payment.amount_paise,
          payment.payment_request_id,
          postedId,
        ),
      );
    }

    try {
      const result = await db.batch(statements);
      if (!result[0]?.meta.changes) {
        const received = await originalReceipt(db,duplicate,receipt);
        if (received) return resolveDuplicate(received);
        throw new ApiError(409,requestId && !reconcile ? "RECEIPT_RECONCILIATION_REQUIRED" : "PAYMENT_CONFIRMATION_CONFLICT",
          requestId && !reconcile ? "This receipt remains pending. Record it separately with a reconciliation reason if it exceeds the request."
            : "Payment was already processed or requires reconciliation.");
      }
    } catch (error) {
      const prior = await retry?.replay();
      if (prior) return context.json({id:prior.id,status:"CONFIRMED",isDuplicate:true});
      if (error instanceof ApiError) throw error;
      throw new ApiError(409,"PAYMENT_CONFIRMATION_CONFLICT","Payment confirmation could not be posted safely.");
    }

    const confirmed = await context.env.DB.prepare(
      "SELECT status FROM client_payment_submissions WHERE id=? AND project_id=?",
    )
      .bind(paymentId, projectId)
      .first<{ status: string }>();
    if (confirmed?.status !== "CONFIRMED") {
      throw new ApiError(
        409,
        "PAYMENT_ALREADY_DECIDED",
        "Payment has already been processed or rejected",
      );
    }

    // Notify client of verified payment
    const clientUserIds = await getProjectClientUserIds(context.env.DB, projectId);
    const targetClientUserId = payment.submitted_by || clientUserIds[0];
    if (targetClientUserId) {
      const projectRow = await context.env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      await createNotification(context.env.DB, {
        userId: targetClientUserId,
        projectId,
        type: "PAYMENT_VERIFIED",
        title: `Payment Verified: ${projectRow?.name || "Project"}`,
        message: `Your payment of ${formatCurrencyInr(payment.amount_paise / 100)} has been verified and confirmed.`,
        targetPath: `/projects/${projectId}?tab=payments&paymentId=${paymentId}`,
        dedupeKey: `pay_conf_${paymentId}`,
      });
    }

    return context.json({ id: paymentId, status: "CONFIRMED" });
  },
);

projectRoutes.post(
  "/:projectId/payments/:paymentId/reject",
  requirePermission("payments.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    const paymentId = context.req.param("paymentId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    if (user.role === "ADMIN") await assertFinancialProject(context.env.DB,user,projectId);
    const input = await parseJson(context, decisionSchema);
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'REJECT_CLIENT_PAYMENT', ?, ?)",
        ).bind(input.idempotencyKey, user.id, paymentId),
        context.env.DB.prepare(
          "UPDATE client_payment_submissions SET status='REJECTED', decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_reason=? WHERE id=? AND project_id=? AND status='PENDING_CONFIRMATION'",
        ).bind(user.id, input.reason, paymentId, projectId),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) SELECT ?, ?, ?, 'CLIENT_PAYMENT_REJECTED', 'CLIENT_PAYMENT', ?, ? WHERE changes()=1",
        ).bind(
          crypto.randomUUID(),
          projectId,
          user.id,
          paymentId,
          input.reason,
        ),
      ]);
    } catch {
      throw new ApiError(
        409,
        "PAYMENT_REJECTION_CONFLICT",
        "Payment rejection was already processed or retried",
      );
    }
    const rejected = await context.env.DB.prepare(
      "SELECT status FROM client_payment_submissions WHERE id=? AND project_id=?",
    )
      .bind(paymentId, projectId)
      .first<{ status: string }>();
    if (rejected?.status !== "REJECTED")
      throw new ApiError(
        409,
        "PAYMENT_ALREADY_DECIDED",
        "Payment has already been processed",
      );

    // Notify client of rejected payment
    const payment = await context.env.DB.prepare(
      "SELECT * FROM client_payment_submissions WHERE id=? AND project_id=?",
    ).bind(paymentId, projectId).first<any>();
    const clientUserIds = await getProjectClientUserIds(context.env.DB, projectId);
    const targetClientUserId = payment?.submitted_by || clientUserIds[0];
    if (targetClientUserId) {
      const projectRow = await context.env.DB.prepare("SELECT name FROM projects WHERE id=?").bind(projectId).first<{ name: string }>();
      await createNotification(context.env.DB, {
        userId: targetClientUserId,
        projectId,
        type: "PAYMENT_REJECTED",
        title: `Payment Rejected: ${projectRow?.name || "Project"}`,
        message: `Your payment${payment?.amount_paise ? ` of ${formatCurrencyInr(payment.amount_paise / 100)}` : ""} was rejected.${input.reason ? ` Reason: ${input.reason}` : ""}`,
        targetPath: `/projects/${projectId}?tab=payments&paymentId=${paymentId}`,
        dedupeKey: `pay_rej_${paymentId}`,
      });
    }

    return context.json({ id: paymentId, status: "REJECTED" });
  },
);

// 4. Payment Proof Upload & Download
projectRoutes.post("/:projectId/payments/proof", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  await requireClientPortalPermission(context, "make_payments_submit_proof", projectId);
  if (
    !["CLIENT", "SUPER_ADMIN", "ADMIN", "OWNER", "ACCOUNTS"].includes(
      context.get("user").role,
    )
  )
    throw new ApiError(
      403,
      "CLIENT_PAYMENT_FORBIDDEN",
      "You cannot upload client payment proof",
    );
  const body = await context.req.parseBody();
  const file = body.file;
  if (!(file instanceof File))
    throw new ApiError(422, "FILE_REQUIRED", "File is required");
  const allowed = new Set([
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
    "image/bmp",
    "image/x-ms-bmp",
    "image/tiff",
  ]);
  if (file.size > 10 * 1024 * 1024) {
    throw new ApiError(
      422,
      "FILE_NOT_ALLOWED",
      "Payment receipt must be PDF or image under 10MB",
    );
  }
  const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/payments/${crypto.randomUUID()}/${file.name}`);
  if (!prepared.convertedImage && !allowed.has(file.type)) {
    throw new ApiError(422, "FILE_NOT_ALLOWED", "Payment receipt must be PDF or supported image under 10MB");
  }
  await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
    httpMetadata: { contentType: prepared.contentType },
    customMetadata: { projectId, fileName: prepared.fileName },
  });
  return context.json({ r2Key: prepared.r2Key, fileName: prepared.fileName }, 201);
});

projectRoutes.get("/:projectId/payments/:paymentId/proof", async (context) => {
  const projectId = context.req.param("projectId");
  const paymentId = context.req.param("paymentId");
  await assertProjectAccess(context, projectId);
  await requireClientPortalPermission(context, "payment_history", projectId);
  if (context.get("user").role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "CLIENT_PAYMENT_FORBIDDEN",
      "Site supervisors cannot view client payment proof",
    );

  const payment = await context.env.DB.prepare(
    "SELECT receipt_r2_key, receipt_file_name FROM client_payment_submissions WHERE id=? AND project_id=?",
  )
    .bind(paymentId, projectId)
    .first<{
      receipt_r2_key: string | null;
      receipt_file_name: string | null;
    }>();
  if (!payment?.receipt_r2_key)
    throw new ApiError(
      404,
      "PROOF_NOT_FOUND",
      "No payment proof uploaded for this transaction",
    );

  const object = await context.env.DOCUMENTS.get(payment.receipt_r2_key);
  if (!object)
    throw new ApiError(
      404,
      "FILE_NOT_FOUND",
      "Stored proof file is unavailable",
    );

  const contentType =
    object.httpMetadata?.contentType || "application/octet-stream";
  const fileName = payment.receipt_file_name || "payment_proof";
  return new Response(object.body, {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "private, no-store",
    },
  });
});

async function executeProjectApproval(
  context: Context<AppBindings>,
  projectId: string,
  user: { id: string; role: string },
  input: { idempotencyKey?: string; reason?: string },
  source: "CLIENT" | "ADMIN",
) {
  const existingProject = await context.env.DB.prepare(
    "SELECT id,status FROM projects WHERE id=?",
  )
    .bind(projectId)
  .first<{ id: string; status: string }>();

  if (!existingProject) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  if (existingProject.status !== "AWAITING_CLIENT_APPROVAL") {
    throw new ApiError(
      409,
      "PROJECT_NOT_APPROVABLE",
      "Project is not awaiting approval",
    );
  }

  if (source === "CLIENT") {
    await requireClientPortalPermission(context, "project_approval", projectId);
    const assigned = await context.env.DB.prepare(`SELECT u.id FROM project_clients pc JOIN clients c ON c.id=pc.client_id
      JOIN users u ON u.id=c.user_id WHERE pc.project_id=? AND pc.is_primary=1 AND u.is_active=1`).bind(projectId).all<{ id: string }>();
    if ((assigned.results ?? []).length !== 1) throw new ApiError(409, "CLIENT_APPROVER_AMBIGUOUS", "A single active primary client approver is required");
    if (assigned.results![0]!.id !== user.id) throw new ApiError(403, "CLIENT_APPROVER_FORBIDDEN", "Only the designated primary client may approve this project");
  }

  const reason = input.reason?.trim();
  if (source === "ADMIN" && !reason) {
    throw new ApiError(422, "APPROVAL_REASON_REQUIRED", "Enter a reason for approving on behalf of the client.");
  }
  const approvalReason = reason || "Approved by client via Client Portal";

  try {
    return await activateProject(context.env.DB, { projectId, actorId: user.id, expectedStatus: "AWAITING_CLIENT_APPROVAL", source, reason: approvalReason });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(409, "PROJECT_APPROVAL_CONFLICT", "Project approval was already processed or retried");
  }
}

projectRoutes.post(
  "/:projectId/approve",
  requireRole("CLIENT"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema);
    const result = await executeProjectApproval(
      context,
      projectId,
      user,
      input,
      "CLIENT",
    );
    return context.json(result);
  },
);
//.
projectRoutes.post(
  "/:projectId/approve-by-admin",
  requireRole("SUPER_ADMIN", "ADMIN", "OWNER"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema.partial());
    const result = await executeProjectApproval(
      context,
      projectId,
      user,
      input,
      "ADMIN",
    );
    return context.json(result);
  },
);

projectRoutes.post(
  "/:projectId/complete",
  requireRole("SUPER_ADMIN", "ADMIN", "OWNER"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");

    const existingProject = await context.env.DB.prepare(
      "SELECT id, status, name, approved_at, completed_at FROM projects WHERE id = ?",
    )
      .bind(projectId)
      .first<{ id: string; status: string; name: string; approved_at: string | null; completed_at: string | null }>();

    if (!existingProject) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    if (existingProject.status === "COMPLETED") {
      return context.json({ id: projectId, status: "COMPLETED", alreadyCompleted: true });
    }

    if (
      existingProject.status === "DRAFT" ||
      existingProject.status === "AWAITING_CLIENT_APPROVAL" ||
      existingProject.status === "CANCELLED"
    ) {
      throw new ApiError(
        400,
        "PROJECT_NOT_ELIGIBLE",
        `Project cannot be completed while in ${existingProject.status} status`,
      );
    }

    const stageStats = await context.env.DB.prepare(
      `SELECT 
        COUNT(*) AS totalStages,
        COUNT(CASE WHEN status NOT IN ('COMPLETED', 'SKIPPED') THEN 1 END) AS incompleteStages
       FROM project_stages
       WHERE project_id = ?`,
    )
      .bind(projectId)
      .first<{ totalStages: number; incompleteStages: number }>();

    const totalStages = Number(stageStats?.totalStages ?? 0);
    const incompleteStages = Number(stageStats?.incompleteStages ?? 0);

    if (totalStages === 0) {
      throw new ApiError(
        400,
        "NO_STAGES_CONFIGURED",
        "Cannot complete a project with no stages defined",
      );
    }

    if (incompleteStages > 0) {
      throw new ApiError(
        400,
        "STAGES_INCOMPLETE",
        `Complete all ${totalStages} stages before completing this project.`,
      );
    }

    const pendingSubmissions = await context.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM stage_completion_submissions WHERE project_id = ? AND status = 'AWAITING_APPROVAL'",
    )
      .bind(projectId)
      .first<{ count: number }>();

    if (Number(pendingSubmissions?.count ?? 0) > 0) {
      throw new ApiError(
        400,
        "STAGE_APPROVALS_PENDING",
        "Cannot complete project while stage completion requests are awaiting approval",
      );
    }

    const input: { idempotencyKey?: string; reason?: string } = await parseJson(context, decisionSchema.partial()).catch(() => ({}));
    const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
    const completionNotes = input.reason?.trim() || "Project completed by administrator";

    try {
      const result = await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'COMPLETE_PROJECT', ?, ?)",
        ).bind(idempotencyKey, user.id, projectId),
        context.env.DB.prepare(
          `UPDATE projects SET status='COMPLETED', completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
           WHERE id=? AND ${reworkAllowedProject} AND NOT EXISTS (
             SELECT 1 FROM project_stages WHERE project_id=projects.id AND status NOT IN ('COMPLETED','SKIPPED')
           )`,
        ).bind(projectId),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes, after_json) SELECT ?, ?, ?, 'PROJECT_COMPLETED', 'PROJECT', ?, ?, ? WHERE changes() = 1",
        ).bind(
          crypto.randomUUID(),
          projectId,
          user.id,
          projectId,
          completionNotes,
          JSON.stringify({
            completedBy: user.id,
            completedRole: user.role,
            completedAt: new Date().toISOString(),
          }),
        ),
      ]);
      if (!result[1]?.meta.changes) {
        throw new ApiError(409, "PROJECT_COMPLETION_CONFLICT", "Project stages changed during completion");
      }
    } catch {
      const check = await context.env.DB.prepare("SELECT status FROM projects WHERE id = ?").bind(projectId).first<{ status: string }>();
      if (check?.status === "COMPLETED") {
        return context.json({ id: projectId, status: "COMPLETED", alreadyCompleted: true });
      }
      throw new ApiError(409, "PROJECT_COMPLETION_CONFLICT", "Project completion could not be processed");
    }

    return context.json({ id: projectId, status: "COMPLETED" });
  },
);

projectRoutes.post(
  "/:projectId/admin-approve",
  requireRole("SUPER_ADMIN", "ADMIN", "OWNER"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema.partial());
    // Compatibility alias: administrator approval now always acts on behalf of the client.
    return context.json(await executeProjectApproval(context, projectId, user, input, "ADMIN"));
  },
);

// 5. Internal Fund Transfers (Bi-Directional)
projectRoutes.post(
  "/:projectId/transfers",
  requirePermission("payments.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, transferCreateSchema);

    const canonical = await hasCommonEmployeeWallets(context.env.DB);
    const retry = await paymentRetry(context.env.DB, "CREATE_TRANSFER", input.idempotencyKey, user.id, { projectId, ...input });
    const replay = await retry?.replay();
    if (replay) {
      const existing = await context.env.DB.prepare("SELECT * FROM fund_transfers WHERE id=?").bind(replay.id).first();
      if (existing) return context.json(existing);
    }
    const commonWallet = canonical || usesCommonCompanyWallet(context.env);
    const canUseCompanySource = canonical ? user.role === "OWNER" : isAdministrativeRole(user.role) || user.role === "ACCOUNTS" || user.role === "PROJECT_MANAGER";
    if (user.role === "SUPER_ADMIN") {
      throw new ApiError(403, "OPERATIONAL_WALLET_FORBIDDEN", "Super Admin does not send operational transfers.");
    }
    let sourceAccount: any;
    if (commonWallet && input.sourceAccountId === companyWalletAccountId && !canUseCompanySource) {
      throw new ApiError(403, "SOURCE_ACCOUNT_FORBIDDEN", "You cannot fund transfers from the Company Wallet");
    }
    if (commonWallet && canUseCompanySource && (input.sourceAccountId === companyWalletAccountId
      || (!input.sourceAccountId && (isAdministrativeRole(user.role) || user.role === "ACCOUNTS")))) {
      const wallet = await requireCompanyWallet(context.env.DB);
      sourceAccount = { id: wallet.id, holder_type: "COMPANY", available_paise: wallet.availablePaise };
    } else if (input.sourceAccountId) {
      sourceAccount = await context.env.DB.prepare(
        `SELECT * FROM financial_accounts fa WHERE id=? AND (project_id=? OR
          (? AND holder_type='EMPLOYEE' AND project_id IS NULL AND EXISTS (SELECT 1 FROM project_employee_assignments a
            WHERE a.project_id=? AND a.employee_id=fa.holder_employee_id AND a.removed_at IS NULL)))`,
      )
        .bind(input.sourceAccountId, projectId,Number(canonical),projectId)
        .first();
    } else if (user.employeeId) {
      sourceAccount = canonical ? {...await requireEmployeeWallet(context.env.DB,user.employeeId),holder_type:"EMPLOYEE",holder_employee_id:user.employeeId} : await context.env.DB.prepare(
        "SELECT * FROM financial_accounts WHERE project_id=? AND holder_employee_id=?",
      )
        .bind(projectId, user.employeeId)
        .first();
    } else if (isAdministrativeRole(user.role) || user.role === "ACCOUNTS") {
      sourceAccount = await context.env.DB.prepare(
        "SELECT * FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'",
      )
        .bind(projectId)
        .first();
    }

    if (!sourceAccount)
      throw new ApiError(
        422,
        "TRANSFER_SOURCE_INVALID",
        "Source account is unavailable",
      );

    if (canonical && ((sourceAccount.holder_type === "COMPANY" && !canUseCompanySource)
      || (sourceAccount.holder_type === "EMPLOYEE" && (user.role === "OWNER" || sourceAccount.holder_employee_id !== user.employeeId)))) {
      throw new ApiError(403, "SOURCE_ACCOUNT_FORBIDDEN", "You can only transfer from the wallet you operate.");
    }

    if (sourceAccount.holder_type === "COMPANY") {
      if (
        !isAdministrativeRole(user.role) &&
        user.role !== "ACCOUNTS" &&
        user.role !== "PROJECT_MANAGER"
      ) {
        throw new ApiError(
          403,
          "SOURCE_ACCOUNT_FORBIDDEN",
          "Only Company Administrators, Accounts, or Project Managers can transfer from the Company account",
        );
      }
    } else if (sourceAccount.holder_type === "EMPLOYEE") {
      if (
        !isAdministrativeRole(user.role) &&
        user.role !== "ACCOUNTS" &&
        user.employeeId !== sourceAccount.holder_employee_id
      ) {
        throw new ApiError(
          403,
          "SOURCE_ACCOUNT_FORBIDDEN",
          "You can only transfer from your own project account",
        );
      }
    }

    if (commonWallet && sourceAccount.holder_type === "COMPANY" && sourceAccount.id !== companyWalletAccountId) {
      const wallet = await requireCompanyWallet(context.env.DB);
      sourceAccount = { id: wallet.id, holder_type: "COMPANY", available_paise: wallet.availablePaise };
    }

    if (canonical && sourceAccount.holder_type === "EMPLOYEE") {
      const assigned = await context.env.DB.prepare(`SELECT 1 FROM project_employee_assignments
        WHERE project_id=? AND employee_id=? AND removed_at IS NULL`)
        .bind(projectId, sourceAccount.holder_employee_id).first();
      if (!assigned) throw new ApiError(403, "NOT_ASSIGNED_TO_PROJECT", "This employee is no longer assigned to the selected project.");
      const wallet = await requireEmployeeWallet(context.env.DB,sourceAccount.holder_employee_id);
      sourceAccount = {...sourceAccount,...wallet};
    }

    let targetAccount: any;
    if (commonWallet && input.targetAccountId === companyWalletAccountId) {
      targetAccount = { id: (await requireCompanyWallet(context.env.DB)).id, holder_type: "COMPANY" };
    } else if (input.targetAccountId) {
      targetAccount = await context.env.DB.prepare(
        `SELECT * FROM financial_accounts fa WHERE id=? AND (project_id=? OR
          (? AND holder_type='EMPLOYEE' AND project_id IS NULL AND EXISTS (SELECT 1 FROM project_employee_assignments a
            WHERE a.project_id=? AND a.employee_id=fa.holder_employee_id AND a.removed_at IS NULL)))`,
      )
        .bind(input.targetAccountId, projectId,Number(canonical),projectId)
        .first();
    } else if (input.recipientEmployeeId) {
      targetAccount = await context.env.DB.prepare(
        "SELECT fa.* FROM financial_accounts fa JOIN project_employee_assignments a ON a.project_id=? AND a.employee_id=fa.holder_employee_id WHERE fa.project_id IS ? AND fa.holder_employee_id=? AND a.removed_at IS NULL",
      )
        .bind(projectId,canonical ? null : projectId,input.recipientEmployeeId)
        .first();
    }

    if (commonWallet && targetAccount?.holder_type === "COMPANY" && targetAccount.id !== companyWalletAccountId) {
      targetAccount = { id: (await requireCompanyWallet(context.env.DB)).id, holder_type: "COMPANY" };
    }

    if (canonical && targetAccount?.holder_type === "EMPLOYEE") {
      const assigned = await context.env.DB.prepare(`SELECT 1 FROM project_employee_assignments
        WHERE project_id=? AND employee_id=? AND removed_at IS NULL`)
        .bind(projectId, targetAccount.holder_employee_id).first();
      if (!assigned) throw new ApiError(403, "NOT_ASSIGNED_TO_PROJECT", "This employee is no longer assigned to the selected project.");
      const wallet = await requireEmployeeWallet(context.env.DB,targetAccount.holder_employee_id);
      targetAccount = {...targetAccount,...wallet};
    }
    if (!targetAccount)
      throw new ApiError(
        422,
        "TRANSFER_TARGET_INVALID",
        "Recipient account is unavailable",
      );
    if (sourceAccount.id === targetAccount.id)
      throw new ApiError(
        422,
        "TRANSFER_SAME_ACCOUNT",
        "Source and destination accounts must be different",
      );

    let transferType = "INTERNAL";
    if (
      sourceAccount.holder_type === "COMPANY" &&
      targetAccount.holder_type === "EMPLOYEE"
    ) {
      transferType = "COMPANY_TO_ENGINEER";
    } else if (
      sourceAccount.holder_type === "EMPLOYEE" &&
      targetAccount.holder_type === "COMPANY"
    ) {
      transferType = "ENGINEER_TO_COMPANY";
    } else if (
      sourceAccount.holder_type === "EMPLOYEE" &&
      targetAccount.holder_type === "EMPLOYEE"
    ) {
      transferType = "ENGINEER_TO_SUPERVISOR";
    }

    if (sourceAccount.available_paise < input.amountPaise) {
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        sourceAccount.holder_type === "COMPANY" ? "The Company Wallet has insufficient available funds." : "The Employee Wallet has insufficient available funds.",
      );
    }

    const id = crypto.randomUUID();
    try {
      await context.env.DB.batch([
        context.env.DB.prepare(
          `INSERT INTO fund_transfers (id, project_id, from_account_id, to_account_id, amount_paise, transfer_date, payment_mode, reference, notes, transfer_type, payment_request_id, status, initiated_by, idempotency_key)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_RECEIPT', ?, ? WHERE EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND available_paise >= ?)
          AND ${projectRequestCapacitySql("transfer",true)}`,
        ).bind(
          id,
          projectId,
          sourceAccount.id,
          targetAccount.id,
          input.amountPaise,
          input.transferDate,
          input.paymentMode,
          input.reference,
          input.notes,
          transferType,
          input.paymentRequestId ?? null,
          user.id,
          input.idempotencyKey,
          sourceAccount.id,
          input.amountPaise,
          input.paymentRequestId ?? null,input.paymentRequestId ?? null,projectId,input.amountPaise,
        ),
        ...(retry ? [retry.statement(id)] : []),
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise=available_paise-?, reserved_paise=reserved_paise+?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=?)",
        ).bind(input.amountPaise, input.amountPaise, sourceAccount.id, id),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) SELECT ?, ?, ?, 'FUND_TRANSFER_INITIATED', 'FUND_TRANSFER', ?, ? WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id=?)",
        ).bind(crypto.randomUUID(), projectId, user.id, id, input.notes, id),
        context.env.DB.prepare(
          "INSERT INTO notifications (id,user_id,project_id,type,title,message,target_path) SELECT ?,e.user_id,?,'INCOMING_FUNDS','Incoming Funds Awaiting Confirmation',?,CASE WHEN u.role='SITE_SUPERVISOR' THEN '/site-expenses' ELSE '/projects' END FROM financial_accounts fa JOIN employees e ON e.id=fa.holder_employee_id JOIN users u ON u.id=e.user_id WHERE fa.id=? AND e.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=?)",
        ).bind(
          crypto.randomUUID(),
          projectId,
          `Incoming transfer: ${input.amountPaise} paise`,
          targetAccount.id,
          id,
        ),
      ]);
    } catch (error) {
      const saved = await retry?.replay();
      if (saved) {
        const existing = await context.env.DB.prepare("SELECT * FROM fund_transfers WHERE id=?").bind(saved.id).first();
        if (existing) return context.json(existing);
      }
      throw error;
    }

    const created = await context.env.DB.prepare(
      "SELECT * FROM fund_transfers WHERE id=?",
    )
      .bind(id)
      .first();
    if (!created)
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        sourceAccount.holder_type === "COMPANY" ? "The Company Wallet has insufficient available funds." : "The Employee Wallet has insufficient available funds.",
      );
    return context.json(created, 201);
  },
);

projectRoutes.post(
  "/:projectId/transfers/:transferId/confirm",
  async (context) => {
    const projectId = context.req.param("projectId");
    const transferId = context.req.param("transferId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema);

    const transfer = await context.env.DB.prepare(
      `
    SELECT t.*, target.holder_type AS target_holder_type, target.holder_employee_id AS target_employee_id, source.reserved_paise AS source_reserved_paise
    FROM fund_transfers t
    JOIN financial_accounts target ON target.id = t.to_account_id
    JOIN financial_accounts source ON source.id = t.from_account_id
    WHERE t.id=? AND t.project_id=?
  `,
    )
      .bind(transferId, projectId)
      .first<any>();

    if (!transfer)
      throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transfer not found");
    const linked = await linkedPaymentForTransfer(context.env.DB,transferId);
    if (linked) {
      await decideLinkedPayment(context.env.DB,linked,user,"CONFIRMED",input.reason || "Decided by recipient");
      return context.json({id:transferId,status:"CONFIRMED"});
    }
    if (transfer.status !== "PENDING_RECEIPT")
      throw new ApiError(
        409,
        "TRANSFER_ALREADY_DECIDED",
        "Transfer has already been processed",
      );

    if (transfer.target_holder_type === "EMPLOYEE") {
      if (
        !isAdministrativeRole(user.role) &&
        user.role !== "ACCOUNTS" &&
        transfer.target_employee_id !== user.employeeId
      ) {
        throw new ApiError(
          403,
          "CONFIRM_FORBIDDEN",
          "Only the recipient employee or Accounts/Admin can confirm receipt of this transfer",
        );
      }
    } else if (transfer.target_holder_type === "COMPANY") {
      if (
        !isAdministrativeRole(user.role) &&
        user.role !== "ACCOUNTS" &&
        user.role !== "PROJECT_MANAGER"
      ) {
        throw new ApiError(
          403,
          "CONFIRM_FORBIDDEN",
          "Only Company Administrators or Accounts can confirm receipt into the Company account",
        );
      }
    }

    const amount = Number(transfer.amount_paise);
    if (Number(transfer.source_reserved_paise) < amount) {
      throw new ApiError(
        409,
        "TRANSFER_RESERVATION_INVALID",
        "Reserved source funds are inconsistent; confirmation stopped",
      );
    }

    const statements = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'CONFIRM_TRANSFER', ?, ?)",
      ).bind(input.idempotencyKey, user.id, transferId),
      context.env.DB.prepare(
        `UPDATE fund_transfers SET status='CONFIRMED', decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_reason=?
         WHERE id=? AND status='PENDING_RECEIPT' AND EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND reserved_paise>=?)
         AND ${projectRequestCapacitySql("transfer")}
         AND (reimbursement_claim_id IS NULL OR EXISTS (
           SELECT 1 FROM reimbursement_claims WHERE id=fund_transfers.reimbursement_claim_id AND status='APPROVED'
             AND amount_paise - COALESCE(amount_reimbursed_paise, 0) = fund_transfers.amount_paise
         ))`,
      ).bind(user.id, input.reason, transferId, transfer.from_account_id, amount,
        transfer.payment_request_id,transfer.payment_request_id,projectId,amount),
      context.env.DB.prepare(
        "UPDATE financial_accounts SET reserved_paise=reserved_paise-?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND reserved_paise>=? AND changes() = 1",
      ).bind(amount, transfer.from_account_id, amount),
      context.env.DB.prepare(
        "UPDATE financial_accounts SET available_paise=available_paise+?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND changes() = 1",
      ).bind(amount, transfer.to_account_id),
      context.env.DB.prepare(
        "INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by) VALUES (?, ?, ?, 'INTERNAL_TRANSFER', 'DEBIT', CASE WHEN changes() = 1 THEN ? END, 'FUND_TRANSFER', ?, 'Internal transfer outgoing', ?)",
      ).bind(
        crypto.randomUUID(),
        projectId,
        transfer.from_account_id,
        amount,
        transferId,
        user.id,
      ),
      context.env.DB.prepare(
        "INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by) SELECT ?, ?, ?, 'INTERNAL_TRANSFER', 'CREDIT', ?, 'FUND_TRANSFER', ?, 'Internal transfer incoming', ? WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id=? AND status='CONFIRMED')",
      ).bind(
        crypto.randomUUID(),
        projectId,
        transfer.to_account_id,
        amount,
        transferId,
        user.id,
        transferId,
      ),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'FUND_TRANSFER_CONFIRMED', 'FUND_TRANSFER', ?, ?)",
      ).bind(crypto.randomUUID(), projectId, user.id, transferId, input.reason),
    ];

    if (transfer.payment_request_id) {
      statements.push(
        context.env.DB.prepare(
          `UPDATE payment_requests
        SET fulfilled_amount_paise = fulfilled_amount_paise + ?,
            status = CASE WHEN fulfilled_amount_paise + ? >= amount_paise THEN 'FULFILLED' ELSE 'PARTIALLY_FULFILLED' END,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=? AND status='CONFIRMED')`,
        ).bind(amount, amount, transfer.payment_request_id, transferId),
      );
    }
    if (transfer.reimbursement_claim_id) {
      statements.push(
        context.env.DB.prepare(
          "UPDATE reimbursement_claims SET status='PAID', amount_reimbursed_paise=amount_paise, reimbursement_status='FULLY_REIMBURSED', paid_by=?, paid_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='APPROVED' AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=? AND status='CONFIRMED')",
        ).bind(user.id, transfer.reimbursement_claim_id, transferId),
        context.env.DB.prepare(`
          INSERT INTO reimbursement_payments (
            id, reimbursement_claim_id, project_id, source_account_id,
            amount_paise, payment_date, payment_mode, reference, notes,
            recorded_by, idempotency_key
          ) SELECT ?, id, project_id, ?, ?, CURRENT_DATE, 'INTERNAL_TRANSFER', 'Transfer confirmation', 'Settled via internal fund transfer', ?, ?
          FROM reimbursement_claims WHERE id=? AND EXISTS (SELECT 1 FROM fund_transfers WHERE id=? AND status='CONFIRMED')
        `).bind(
          crypto.randomUUID(),
          transfer.from_account_id,
          amount,
          user.id,
          crypto.randomUUID(),
          transfer.reimbursement_claim_id,
          transferId,
        ),
        context.env.DB.prepare(
          "INSERT INTO notifications (id,user_id,project_id,type,title,message,target_path) SELECT ?,requester_user_id,project_id,'REIMBURSEMENT_PAID','Reimbursement Paid','Your reimbursement payment was received.','/site-expenses' FROM reimbursement_claims WHERE id=? AND status='PAID'",
        ).bind(crypto.randomUUID(), transfer.reimbursement_claim_id),
      );
    }

    try {
      await context.env.DB.batch(statements);


    } catch {
      throw new ApiError(
        409,
        "TRANSFER_CONFIRMATION_CONFLICT",
        "Transfer confirmation was already processed or retried",
      );
    }

    const confirmed = await context.env.DB.prepare(
      "SELECT status FROM fund_transfers WHERE id=?",
    )
      .bind(transferId)
      .first<{ status: string }>();
    if (confirmed?.status !== "CONFIRMED") {
      throw new ApiError(
        409,
        "TRANSFER_ALREADY_DECIDED",
        "Transfer has already been decided",
      );
    }

    return context.json({ id: transferId, status: "CONFIRMED" });
  },
);

projectRoutes.post(
  "/:projectId/transfers/:transferId/reject",
  async (context) => {
    const projectId = context.req.param("projectId");
    const transferId = context.req.param("transferId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, decisionSchema);

    const transfer = await context.env.DB.prepare(
      `
    SELECT t.*, target.holder_type AS target_holder_type, target.holder_employee_id AS target_employee_id
    FROM fund_transfers t
    JOIN financial_accounts target ON target.id = t.to_account_id
    WHERE t.id=? AND t.project_id=?
  `,
    )
      .bind(transferId, projectId)
      .first<any>();

    if (!transfer)
      throw new ApiError(404, "TRANSFER_NOT_FOUND", "Transfer not found");
    const linked = await linkedPaymentForTransfer(context.env.DB,transferId);
    if (linked) {
      await decideLinkedPayment(context.env.DB,linked,user,"REJECTED",input.reason || "Decided by recipient");
      return context.json({id:transferId,status:"REJECTED"});
    }
    if (transfer.status !== "PENDING_RECEIPT")
      throw new ApiError(
        409,
        "TRANSFER_ALREADY_DECIDED",
        "Transfer has already been processed",
      );

    if (
      transfer.target_holder_type === "EMPLOYEE" &&
      !isAdministrativeRole(user.role) &&
      user.role !== "ACCOUNTS" &&
      transfer.target_employee_id !== user.employeeId
    ) {
      throw new ApiError(
        403,
        "REJECT_FORBIDDEN",
        "Only the recipient or Accounts/Admin can reject this transfer",
      );
    }

    if (transfer.to_account_id === companyWalletAccountId && !isAdministrativeRole(user.role) &&
      user.role !== "ACCOUNTS" && user.role !== "PROJECT_MANAGER") {
      throw new ApiError(403, "REJECT_FORBIDDEN", "Only authorized staff can reject a Company Wallet return.");
    }

    const amount = Number(transfer.amount_paise);
    try {
      const result = await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'REJECT_TRANSFER', ?, ?)",
        ).bind(input.idempotencyKey, user.id, transferId),
        context.env.DB.prepare(
          "UPDATE fund_transfers SET status='REJECTED', decided_by=?, decided_at=CURRENT_TIMESTAMP, decision_reason=? WHERE id=? AND status='PENDING_RECEIPT' AND EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND reserved_paise>=?)",
        ).bind(user.id, input.reason, transferId, transfer.from_account_id, amount),
        context.env.DB.prepare(
          "UPDATE financial_accounts SET reserved_paise=reserved_paise-?, available_paise=available_paise+?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND reserved_paise>=? AND changes()=1",
        ).bind(amount, amount, transfer.from_account_id, amount),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) SELECT ?, ?, ?, 'FUND_TRANSFER_REJECTED', 'FUND_TRANSFER', ?, ? WHERE changes()=1",
        ).bind(
          crypto.randomUUID(),
          projectId,
          user.id,
          transferId,
          input.reason,
        ),
      ]);
      if (!result[1]?.meta.changes) throw new Error("Transfer already decided or reservation changed");
    } catch {
      throw new ApiError(
        409,
        "TRANSFER_REJECTION_CONFLICT",
        "Transfer rejection was already processed or retried",
      );
    }

    return context.json({ id: transferId, status: "REJECTED" });
  },
);

projectRoutes.post("/:projectId/transfers/:transferId/cancel",async context => {
  const {projectId,transferId} = context.req.param();
  await assertProjectAccess(context,projectId);
  const user = context.get("user");
  const db = context.env.DB;
  const transfer = await db.prepare("SELECT * FROM fund_transfers WHERE id=? AND project_id=? AND initiated_by=?")
    .bind(transferId,projectId,user.id).first<any>();
  if (!transfer) throw new ApiError(404,"TRANSFER_NOT_FOUND","Pending transfer not found.");
  const linked = await linkedPaymentForTransfer(db,transferId);
  if (linked) {
    await decideLinkedPayment(db,linked,user,"CANCELLED","Cancelled by sender");
  } else {
    const result = await db.batch([
      db.prepare(`UPDATE fund_transfers SET status='CANCELLED',decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_reason='Cancelled by sender'
        WHERE id=? AND status='PENDING_RECEIPT' AND EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND reserved_paise>=?)`)
        .bind(user.id,transferId,transfer.from_account_id,transfer.amount_paise),
      db.prepare(`UPDATE financial_accounts SET reserved_paise=reserved_paise-?,available_paise=available_paise+?,
        updated_at=CURRENT_TIMESTAMP WHERE id=? AND changes()=1`)
        .bind(transfer.amount_paise,transfer.amount_paise,transfer.from_account_id),
    ]);
    if (!result[0]?.meta.changes) throw new ApiError(409,"TRANSFER_ALREADY_DECIDED","Only pending transfers can be cancelled.");
  }
  return context.json({id:transferId,status:"CANCELLED"});
});

// 6. Project Expenses & Reversals
projectRoutes.post(
  "/:projectId/expenses",
  requirePermission("expenses.create"),
  async (context) => {
    const projectId = context.req.param("projectId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
    const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
    if (!expenseOnly) requireOperationalWalletActor(user, walletMode.canonical);
    const commonWallet = !expenseOnly && walletMode.company;
    const input = await parseJson(context, (expenseOnly || walletMode.common) ? walletExpenseCreateSchema : expenseCreateSchema);
    if (input.vendorId && !(await getActivePlan(context)).features.includes("purchases")) {
      throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Vendor purchases are unavailable under this plan.");
    }
    if (input.projectStageId) {
      const stage = await context.env.DB.prepare(
        "SELECT 1 FROM project_stages WHERE id=? AND project_id=?",
      )
        .bind(input.projectStageId, projectId)
        .first();
      if (!stage)
        throw new ApiError(
          422,
          "STAGE_PROJECT_MISMATCH",
          "The selected stage does not belong to this project",
        );
    }

    const custodyOnly = !expenseOnly && walletMode.common && !commonWallet;
    let accountId = expenseOnly ? null : input.accountId;
    if (input.paymentStatus === "PAID" && commonWallet) {
      accountId = (await requireCompanyWalletFunds(context.env.DB, input.amountPaise)).id;
    } else if (input.paymentStatus === "PAID" && custodyOnly && !accountId) {
      accountId = await context.env.DB.prepare(`
        SELECT id FROM financial_accounts
        WHERE holder_type='EMPLOYEE' AND holder_employee_id=? AND available_paise>=?
        ORDER BY available_paise DESC, id LIMIT 1`
      ).bind(user.employeeId ?? "", input.amountPaise).first<string>("id");
    }
    if (!accountId && custodyOnly && input.paymentStatus === "PAID") {
      throw new ApiError(409, "INSUFFICIENT_FUNDS", "The Employee Wallet has insufficient available funds.");
    }
    if (accountId && !commonWallet) {
      const account = await context.env.DB.prepare(
        custodyOnly
          ? "SELECT * FROM financial_accounts WHERE id=? AND holder_type='EMPLOYEE' AND holder_employee_id=?"
          : "SELECT * FROM financial_accounts WHERE id=? AND project_id=?",
      )
        .bind(accountId, custodyOnly ? user.employeeId ?? "" : projectId)
        .first<any>();
      if (!account)
        throw new ApiError(
          404,
          "ACCOUNT_NOT_FOUND",
          "Funding account not found",
        );
      if (account.holder_type === "EMPLOYEE") {
        if (
          !isAdministrativeRole(user.role) &&
          user.role !== "ACCOUNTS" &&
          account.holder_employee_id !== user.employeeId
        ) {
          throw new ApiError(
            403,
            "EXPENSE_ACCOUNT_FORBIDDEN",
            "Only your assigned project account may fund this expense",
          );
        }
      } else if (account.holder_type === "COMPANY") {
        if (
          !isAdministrativeRole(user.role) &&
          user.role !== "ACCOUNTS" &&
          user.role !== "PROJECT_MANAGER"
        ) {
          throw new ApiError(
            403,
            "EXPENSE_ACCOUNT_FORBIDDEN",
            "Only Company Administrators, Accounts, or Project Managers can fund expenses from the Company account",
          );
        }
      }
    }

    let expenseTypeId = input.expenseTypeId ?? null;
    let category = input.category ?? "";

    if (expenseTypeId) {
      const et = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE id = ?",
      ).bind(expenseTypeId).first<{ id: string; name: string; code: string; isActive: number }>();

      if (!et) {
        throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
      }
      if (!et.isActive) {
        throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");
      }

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

      if (!category) {
        category = et.code || et.name;
      }
    } else if (category) {
      const matched = await context.env.DB.prepare(
        "SELECT id, name, code, is_active isActive FROM expense_types WHERE LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?) LIMIT 1",
      ).bind(category, category).first<{ id: string; name: string; code: string; isActive: number }>();
      if (matched) {
        if (!matched.isActive) {
          throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");
        }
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

    const id = crypto.randomUUID();
    const insert = expenseOnly
      ? context.env.DB.prepare(`INSERT INTO expenses (id,project_id,project_stage_id,expense_type_id,category,description,
          amount_paise,amount_paid_paise,payment_status,expense_date,payee_name,reference,created_by)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(id,projectId,input.projectStageId ?? null,expenseTypeId,category,input.description,input.amountPaise,
          input.paymentStatus === "PAID" ? input.amountPaise : 0,input.paymentStatus,input.expenseDate,input.payeeName ?? null,input.reference,user.id)
      : input.paymentStatus === "PAID"
        ? context.env.DB.prepare(
          `INSERT INTO expenses (id, project_id, project_stage_id, account_id, expense_type_id, category, description, amount_paise, payment_status, expense_date, payee_name, reference, created_by)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'PAID', ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND available_paise>=?)`,
        ).bind(
          id,
          projectId,
          input.projectStageId ?? null,
          accountId ?? null,
          expenseTypeId,
          category,
          input.description,
          input.amountPaise,
          input.expenseDate,
          input.payeeName ?? null,
          input.reference,
          user.id,
          accountId ?? null,
          input.amountPaise,
        )
        : context.env.DB.prepare(
          "INSERT INTO expenses (id, project_id, project_stage_id, account_id, expense_type_id, category, description, amount_paise, payment_status, expense_date, payee_name, reference, created_by) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, 'UNPAID', ?, ?, ?, ?)",
        ).bind(
          id,
          projectId,
          input.projectStageId ?? null,
          expenseTypeId,
          category,
          input.description,
          input.amountPaise,
          input.expenseDate,
          input.payeeName ?? null,
          input.reference,
          user.id,
        );

    const statements = [
      insert,
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) SELECT ?, 'CREATE_PROJECT_EXPENSE', ?, id FROM expenses WHERE id = ?",
      ).bind(input.idempotencyKey, user.id, id),
    ];
    if (!expenseOnly && input.paymentStatus === "PAID") {
      statements.push(
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise=available_paise-?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS (SELECT 1 FROM expenses WHERE id=?)",
        ).bind(input.amountPaise, accountId ?? null, id),
        context.env.DB.prepare(
          "INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by) SELECT ?, ?, ?, 'SITE_EXPENSE', 'DEBIT', ?, 'EXPENSE', ?, ?, ? WHERE EXISTS (SELECT 1 FROM expenses WHERE id=?)",
        ).bind(
          crypto.randomUUID(),
          projectId,
          accountId ?? null,
          input.amountPaise,
          id,
          input.description,
          user.id,
          id,
        ),
      );
    }
    try {
      await context.env.DB.batch(statements);
    } catch (error) {
      if (String(error).includes("idempotency_records")) {
        throw new ApiError(409, "EXPENSE_CONFLICT", "This expense was already submitted.");
      }
      throw error;
    }


    const created = await context.env.DB.prepare(
      "SELECT id, payment_status status FROM expenses WHERE id=?",
    )
      .bind(id)
      .first();
    if (!created)
      throw new ApiError(
        409,
        "INSUFFICIENT_FUNDS",
        "Available balance is insufficient for this paid expense",
      );
    return context.json(created, 201);
  },
);

projectRoutes.post(
  "/:projectId/expenses/:expenseId/reverse",
  requirePermission("expenses.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    const expenseId = context.req.param("expenseId");
    await assertProjectAccess(context, projectId);
    const user = context.get("user");
    const input = await parseJson(context, reversalSchema);

    const expense = await context.env.DB.prepare(
      "SELECT * FROM expenses WHERE id=? AND project_id=?",
    )
      .bind(expenseId, projectId)
      .first<any>();
    if (!expense)
      throw new ApiError(404, "EXPENSE_NOT_FOUND", "Expense not found");
    if (expense.payment_status !== "PAID")
      throw new ApiError(
        422,
        "EXPENSE_NOT_PAID",
        "Only paid expenses can be reversed",
      );
    if (expense.corrected_by_id)
      throw new ApiError(
        409,
        "EXPENSE_ALREADY_REVERSED",
        "Expense has already been reversed",
      );

    if (await context.env.DB.prepare("SELECT 1 FROM vendor_payments WHERE expense_id = ? AND (source_account_id = ? OR source_account_id IS NULL) LIMIT 1")
      .bind(expenseId, companyWalletAccountId).first()) {
      throw new ApiError(409, "VENDOR_SETTLEMENT_RECORDED", "An expense with vendor settlements cannot be reversed as a single expense.");
    }

    if (expense.account_id && !(await getActivePlan(context)).features.includes("money_management")) {
      throw new ApiError(409,"WALLET_RECONCILIATION_REQUIRED","Reconcile the linked wallet expense before reversing it.");
    }
    if (await context.env.DB.prepare("SELECT 1 FROM labour_payments WHERE id=?").bind(expenseId).first()) {
      throw new ApiError(409,"PAYMENT_LINKED_EXPENSE","Correct this expense through labour settlement.");
    }

    const amount = Number(expense.amount_paise);
    const reversalId = crypto.randomUUID();

    const statements = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'REVERSE_EXPENSE', ?, ?)",
      ).bind(input.idempotencyKey, user.id, expenseId),
      context.env.DB.prepare(
        "UPDATE expenses SET corrected_by_id=? WHERE id=? AND corrected_by_id IS NULL",
      ).bind(reversalId, expenseId),
    ];

    if (expense.account_id) {
      const refundAccountId = await currentEmployeeFundingAccount(context.env.DB,expense.account_id);
      statements.push(
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise=available_paise+?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND EXISTS (SELECT 1 FROM expenses WHERE id=? AND corrected_by_id=?)",
        ).bind(amount, refundAccountId, expenseId, reversalId),
        context.env.DB.prepare(
          `INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, reversal_of_id, description, created_by)
        VALUES (?, ?, ?, 'SITE_EXPENSE_REVERSAL', 'CREDIT', CASE WHEN changes() = 1 THEN ? END, 'EXPENSE_REVERSAL', ?, ?, ?, ?)`,
        ).bind(
          reversalId,
          projectId,
          refundAccountId,
          amount,
          expenseId,
          expenseId,
          `Reversal of expense: ${input.reason}`,
          user.id,
        ),
      );
    }

    statements.push(
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'EXPENSE_REVERSED', 'EXPENSE', ?, ?)",
      ).bind(crypto.randomUUID(), projectId, user.id, expenseId, input.reason),
    );

    try {
      await context.env.DB.batch(statements);


    } catch {
      throw new ApiError(
        409,
        "REVERSAL_CONFLICT",
        "Reversal was already processed or retried",
      );
    }

    return context.json({ id: expenseId, status: "REVERSED", reversalId });
  },
);

// 7. Unified Project Transaction History
projectRoutes.get("/:projectId/transactions", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  if (user.role === "SITE_SUPERVISOR")
    throw new ApiError(
      403,
      "FINANCIAL_SCOPE_FORBIDDEN",
      "Site supervisors can only view transactions for their own account",
    );

  if (user.role === "CLIENT") {
    const clientTxs = await context.env.DB.prepare(
      `
      SELECT
        cp.id,
        cp.payment_date AS date,
        'CLIENT_PAYMENT' AS type,
        c.full_name AS fromName,
        CASE WHEN cp.intended_recipient_type = 'COMPANY' THEN 'Company' ELSE COALESCE(e.full_name, 'Civil Engineer') END AS toName,
        cp.amount_paise AS amountPaise,
        cp.status,
        cp.payment_mode AS paymentMode,
        cp.transaction_reference AS reference,
        cp.notes,
        u.display_name AS initiatedByName,
        cp.receipt_r2_key AS receiptR2Key,
        cp.receipt_file_name AS receiptFileName,
        cp.created_at AS createdAt
      FROM client_payment_submissions cp
      JOIN clients c ON c.id = cp.client_id
      LEFT JOIN employees e ON e.id = cp.intended_recipient_employee_id
      LEFT JOIN users u ON u.id = cp.submitted_by
      WHERE cp.project_id = ?
      ORDER BY cp.payment_date DESC, cp.created_at DESC
    `,
    )
      .bind(projectId)
      .all();
    return context.json({ items: clientTxs.results });
  }

  const paymentsPromise = context.env.DB.prepare(
    `
    SELECT
      cp.id,
      cp.payment_date AS date,
      'CLIENT_COLLECTION' AS type,
      c.full_name AS fromName,
      CASE WHEN cp.receiving_account_id IS NOT NULL THEN fa.name ELSE (CASE WHEN cp.intended_recipient_type = 'COMPANY' THEN 'Company Account' ELSE COALESCE(e.full_name, 'Engineer Site Account') END) END AS toName,
      cp.amount_paise AS amountPaise,
      cp.status,
      cp.payment_mode AS paymentMode,
      cp.transaction_reference AS reference,
      cp.notes,
      u.display_name AS initiatedByName,
      cp.receipt_r2_key AS receiptR2Key,
      cp.receipt_file_name AS receiptFileName,
      cp.created_at AS createdAt
    FROM client_payment_submissions cp
    JOIN clients c ON c.id = cp.client_id
    LEFT JOIN financial_accounts fa ON fa.id = cp.receiving_account_id
    LEFT JOIN employees e ON e.id = cp.intended_recipient_employee_id
    LEFT JOIN users u ON u.id = cp.submitted_by
    WHERE cp.project_id = ?
  `,
  )
    .bind(projectId)
    .all();

  const transfersPromise = context.env.DB.prepare(
    `
    SELECT
      ft.id,
      ft.transfer_date AS date,
      'FUND_TRANSFER' AS type,
      source.name AS fromName,
      target.name AS toName,
      ft.amount_paise AS amountPaise,
      ft.status,
      ft.payment_mode AS paymentMode,
      ft.reference,
      ft.notes,
      u.display_name AS initiatedByName,
      NULL AS receiptR2Key,
      NULL AS receiptFileName,
      ft.created_at AS createdAt
    FROM fund_transfers ft
    JOIN financial_accounts source ON source.id = ft.from_account_id
    JOIN financial_accounts target ON target.id = ft.to_account_id
    LEFT JOIN users u ON u.id = ft.initiated_by
    WHERE ft.project_id = ?
  `,
  )
    .bind(projectId)
    .all();

  const expensesPromise = context.env.DB.prepare(
    `
    SELECT
      exp.id,
      exp.expense_date AS date,
      CASE WHEN exp.corrected_by_id IS NOT NULL THEN 'EXPENSE_REVERSED' ELSE 'SITE_EXPENSE' END AS type,
      COALESCE(fa.name, 'Site Account') AS fromName,
      COALESCE(exp.payee_name, exp.category) AS toName,
      exp.amount_paise AS amountPaise,
      CASE WHEN exp.corrected_by_id IS NOT NULL THEN 'REVERSED' ELSE 'CONFIRMED' END AS status,
      'CASH_BANK' AS paymentMode,
      exp.reference,
      exp.description AS notes,
      u.display_name AS initiatedByName,
      exp.receipt_r2_key AS receiptR2Key,
      exp.receipt_file_name AS receiptFileName,
      exp.created_at AS createdAt
    FROM expenses exp
    LEFT JOIN financial_accounts fa ON fa.id = exp.account_id
    LEFT JOIN users u ON u.id = exp.created_by
    WHERE exp.project_id = ? AND exp.payment_status = 'PAID'
  `,
  )
    .bind(projectId)
    .all();

  const [payments, transfers, expenses] = await Promise.all([
    paymentsPromise,
    transfersPromise,
    expensesPromise,
  ]);

  const allItems = [
    ...(payments.results ?? []),
    ...(transfers.results ?? []),
    ...(expenses.results ?? []),
  ].sort((a: any, b: any) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return (b.createdAt || "").localeCompare(a.createdAt || "");
  });

  return context.json({ items: allItems });
});

async function assertConstructionProjectActive(context: Context<AppBindings>, projectId: string) {
  const project = await context.env.DB.prepare("SELECT status FROM projects WHERE id = ?").bind(projectId).first<{ status: string }>();
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  if (project.status !== "ACTIVE") {
    throw new ApiError(409, "PROJECT_NOT_ACTIVE", "Construction activities can begin once the project is approved.");
  }
}

projectRoutes.post(
  "/:projectId/stages/:stageId/rework",
  requirePlanFeature("site_reviews"),
  async (context) => {
    const { projectId, stageId } = context.req.param();
    const user = context.get("user");
    if (!isAdministrativeRole(user.role) || !hasModulePermission(user, "projects") ||
        !user.permissions.includes("project_stages.approve")) {
      throw new ApiError(403, "FORBIDDEN", "You are not authorized to reopen this stage");
    }
    await assertProjectAccess(context, projectId);
    await assertConstructionProjectActive(context, projectId);
    const input = await parseJson(context, z.object({
      reason: z.string().trim().min(2).max(4000),
      idempotencyKey: z.string().uuid(),
    }));
    const db = context.env.DB;
    const auditId = crypto.randomUUID();
    const result = await db.batch([
      db.prepare(`
        INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes, before_json, after_json)
        SELECT ?, ps.project_id, ?, 'PROJECT_STAGE_REWORKED', 'PROJECT_STAGE', ps.id, ?,
          json_object('status', ps.status, 'completedAt', ps.completed_at, 'completedBy', ps.completed_by, 'completionNotes', ps.completion_notes),
          json_object('status', 'ACTIVE', 'requestKey', ?, 'previousSubmissionIds',
            (SELECT json_group_array(s.id) FROM stage_completion_submissions s WHERE s.project_stage_id = ps.id))
        FROM project_stages ps
        WHERE ps.id = ? AND ps.project_id = ? AND ps.status = 'COMPLETED'
          AND EXISTS (SELECT 1 FROM projects WHERE id = ps.project_id AND ${reworkAllowedProject})
          AND NOT EXISTS (SELECT 1 FROM activity_logs a WHERE a.project_id = ps.project_id
            AND a.target_id = ps.id AND a.action_type = 'PROJECT_STAGE_REWORKED'
            AND json_extract(a.after_json, '$.requestKey') = ?)
      `).bind(auditId, user.id, input.reason, input.idempotencyKey, stageId, projectId, input.idempotencyKey),
      db.prepare(`
        UPDATE project_stages SET status = 'ACTIVE', completed_at = NULL, completed_by = NULL,
          completion_notes = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND project_id = ? AND EXISTS (SELECT 1 FROM activity_logs WHERE id = ?)
      `).bind(stageId, projectId, auditId),
      db.prepare(`
        UPDATE projects SET construction_completed_at = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND EXISTS (SELECT 1 FROM activity_logs WHERE id = ?)
      `).bind(projectId, auditId),
    ]);
    if (!result[1]?.meta.changes) {
      throw new ApiError(409, "STAGE_REWORK_CONFLICT", "Only completed stages in an eligible project can be reopened once per request");
    }
    return context.json({ id: stageId, status: "ACTIVE" });
  },
);

projectRoutes.post(
  "/:projectId/stages/:stageId/complete",
  requirePermission("project_stages.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    const stageId = context.req.param("stageId");
    await assertProjectAccess(context, projectId);
    await assertConstructionProjectActive(context, projectId);
    const user = context.get("user");
    if (!isAdministrativeRole(user.role))
      throw new ApiError(
        403,
        "APPROVAL_WORKFLOW_REQUIRED",
        "Stage completion requires a supervisor submission and Civil Engineer approval",
      );
    const input = await parseJson(context, stageCompletionSchema);
    const stage = await context.env.DB.prepare(
      "SELECT sequence, status FROM project_stages WHERE id=? AND project_id=?",
    )
      .bind(stageId, projectId)
      .first<{ sequence: number; status: string }>();
    if (!stage) throw new ApiError(404, "STAGE_NOT_FOUND", "Stage not found");
    if (!["ACTIVE", "IN_PROGRESS"].includes(stage.status))
      throw new ApiError(
        409,
        "STAGE_NOT_ACTIVE",
        "Only the active stage can be completed",
      );
    const approvalRequired = await context.env.DB.prepare(
      "SELECT 1 FROM activity_logs WHERE project_id=? AND target_id=? AND action_type='PROJECT_STAGE_REWORKED'",
    ).bind(projectId, stageId).first();
    if (approvalRequired) {
      throw new ApiError(409, "APPROVAL_WORKFLOW_REQUIRED", "Reopened stages require a new completion approval");
    }
    const pendingApproval = await context.env.DB.prepare(
      "SELECT 1 FROM stage_completion_submissions WHERE project_id=? AND project_stage_id=? AND status IN ('AWAITING_APPROVAL','AWAITING_CLIENT_APPROVAL','PENDING_REDO_REVIEW')",
    ).bind(projectId, stageId).first();
    if (pendingApproval) {
      throw new ApiError(409, "APPROVAL_WORKFLOW_REQUIRED", "Review the pending completion request for this stage");
    }
    const pendingSubStages = await context.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM project_sub_stages WHERE project_stage_id=? AND status NOT IN ('COMPLETED','SKIPPED')",
    )
      .bind(stageId)
      .first<{ count: number }>();
    if (Number(pendingSubStages?.count ?? 0) > 0) {
      throw new ApiError(
        409,
        "SUB_STAGES_PENDING",
        "Cannot complete master stage until all required sub-stages are completed",
      );
    }
    await assertNoIncompleteStageTasks(context.env.DB, projectId, stageId);

    const designated = await resolveDesignatedProjectClientPermissions(context.env.DB, projectId);
    if (designated.permissions.stage_approval.enabled) {
      const submissionId = crypto.randomUUID();
      try {
        const results = await context.env.DB.batch([
          context.env.DB.prepare(
            "INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'DIRECT_STAGE_SEND_TO_CLIENT',?,?)",
          ).bind(input.idempotencyKey, user.id, stageId),
          context.env.DB.prepare(
            "INSERT INTO stage_completion_submissions (id,project_id,project_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks) VALUES (?,?,?,?,?,?,?,'AWAITING_CLIENT_APPROVAL',?,CURRENT_TIMESTAMP,?)",
          ).bind(submissionId, projectId, stageId, user.id, input.completionDate, input.notes, input.idempotencyKey, user.id, input.notes),
          context.env.DB.prepare(
            "UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND project_id=? AND status IN ('ACTIVE','IN_PROGRESS')",
          ).bind(stageId, projectId),
          context.env.DB.prepare(
            "INSERT INTO activity_logs (id,project_id,actor_id,action_type,target_type,target_id,notes,after_json) SELECT ?,?,?,'STAGE_ADMIN_APPROVED','STAGE_COMPLETION_SUBMISSION',?,?,? WHERE changes()=1",
          ).bind(crypto.randomUUID(), projectId, user.id, submissionId, input.notes, JSON.stringify({ status: "AWAITING_CLIENT_APPROVAL", approvalType: "DIRECT_ADMIN" })),
        ]);
        if (!results[2]?.meta.changes) throw new Error("stage state changed");
      } catch {
        throw new ApiError(409, "STAGE_COMPLETION_CONFLICT", "Stage completion was already processed or retried");
      }
      await createNotification(context.env.DB, {
        userId: designated.userId, projectId, type: "STAGE_CLIENT_APPROVAL_REQUIRED",
        title: "Stage Completion Awaiting Your Approval", message: input.notes,
        targetPath: "/client-approvals", dedupeKey: `stage-client-approval:${submissionId}`,
      });
      return context.json({ id: stageId, submissionId, status: "AWAITING_CLIENT_APPROVAL" });
    }

    const completionAuditId = crypto.randomUUID();
    const nextStage = await context.env.DB.prepare(
      "SELECT id FROM project_stages WHERE project_id=? AND sequence=? AND status='LOCKED'",
    ).bind(projectId, Number(stage.sequence) + 1).first<{ id: string }>();
    let batchResults: D1Result<unknown>[] = [];
    try {
      batchResults = await context.env.DB.batch([
        context.env.DB.prepare(
          "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'COMPLETE_PROJECT_STAGE', ?, ?)",
        ).bind(input.idempotencyKey, user.id, stageId),
        context.env.DB.prepare(
          `UPDATE project_stages
           SET status='COMPLETED', completed_at=?, completed_by=?, completion_notes=?, updated_at=CURRENT_TIMESTAMP
           WHERE id=? AND status IN ('ACTIVE','IN_PROGRESS')
             AND NOT EXISTS (
               SELECT 1 FROM stage_completion_submissions
               WHERE project_stage_id = project_stages.id AND status = 'AWAITING_APPROVAL'
             )
             AND NOT EXISTS (
               SELECT 1 FROM project_tasks
               WHERE project_id = ? AND project_stage_id = ? AND status != 'COMPLETED'
             )`,
        ).bind(input.completionDate, user.id, input.notes, stageId, projectId, stageId),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) SELECT ?, ?, ?, 'PROJECT_STAGE_COMPLETED', 'PROJECT_STAGE', ?, ? WHERE changes() = 1",
        ).bind(completionAuditId, projectId, user.id, stageId, input.notes),
        context.env.DB.prepare(
          "UPDATE projects SET construction_completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_stages WHERE project_id=? AND status NOT IN ('COMPLETED','SKIPPED')) AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)",
        ).bind(projectId, projectId, completionAuditId),
        ...(nextStage ? [
          context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(nextStage.id, completionAuditId),
          context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED' AND EXISTS (SELECT 1 FROM activity_logs WHERE id=?)").bind(nextStage.id, nextStage.id, completionAuditId),
        ] : []),
      ]);
    } catch {
      throw new ApiError(
        409,
        "STAGE_COMPLETION_CONFLICT",
        "Stage completion was already processed or retried",
      );
    }
    if (!batchResults[1]?.meta?.changes) {
      await assertNoIncompleteStageTasks(context.env.DB, projectId, stageId);
      throw new ApiError(
        409,
        "STAGE_COMPLETION_CONFLICT",
        "Stage completion could not be completed because the stage state changed",
      );
    }
    return context.json({ id: stageId, status: "COMPLETED" });
  },
);

projectRoutes.post(
  "/:projectId/stages/:stageId/sub-stages/:subStageId/complete",
  requirePermission("project_stages.approve"),
  async (context) => {
    const projectId = context.req.param("projectId");
    const stageId = context.req.param("stageId");
    const subStageId = context.req.param("subStageId");
    await assertProjectAccess(context, projectId);
    await assertConstructionProjectActive(context, projectId);
    const user = context.get("user");
    if (!isAdministrativeRole(user.role))
      throw new ApiError(
        403,
        "APPROVAL_WORKFLOW_REQUIRED",
        "Stage completion requires a supervisor submission and Civil Engineer approval",
      );
    const input = await parseJson(context, subStageCompletionSchema);
    const subStage = await context.env.DB.prepare(
      "SELECT pss.sequence, pss.status, ps.sequence AS masterSequence FROM project_sub_stages pss JOIN project_stages ps ON ps.id=pss.project_stage_id WHERE pss.id=? AND pss.project_stage_id=? AND pss.project_id=?",
    )
      .bind(subStageId, stageId, projectId)
      .first<{ sequence: number; status: string; masterSequence: number }>();
    if (!subStage) throw new ApiError(404, "SUB_STAGE_NOT_FOUND", "Sub-stage not found");
    if (subStage.status !== "ACTIVE")
      throw new ApiError(
        409,
        "SUB_STAGE_NOT_ACTIVE",
        "Only the active sub-stage can be completed",
      );

    const designated = await resolveDesignatedProjectClientPermissions(context.env.DB, projectId);
    if (designated.permissions.stage_approval.enabled) {
      const submissionId = crypto.randomUUID();
      try {
        const results = await context.env.DB.batch([
          context.env.DB.prepare("INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,'DIRECT_SUB_STAGE_SEND_TO_CLIENT',?,?)").bind(input.idempotencyKey, user.id, subStageId),
          context.env.DB.prepare("INSERT INTO stage_completion_submissions (id,project_id,project_stage_id,project_sub_stage_id,submitted_by,actual_completion_date,remarks,idempotency_key,status,reviewed_by,reviewed_at,review_remarks) VALUES (?,?,?,?,?,?,?,?,'AWAITING_CLIENT_APPROVAL',?,CURRENT_TIMESTAMP,?)")
            .bind(submissionId, projectId, stageId, subStageId, user.id, input.completionDate, input.notes, input.idempotencyKey, user.id, input.notes),
          context.env.DB.prepare("UPDATE project_sub_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'").bind(subStageId),
          context.env.DB.prepare("UPDATE project_stages SET status='AWAITING_CLIENT_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('ACTIVE','IN_PROGRESS') AND changes()=1").bind(stageId),
        ]);
        if (!results[2]?.meta.changes) throw new Error("sub-stage state changed");
      } catch {
        throw new ApiError(409, "STAGE_COMPLETION_CONFLICT", "Sub-stage completion was already processed or retried");
      }
      await createNotification(context.env.DB, {
        userId: designated.userId, projectId, type: "STAGE_CLIENT_APPROVAL_REQUIRED",
        title: "Sub-stage Completion Awaiting Your Approval", message: input.notes,
        targetPath: "/client-approvals", dedupeKey: `sub-stage-client-approval:${submissionId}`,
      });
      return context.json({ id: subStageId, submissionId, status: "AWAITING_CLIENT_APPROVAL", masterStageCompleted: false });
    }

    const nextSubStage = await context.env.DB.prepare(
      "SELECT id FROM project_sub_stages WHERE project_stage_id=? AND sequence=? AND status='LOCKED'",
    )
      .bind(stageId, subStage.sequence + 1)
      .first<{ id: string }>();

    const statements: D1PreparedStatement[] = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'COMPLETE_PROJECT_SUB_STAGE', ?, ?)",
      ).bind(input.idempotencyKey, user.id, subStageId),
      context.env.DB.prepare(
        "UPDATE project_sub_stages SET status='COMPLETED', completed_at=?, completed_by=?, completion_notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'",
      ).bind(input.completionDate, user.id, input.notes, subStageId),
      context.env.DB.prepare(
        "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'PROJECT_SUB_STAGE_COMPLETED', 'PROJECT_SUB_STAGE', ?, ?)",
      ).bind(crypto.randomUUID(), projectId, user.id, subStageId, input.notes),
    ];

    if (nextSubStage) {
      statements.push(
        context.env.DB.prepare(
          "UPDATE project_sub_stages SET status='ACTIVE', updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'",
        ).bind(nextSubStage.id),
      );
    } else {
      const nextStage = await context.env.DB.prepare(
        "SELECT id FROM project_stages WHERE project_id=? AND sequence=? AND status='LOCKED'",
      ).bind(projectId, Number(subStage.masterSequence) + 1).first<{ id: string }>();
      statements.push(
        context.env.DB.prepare(
          "UPDATE project_stages SET status='COMPLETED', completed_at=?, completed_by=?, completion_notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='ACTIVE'",
        ).bind(input.completionDate, user.id, "All sub-stages completed", stageId),
        context.env.DB.prepare(
          "UPDATE projects SET construction_completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=? AND NOT EXISTS (SELECT 1 FROM project_stages WHERE project_id=? AND status NOT IN ('COMPLETED','SKIPPED'))",
        ).bind(projectId, projectId),
        context.env.DB.prepare(
          "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'PROJECT_STAGE_COMPLETED', 'PROJECT_STAGE', ?, ?)",
        ).bind(crypto.randomUUID(), projectId, user.id, stageId, "Completed after final sub-stage"),
      );
      if (nextStage) statements.push(
        context.env.DB.prepare("UPDATE project_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='LOCKED'").bind(nextStage.id),
        context.env.DB.prepare("UPDATE project_sub_stages SET status='ACTIVE',updated_at=CURRENT_TIMESTAMP WHERE project_stage_id=? AND sequence=(SELECT MIN(sequence) FROM project_sub_stages WHERE project_stage_id=?) AND status='LOCKED'").bind(nextStage.id, nextStage.id),
      );
    }

    try {
      await context.env.DB.batch(statements);


    } catch {
      throw new ApiError(
        409,
        "STAGE_COMPLETION_CONFLICT",
        "Sub-stage completion was already processed or retried",
      );
    }
    return context.json({ id: subStageId, status: "COMPLETED", masterStageCompleted: !nextSubStage });
  },
);

async function handleProjectUpdate(context: Context<AppBindings>) {
  const projectId = context.req.param("projectId") ?? "";
  if (!projectId)
    throw new ApiError(400, "PROJECT_ID_REQUIRED", "Project ID is required");
  await assertProjectAccess(context, projectId);
  const user = context.get("user");
  const input = await parseJson(context, projectUpdateSchema);

  const existing = (await context.env.DB.prepare(
    `SELECT p.*, c.id client_id, c.full_name client_name, c.email client_email, c.contact_number client_contact
     FROM projects p
     LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
     LEFT JOIN clients c ON c.id = pc.client_id
     WHERE p.id = ?`,
  )
    .bind(projectId)
    .first()) as Record<string, any> | null;

  if (!existing)
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");

  if (input.status !== undefined && input.status !== existing.status) {
    const isActivationToggle =
      (existing.status === "ACTIVE" && input.status === "INACTIVE") ||
      (existing.status === "INACTIVE" && input.status === "ACTIVE");
    if (!isActivationToggle) {
      throw new ApiError(
        409,
        "PROJECT_STATUS_TRANSITION_INVALID",
        "Project approval and completion statuses must be changed through their existing workflows.",
      );
    }
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(
        403,
        "PROJECT_ACTIVATION_FORBIDDEN",
        "Only authorized administrators can activate or deactivate projects.",
      );
    }
  }

  const statements: D1PreparedStatement[] = [];
  const removedAssignments: Array<{ id: string; employeeId: string; role: string }> = [];
  const newlyAssigned: Array<{ employeeId: string; role: string }> = [];
  const stageTemplateToProjectStage = new Map<string, string>();
  const subStageTemplateToProjectSubStage = new Map<string, string>();

  if (input.stageTemplateIds !== undefined) {
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "PROJECT_STAGE_EDIT_FORBIDDEN", "Only authorized administrators can modify project stages");
    }

    const requestedStageIds = Array.from(new Set(input.stageTemplateIds));
    if (requestedStageIds.length > 0) {
      const placeholders = requestedStageIds.map(() => "?").join(",");
      const validStages = await context.env.DB.prepare(
        `SELECT COUNT(*) count FROM stage_templates WHERE is_active = 1 AND id IN (${placeholders})`,
      ).bind(...requestedStageIds).first<{ count: number }>();
      if (Number(validStages?.count) !== requestedStageIds.length) {
        throw new ApiError(422, "STAGE_INVALID", "One or more selected stages are unavailable");
      }
    }

    const existingStages = await context.env.DB.prepare(
      "SELECT id, stage_template_id stageTemplateId, name_snapshot name, status FROM project_stages WHERE project_id = ? ORDER BY sequence",
    ).bind(projectId).all<{ id: string; stageTemplateId: string | null; name: string; status: string }>();
    const requestedSet = new Set(requestedStageIds);
    const existingByTemplate = new Map(existingStages.results.filter((stage) => stage.stageTemplateId).map((stage) => [stage.stageTemplateId as string, stage]));
    for (const stage of existingStages.results) {
      if (stage.stageTemplateId) stageTemplateToProjectStage.set(stage.stageTemplateId, stage.id);
    }
    const existingSubStages = await context.env.DB.prepare(
      `SELECT project_stage_id projectStageId, sub_stage_template_id subStageTemplateId, id
       FROM project_sub_stages WHERE project_id=? AND sub_stage_template_id IS NOT NULL`,
    ).bind(projectId).all<{ projectStageId: string; subStageTemplateId: string; id: string }>();
    for (const subStage of existingSubStages.results ?? []) subStageTemplateToProjectSubStage.set(subStage.subStageTemplateId, subStage.id);

    for (const stage of existingStages.results) {
      if (!stage.stageTemplateId || requestedSet.has(stage.stageTemplateId)) continue;
      const history = await context.env.DB.prepare(
        `SELECT
          (SELECT COUNT(*) FROM project_tasks WHERE project_stage_id = ?) +
          (SELECT COUNT(*) FROM stage_completion_submissions WHERE project_stage_id = ?) +
          (SELECT COUNT(*) FROM stage_progress_photos WHERE project_stage_id = ?) +
          (SELECT COUNT(*) FROM expenses WHERE project_stage_id = ?) AS count`,
      ).bind(stage.id, stage.id, stage.id, stage.id).first<{ count: number }>();
      if (Number(history?.count ?? 0) > 0 || !["LOCKED", "NOT_STARTED"].includes(stage.status)) {
        throw new ApiError(409, "STAGE_HAS_HISTORY", `Stage "${stage.name}" cannot be removed because progress or historical records exist.`);
      }
      statements.push(
        context.env.DB.prepare("DELETE FROM project_sub_stages WHERE project_stage_id = ?").bind(stage.id),
        context.env.DB.prepare("DELETE FROM project_stages WHERE id = ? AND project_id = ?").bind(stage.id, projectId),
      );
    }

    for (const [index, stageTemplateId] of requestedStageIds.entries()) {
      const existingStage = existingByTemplate.get(stageTemplateId);
      if (existingStage) {
        statements.push(context.env.DB.prepare("UPDATE project_stages SET sequence = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(index + 1, existingStage.id));
        continue;
      }
      const projectStageId = crypto.randomUUID();
      stageTemplateToProjectStage.set(stageTemplateId, projectStageId);
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO project_stages (id, project_id, stage_template_id, name_snapshot, description_snapshot, sequence)
           SELECT ?, ?, id, name, description, ? FROM stage_templates WHERE id = ? AND is_active = 1`,
        ).bind(projectStageId, projectId, index + 1, stageTemplateId),
      );
      const subTemplates = await context.env.DB.prepare(
        `SELECT id, name, description, department_id departmentId
         FROM sub_stage_templates WHERE master_stage_id = ? AND is_active = 1 ORDER BY default_order, name`,
      ).bind(stageTemplateId).all<{ id: string; name: string; description: string; departmentId: string | null }>();
      for (const [subIndex, subStage] of subTemplates.results.entries()) {
        const projectSubStageId = crypto.randomUUID();
        subStageTemplateToProjectSubStage.set(subStage.id, projectSubStageId);
        statements.push(
          context.env.DB.prepare(
            `INSERT INTO project_sub_stages (id, project_id, project_stage_id, sub_stage_template_id, name_snapshot, description_snapshot, sequence, status, department_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'LOCKED', ?)`,
          ).bind(projectSubStageId, projectId, projectStageId, subStage.id, subStage.name, subStage.description, subIndex + 1, subStage.departmentId),
        );
      }
    }
  }

  if (existing.stage_assignment_mode === "EXPLICIT" && input.stageTemplateIds !== undefined && input.stageAssignments === undefined) {
    throw new ApiError(422, "STAGE_ASSIGNMENT_REQUIRED", "Explicitly assigned projects require stage assignments when required stages are edited.");
  }
  if (input.stageAssignments !== undefined) {
    if (stageTemplateToProjectStage.size === 0) {
      const currentStages = await context.env.DB.prepare(
        "SELECT id, stage_template_id stageTemplateId FROM project_stages WHERE project_id=?",
      ).bind(projectId).all<{ id: string; stageTemplateId: string | null }>();
      for (const stage of currentStages.results ?? []) if (stage.stageTemplateId) stageTemplateToProjectStage.set(stage.stageTemplateId, stage.id);
      const currentSubStages = await context.env.DB.prepare(
        "SELECT id, sub_stage_template_id subStageTemplateId FROM project_sub_stages WHERE project_id=? AND sub_stage_template_id IS NOT NULL",
      ).bind(projectId).all<{ id: string; subStageTemplateId: string }>();
      for (const subStage of currentSubStages.results ?? []) subStageTemplateToProjectSubStage.set(subStage.subStageTemplateId, subStage.id);
    }
    const requestedStageIds = input.stageTemplateIds ?? (await context.env.DB.prepare(
      "SELECT stage_template_id stageTemplateId FROM project_stages WHERE project_id=? ORDER BY sequence",
    ).bind(projectId).all<{ stageTemplateId: string }>()).results.map((stage) => stage.stageTemplateId);
    const stageEmployeeIds = await validateProjectStageAssignments(context.env.DB, requestedStageIds, input.stageAssignments);
    const membershipRows = input.assignments
      ? input.assignments.map((assignment) => assignment.employeeId)
      : (await context.env.DB.prepare("SELECT employee_id employeeId FROM project_employee_assignments WHERE project_id=? AND removed_at IS NULL").bind(projectId).all<{ employeeId: string }>()).results.map((row) => row.employeeId);
    if (stageEmployeeIds.some((employeeId) => !membershipRows.includes(employeeId))) {
      throw new ApiError(422, "STAGE_ASSIGNMENT_MEMBERSHIP_REQUIRED", "Stage-assigned employees must also be included in the project team.");
    }
    statements.push(
      context.env.DB.prepare("UPDATE project_stage_employee_assignments SET removed_at=CURRENT_TIMESTAMP WHERE project_id=? AND removed_at IS NULL").bind(projectId),
      ...projectStageAssignmentStatements(context.env.DB, projectId, stageTemplateToProjectStage, subStageTemplateToProjectSubStage, input.stageAssignments, user.id),
      context.env.DB.prepare("UPDATE projects SET stage_assignment_mode='EXPLICIT' WHERE id=?").bind(projectId),
    );
  }

  if (input.assignments !== undefined) {
    const canonicalWallets = !(await getActivePlan(context)).features.includes("money_management") || await hasCommonEmployeeWallets(context.env.DB);
    const employeeIds = input.assignments.map(
      (assignment) => assignment.employeeId,
    );
    const employeePlaceholders = employeeIds.map(() => "?").join(",");
    const validEmployees = await context.env.DB.prepare(
      `SELECT COUNT(*) AS count
       FROM employees e
       WHERE e.id IN (${employeePlaceholders})
         AND (
           e.employment_status = 'ACTIVE'
           OR EXISTS (
             SELECT 1 FROM project_employee_assignments a
             WHERE a.project_id = ? AND a.employee_id = e.id AND a.removed_at IS NULL
           )
         )`,
    )
      .bind(...employeeIds, projectId)
      .first<{ count: number }>();
    if (Number(validEmployees?.count) !== employeeIds.length) {
      throw new ApiError(
        422,
        "EMPLOYEE_INVALID",
        "One or more selected employees are unavailable",
      );
    }

    const currentAssignments = await context.env.DB.prepare(
      "SELECT id, employee_id employeeId, role FROM project_employee_assignments WHERE project_id = ? AND removed_at IS NULL",
    )
      .bind(projectId)
      .all<{ id: string; employeeId: string; role: string }>();
    const desiredAssignments = new Set(
      input.assignments.map(
        (assignment) => `${assignment.employeeId}:${assignment.role}`,
      ),
    );
    const activeAssignments = new Set(
      currentAssignments.results.map(
        (assignment) => `${assignment.employeeId}:${assignment.role}`,
      ),
    );

    for (const assignment of currentAssignments.results) {
      if (
        !desiredAssignments.has(`${assignment.employeeId}:${assignment.role}`)
      ) {
        removedAssignments.push(assignment);
        statements.push(
          context.env.DB.prepare(
            "UPDATE project_employee_assignments SET removed_at = CURRENT_TIMESTAMP WHERE id = ? AND removed_at IS NULL",
          ).bind(assignment.id),
        );
      }
    }

    for (const assignment of input.assignments) {
      if (activeAssignments.has(`${assignment.employeeId}:${assignment.role}`))
        continue;
      newlyAssigned.push(assignment);
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(project_id, employee_id, role) DO UPDATE SET
             removed_at = NULL,
             assigned_at = CURRENT_TIMESTAMP,
             assigned_by = excluded.assigned_by`,
        ).bind(
          crypto.randomUUID(),
          projectId,
          assignment.employeeId,
          assignment.role,
          user.id,
        ),
        ...(!canonicalWallets ? [context.env.DB.prepare(
          `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name)
           SELECT ?, ?, 'EMPLOYEE', e.id, e.full_name
           FROM employees e
           WHERE e.id = ?
             AND NOT EXISTS (
               SELECT 1 FROM financial_accounts fa
               WHERE fa.project_id = ? AND fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = e.id
             )`,
        ).bind(
          crypto.randomUUID(),
          projectId,
          assignment.employeeId,
          projectId,
        )] : []),
      );
    }
  }

  if (input.departmentIds !== undefined) {
    const currentDepts = await context.env.DB.prepare(
      "SELECT department_id FROM project_departments WHERE project_id = ?"
    ).bind(projectId).all<{ department_id: string }>();
    const currentDeptIds = new Set((currentDepts.results ?? []).map((d) => d.department_id));
    const newDeptIds = new Set(input.departmentIds);
    const removedDeptIds = Array.from(currentDeptIds).filter((d) => !newDeptIds.has(d));

    if (removedDeptIds.length > 0) {
      const placeholders = removedDeptIds.map(() => "?").join(",");
      const subStageConflict = await context.env.DB.prepare(
        `SELECT pss.name_snapshot AS name, d.name AS deptName
         FROM project_sub_stages pss
         JOIN departments d ON d.id = pss.department_id
         WHERE pss.project_id = ? AND pss.department_id IN (${placeholders})
           AND pss.status IN ('ACTIVE', 'COMPLETED')
         LIMIT 1`
      ).bind(projectId, ...removedDeptIds).first<{ name: string; deptName: string }>();

      if (subStageConflict) {
        throw new ApiError(
          409,
          "DEPARTMENT_HAS_ACTIVE_STAGES",
          `Cannot remove department "${subStageConflict.deptName}" because it has active or completed stage work ("${subStageConflict.name}").`,
        );
      }
    }

    statements.push(
      context.env.DB.prepare("DELETE FROM project_departments WHERE project_id = ?").bind(projectId)
    );
    for (const deptId of input.departmentIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO project_departments (project_id, department_id) VALUES (?, ?)"
        ).bind(projectId, deptId)
      );
    }
  }

  const newName = input.name !== undefined ? input.name : existing.name;
  const newDescription =
    input.description !== undefined
      ? input.description
      : (existing.description ?? "");
  const newProjectType =
    input.projectType !== undefined ? input.projectType : existing.project_type;
  let newProjectTypeId = existing.project_type_id;
  if (input.projectTypeId !== undefined) {
    if (input.projectTypeId) {
      const pt = await context.env.DB.prepare(
        "SELECT id, name FROM project_types WHERE id = ? AND is_active = 1",
      ).bind(input.projectTypeId).first<{ id: string; name: string }>();
      if (!pt) throw new ApiError(422, "PROJECT_TYPE_INVALID", "Selected project type is invalid or inactive");
      newProjectTypeId = pt.id;
    } else {
      newProjectTypeId = null;
    }
  } else if (input.projectType !== undefined) {
    const pt = await context.env.DB.prepare(
      "SELECT id FROM project_types WHERE (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?)) AND is_active = 1 LIMIT 1",
    ).bind(input.projectType, input.projectType).first<{ id: string }>();
    if (pt) newProjectTypeId = pt.id;
  }

  let newVendorId = existing.vendor_id ?? null;
  if (input.vendorId !== undefined) {
    if (input.vendorId) {
      const vendor = await context.env.DB.prepare(
        "SELECT id FROM vendors WHERE id = ? AND is_active = 1",
      ).bind(input.vendorId).first<{ id: string }>();
      if (!vendor) throw new ApiError(422, "VENDOR_INVALID", "Selected vendor is invalid or inactive");
      newVendorId = vendor.id;
    } else {
      newVendorId = null;
    }
  }

  const newAddress =
    input.address !== undefined ? input.address : existing.address;
  const newSiteInfo =
    input.siteInformation !== undefined
      ? input.siteInformation
      : (existing.site_information ?? "");
  const newClientReqs =
    input.clientRequirements !== undefined
      ? input.clientRequirements
      : (existing.client_requirements ?? "");
  const newClientBudget =
    input.clientBudgetPaise !== undefined
      ? input.clientBudgetPaise
      : existing.client_budget_paise;
  const newEstimatedCost =
    input.estimatedCostPaise !== undefined
      ? input.estimatedCostPaise
      : existing.estimated_cost_paise;
  const newAgreedValue =
    input.agreedValuePaise !== undefined
      ? input.agreedValuePaise
      : existing.agreed_value_paise;
  const newStatus = input.status !== undefined ? input.status : existing.status;
  const newExpectedStart =
    input.expectedStartDate !== undefined
      ? input.expectedStartDate
      : existing.expected_start_date;
  const newExpectedCompletion =
    input.expectedCompletionDate !== undefined
      ? input.expectedCompletionDate
      : existing.expected_completion_date;

  const hasVendorCol = await hasProjectsVendorColumn(context.env.DB);
  if (hasVendorCol) {
    statements.push(
      context.env.DB.prepare(
        `UPDATE projects SET
          name = ?,
          description = ?,
          project_type = ?,
          project_type_id = ?,
          vendor_id = ?,
          address = ?,
          site_information = ?,
          client_requirements = ?,
          client_budget_paise = ?,
          estimated_cost_paise = ?,
          agreed_value_paise = ?,
          status = ?,
          completed_at = CASE WHEN ? = 'COMPLETED' AND completed_at IS NULL THEN CURRENT_TIMESTAMP ELSE completed_at END,
          expected_start_date = ?,
          expected_completion_date = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      ).bind(
        newName,
        newDescription,
        newProjectType,
        newProjectTypeId,
        newVendorId,
        newAddress,
        newSiteInfo,
        newClientReqs,
        newClientBudget,
        newEstimatedCost,
        newAgreedValue,
        newStatus,
        newStatus,
        newExpectedStart,
        newExpectedCompletion,
        projectId,
      ),
    );
  } else {
    statements.push(
      context.env.DB.prepare(
        `UPDATE projects SET
          name = ?,
          description = ?,
          project_type = ?,
          project_type_id = ?,
          address = ?,
          site_information = ?,
          client_requirements = ?,
          client_budget_paise = ?,
          estimated_cost_paise = ?,
          agreed_value_paise = ?,
          status = ?,
          completed_at = CASE WHEN ? = 'COMPLETED' AND completed_at IS NULL THEN CURRENT_TIMESTAMP ELSE completed_at END,
          expected_start_date = ?,
          expected_completion_date = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      ).bind(
        newName,
        newDescription,
        newProjectType,
        newProjectTypeId,
        newAddress,
        newSiteInfo,
        newClientReqs,
        newClientBudget,
        newEstimatedCost,
        newAgreedValue,
        newStatus,
        newStatus,
        newExpectedStart,
        newExpectedCompletion,
        projectId,
      ),
    );
  }

  if (input.siteLatitude !== undefined || input.siteLongitude !== undefined) {
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "FORBIDDEN", "Only administrators can modify authorized GPS locations.");
    }
    const nextLat = input.siteLatitude !== undefined ? input.siteLatitude : (existing.site_latitude ?? null);
    const nextLng = input.siteLongitude !== undefined ? input.siteLongitude : (existing.site_longitude ?? null);
    if ((nextLat === null) !== (nextLng === null)) {
      throw new ApiError(422, "GPS_COORDINATES_INCOMPLETE", "Both site latitude and longitude must be provided together.");
    }
    await ensureProjectsGpsColumns(context.env.DB);
    statements.push(
      context.env.DB.prepare(
        "UPDATE projects SET site_latitude = ?, site_longitude = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      ).bind(nextLat, nextLng, projectId),
    );
  }

  if (input.client && existing.client_id) {
    const clientUpdates: string[] = [];
    const clientBindings: unknown[] = [];
    if (input.client.fullName !== undefined) {
      clientUpdates.push("full_name = ?");
      clientBindings.push(input.client.fullName);
    }
    if (input.client.contactNumber !== undefined) {
      clientUpdates.push("contact_number = ?");
      clientBindings.push(input.client.contactNumber);
    }
    if (clientUpdates.length > 0) {
      clientUpdates.push("updated_at = CURRENT_TIMESTAMP");
      clientBindings.push(existing.client_id);
      statements.push(
        context.env.DB.prepare(
          `UPDATE clients SET ${clientUpdates.join(", ")} WHERE id = ?`,
        ).bind(...clientBindings),
      );
    }
  }

  const afterJson = {
    name: newName,
    description: newDescription,
    projectType: newProjectType,
    address: newAddress,
    siteInformation: newSiteInfo,
    clientRequirements: newClientReqs,
    clientBudgetPaise: newClientBudget,
    estimatedCostPaise: newEstimatedCost,
    agreedValuePaise: newAgreedValue,
    status: newStatus,
    expectedStartDate: newExpectedStart,
    expectedCompletionDate: newExpectedCompletion,
    ...(input.assignments !== undefined
      ? { assignments: input.assignments }
      : {}),
  };

  statements.push(
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, before_json, after_json, notes) VALUES (?, ?, ?, 'PROJECT_UPDATED', 'PROJECT', ?, ?, ?, ?)",
    ).bind(
      crypto.randomUUID(),
      projectId,
      user.id,
      projectId,
      jsonObject(existing),
      jsonObject(afterJson),
      "Project details updated",
    ),
  );

  await context.env.DB.batch(statements);

  // Notify newly assigned or removed employees
  for (const na of newlyAssigned) {
    const uId = await getEmployeeUserId(context.env.DB, na.employeeId);
    if (uId && uId !== user.id) {
      await createNotification(context.env.DB, {
        userId: uId,
        projectId,
        type: "PROJECT_ASSIGNED",
        title: `Assigned to Project: ${existing.name}`,
        message: `You have been assigned to project "${existing.name}" as ${na.role.replace(/_/g, " ")}.`,
        targetPath: `/projects/${projectId}`,
        dedupeKey: `asgn_${projectId}_${na.employeeId}_${na.role}`,
      });
    }
  }
  for (const rem of removedAssignments) {
    const uId = await getEmployeeUserId(context.env.DB, rem.employeeId);
    if (uId && uId !== user.id) {
      await createNotification(context.env.DB, {
        userId: uId,
        projectId,
        type: "PROJECT_REMOVED",
        title: `Removed from Project: ${existing.name}`,
        message: `You have been removed from project "${existing.name}".`,
        targetPath: `/projects`,
        dedupeKey: `rem_${projectId}_${rem.employeeId}`,
      });
    }
  }

  const updated = await context.env.DB.prepare(
    `SELECT p.*, c.full_name client_name, c.email client_email, c.contact_number client_contact
     FROM projects p
     LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
     LEFT JOIN clients c ON c.id = pc.client_id
     WHERE p.id = ?`,
  )
    .bind(projectId)
    .first();

  return context.json({
    id: projectId,
    project: updated,
    message: "Project updated successfully",
  });
}

projectRoutes.patch(
  "/:projectId",
  requirePermission("projects.update"),
  handleProjectUpdate,
);
projectRoutes.put(
  "/:projectId",
  requirePermission("projects.update"),
  handleProjectUpdate,
);

// ==========================================
// PERMANENT RECORD DELETION HANDLERS
// ==========================================

// 1. Delete Project
projectRoutes.delete("/:projectId", requireRole("SUPER_ADMIN"), async (context) => {
  const projectId = context.req.param("projectId");
  const project = await context.env.DB.prepare(
    "SELECT id, name, project_code FROM projects WHERE id = ?"
  ).bind(projectId).first<{ id: string; name: string; project_code: string }>();

  if (!project) {
    await ensureProjectDraftsTable(context.env.DB);
    const draft = await context.env.DB.prepare(
      "SELECT id, name FROM project_drafts WHERE id = ?"
    ).bind(projectId).first<{ id: string; name: string }>();
    if (draft) {
      await context.env.DB.prepare("DELETE FROM project_drafts WHERE id = ?").bind(projectId).run();
      return context.json({ success: true, message: `Draft "${draft.name}" deleted successfully` });
    }
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  // Critical financial & ledger protection:
  // Projects with posted ledger entries, completed payments, reserved funds, or outstanding obligations CANNOT be deleted.
  const schemaTables = await context.env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all<{ name: string }>();
  const tableNames = new Set((schemaTables.results ?? []).map((row) => row.name));
  const countForTable = (table: string, query: string) => tableNames.has(table)
    ? context.env.DB.prepare(query).bind(projectId).first<{ c: number }>()
    : Promise.resolve({ c: 0 });
  const [ledger, vendorPay, labourPay, employeePay, clientPay, reimbursements, reimbursementPayments, reservedAccounts, pendingTransfers, simpleTransactions, simpleRequests] = await Promise.all([
    countForTable("ledger_entries", "SELECT count(*) as c FROM ledger_entries WHERE project_id = ?"),
    countForTable("vendor_payments", "SELECT count(*) as c FROM vendor_payments WHERE project_id = ?"),
    countForTable("labour_payments", "SELECT count(*) as c FROM labour_payments WHERE project_id = ?"),
    countForTable("employee_payments", "SELECT count(*) as c FROM employee_payments WHERE project_id = ?"),
    countForTable("client_payment_submissions", "SELECT count(*) as c FROM client_payment_submissions WHERE project_id = ? AND status NOT IN ('REJECTED', 'CANCELLED')"),
    countForTable("reimbursement_payments", "SELECT count(*) as c FROM reimbursement_payments rp JOIN reimbursement_claims rc ON rc.id = rp.reimbursement_claim_id WHERE rc.project_id = ?"),
    countForTable("reimbursement_payments", "SELECT count(*) as c FROM reimbursement_payments WHERE project_id = ?"),
    countForTable("financial_accounts", "SELECT count(*) as c FROM financial_accounts WHERE project_id = ? AND reserved_paise > 0"),
    countForTable("fund_transfers", "SELECT count(*) as c FROM fund_transfers WHERE project_id = ? AND status NOT IN ('REJECTED', 'CANCELLED', 'CONFIRMED')"),
    countForTable("simple_payment_transactions", "SELECT count(*) as c FROM simple_payment_transactions WHERE project_id = ? AND status NOT IN ('REJECTED', 'CANCELLED')"),
    countForTable("simple_payment_requests", "SELECT count(*) as c FROM simple_payment_requests WHERE project_id = ? AND status NOT IN ('REJECTED', 'CANCELLED', 'COMPLETED')"),
  ]);

  const deletionBlockers = [
    [(ledger?.c ?? 0), "posted ledger entries"],
    [(vendorPay?.c ?? 0), "vendor payments"],
    [(labourPay?.c ?? 0), "labour payments"],
    [(employeePay?.c ?? 0), "employee payments"],
    [(clientPay?.c ?? 0), "client payment records"],
    [(reimbursements?.c ?? 0), "reimbursement payments"],
    [(reimbursementPayments?.c ?? 0), "project reimbursement payments"],
    [(reservedAccounts?.c ?? 0), "accounts with reserved funds"],
    [(pendingTransfers?.c ?? 0), "outstanding fund transfers"],
    [(simpleTransactions?.c ?? 0), "payment transactions"],
    [(simpleRequests?.c ?? 0), "outstanding payment requests"],
  ].filter(([count]) => Number(count) > 0) as Array<[number, string]>;

  if (deletionBlockers.length > 0) {
    const details = deletionBlockers.map(([count, label]) => `${count} ${label}`).join(", ");
    throw new ApiError(
      400,
      "CANNOT_DELETE_FINANCIAL_PROJECT",
      `Cannot delete project "${project.name}": ${details}. Financial history or outstanding obligations must be preserved. Archive the project instead.`,
    );
  }

  // Collect any R2 keys to purge (documents, site photos, evidence, expense receipts)
  const r2Keys: string[] = [];
  try {
    const docKeys = await context.env.DB.prepare(
      "SELECT dv.r2_key FROM document_versions dv JOIN project_documents pd ON pd.id = dv.document_id WHERE pd.project_id = ?"
    ).bind(projectId).all<{ r2_key: string }>();
    for (const r of docKeys.results ?? []) if (r.r2_key) r2Keys.push(r.r2_key);

    const reportKeys = await context.env.DB.prepare(
      "SELECT p.r2_key FROM site_report_photos p JOIN daily_site_reports r ON r.id = p.report_id WHERE r.project_id = ?"
    ).bind(projectId).all<{ r2_key: string }>();
    for (const r of reportKeys.results ?? []) if (r.r2_key) r2Keys.push(r.r2_key);

    const evidenceKeys = await context.env.DB.prepare(
      "SELECT r2_key FROM stage_completion_evidence WHERE project_id = ?"
    ).bind(projectId).all<{ r2_key: string }>();
    for (const r of evidenceKeys.results ?? []) if (r.r2_key) r2Keys.push(r.r2_key);

    const expenseKeys = await context.env.DB.prepare(
      "SELECT receipt_r2_key as k FROM expenses WHERE project_id = ? AND receipt_r2_key IS NOT NULL"
    ).bind(projectId).all<{ k: string }>();
    for (const r of expenseKeys.results ?? []) if (r.k) r2Keys.push(r.k);
  } catch {
    // Non-fatal if schema variations exist
  }

  const statements: any[] = [];
  // Break self/circular references
  if (tableNames.has("expenses")) {
    statements.push(context.env.DB.prepare("UPDATE expenses SET reimbursement_claim_id = NULL WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("reimbursement_claims")) {
    statements.push(context.env.DB.prepare("UPDATE reimbursement_claims SET expense_id = NULL WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("daily_site_reports")) {
    statements.push(context.env.DB.prepare("UPDATE daily_site_reports SET supersedes_report_id = NULL WHERE project_id = ?").bind(projectId));
  }

  // Project-scoped approvals, payment workflow records, and permission history
  if (tableNames.has("approval_requests")) {
    statements.push(context.env.DB.prepare("DELETE FROM approval_requests WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("stage_completion_records")) {
    statements.push(context.env.DB.prepare("DELETE FROM stage_completion_records WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_image_client_approvals")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_image_client_approvals WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("client_permission_reconciliations")) {
    statements.push(context.env.DB.prepare("DELETE FROM client_permission_reconciliations WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("simple_payment_transactions")) {
    statements.push(context.env.DB.prepare("DELETE FROM simple_payment_transactions WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("simple_payment_requests")) {
    statements.push(context.env.DB.prepare("DELETE FROM simple_payment_requests WHERE project_id = ?").bind(projectId));
  }

  // Evidence & reports
  if (tableNames.has("site_report_photos")) {
    statements.push(context.env.DB.prepare("DELETE FROM site_report_photos WHERE report_id IN (SELECT id FROM daily_site_reports WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("daily_site_reports")) {
    statements.push(context.env.DB.prepare("DELETE FROM daily_site_reports WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("stage_completion_evidence")) {
    statements.push(context.env.DB.prepare("DELETE FROM stage_completion_evidence WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("stage_completion_submissions")) {
    statements.push(context.env.DB.prepare("DELETE FROM stage_completion_submissions WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("stage_progress_photos")) {
    statements.push(context.env.DB.prepare("DELETE FROM stage_progress_photos WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("stage_progress_updates")) {
    statements.push(context.env.DB.prepare("DELETE FROM stage_progress_updates WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("daily_task_photos")) {
    statements.push(context.env.DB.prepare("DELETE FROM daily_task_photos WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("daily_task_updates")) {
    statements.push(context.env.DB.prepare("DELETE FROM daily_task_updates WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_task_assignments")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_task_assignments WHERE task_id IN (SELECT id FROM project_tasks WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("project_tasks")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_tasks WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("site_stage_evidence")) {
    statements.push(context.env.DB.prepare("DELETE FROM site_stage_evidence WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("site_reimbursements")) {
    statements.push(context.env.DB.prepare("DELETE FROM site_reimbursements WHERE project_id = ?").bind(projectId));
  }

  // Documents
  if (tableNames.has("document_versions")) {
    statements.push(context.env.DB.prepare("DELETE FROM document_versions WHERE document_id IN (SELECT id FROM project_documents WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("project_documents")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_documents WHERE project_id = ?").bind(projectId));
  }

  // Labour & attendance
  if (tableNames.has("labour_advance_recoveries")) {
    statements.push(context.env.DB.prepare("DELETE FROM labour_advance_recoveries WHERE advance_id IN (SELECT id FROM labour_advances WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("labour_advances")) {
    statements.push(context.env.DB.prepare("DELETE FROM labour_advances WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("labour_attendance_history")) {
    statements.push(context.env.DB.prepare("DELETE FROM labour_attendance_history WHERE attendance_id IN (SELECT id FROM project_labour_attendance WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("project_labour_attendance")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_labour_attendance WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("labour_payments")) {
    statements.push(context.env.DB.prepare("DELETE FROM labour_payments WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("labour_project_assignments")) {
    statements.push(context.env.DB.prepare("DELETE FROM labour_project_assignments WHERE project_id = ?").bind(projectId));
  }

  // Expenses & claims
  if (tableNames.has("employee_fund_requests")) {
    statements.push(context.env.DB.prepare("DELETE FROM employee_fund_requests WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("fund_transfers")) {
    statements.push(context.env.DB.prepare("DELETE FROM fund_transfers WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("reimbursement_claims")) {
    statements.push(context.env.DB.prepare("DELETE FROM reimbursement_claims WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("employee_payments")) {
    statements.push(context.env.DB.prepare("DELETE FROM employee_payments WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("expenses")) {
    statements.push(context.env.DB.prepare("DELETE FROM expenses WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("client_payment_submissions")) {
    statements.push(context.env.DB.prepare("DELETE FROM client_payment_submissions WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("payment_requests")) {
    statements.push(context.env.DB.prepare("DELETE FROM payment_requests WHERE project_id = ?").bind(projectId));
  }

  // Stages & assignments
  if (tableNames.has("project_sub_stages")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_sub_stages WHERE project_stage_id IN (SELECT id FROM project_stages WHERE project_id = ?)").bind(projectId));
  }
  if (tableNames.has("project_stages")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_stages WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_activation_records")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_activation_records WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_employee_assignments")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_employee_assignments WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_clients")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_clients WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("project_departments")) {
    statements.push(context.env.DB.prepare("DELETE FROM project_departments WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("client_stages")) {
    statements.push(context.env.DB.prepare("DELETE FROM client_stages WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("approval_requests")) {
    statements.push(context.env.DB.prepare("DELETE FROM approval_requests WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("activity_logs")) {
    statements.push(context.env.DB.prepare("DELETE FROM activity_logs WHERE project_id = ?").bind(projectId));
  }
  if (tableNames.has("notifications")) {
    statements.push(context.env.DB.prepare("DELETE FROM notifications WHERE project_id = ?").bind(projectId));
  }

  // Project-specific vault accounts are safe to remove only after all records
  // referencing them have been removed. Employee and client master accounts
  // are not project-scoped and are never touched here.
  if (tableNames.has("financial_accounts")) {
    statements.push(context.env.DB.prepare("DELETE FROM financial_accounts WHERE project_id = ?").bind(projectId));
  }

  // Delete project
  statements.push(context.env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(projectId));
  await context.env.DB.batch(statements);



  // Clean up R2 objects
  if (context.env.DOCUMENTS && r2Keys.length > 0) {
    for (const key of r2Keys) {
      await context.env.DOCUMENTS.delete(key).catch(() => { });
    }
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "PROJECT_DELETED",
    targetType: "PROJECT",
    targetId: projectId,
    context: { name: project.name, code: project.project_code },
  });

  return context.json({ success: true, message: `Project "${project.name}" deleted successfully` });
});

// 2. Delete Project Stage
projectRoutes.delete("/:projectId/stages/:stageId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, stageId } = context.req.param();
  const stage = await context.env.DB.prepare("SELECT id, name_snapshot as name FROM project_stages WHERE id = ? AND project_id = ?").bind(stageId, projectId).first<{ id: string; name: string }>();
  if (!stage) throw new ApiError(404, "STAGE_NOT_FOUND", "Project stage not found");

  const [expenses, evidence] = await Promise.all([
    context.env.DB.prepare("SELECT count(*) as c FROM expenses WHERE project_stage_id = ?").bind(stageId).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM stage_completion_submissions WHERE project_stage_id = ?").bind(stageId).first<{ c: number }>(),
  ]);

  if ((expenses?.c ?? 0) > 0 || (evidence?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_STAGE", `Cannot delete stage "${stage.name}": Contains recorded expenses or completion evidence.`);
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM project_sub_stages WHERE project_stage_id = ?").bind(stageId),
    context.env.DB.prepare("DELETE FROM project_stages WHERE id = ?").bind(stageId),
  ]);

  return context.json({ success: true, message: `Stage "${stage.name}" deleted successfully` });
});

// 3. Delete Project Sub-stage
projectRoutes.delete("/:projectId/sub-stages/:subStageId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, subStageId } = context.req.param();
  const sub = await context.env.DB.prepare(
    "SELECT pss.id, pss.name_snapshot as name FROM project_sub_stages pss JOIN project_stages ps ON ps.id = pss.project_stage_id WHERE pss.id = ? AND ps.project_id = ?"
  ).bind(subStageId, projectId).first<{ id: string; name: string }>();
  if (!sub) throw new ApiError(404, "SUB_STAGE_NOT_FOUND", "Project sub-stage not found");

  await context.env.DB.prepare("DELETE FROM project_sub_stages WHERE id = ?").bind(subStageId).run();
  return context.json({ success: true, message: `Sub-stage "${sub.name}" deleted successfully` });
});

// 4. Delete Project Expense
projectRoutes.delete("/:projectId/expenses/:expenseId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, expenseId } = context.req.param();
  const expense = await context.env.DB.prepare("SELECT id, description, payment_status, receipt_r2_key FROM expenses WHERE id = ? AND project_id = ?").bind(expenseId, projectId).first<{ id: string; description: string; payment_status: string; receipt_r2_key?: string }>();
  if (!expense) throw new ApiError(404, "EXPENSE_NOT_FOUND", "Project expense not found");

  if (expense.payment_status === "APPROVED" || expense.payment_status === "PAID") {
    throw new ApiError(400, "CANNOT_DELETE_FINANCIAL_RECORD", "Approved or paid expenses cannot be deleted. Completed financial transactions must be preserved.");
  }

  const ledger = await context.env.DB.prepare("SELECT count(*) as c FROM ledger_entries WHERE reference_id = ?").bind(expenseId).first<{ c: number }>();
  if ((ledger?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_FINANCIAL_RECORD", "Expense has posted ledger transactions and cannot be deleted.");
  }

  if (expense.receipt_r2_key && context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.delete(expense.receipt_r2_key).catch(() => { });
  }

  await context.env.DB.prepare("DELETE FROM expenses WHERE id = ?").bind(expenseId).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "PROJECT_EXPENSE_DELETED",
    targetType: "EXPENSE",
    targetId: expenseId,
    context: { description: expense.description, projectId },
  });

  return context.json({ success: true, message: `Expense "${expense.description}" deleted successfully` });
});

// 5. Delete Project Labour Attendance Record
projectRoutes.delete("/:projectId/attendance/:attendanceId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, attendanceId } = context.req.param();
  const att = await context.env.DB.prepare(
    "SELECT id, labour_id, attendance_date, attendance_session, base_wage_paise FROM project_labour_attendance WHERE id = ? AND project_id = ?"
  ).bind(attendanceId, projectId).first<{ id: string; labour_id: string; attendance_date: string; attendance_session: string; base_wage_paise: number }>();

  if (!att) throw new ApiError(404, "ATTENDANCE_NOT_FOUND", "Attendance record not found");

  if (att.attendance_session === "HOLIDAY" && att.base_wage_paise > 0) {
    throw new ApiError(409, "PAID_HOLIDAY_CORRECTION_REQUIRED", "Use Audit Correct to change a paid holiday.");
  }

  const daily = await hasLabourWageAllocations(context.env.DB);
  const paid = daily ? await context.env.DB.prepare(
    "SELECT 1 AS c FROM labour_attendance_wage_settlement WHERE id=? AND (settled_paise>0 OR historical_lock=1)"
  ).bind(attendanceId).first<{ c: number }>() : await context.env.DB.prepare(
    "SELECT 1 AS c FROM labour_payments WHERE project_id=? AND labour_id=? AND created_at>=? LIMIT 1"
  ).bind(projectId, att.labour_id, att.attendance_date).first<{ c: number }>();

  if ((paid?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_PAID_ATTENDANCE", "Cannot delete attendance: A finalized wage payment exists for this labour on or after this date. Payroll history must be preserved.");
  }

  if (await hasLabourFines(context.env.DB) && await context.env.DB.prepare(
    "SELECT 1 FROM labour_attendance_fines WHERE attendance_id=?"
  ).bind(attendanceId).first()) {
    throw new ApiError(409, "LABOUR_FINE_REMOVE_FIRST", "Remove the recorded fine before deleting attendance.");
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM labour_attendance_history WHERE attendance_id = ?").bind(attendanceId),
    context.env.DB.prepare("DELETE FROM project_labour_attendance WHERE id = ?").bind(attendanceId),
  ]);

  return context.json({ success: true, message: "Attendance record deleted successfully" });
});

// A client-visible progress photo must belong to an approved completion submission.
const clientStagePhotoVisibility = `EXISTS (
    SELECT 1 FROM stage_completion_submissions s
    WHERE s.id = spp.submission_id AND s.project_id = spp.project_id
      AND s.project_stage_id = spp.project_stage_id AND s.status = 'APPROVED' AND ${reworkCycleSql("s")}
  ) AND EXISTS (
    SELECT 1 FROM project_stages current_stage
    WHERE current_stage.id = spp.project_stage_id AND current_stage.status = 'COMPLETED'
  )`;

projectRoutes.get("/:projectId/stage-photos/:photoId", async (context) => {
  const projectId = context.req.param("projectId");
  const photoId = context.req.param("photoId");
  const user = context.get("user");
  await requireClientPortalPermission(context, "gallery_images", projectId);

  if (user.role === "CLIENT") {
    const isOwner = await context.env.DB.prepare(
      "SELECT 1 FROM project_clients WHERE project_id=? AND client_id=?"
    ).bind(projectId, user.clientId).first();
    if (!isOwner) throw new ApiError(403, "ACCESS_DENIED", "Access to this project is denied");
  } else if (!isAdministrativeRole(user.role)) {
    await assertProjectAccess(context, projectId);
  }

  const photo = await context.env.DB.prepare(
    "SELECT * FROM stage_progress_photos WHERE id=? AND project_id=?"
  ).bind(photoId, projectId).first<any>();

  if (!photo) {
    const evidence = await context.env.DB.prepare(
      "SELECT * FROM stage_completion_evidence WHERE id=? AND project_id=?"
    ).bind(photoId, projectId).first<any>();
    if (!evidence) throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found");
    if (user.role === "CLIENT") {
      const approved = await context.env.DB.prepare(
        `SELECT 1 FROM stage_completion_submissions s
         WHERE id=? AND project_id=? AND status='APPROVED'
           AND EXISTS (SELECT 1 FROM project_stages current_stage WHERE current_stage.id = s.project_stage_id AND current_stage.status = 'COMPLETED')
           AND ${reworkCycleSql("s")}`
      ).bind(evidence.submission_id, projectId).first();
      if (!approved) throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found or not approved");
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

  if (user.role === "CLIENT") {
    const approved = await context.env.DB.prepare(
      `SELECT 1 FROM stage_progress_photos spp WHERE id=? AND project_id=?
       AND ${clientStagePhotoVisibility}`,
    ).bind(photoId, projectId).first();
    if (!approved) throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found or not approved");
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
});

// ---------------------------------------------------------------------------
// PROJECT GALLERY WITH PER-IMAGE CLIENT VISIBILITY APPROVAL
// ---------------------------------------------------------------------------

export async function ensureGalleryApprovalsTable(db: any) {
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS project_image_client_approvals (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL,
        image_id TEXT NOT NULL,
        image_type TEXT NOT NULL,
        is_approved INTEGER NOT NULL DEFAULT 1,
        approved_by TEXT NOT NULL,
        approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revoked_by TEXT,
        revoked_at TEXT,
        FOREIGN KEY (project_id) REFERENCES projects(id),
        FOREIGN KEY (approved_by) REFERENCES users(id)
      )
    `).run();
    await db.prepare(`
      CREATE UNIQUE INDEX IF NOT EXISTS project_image_approvals_img_idx
      ON project_image_client_approvals (image_id)
    `).run().catch(() => { });
    await db.prepare(`
      CREATE INDEX IF NOT EXISTS project_image_approvals_proj_idx
      ON project_image_client_approvals (project_id, is_approved)
    `).run().catch(() => { });
  } catch (err) {
    console.error("Failed to ensure project_image_client_approvals table", err);
  }
}

// GET /api/projects/:projectId/gallery
projectRoutes.get("/:projectId/gallery", async (context) => {
  await ensureGalleryApprovalsTable(context.env.DB);
  await ensureTaskTables(context.env.DB).catch(() => { });

  const projectId = context.req.param("projectId");
  const user = context.get("user");
  await requireClientPortalPermission(context, "gallery_images", projectId);
  const isClient = user.role === "CLIENT";

  if (isClient) {
    const isOwner = await context.env.DB.prepare(
      "SELECT 1 FROM project_clients WHERE project_id=? AND client_id=?"
    ).bind(projectId, user.clientId).first();
    if (!isOwner) throw new ApiError(403, "ACCESS_DENIED", "Access to this project is denied");
  } else if (!isAdministrativeRole(user.role)) {
    await assertProjectAccess(context, projectId);
  }

  const project = await context.env.DB.prepare(
    "SELECT id, name, status, project_code AS projectCode FROM projects WHERE id=?"
  ).bind(projectId).first<{ id: string; name: string; status: string; projectCode: string }>();

  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");

  const stagesRes = await context.env.DB.prepare(
    `SELECT ps.id, ps.name_snapshot AS name, ps.sequence, ps.status,
      COALESCE((
        SELECT d.name
        FROM stage_template_departments std
        JOIN departments d ON d.id = std.department_id
        WHERE std.stage_template_id = ps.stage_template_id
        ORDER BY d.name
        LIMIT 1
      ), 'General') AS departmentName
     FROM project_stages ps
     WHERE ps.project_id=?
     ORDER BY ps.sequence ASC`
  ).bind(projectId).all<{ id: string; name: string; sequence: number; status: string }>();
  const stages = stagesRes.results ?? [];
  const departmentByStage = new Map(stages.map((stage: any) => [stage.id, stage.departmentName]));

  // 1. Task progress photos
  const taskPhotosQuery = `
    SELECT 
      dtp.id,
      'TASK_PHOTO' AS imageType,
      dtu.project_stage_id AS stageId,
      ps.name_snapshot AS stageName,
      COALESCE(ps.sequence, 999) AS stageSequence,
      dtu.task_id AS taskId,
      COALESCE(pt.title, dtu.title, 'Daily Task') AS taskTitle,
      dtp.file_name AS fileName,
      dtp.content_type AS contentType,
      dtp.size_bytes AS sizeBytes,
      dtp.created_at AS uploadedAt,
      COALESCE(dtu.employee_name, u.display_name, 'Staff') AS uploadedByName,
      COALESCE(pica.is_approved, 0) AS isClientApproved,
      pica.approved_at AS approvedAt,
      appr_u.display_name AS approvedByName
    FROM daily_task_photos dtp
    JOIN daily_task_updates dtu ON dtu.id = dtp.daily_task_id
    JOIN project_stages ps ON ps.id = dtu.project_stage_id
    LEFT JOIN project_tasks pt ON pt.id = dtu.task_id
    LEFT JOIN users u ON u.id = dtp.uploaded_by
    LEFT JOIN project_image_client_approvals pica ON pica.image_id = dtp.id AND pica.project_id = ?
    LEFT JOIN users appr_u ON appr_u.id = pica.approved_by
    WHERE dtp.project_id = ?
  `;

  // 2. Stage completion evidence
  const stageEvidenceQuery = `
    SELECT 
      sce.id,
      'STAGE_EVIDENCE' AS imageType,
      scs.project_stage_id AS stageId,
      ps.name_snapshot AS stageName,
      COALESCE(ps.sequence, 999) AS stageSequence,
      NULL AS taskId,
      COALESCE(scs.remarks, 'Stage Completion Evidence') AS taskTitle,
      sce.file_name AS fileName,
      sce.content_type AS contentType,
      sce.size_bytes AS sizeBytes,
      COALESCE(scs.actual_completion_date, sce.created_at) AS uploadedAt,
      COALESCE(u.display_name, 'Supervisor') AS uploadedByName,
      ${isClient ? "1" : "COALESCE(pica.is_approved, 0)"} AS isClientApproved,
      ${isClient ? "scs.reviewed_at" : "pica.approved_at"} AS approvedAt,
      appr_u.display_name AS approvedByName
    FROM stage_completion_evidence sce
    JOIN stage_completion_submissions scs ON scs.id = sce.submission_id
    JOIN project_stages ps ON ps.id = scs.project_stage_id
    LEFT JOIN users u ON u.id = sce.uploaded_by
    LEFT JOIN project_image_client_approvals pica ON pica.image_id = sce.id AND pica.project_id = ?
    LEFT JOIN users appr_u ON appr_u.id = pica.approved_by
    WHERE sce.project_id = ? ${isClient ? `AND scs.project_id = sce.project_id AND scs.status = 'APPROVED' AND ps.status = 'COMPLETED' AND ${reworkCycleSql("scs")}` : ""}
  `;

  // 3. Stage progress photos
  const stagePhotosQuery = `
    SELECT 
      spp.id,
      'STAGE_PROGRESS_PHOTO' AS imageType,
      spp.project_stage_id AS stageId,
      ps.name_snapshot AS stageName,
      COALESCE(ps.sequence, 999) AS stageSequence,
      NULL AS taskId,
      COALESCE(spu.description, 'Site Progress Photo') AS taskTitle,
      spp.file_name AS fileName,
      spp.content_type AS contentType,
      spp.size_bytes AS sizeBytes,
      spp.created_at AS uploadedAt,
      COALESCE(u.display_name, 'Site Engineer') AS uploadedByName,
      ${isClient ? "1" : "COALESCE(pica.is_approved, 0)"} AS isClientApproved,
      pica.approved_at AS approvedAt,
      appr_u.display_name AS approvedByName
    FROM stage_progress_photos spp
    JOIN project_stages ps ON ps.id = spp.project_stage_id
    LEFT JOIN stage_progress_updates spu ON spu.id = spp.progress_update_id
    LEFT JOIN users u ON u.id = spp.uploaded_by
    LEFT JOIN project_image_client_approvals pica ON pica.image_id = spp.id AND pica.project_id = ?
    LEFT JOIN users appr_u ON appr_u.id = pica.approved_by
    WHERE spp.project_id = ? ${isClient ? `AND ${clientStagePhotoVisibility}` : ""}
  `;

  const [taskRes, evidRes, progRes] = await Promise.all([
    isClient ? { results: [] } : context.env.DB.prepare(taskPhotosQuery).bind(projectId, projectId).all<any>().catch(() => ({ results: [] })),
    context.env.DB.prepare(stageEvidenceQuery).bind(projectId, projectId).all<any>().catch(() => ({ results: [] })),
    context.env.DB.prepare(stagePhotosQuery).bind(projectId, projectId).all<any>().catch(() => ({ results: [] })),
  ]);

  const rawImages = [
    ...(taskRes.results ?? []),
    ...(evidRes.results ?? []),
    ...(progRes.results ?? []),
  ];

  const seenIds = new Set<string>();
  const allImages: any[] = [];

  for (const img of rawImages) {
    if (!img.id || seenIds.has(img.id)) continue;
    seenIds.add(img.id);

    const isClientApproved = Boolean(img.isClientApproved === 1 || img.isClientApproved === true);

    // Clients only see approved photos
    if (isClient && !isClientApproved) {
      continue;
    }

    allImages.push({
      id: img.id,
      imageType: img.imageType,
      stageId: img.stageId,
      stageName: img.stageName || "General Stage",
      departmentName: departmentByStage.get(img.stageId) || "General",
      stageSequence: Number(img.stageSequence ?? 999),
      taskId: img.taskId || null,
      taskTitle: isClient ? "Stage Completion" : img.taskTitle || "Progress Record",
      fileName: img.fileName || "photo.jpg",
      contentType: img.contentType || "image/jpeg",
      sizeBytes: Number(img.sizeBytes ?? 0),
      uploadedAt: img.uploadedAt || "",
      uploadedByName: img.uploadedByName || "Staff",
      url: `/api/projects/${projectId}/gallery/photos/${img.id}`,
      isClientApproved,
      approvedAt: img.approvedAt || null,
      approvedByName: img.approvedByName || null,
    });
  }

  // Sort: 1) stage sequence ASC, 2) uploadedAt DESC
  allImages.sort((a, b) => {
    if (a.stageSequence !== b.stageSequence) {
      return a.stageSequence - b.stageSequence;
    }
    const timeA = a.uploadedAt ? new Date(a.uploadedAt).getTime() : 0;
    const timeB = b.uploadedAt ? new Date(b.uploadedAt).getTime() : 0;
    return timeB - timeA;
  });

  return context.json({
    projectId,
    projectName: project.name,
    projectCode: project.projectCode,
    stages,
    images: allImages,
    totalCount: allImages.length,
    approvedCount: allImages.filter((img) => img.isClientApproved).length,
  });
});

// POST /api/projects/:projectId/gallery/photos/:photoId/approve
projectRoutes.post("/:projectId/gallery/photos/:photoId/approve", async (context) => {
  await ensureGalleryApprovalsTable(context.env.DB);
  const projectId = context.req.param("projectId");
  const photoId = context.req.param("photoId");
  const user = context.get("user");

  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can approve images for client visibility");
  }

  let imageType = "TASK_PHOTO";
  const dtp = await context.env.DB.prepare(
    "SELECT id FROM daily_task_photos WHERE id=? AND project_id=?"
  ).bind(photoId, projectId).first();

  if (!dtp) {
    const sce = await context.env.DB.prepare(
      "SELECT id FROM stage_completion_evidence WHERE id=? AND project_id=?"
    ).bind(photoId, projectId).first();
    if (sce) {
      imageType = "STAGE_EVIDENCE";
    } else {
      const spp = await context.env.DB.prepare(
        "SELECT id FROM stage_progress_photos WHERE id=? AND project_id=?"
      ).bind(photoId, projectId).first();
      if (spp) {
        imageType = "STAGE_PROGRESS_PHOTO";
      } else {
        throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found in this project");
      }
    }
  }

  const approvalId = crypto.randomUUID();
  await context.env.DB.prepare(`
    INSERT INTO project_image_client_approvals (
      id, project_id, image_id, image_type, is_approved, approved_by, approved_at, revoked_by, revoked_at
    ) VALUES (?, ?, ?, ?, 1, ?, CURRENT_TIMESTAMP, NULL, NULL)
    ON CONFLICT(image_id) DO UPDATE SET
      is_approved = 1,
      approved_by = excluded.approved_by,
      approved_at = CURRENT_TIMESTAMP,
      revoked_by = NULL,
      revoked_at = NULL
  `).bind(approvalId, projectId, photoId, imageType, user.id).run();

  return context.json({
    success: true,
    photoId,
    isClientApproved: true,
    approvedBy: user.displayName || user.email,
    approvedAt: new Date().toISOString(),
  });
});

// POST /api/projects/:projectId/gallery/photos/:photoId/revoke
projectRoutes.post("/:projectId/gallery/photos/:photoId/revoke", async (context) => {
  await ensureGalleryApprovalsTable(context.env.DB);
  const projectId = context.req.param("projectId");
  const photoId = context.req.param("photoId");
  const user = context.get("user");

  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Only administrators can revoke image approvals");
  }

  const approvalId = crypto.randomUUID();
  await context.env.DB.prepare(`
    INSERT INTO project_image_client_approvals (
      id, project_id, image_id, image_type, is_approved, approved_by, approved_at, revoked_by, revoked_at
    ) VALUES (?, ?, ?, 'REVOKED', 0, ?, CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(image_id) DO UPDATE SET
      is_approved = 0,
      revoked_by = excluded.revoked_by,
      revoked_at = CURRENT_TIMESTAMP
  `).bind(approvalId, projectId, photoId, user.id, user.id).run();

  return context.json({
    success: true,
    photoId,
    isClientApproved: false,
  });
});

// GET /api/projects/:projectId/gallery/photos/:photoId
projectRoutes.get("/:projectId/gallery/photos/:photoId", async (context) => {
  await ensureGalleryApprovalsTable(context.env.DB);
  const projectId = context.req.param("projectId");
  const photoId = context.req.param("photoId");
  const user = context.get("user");
  await requireClientPortalPermission(context, "gallery_images", projectId);
  let photo: { r2_key: string; file_name: string; content_type: string } | null = null;

  if (user.role === "CLIENT") {
    const isOwner = await context.env.DB.prepare(
      "SELECT 1 FROM project_clients WHERE project_id=? AND client_id=?"
    ).bind(projectId, user.clientId).first();
    if (!isOwner) throw new ApiError(403, "ACCESS_DENIED", "Access to this project is denied");

    photo = await context.env.DB.prepare(
      `SELECT e.r2_key, e.file_name, e.content_type FROM stage_completion_evidence e
       JOIN stage_completion_submissions s ON s.id = e.submission_id AND s.project_id = e.project_id
       WHERE e.id = ? AND e.project_id = ? AND s.status = 'APPROVED'
         AND EXISTS (SELECT 1 FROM project_stages current_stage WHERE current_stage.id = s.project_stage_id AND current_stage.status = 'COMPLETED')
         AND ${reworkCycleSql("s")}
       UNION ALL
       SELECT spp.r2_key, spp.file_name, spp.content_type FROM stage_progress_photos spp
       WHERE spp.id = ? AND spp.project_id = ? AND ${clientStagePhotoVisibility}
       LIMIT 1`,
    ).bind(photoId, projectId, photoId, projectId).first<{ r2_key: string; file_name: string; content_type: string }>();
  } else if (!isAdministrativeRole(user.role)) {
    await assertProjectAccess(context, projectId);
  }

  if (user.role !== "CLIENT") {
    photo = await context.env.DB.prepare(
      "SELECT r2_key, file_name, content_type FROM daily_task_photos WHERE id=? AND project_id=?"
    ).bind(photoId, projectId).first<{ r2_key: string; file_name: string; content_type: string }>();

    if (!photo) {
      photo = await context.env.DB.prepare(
        "SELECT r2_key, file_name, content_type FROM stage_completion_evidence WHERE id=? AND project_id=?"
      ).bind(photoId, projectId).first<{ r2_key: string; file_name: string; content_type: string }>();
    }

    if (!photo) {
      photo = await context.env.DB.prepare(
        "SELECT r2_key, file_name, content_type FROM stage_progress_photos WHERE id=? AND project_id=?"
      ).bind(photoId, projectId).first<{ r2_key: string; file_name: string; content_type: string }>();
    }
  }

  if (!photo) {
    throw new ApiError(404, "PHOTO_NOT_FOUND", "Photo not found");
  }

  if (!context.env.DOCUMENTS) {
    throw new ApiError(500, "STORAGE_ERROR", "Photo storage bucket is not configured");
  }

  const object = await context.env.DOCUMENTS.get(photo.r2_key);
  if (!object) throw new ApiError(404, "FILE_NOT_FOUND", "Stored photo file is unavailable");

  return new Response(object.body, {
    headers: {
      "Content-Type": photo.content_type || "image/jpeg",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(photo.file_name)}`,
      "Cache-Control": user.role === "CLIENT" ? "private, no-store" : "private, max-age=86400",
    },
  });
});

// POST /api/projects/:projectId/gallery/photos
projectRoutes.post("/:projectId/gallery/photos", async (context) => {
  await ensureGalleryApprovalsTable(context.env.DB);
  await ensureTaskTables(context.env.DB).catch(() => { });

  const projectId = context.req.param("projectId");
  const user = context.get("user");

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients are not permitted to upload gallery photos");
  }

  if (!isAdministrativeRole(user.role)) {
    await assertProjectAccess(context, projectId);
  }

  const project = await context.env.DB.prepare(
    "SELECT id, name FROM projects WHERE id=?"
  ).bind(projectId).first();
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");

  const formData = await context.req.formData();
  const stageId = formData.get("stageId")?.toString().trim();
  if (!stageId) {
    throw new ApiError(400, "STAGE_REQUIRED", "Construction stage is required");
  }

  const stage = await context.env.DB.prepare(
    "SELECT id, name_snapshot AS name, sequence FROM project_stages WHERE id=? AND project_id=?"
  ).bind(stageId, projectId).first<{ id: string; name: string; sequence: number }>();
  if (!stage) {
    throw new ApiError(400, "INVALID_STAGE", "Selected construction stage does not belong to this project");
  }

  await assertStageMutationAccess(context.env.DB, user, projectId, stageId);

  const rawTitle = formData.get("title")?.toString().trim() || "";
  const description = formData.get("description")?.toString().trim() || "";

  // Collect files
  const rawFiles = formData.getAll("photos");
  const files: File[] = [];
  if (rawFiles.length > 0) {
    for (const item of rawFiles) {
      if (item && typeof (item as any).arrayBuffer === "function") {
        files.push(item as File);
      }
    }
  }
  if (files.length === 0) {
    const single = formData.get("photo") || formData.get("file");
    if (single && typeof (single as any).arrayBuffer === "function") {
      files.push(single as File);
    }
  }

  if (files.length === 0) {
    throw new ApiError(400, "NO_FILES", "Please select at least one photograph to upload");
  }

  const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB
  for (const file of files) {
    if (file.size > MAX_FILE_SIZE) {
      throw new ApiError(422, "FILE_TOO_LARGE", `File "${file.name}" exceeds the maximum allowed size of 20 MB`);
    }
  }

  let progressUpdateId: string | null = null;
  if (rawTitle || description) {
    progressUpdateId = crypto.randomUUID();
    await context.env.DB.prepare(`
      INSERT INTO stage_progress_updates (
        id, project_id, project_stage_id, submitted_by, description, remarks, status, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'APPROVED', CURRENT_TIMESTAMP)
    `).bind(
      progressUpdateId,
      projectId,
      stageId,
      user.id,
      rawTitle || description,
      description || "",
    ).run().catch(() => { });
  }

  const uploadedPhotos: Array<{ id: string; fileName: string; url: string }> = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const photoId = crypto.randomUUID();
    const prepared = await prepareR2Upload(context.env.IMAGES, file, `projects/${projectId}/gallery/${photoId}/${file.name || "photo"}`);
    if (!prepared.convertedImage) throw new ApiError(422, "INVALID_IMAGE_FILE", "Gallery uploads must be supported images");
    const checksum = await sha256(prepared.body);
    const r2Key = prepared.r2Key;

    if (context.env?.DOCUMENTS?.put) {
      await context.env.DOCUMENTS.put(r2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
        customMetadata: { projectId, stageId, photoId, checksum },
      });
    }

    const savedFileName = rawTitle
      ? files.length > 1
        ? `${rawTitle} (${i + 1}).webp`
        : `${rawTitle}.webp`
      : prepared.fileName;

    await context.env.DB.prepare(`
      INSERT INTO stage_progress_photos (
        id, project_id, project_stage_id, progress_update_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by, is_approved, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP)
    `).bind(
      photoId,
      projectId,
      stageId,
      progressUpdateId,
      r2Key,
      savedFileName,
      prepared.contentType,
      prepared.sizeBytes,
      checksum,
      user.id,
    ).run();

    // Auto-approve for client visibility compatibility
    await context.env.DB.prepare(`
      INSERT INTO project_image_client_approvals (
        id, project_id, image_id, image_type, is_approved, approved_by, approved_at
      ) VALUES (?, ?, ?, 'STAGE_PROGRESS_PHOTO', 1, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(image_id) DO UPDATE SET is_approved = 1
    `).bind(crypto.randomUUID(), projectId, photoId, user.id).run().catch(() => { });

    uploadedPhotos.push({
      id: photoId,
      fileName: savedFileName,
      url: `/api/projects/${projectId}/gallery/photos/${photoId}`,
    });
  }

  return context.json(
    {
      success: true,
      count: uploadedPhotos.length,
      photos: uploadedPhotos,
    },
    201
  );
});

// Alias: POST /api/projects/:projectId/gallery
projectRoutes.post("/:projectId/gallery", async (context) => {
  return projectRoutes.fetch(
    new Request(context.req.url.replace(/\/gallery$/, "/gallery/photos"), context.req.raw),
    context.env,
    context.executionCtx
  );
});

