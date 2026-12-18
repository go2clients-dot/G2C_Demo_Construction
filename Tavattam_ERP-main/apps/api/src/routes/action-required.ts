import { Hono } from "hono";
import { ApiError } from "../lib/http";
import { getActivePlan } from "../services/plan-validator.service";
import type { AppBindings, AuthUser } from "../types";

export interface ActionRequiredItem {
  id: string;
  title: string;
  actionType: string;
  status: string;
  statusLabel: string;
  date?: string | null;
  targetPath: string;
  urgency?: "normal" | "overdue" | "critical";
  details?: string;
  submittedBy?: string | null;
}

export const actionRequiredRoutes = new Hono<AppBindings>();

// Require authentication for all action-required routes
actionRequiredRoutes.use("*", async (context, next) => {
  const user = context.get("user") as AuthUser | undefined;
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }
  await next();
});

/**
 * Returns list of project IDs assigned to this user.
 * If user is SUPER_ADMIN or ADMIN, returns null (unrestricted).
 * If user is not assigned to any projects, returns empty array [].
 */
async function getAssignedProjectIds(db: D1Database, user: AuthUser): Promise<string[] | null> {
  if (user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER") {
    return null;
  }

  try {
    if (user.role === "CLIENT") {
      const rows = await db.prepare(
        `SELECT DISTINCT pc.project_id projectId FROM project_clients pc
         JOIN clients c ON c.id=pc.client_id WHERE c.user_id=?`,
      ).bind(user.id).all<{ projectId: string }>();
      return (rows.results ?? []).map((row) => row.projectId);
    }
    let employeeId = user.employeeId;
    if (!employeeId) {
      const emp = await db
        .prepare("SELECT id FROM employees WHERE user_id = ?")
        .bind(user.id)
        .first<{ id: string }>();
      employeeId = emp?.id ?? null;
    }

    if (!employeeId) {
      return [];
    }

    const rows = await db
      .prepare("SELECT DISTINCT project_id as projectId FROM project_employee_assignments WHERE employee_id = ? AND removed_at IS NULL")
      .bind(employeeId)
      .all<{ projectId: string }>();

    return (rows.results ?? []).map((r) => r.projectId);
  } catch {
    return [];
  }
}

/**
 * Gathers actionable items for the Projects module.
 * Distinct projects: deduplicates if a project has multiple pending conditions (e.g. Awaiting Approval + Overdue).
 */
async function getProjectsActionItems(
  db: D1Database,
  assignedProjectIds: string[] | null,
): Promise<ActionRequiredItem[]> {
  if (assignedProjectIds !== null && assignedProjectIds.length === 0) {
    return [];
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const itemsMap = new Map<string, ActionRequiredItem>();

  try {
    let baseWhere = "WHERE 1=1";
    const bindings: any[] = [];
    if (assignedProjectIds !== null) {
      const placeholders = assignedProjectIds.map(() => "?").join(",");
      baseWhere += ` AND p.id IN (${placeholders})`;
      bindings.push(...assignedProjectIds);
    }

    // 1. Projects with status = 'AWAITING_CLIENT_APPROVAL'
    const approvalProjects = await db
      .prepare(
        `SELECT p.id, p.name, p.project_code as projectCode, p.status, p.expected_completion_date as expectedCompletionDate, p.created_at as createdAt
         FROM projects p
         ${baseWhere} AND p.status = 'AWAITING_CLIENT_APPROVAL'
         ORDER BY p.created_at DESC`,
      )
      .bind(...bindings)
      .all<any>();

    for (const p of approvalProjects.results ?? []) {
      const isOverdue = p.expectedCompletionDate && p.expectedCompletionDate < todayIso;
      itemsMap.set(p.id, {
        id: p.id,
        title: p.name || p.projectCode || "Untitled Project",
        actionType: "Project Approval",
        status: p.status,
        statusLabel: isOverdue ? "Awaiting Approval • Overdue" : "Awaiting Approval",
        date: p.expectedCompletionDate || p.createdAt?.slice(0, 10) || todayIso,
        targetPath: `/projects/${p.id}`,
        urgency: isOverdue ? "overdue" : "normal",
        details: isOverdue
          ? "Project is overdue and awaiting approval"
          : "Project is awaiting client approval",
      });
    }

    // 2. Stage completion submissions awaiting approval
    try {
      let stageWhere = "WHERE s.status IN ('AWAITING_APPROVAL','PENDING_REDO_REVIEW')";
      const stageBindings: any[] = [];
      if (assignedProjectIds !== null) {
        const placeholders = assignedProjectIds.map(() => "?").join(",");
        stageWhere += ` AND s.project_id IN (${placeholders})`;
        stageBindings.push(...assignedProjectIds);
      }

      const stageSubmissions = await db
        .prepare(
          `SELECT s.id as submissionId, s.project_id as projectId, p.name as projectName, p.project_code as projectCode,
                  p.expected_completion_date as expectedCompletionDate, ps.name_snapshot as stageName,
                  s.actual_completion_date as actualCompletionDate, s.submitted_at as submittedAt,
                  u.display_name as submittedByName,s.status as workflowStatus
           FROM stage_completion_submissions s
           JOIN projects p ON p.id = s.project_id
           LEFT JOIN project_stages ps ON ps.id = s.project_stage_id
           LEFT JOIN users u ON u.id = s.submitted_by
           ${stageWhere}
           ORDER BY s.submitted_at DESC`,
        )
        .bind(...stageBindings)
        .all<any>();

      for (const s of stageSubmissions.results ?? []) {
        const isOverdue = s.expectedCompletionDate && s.expectedCompletionDate < todayIso;
        if (!itemsMap.has(s.projectId)) {
          itemsMap.set(s.projectId, {
            id: s.submissionId,
            title: s.projectName || s.projectCode || "Project",
            actionType: "Stage Completion",
            status: s.workflowStatus,
            statusLabel: isOverdue ? "Stage Review • Overdue" : "Stage Review Required",
            date: s.actualCompletionDate || s.submittedAt?.slice(0, 10) || todayIso,
            targetPath: `/projects/${s.projectId}?tab=stages`,
            urgency: isOverdue ? "overdue" : "normal",
            details: `Stage "${s.stageName || "Stage"}" completion submitted for review`,
            submittedBy: s.submittedByName,
          });
        }
      }
    } catch {
      // Table may not exist in minimal environments
    }

    // 3. Overdue active projects requiring intervention (deduplicated: only if not already added)
    const overdueProjects = await db
      .prepare(
        `SELECT p.id, p.name, p.project_code as projectCode, p.status, p.expected_completion_date as expectedCompletionDate, p.created_at as createdAt
         FROM projects p
         ${baseWhere} AND p.status = 'ACTIVE' AND p.expected_completion_date IS NOT NULL AND p.expected_completion_date < ?
         ORDER BY p.expected_completion_date ASC`,
      )
      .bind(...bindings, todayIso)
      .all<any>();

    for (const p of overdueProjects.results ?? []) {
      if (!itemsMap.has(p.id)) {
        itemsMap.set(p.id, {
          id: p.id,
          title: p.name || p.projectCode || "Untitled Project",
          actionType: "Overdue Project",
          status: "OVERDUE",
          statusLabel: "Overdue Intervention",
          date: p.expectedCompletionDate,
          targetPath: `/projects/${p.id}`,
          urgency: "overdue",
          details: `Target completion was ${p.expectedCompletionDate}. Intervention or schedule review required.`,
        });
      }
    }
  } catch (error) {
    console.error("[ActionRequired] Error fetching project items:", error);
  }

  return Array.from(itemsMap.values());
}

/**
 * Gathers actionable items for Site Reviews module.
 */
async function getSiteReviewsActionItems(
  db: D1Database,
  assignedProjectIds: string[] | null,
): Promise<ActionRequiredItem[]> {
  if (assignedProjectIds !== null && assignedProjectIds.length === 0) {
    return [];
  }

  const items: ActionRequiredItem[] = [];

  // 1. Daily Site Reports: status = 'SUBMITTED'
  try {
    let where = "WHERE r.status = 'SUBMITTED'";
    const bindings: any[] = [];
    if (assignedProjectIds !== null) {
      const placeholders = assignedProjectIds.map(() => "?").join(",");
      where += ` AND r.project_id IN (${placeholders})`;
      bindings.push(...assignedProjectIds);
    }

    const reports = await db
      .prepare(
        `SELECT r.id, r.project_id as projectId, p.name as projectName, r.report_date as reportDate,
                r.submitted_at as submittedAt, u.display_name as createdByName
         FROM daily_site_reports r
         JOIN projects p ON p.id = r.project_id
         JOIN users u ON u.id = r.created_by
         ${where}
         ORDER BY r.report_date DESC`,
      )
      .bind(...bindings)
      .all<any>();

    for (const r of reports.results ?? []) {
      items.push({
        id: r.id,
        title: `${r.projectName} — Daily Report (${r.reportDate})`,
        actionType: "Site Report Review",
        status: "SUBMITTED",
        statusLabel: "Awaiting Review",
        date: r.reportDate || r.submittedAt?.slice(0, 10),
        targetPath: `/site-reviews`,
        details: `Submitted by ${r.createdByName || "Site Supervisor"}. Review and sign off required.`,
        submittedBy: r.createdByName,
      });
    }
  } catch {
    // Non-blocking
  }

  // 2. Site Reimbursement Claims: status = 'PENDING'
  try {
    let where = "WHERE c.status = 'PENDING'";
    const bindings: any[] = [];
    if (assignedProjectIds !== null) {
      const placeholders = assignedProjectIds.map(() => "?").join(",");
      where += ` AND c.project_id IN (${placeholders})`;
      bindings.push(...assignedProjectIds);
    }

    const claims = await db
      .prepare(
        `SELECT c.id, c.project_id as projectId, p.name as projectName, c.category, c.amount_paise as amountPaise,
                c.expense_date as expenseDate, c.created_at as createdAt, u.display_name as requesterName
         FROM reimbursement_claims c
         JOIN projects p ON p.id = c.project_id
         JOIN users u ON u.id = c.requester_user_id
         ${where}
         ORDER BY c.created_at DESC`,
      )
      .bind(...bindings)
      .all<any>();

    for (const c of claims.results ?? []) {
      const amountRupees = (c.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
      items.push({
        id: c.id,
        title: `${c.projectName} — Claim ${amountRupees}`,
        actionType: "Reimbursement Claim",
        status: "PENDING",
        statusLabel: "Pending Approval",
        date: c.expenseDate || c.createdAt?.slice(0, 10),
        targetPath: `/site-reviews`,
        details: `Category: ${c.category}. Requested by ${c.requesterName || "Site Staff"}.`,
        submittedBy: c.requesterName,
      });
    }
  } catch {
    // Non-blocking
  }

  return items;
}

/**
 * Gathers actionable items for Employee Attendance module.
 */
async function getEmployeeAttendanceActionItems(
  db: D1Database,
  user: AuthUser,
): Promise<ActionRequiredItem[]> {
  const isAdmin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
  const userPerms = (user.permissions as string[]) || [];
  const canManage = isAdmin || userPerms.includes("attendance.manage") || userPerms.includes("users.read") || userPerms.includes("users.manage");
  if (!canManage) {
    return [];
  }

  const items: ActionRequiredItem[] = [];
  const todayIso = new Date().toISOString().slice(0, 10);

  // 1. Missing checkout from past days (status = 'ON_WORKING' and attendance_date < today)
  try {
    const missingCheckouts = await db
      .prepare(
        `SELECT a.id, a.employee_id as employeeId, e.full_name as employeeName, e.employee_code as employeeCode,
                a.attendance_date as attendanceDate, a.status, a.created_at as createdAt
         FROM employee_attendance_records a
         JOIN employees e ON e.id = a.employee_id
         WHERE a.status = 'ON_WORKING' AND a.attendance_date < ?
         ORDER BY a.attendance_date DESC
         LIMIT 50`,
      )
      .bind(todayIso)
      .all<any>();

    for (const m of missingCheckouts.results ?? []) {
      items.push({
        id: m.id,
        title: `${m.employeeName} (${m.employeeCode})`,
        actionType: "Missing Checkout",
        status: "ON_WORKING",
        statusLabel: "Unclosed Checkout",
        date: m.attendanceDate,
        targetPath: `/employee-attendance`,
        urgency: "overdue",
        details: `Employee clocked in on ${m.attendanceDate} with no checkout recorded. Manual resolution required.`,
      });
    }
  } catch {
    // Non-blocking
  }

  // 2. Leave requests awaiting approval: status = 'PENDING'
  try {
    const leaveRequests = await db
      .prepare(
        `SELECT l.id, l.employee_id as employeeId, e.full_name as employeeName, e.employee_code as employeeCode,
                lt.name as leaveTypeName, l.start_date as startDate, l.end_date as endDate,
                l.total_days as totalDays, l.reason, l.status, l.created_at as createdAt
         FROM leave_requests l
         JOIN employees e ON e.id = l.employee_id
         LEFT JOIN leave_types lt ON lt.id = l.leave_type_id
         WHERE l.status = 'PENDING'
         ORDER BY l.created_at DESC
         LIMIT 50`,
      )
      .all<any>();

    for (const l of leaveRequests.results ?? []) {
      items.push({
        id: l.id,
        title: `${l.employeeName} — ${l.leaveTypeName || "Leave"} (${l.totalDays} day${l.totalDays > 1 ? "s" : ""})`,
        actionType: "Leave Request",
        status: "PENDING",
        statusLabel: "Pending Approval",
        date: l.startDate || l.createdAt?.slice(0, 10),
        targetPath: `/employee-attendance`,
        details: `Dates: ${l.startDate} to ${l.endDate}. Reason: ${l.reason || "None specified"}`,
      });
    }
  } catch {
    // Non-blocking
  }

  return items;
}

/**
 * Gathers actionable items for Payroll Management module.
 */
async function getPayrollActionItems(
  db: D1Database,
  user: AuthUser,
): Promise<ActionRequiredItem[]> {
  const isAdmin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
  const userPerms = (user.permissions as string[]) || [];
  const canManage = isAdmin || userPerms.includes("payroll.manage") || user.modules?.includes("payroll_management");
  if (!canManage) {
    return [];
  }

  const items: ActionRequiredItem[] = [];

  try {
    const calculatedRuns = await db
      .prepare(
        `SELECT id, year, month, status, total_employees as totalEmployees, total_net_paise as totalNetPaise, created_at as createdAt
         FROM payroll_runs
         WHERE status = 'CALCULATED'
         ORDER BY year DESC, month DESC`,
      )
      .all<any>();

    for (const r of calculatedRuns.results ?? []) {
      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const monthName = monthNames[(r.month || 1) - 1] || `Month ${r.month}`;
      const netRupees = ((r.totalNetPaise || 0) / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });

      items.push({
        id: r.id,
        title: `Payroll ${monthName} ${r.year} (${r.totalEmployees || 0} staff)`,
        actionType: "Payroll Approval",
        status: "CALCULATED",
        statusLabel: "Pending Approval",
        date: `${r.year}-${String(r.month).padStart(2, "0")}-01`,
        targetPath: `/payroll/records`,
        details: `Calculated net payable: ${netRupees}. Review and authorize payout.`,
      });
    }
  } catch {
    // Non-blocking
  }

  return items;
}

/**
 * Gathers actionable items for Expenses module.
 */
async function getExpensesActionItems(
  db: D1Database,
  user: AuthUser,
  assignedProjectIds: string[] | null,
): Promise<ActionRequiredItem[]> {
  const isAdmin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
  const userPerms = (user.permissions as string[]) || [];
  const userModules = (user.modules as string[]) || [];
  const canManage = isAdmin || userPerms.includes("expenses.create") || userPerms.includes("expenses.approve") || userModules.includes("expenses");
  if (!canManage) {
    return [];
  }

  const items: ActionRequiredItem[] = [];

  // 1. Approved reimbursement claims awaiting payment/disbursement
  try {
    let where = "WHERE c.status = 'APPROVED' AND (c.reimbursement_status = 'UNPAID' OR c.reimbursement_status IS NULL OR c.reimbursement_status = '') AND c.paid_at IS NULL";
    const bindings: any[] = [];
    if (assignedProjectIds !== null) {
      const placeholders = assignedProjectIds.map(() => "?").join(",");
      where += ` AND c.project_id IN (${placeholders})`;
      bindings.push(...assignedProjectIds);
    }

    const approvedClaims = await db
      .prepare(
        `SELECT c.id, c.project_id as projectId, p.name as projectName, c.category, c.amount_paise as amountPaise,
                c.expense_date as expenseDate, c.created_at as createdAt, u.display_name as requesterName
         FROM reimbursement_claims c
         JOIN projects p ON p.id = c.project_id
         JOIN users u ON u.id = c.requester_user_id
         ${where}
         ORDER BY c.created_at DESC`,
      )
      .bind(...bindings)
      .all<any>();

    for (const c of approvedClaims.results ?? []) {
      const amountRupees = (c.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
      items.push({
        id: c.id,
        title: `${c.projectName} — Payout ${amountRupees}`,
        actionType: "Disbursement Required",
        status: "APPROVED_UNPAID",
        statusLabel: "Disbursement Pending",
        date: c.expenseDate || c.createdAt?.slice(0, 10),
        targetPath: `/expenses`,
        details: `Claim approved for ${c.requesterName || "Employee"}. Payout pending.`,
      });
    }
  } catch {
    // Non-blocking
  }

  // 2. Employee fund requests awaiting review
  try {
    let where = "WHERE f.status = 'PENDING'";
    const bindings: any[] = [];
    if (assignedProjectIds !== null) {
      const placeholders = assignedProjectIds.map(() => "?").join(",");
      where += ` AND f.project_id IN (${placeholders})`;
      bindings.push(...assignedProjectIds);
    }

    const fundRequests = await db
      .prepare(
        `SELECT f.id, f.project_id as projectId, p.name as projectName, e.full_name as requesterName,
                f.requested_amount_paise as amountPaise, f.purpose, f.created_at as createdAt
         FROM employee_fund_requests f
         JOIN projects p ON p.id = f.project_id
         JOIN employees e ON e.id = f.requester_employee_id
         ${where}
         ORDER BY f.created_at DESC`,
      )
      .bind(...bindings)
      .all<any>();

    for (const f of fundRequests.results ?? []) {
      const amountRupees = (f.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
      items.push({
        id: f.id,
        title: `${f.projectName} — Fund Request ${amountRupees}`,
        actionType: "Fund Request Approval",
        status: "PENDING",
        statusLabel: "Pending Approval",
        date: f.createdAt?.slice(0, 10),
        targetPath: `/expenses`,
        details: `Requested by ${f.requesterName}: ${f.purpose || "Operational expenses"}`,
        submittedBy: f.requesterName,
      });
    }
  } catch {
    // Non-blocking
  }

  return items;
}

/**
 * Gathers actionable items for Payments module.
 */
async function getPaymentsActionItems(
  db: D1Database,
  user: AuthUser,
  assignedProjectIds: string[] | null,
): Promise<ActionRequiredItem[]> {
  const isAdmin = user.role === "SUPER_ADMIN" || user.role === "ADMIN" || user.role === "OWNER";
  const userPerms = (user.permissions as string[]) || [];
  const userModules = (user.modules as string[]) || [];
  const canManage = isAdmin || userPerms.includes("payments.read") || userPerms.includes("payments.create") || userModules.includes("payments");
  if (!canManage) {
    return [];
  }

  const items: ActionRequiredItem[] = [];

  try {
    // Employee acceptance is a personal, company-level action. It must be
    // scoped by the persisted recipient, not by project assignment; a
    // recipient may have no project assignment and must not see another
    // employee's pending transfer.
    const recipientScope = !isAdmin
      ? {
          clause: ` AND t.recipient_user_id = ?
                    AND t.payment_type IN ('INTERNAL_TRANSFER', 'MONEY_PAID')`,
          bindings: [user.id],
        }
      : assignedProjectIds !== null && assignedProjectIds.length === 0
        ? { clause: " AND 1 = 0", bindings: [] as string[] }
        : assignedProjectIds === null
          ? { clause: "", bindings: [] as string[] }
          : {
              clause: ` AND t.project_id IN (${assignedProjectIds.map(() => "?").join(",")})`,
              bindings: assignedProjectIds,
            };
    const pendingTxs = await db
      .prepare(
        `SELECT t.id, t.payment_reference as paymentReference, t.amount_paise as amountPaise,
                t.payment_method as paymentMethod, t.payment_date as paymentDate, t.status,
                p.name as projectName, u.display_name as payerName
         FROM simple_payment_transactions t
         LEFT JOIN projects p ON p.id = t.project_id
         LEFT JOIN users u ON u.id = t.payer_user_id
         WHERE t.status = 'AWAITING_VERIFICATION' ${recipientScope.clause}
         ORDER BY t.payment_date DESC`,
      )
      .bind(...recipientScope.bindings)
      .all<any>();

    for (const t of pendingTxs.results ?? []) {
      const amountRupees = (t.amountPaise / 100).toLocaleString("en-IN", { style: "currency", currency: "INR" });
      items.push({
        id: t.id,
        title: `${!isAdmin ? "Incoming Payment" : (t.projectName || "Payment")} — ${amountRupees}`,
        actionType: !isAdmin ? "Payment Acceptance" : "Payment Verification",
        status: "AWAITING_VERIFICATION",
        statusLabel: !isAdmin ? "Pending Acceptance" : "Verification Required",
        date: t.paymentDate,
        targetPath: `/payments?tab=requests`,
        details: `Ref: ${t.paymentReference} via ${t.paymentMethod}. Payer: ${t.payerName || "Client"}`,
        submittedBy: t.payerName,
      });
    }
  } catch {
    // Non-blocking
  }

  return items;
}

/**
 * GET /api/action-required/counts
 * Returns numeric count of actionable records per module.
 */
actionRequiredRoutes.get("/counts", async (context) => {
  const user = context.get("user") as AuthUser;
  if (user.role === "CLIENT") {
    return context.json({ counts: {} });
  }

  const planInfo = await getActivePlan(context);
  const features = planInfo.features;

  const assignedProjectIds = await getAssignedProjectIds(context.env.DB, user);

  const [projectItems, siteReviewItems, attendanceItems, payrollItems, expenseItems, paymentItems] =
    await Promise.all([
      features.includes("projects") ? getProjectsActionItems(context.env.DB, assignedProjectIds) : Promise.resolve([]),
      features.includes("site_reviews") ? getSiteReviewsActionItems(context.env.DB, assignedProjectIds) : Promise.resolve([]),
      features.includes("employee_attendance_automation") ? getEmployeeAttendanceActionItems(context.env.DB, user) : Promise.resolve([]),
      features.includes("payroll_management") ? getPayrollActionItems(context.env.DB, user) : Promise.resolve([]),
      features.includes("expenses") ? getExpensesActionItems(context.env.DB, user, assignedProjectIds) : Promise.resolve([]),
      features.includes("payments") ? getPaymentsActionItems(context.env.DB, user, assignedProjectIds) : Promise.resolve([]),
    ]);

  const counts: Record<string, number> = {};
  if (projectItems.length > 0) counts.projects = projectItems.length;
  if (siteReviewItems.length > 0) counts.site_reviews = siteReviewItems.length;
  if (attendanceItems.length > 0) counts.employee_attendance = attendanceItems.length;
  if (payrollItems.length > 0) counts.payroll_management = payrollItems.length;
  if (expenseItems.length > 0) counts.expenses = expenseItems.length;
  if (paymentItems.length > 0) counts.payments = paymentItems.length;

  let approvalsCount = 0;
  if (features.includes("projects")) approvalsCount += projectItems.length;
  if (features.includes("site_reviews")) approvalsCount += siteReviewItems.length;
  if (features.includes("payments")) approvalsCount += paymentItems.length;
  if (approvalsCount > 0) counts.approvals = approvalsCount;

  return context.json({ counts });
});

/**
 * GET /api/action-required/:moduleId
 * Returns detailed actionable records for the specific module.
 */
actionRequiredRoutes.get("/:moduleId", async (context) => {
  const user = context.get("user") as AuthUser;
  const moduleId = context.req.param("moduleId");

  if (user.role === "CLIENT") {
    return context.json({ moduleId, moduleName: "", total: 0, items: [] });
  }

  const assignedProjectIds = await getAssignedProjectIds(context.env.DB, user);
  let items: ActionRequiredItem[] = [];
  let moduleName = moduleId;

  switch (moduleId) {
    case "projects":
      moduleName = "Projects";
      items = await getProjectsActionItems(context.env.DB, assignedProjectIds);
      break;
    case "site_reviews":
      moduleName = "Site Reviews";
      items = await getSiteReviewsActionItems(context.env.DB, assignedProjectIds);
      break;
    case "employee_attendance":
      if (!(await getActivePlan(context)).features.includes("employee_attendance_automation")) {
        throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Advanced employee attendance is unavailable.");
      }
      moduleName = "Employee Attendance";
      items = await getEmployeeAttendanceActionItems(context.env.DB, user);
      break;
    case "payroll_management":
      if (!(await getActivePlan(context)).features.includes("payroll_management")) {
        throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Advanced payroll is unavailable.");
      }
      moduleName = "Payroll Management";
      items = await getPayrollActionItems(context.env.DB, user);
      break;
    case "expenses":
      moduleName = "Expenses";
      items = await getExpensesActionItems(context.env.DB, user, assignedProjectIds);
      break;
    case "payments":
      moduleName = "Payments";
      items = await getPaymentsActionItems(context.env.DB, user, assignedProjectIds);
      break;
    default:
      items = [];
  }

  return context.json({
    moduleId,
    moduleName,
    total: items.length,
    items,
  });
});
