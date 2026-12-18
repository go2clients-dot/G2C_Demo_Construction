import { requireEmployeeWallet } from "../services/employee-wallet.service";
import { financialProjectIds } from "../services/payment-safety.service";
import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  companyExpenseSchema,
  adminDisableSchema,
  adminPasswordResetSchema,
  adminUserCreateSchema,
  type AdminUserCreateInput,
  adminUserUpdateSchema,
  departmentInputSchema,
  departmentUpdateSchema,
  generateDepartmentCode,
  employeeInputSchema,
  employeeStatusSchema,
  expenseTypeCreateSchema,
  expenseTypeStatusSchema,
  expenseTypeUpdateSchema,
  projectTypeCreateSchema,
  projectTypeStatusSchema,
  projectTypeUpdateSchema,
  stageReorderSchema,
  stageTemplateInputSchema,
  stageTemplateStatusSchema,
  stageTemplateUpdateSchema,
  subStageTemplateInputSchema,
  subStageTemplateStatusSchema,
  subStageTemplateUpdateSchema,
  erpModuleIds,
  formatCurrencyInr,
  formatDateIso,
  getKolkataDateParts,
  getDefaultModulesForRole,
  getDefaultModulesForPlanAndRole,
  getEmployeeAccessGroups,
  isWorkspaceModule,
  workspaceModuleDenial,
  hasWorkspaceModule,
  isModuleAllowedForPlan,
  type ErpModuleId,
  type UserRole,
  clientPortalCompatibilityDefaults,
  clientPortalNewClientDefaults,
  clientPortalPermissionKeys,
  assertValidClientPortalPermissionConfiguration,
  type ClientPortalPermissionValues,
} from "@tavattam/shared";
import { generateTemporaryPassword, hashPassword, makeCode, sha256 } from "../lib/crypto";
import { ApiError, parseJson, parseJsonOptional } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { safeStorageSegment, validateUploadFile } from "../lib/file-upload";
import { canAssignRole, canManageAccount, isAdministrativeRole, isEmployeeRole } from "../lib/permissions";
import { prepareSecurityAudit, writeSecurityAudit } from "../lib/security-audit";
import { requirePermission, requireAnyPermission, requireRole, requireModule, requireAnyModule, hasModulePermission, requireWorkspaceModule } from "../middleware/auth";
import { canManageAttendanceSettings, loadEmployeeAttendanceConfiguration, prepareEmployeeAttendanceConfiguration } from "../services/employee-attendance-configuration.service";
import { getActivePlan } from "../services/plan-validator.service";
import { canFundCompanyWallet, companyWalletFundingSchema, getCompanyWalletBalance, recordClientCompanyWalletCollection, recordCompanyWalletFunding, requireCompanyWalletFunds, operationalWalletMode, requireOperationalWalletActor, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { createPasswordResetToken } from "../services/password-reset.service";
import { isEmailServiceConfigured, sendPasswordResetEmail } from "../services/email.service";
import { saveUserAvatar, deleteUserAvatar } from "../services/user-avatar.service";
import type { AppBindings } from "../types";
import {
  previewClientPortalPermissionChanges,
  removeProjectClientPermissionOverrides,
  replaceProjectClientPermissionOverrides,
  prepareNewClientPermissionStatements,
  resolveClientPortalPermissions,
  setClientPortalPermissionDefaults,
  setProjectClientPermissionOverrides,
} from "../services/client-portal-permissions.service";

import {
  employeeDraftConflict, employeeDraftRoutes, findEmployeeDraft, prepareEmployeeDraftCompletion,
  removeEmployeeDraftFiles, type EmployeeDraftRow,
} from "./employee-drafts";

export const adminRoutes = new Hono<AppBindings>();
adminRoutes.route("/employee-drafts", employeeDraftRoutes);

adminRoutes.get("/dashboard", requireModule("dashboard"), requirePermission("reports.read"), async (context) => {
  const { DB: db } = context.env;
  const plan = await getActivePlan(context);
  const user = context.get("user");
  const planFeatures = plan.features;
  const walletEnabled = planFeatures.includes("money_management");
  const companyWalletVisible = walletEnabled && user.role !== "ADMIN";
  const hasStandard = planFeatures.includes("employee_attendance") || planFeatures.includes("purchases");
  const hasBusiness = planFeatures.includes("payroll_management") || planFeatures.includes("financial_reports");
  const [columns, scope] = await Promise.all([
    db.prepare("PRAGMA table_info(expenses)").all<{ name: string }>().catch(() => null),
    walletEnabled ? null : financialProjectIds(db, user),
  ]);
  const payTypeClause = columns?.results.some(({ name }) => name === "payment_type")
    ? " AND (payment_type = 'EXPENSE' OR payment_type IS NULL)" : "";
  const { year, month, day } = getKolkataDateParts();
  const todayIso = formatDateIso(year, month, day);
  const startOfMonthIso = formatDateIso(year, month, 1);
  const lastDayOfMonth = new Date(year, month, 0).getDate();
  const endOfMonthIso = formatDateIso(year, month, lastDayOfMonth);
  const ownerCompanyWallet = walletEnabled && user.role === "OWNER"
    ? await getCompanyWalletBalance(db)
    : null;

  const statements = {
    projectsSummary: db.prepare(`
      SELECT
        COUNT(*) AS totalProjects,
        COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completedProjects,
        COALESCE(SUM(CASE WHEN status IN ('APPROVED', 'ACTIVE', 'IN_PROGRESS') THEN 1 ELSE 0 END), 0) AS incompleteProjects,
        COALESCE(SUM(CASE WHEN status IN ('AWAITING_CLIENT_APPROVAL', 'CHANGES_REQUESTED', 'DRAFT') THEN 1 ELSE 0 END), 0) AS upcomingProjects,
        COALESCE(SUM(agreed_value_paise), 0) AS agreedValuePaise
      FROM projects
    `),
    approvalsCount: db.prepare("SELECT COUNT(*) AS count FROM approval_requests WHERE status = 'PENDING'"),
    stageApprovalsCount: db.prepare("SELECT COUNT(*) AS count FROM stage_completion_submissions WHERE status IN ('AWAITING_APPROVAL','PENDING_REDO_REVIEW')"),
    expensesThisMonth: db.prepare(`
      SELECT
        COALESCE(SUM(e.amount_paise), 0) AS totalExpensesPaise,
        COALESCE(SUM(CASE WHEN (e.category IN ('MATERIAL', 'MATERIALS') OR et.code = 'MATERIAL') THEN e.amount_paise ELSE 0 END), 0) AS materialExpensesPaise,
        COALESCE(SUM(CASE WHEN e.category = 'LABOUR' THEN e.amount_paise ELSE 0 END), 0) AS labourExpensesPaise,
        COALESCE(SUM(CASE WHEN e.category NOT IN ('MATERIAL', 'MATERIALS', 'LABOUR') AND (et.code IS NULL OR et.code != 'MATERIAL') THEN e.amount_paise ELSE 0 END), 0) AS otherExpensesPaise
      FROM expenses e
      LEFT JOIN expense_types et ON et.id = e.expense_type_id
      WHERE e.payment_status = 'PAID'
        AND e.corrected_by_id IS NULL
        AND e.expense_date >= ? AND e.expense_date <= ?
        ${payTypeClause}
    `).bind(startOfMonthIso, endOfMonthIso),
    labourPresent: db.prepare(`
      SELECT COUNT(DISTINCT labour_id) AS presentCount
      FROM project_labour_attendance
      WHERE attendance_date = ? AND attendance_session != 'ABSENT'
    `).bind(todayIso),
    labourEligible: db.prepare(`
      SELECT COUNT(DISTINCT l.id) AS eligibleCount
      FROM labours l
      JOIN labour_project_assignments lpa ON lpa.labour_id = l.id AND lpa.is_active = 1
      WHERE l.status = 'ACTIVE'
    `),
    projectWiseWorkersToday: db.prepare(`
      SELECT p.id AS projectId, p.name AS projectName, COUNT(DISTINCT pla.labour_id) AS workersCount
      FROM project_labour_attendance pla
      JOIN projects p ON p.id = pla.project_id
      WHERE pla.attendance_date = ? AND pla.attendance_session != 'ABSENT'
      GROUP BY p.id, p.name
      ORDER BY workersCount DESC
      LIMIT 10
    `).bind(todayIso),
    labourWagesPaidMonth: db.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS totalPaidPaise
      FROM labour_payments
      WHERE payment_date >= ? AND payment_date <= ?
    `).bind(startOfMonthIso, endOfMonthIso),
    labourEarned: db.prepare("SELECT COALESCE(SUM(total_wage_paise), 0) AS earned FROM project_labour_attendance"),
    labourSettled: db.prepare("SELECT COALESCE(SUM(wage_settlement_paise), 0) AS settled FROM labour_payments"),
    ...(!walletEnabled && {
      expenseOverview: db.prepare(`
        WITH recorded AS (
          SELECT e.project_id, COALESCE(et.name,e.category) AS category,
            CASE WHEN e.payment_status='PAID' THEN e.amount_paise ELSE e.amount_paid_paise END AS amount
          FROM expenses e LEFT JOIN expense_types et ON et.id=e.expense_type_id
          WHERE e.project_id IS NOT NULL AND e.corrected_by_id IS NULL AND e.payment_status IN ('PAID','PARTIALLY_PAID')
            AND COALESCE(e.payment_type,'EXPENSE') IN ('EXPENSE','OTHER_MOVEMENT')
            AND COALESCE(e.settlement_type,'SITE_FUNDS') <> 'SUPERVISOR_PERSONAL'
          UNION ALL
          SELECT lp.project_id, CASE WHEN lp.advance_paise>0 THEN 'Labour Advance' ELSE 'Labour Wages' END, lp.amount_paise
          FROM labour_payments lp WHERE NOT EXISTS (SELECT 1 FROM expenses WHERE id=lp.id)
          UNION ALL
          SELECT rp.project_id,COALESCE(et.name,rc.category),rp.amount_paise
          FROM reimbursement_payments rp JOIN reimbursement_claims rc ON rc.id=rp.reimbursement_claim_id
          LEFT JOIN expense_types et ON et.id=rc.expense_type_id WHERE rc.labour_payment_id IS NULL
        )
        SELECT p.id, p.name,COALESCE(p.agreed_value_paise,0) AS valuePaise,
          COALESCE(r.category,'') AS category, COALESCE(SUM(r.amount),0) AS amountPaise
        FROM projects p LEFT JOIN recorded r ON r.project_id=p.id AND r.amount>0
        WHERE p.status NOT IN ('DRAFT','CANCELLED') AND (? IS NULL OR p.id IN (SELECT value FROM json_each(?)))
        GROUP BY p.id,r.category ORDER BY p.name,r.category
      `).bind(scope === null ? null : 1,JSON.stringify(scope ?? [])),
    }),
    ...(hasStandard && {
      employeePresent: db.prepare(`
        SELECT COUNT(DISTINCT employee_id) AS presentCount
        FROM employee_attendance_records
        WHERE attendance_date = ? AND status IN ('FULL_DAY', 'HALF_DAY', 'PRESENT', 'ON_WORKING')
      `).bind(todayIso),
      employeeEligible: db.prepare(`
        SELECT COUNT(*) AS eligibleCount
        FROM employees
        WHERE employment_status = 'ACTIVE'
      `),
      pendingClient: db.prepare(`
        SELECT COALESCE(SUM(pr.amount_paise - pr.fulfilled_amount_paise), 0) AS pendingReceivables
        FROM payment_requests pr
        WHERE pr.target_role = 'CLIENT' AND pr.status IN ('PENDING', 'PARTIALLY_FULFILLED')
      `),
      pendingVendor: db.prepare(`
        SELECT COALESCE(SUM(amount_paise - amount_paid_paise), 0) AS pendingPayables
        FROM expenses
        WHERE vendor_id IS NOT NULL AND payment_status != 'PAID' AND corrected_by_id IS NULL
      `),
      ...(walletEnabled && {
        ...(companyWalletVisible && {
          wallet: user.role === "OWNER" ? db.prepare("SELECT available_paise totalUnallocated FROM financial_accounts WHERE id=?").bind("company-funds") : prepareAdminAvailableBalance(db, user),
        }),
        projectFunds: db.prepare(`
          SELECT
            p.id AS projectId,
            p.name AS projectName,
            COALESCE((
              SELECT SUM(ft.amount_paise)
              FROM fund_transfers ft
              JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
              WHERE ft.project_id = p.id AND ft.status = 'CONFIRMED' AND fa_to.holder_type = 'EMPLOYEE'
            ), 0) AS allocatedPaise,
            COALESCE((
              SELECT SUM(e.amount_paise)
              FROM expenses e
              WHERE e.project_id = p.id AND e.payment_status = 'PAID' AND e.corrected_by_id IS NULL
            ), 0) AS utilizedPaise
          FROM projects p
          WHERE p.status IN ('APPROVED', 'ACTIVE', 'IN_PROGRESS')
          ORDER BY p.name ASC
          LIMIT 6
        `),
      }),
    }),
    ...(hasBusiness && {
      payrollRun: db.prepare(`
        SELECT id, year, month, status, total_net_paise AS totalNetPaise, total_paid_paise AS totalPaidPaise
        FROM payroll_runs
        WHERE year = ? AND month = ?
      `).bind(year, month),
      cashInflow: db.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS totalReceived
        FROM client_payment_submissions
        WHERE status = 'CONFIRMED' AND payment_date >= ? AND payment_date <= ?
      `).bind(startOfMonthIso, endOfMonthIso),
      cashOutflow: db.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS totalSpent
        FROM expenses
        WHERE payment_status = 'PAID' AND corrected_by_id IS NULL AND expense_date >= ? AND expense_date <= ?
      `).bind(startOfMonthIso, endOfMonthIso),
      payrollConfig: db.prepare(`
        SELECT COALESCE(SUM(monthly_gross_paise), 0) AS totalGross
        FROM employee_payroll_config
        WHERE NOT EXISTS (SELECT 1 FROM payroll_runs WHERE year = ? AND month = ?)
      `).bind(year, month),
    }),
  };
  const names = Object.keys(statements) as (keyof typeof statements)[];
  const batch = await db.batch<Record<string, unknown>>(Object.values(statements));
  const dashboardRows = new Map(names.map((name, index) => [name, batch[index]!.results]));
  const first = (name: keyof typeof statements) => dashboardRows.get(name)?.[0];

  const projectsSummary = first("projectsSummary");
  const approvalsCount = first("approvalsCount");
  const stageApprovalsCount = first("stageApprovalsCount");
  const expensesThisMonth = first("expensesThisMonth");
  const labourWagesPaidMonth = first("labourWagesPaidMonth");
  const earnedLabourWages = Number(first("labourEarned")?.earned ?? 0);
  const settledLabourWages = Number(first("labourSettled")?.settled ?? 0);
  const pendingLabourWagesPaise = Math.max(0, earnedLabourWages - settledLabourWages);

  // Standard Plan extensions
  let companyWalletBalancePaise = 0;
  let projectFundUtilization: any[] = [];
  let employeeAttendanceToday = { presentCount: 0, eligibleCount: 0, percentage: 0 };
  let pendingPayments = { clientReceivablesPaise: 0, vendorPayablesPaise: 0 };

  if (hasStandard) {
    companyWalletBalancePaise = ownerCompanyWallet
      ? ownerCompanyWallet.availableBalancePaise
      : Number(first("wallet")?.totalUnallocated ?? 0);
    projectFundUtilization = (dashboardRows.get("projectFunds") ?? []).map((row) => {
      const allocated = Number(row.allocatedPaise || 0);
      const utilized = Number(row.utilizedPaise || 0);
      const remaining = Math.max(0, allocated - utilized);
      const percentage = allocated > 0 ? Math.min(100, Math.round((utilized / allocated) * 100)) : 0;
      return {
        projectId: row.projectId,
        projectName: row.projectName,
        allocatedPaise: allocated,
        utilizedPaise: utilized,
        remainingPaise: remaining,
        utilizationPercentage: percentage,
      };
    });

    const empPres = Number(first("employeePresent")?.presentCount ?? 0);
    const empElig = Number(first("employeeEligible")?.eligibleCount ?? 0);
    employeeAttendanceToday = {
      presentCount: empPres,
      eligibleCount: empElig,
      percentage: empElig > 0 ? Math.round((empPres / empElig) * 100) : 0,
    };

    pendingPayments = {
      clientReceivablesPaise: Number(first("pendingClient")?.pendingReceivables ?? 0),
      vendorPayablesPaise: Number(first("pendingVendor")?.pendingPayables ?? 0),
    };
  }

  // Business Plan extensions
  let employeePayroll: any = null;
  let monthlyCashFlow: any = null;

  if (hasBusiness) {
    const payrollRunRes = first("payrollRun");
    if (payrollRunRes) {
      const net = Number(payrollRunRes.totalNetPaise || 0);
      const paid = Number(payrollRunRes.totalPaidPaise || 0);
      employeePayroll = {
        monthSalaryAmountPaise: net,
        pendingPayrollPaise: Math.max(0, net - paid),
        status: payrollRunRes.status,
      };
    } else {
      // If no run for this month yet, calculate estimated salary liability from active configs
      const estGross = Number(first("payrollConfig")?.totalGross ?? 0);
      employeePayroll = {
        monthSalaryAmountPaise: estGross,
        pendingPayrollPaise: estGross,
        status: "NOT_GENERATED",
      };
    }

    const inflow = Number(first("cashInflow")?.totalReceived ?? 0);
    const outflow = Number(first("cashOutflow")?.totalSpent ?? 0);
    monthlyCashFlow = {
      moneyReceivedPaise: inflow,
      moneySpentPaise: outflow,
      netCashFlowPaise: inflow - outflow,
    };
  }

  const laboursPresent = Number(first("labourPresent")?.presentCount ?? 0);
  const laboursEligible = Number(first("labourEligible")?.eligibleCount ?? 0);

  const responseData = {
    planName: plan.plan || "BASIC",
    planFeatures,
    expenseOverview: dashboardRows.get("expenseOverview"),
    metrics: {
      totalProjects: Number(projectsSummary?.totalProjects ?? 0),
      completedProjects: Number(projectsSummary?.completedProjects ?? 0),
      incompleteProjects: Number(projectsSummary?.incompleteProjects ?? 0),
      upcomingProjects: Number(projectsSummary?.upcomingProjects ?? 0),
      activeProjects: Number(projectsSummary?.incompleteProjects ?? 0),
      awaitingApproval: Number(approvalsCount?.count ?? 0),
      completedProjectsOld: Number(projectsSummary?.completedProjects ?? 0),
      agreedValuePaise: Number(projectsSummary?.agreedValuePaise ?? 0),
      pendingApprovals: (Number(approvalsCount?.count ?? 0) + Number(stageApprovalsCount?.count ?? 0)),
      pendingStageApprovals: Number(stageApprovalsCount?.count ?? 0),
    },
    labourAttendance: {
      todayPresent: laboursPresent,
      todayEligible: laboursEligible,
      percentage: laboursEligible > 0 ? Math.round((laboursPresent / laboursEligible) * 100) : 0,
    },
    projectWorkers: (dashboardRows.get("projectWiseWorkersToday") ?? []).map((r) => ({
      projectId: r.projectId,
      projectName: r.projectName,
      workersCount: Number(r.workersCount || 0),
    })),
    labourWages: {
      paidMonthPaise: Number(labourWagesPaidMonth?.totalPaidPaise ?? 0),
      pendingPaise: pendingLabourWagesPaise,
    },
    projectExpenses: {
      totalExpensesPaise: Number(expensesThisMonth?.totalExpensesPaise ?? 0),
      materialExpensesPaise: Number(expensesThisMonth?.materialExpensesPaise ?? 0),
      labourExpensesPaise: Number(expensesThisMonth?.labourExpensesPaise ?? 0),
      otherExpensesPaise: Number(expensesThisMonth?.otherExpensesPaise ?? 0),
    },
    standard: hasStandard ? {
      ...(walletEnabled ? { projectFundUtilization, ...(companyWalletVisible ? { companyWalletBalancePaise } : {}) } : {}),
      employeeAttendance: employeeAttendanceToday,
      pendingPayments,
    } : null,
    business: hasBusiness ? {
      employeePayroll,
      monthlyCashFlow,
    } : null,
  };

  return context.json(responseData);
});

/**
 * Calculate authoritative company available unallocated funds from financial_accounts WHERE holder_type = 'COMPANY'
 * - SUPER_ADMIN: all company projects.
 * - ADMIN: projects within existing administrative access scope.
 */
function prepareAdminAvailableBalance(db: D1Database, user: AppBindings["Variables"]["user"]) {
  const adminEmployeeId = user.role === "ADMIN" ? user.employeeId : null;
  return db.prepare(`
    SELECT COALESCE(SUM(fa.available_paise), 0) AS totalUnallocated
    FROM financial_accounts fa
    WHERE fa.holder_type = 'COMPANY' ${adminEmployeeId ? `AND (
      NOT EXISTS (SELECT 1 FROM project_employee_assignments WHERE employee_id = ?1 AND removed_at IS NULL)
      OR fa.project_id IN (SELECT project_id FROM project_employee_assignments WHERE employee_id = ?1 AND removed_at IS NULL)
    )` : ""}
  `).bind(...(adminEmployeeId ? [adminEmployeeId] : []));
}

async function calculateAdminAvailableBalance(db: D1Database, user: AppBindings["Variables"]["user"]) {
  const row = await prepareAdminAvailableBalance(db, user).first<{ totalUnallocated: number }>();
  const availableBalancePaise = Number(row?.totalUnallocated ?? 0);

  return {
    availableBalancePaise,
    formatted: formatCurrencyInr(availableBalancePaise),
  };
}

/**
 * GET /api/admin/available-balance
 * Current unallocated company funds across authorized projects, matching Money Management source of truth.
 * The Owner can read the treasury. Super Admin has read access for technical support.
 */
adminRoutes.get("/available-balance", requireRole("SUPER_ADMIN", "OWNER"), async (context) => {
  const user = context.get("user");
  if (user.role === "OWNER" || usesCommonCompanyWallet(context.env)) {
    const wallet = await getCompanyWalletBalance(context.env.DB);
    return context.json({ ...wallet,formatted:formatCurrencyInr(wallet.availableBalancePaise) });
  }
  const result = await calculateAdminAvailableBalance(context.env.DB, user);
  return context.json(result);
});

adminRoutes.get("/company-wallet", requireRole("SUPER_ADMIN", "OWNER"), async (context) => {
  context.header("Cache-Control", "private, no-store");
  return context.json(await getCompanyWalletBalance(context.env.DB));
});

adminRoutes.post("/company-wallet/funding", requireRole("OWNER"), async (context) => {
  const user = context.get("user");
  if (!canFundCompanyWallet(user)) {
    throw new ApiError(403, "COMPANY_WALLET_FUNDING_FORBIDDEN", "Company Wallet funding requires finance administrator access.");
  }
  if (context.env.COMPANY_WALLET_FUNDING_ENABLED !== "true") {
    throw new ApiError(409, "COMPANY_WALLET_FUNDING_PAUSED", "Company Wallet funding is unavailable until the wallet cutover is approved.");
  }
  const input = await parseJson(context, companyWalletFundingSchema);
  const result = input.sourceType === "CLIENT_PAYMENT"
    ? await recordClientCompanyWalletCollection(context.env.DB, input, user.id)
    : await recordCompanyWalletFunding(context.env.DB, input, user.id);
  return context.json(result, result.replayed ? 200 : 201);
});

/**
 * GET /api/admin/total-collected
 * Compatibility endpoint returning current available balance.
 */
adminRoutes.get("/total-collected", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async (context) => {
  const user = context.get("user");
  const result = await calculateAdminAvailableBalance(context.env.DB, user);
  return context.json({
    ...result,
    totalCollectedPaise: result.availableBalancePaise,
  });
});

adminRoutes.get("/pending-stage-approvals", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requireWorkspaceModule("approvals"), async (context) => {
  const submissions = await context.env.DB.prepare(
    `SELECT
      s.id,
      s.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      COALESCE(c.full_name, 'No Client') AS clientName,
      s.project_stage_id AS projectStageId,
      s.project_sub_stage_id AS projectSubStageId,
      ps.name_snapshot AS stageName,
      pss.name_snapshot AS subStageName,
      s.actual_completion_date AS actualCompletionDate,
      s.remarks,
      s.submitted_at AS submittedAt,
      u.display_name AS submittedByName,
      CASE
        WHEN (SELECT COUNT(*) FROM stage_progress_photos spp WHERE spp.submission_id = s.id) > 0
        THEN (SELECT COUNT(*) FROM stage_progress_photos spp WHERE spp.submission_id = s.id)
        ELSE (SELECT COUNT(*) FROM stage_completion_evidence sce WHERE sce.submission_id = s.id)
      END AS photoCount
    FROM stage_completion_submissions s
    JOIN projects p ON p.id = s.project_id
    JOIN project_stages ps ON ps.id = s.project_stage_id
    LEFT JOIN project_sub_stages pss ON pss.id = s.project_sub_stage_id
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    JOIN users u ON u.id = s.submitted_by
    WHERE s.status = 'AWAITING_APPROVAL'
    ORDER BY s.submitted_at DESC`
  ).all<any>().catch(() => ({ results: [] }));

  return context.json({ items: submissions.results ?? [] });
});

adminRoutes.get("/pending-client-payments", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requireWorkspaceModule("approvals"), async (context) => {
  const payments = await context.env.DB.prepare(
    `SELECT
      cp.id,
      cp.project_id AS projectId,
      cp.amount_paise AS amountPaise,
      cp.payment_date AS paymentDate,
      cp.payment_mode AS paymentMode,
      cp.transaction_reference AS transactionReference,
      cp.status,
      cp.intended_recipient_type AS intendedRecipientType,
      cp.intended_recipient_employee_id AS intendedRecipientEmployeeId,
      cp.payment_request_id AS paymentRequestId,
      cp.receipt_r2_key AS receiptR2Key,
      cp.receipt_file_name AS receiptFileName,
      cp.notes,
      cp.created_at AS createdAt,
      p.name AS projectName,
      p.project_code AS projectCode,
      COALESCE(c.full_name, 'No Client Assigned') AS clientName,
      e.full_name AS recipientEmployeeName,
      fa.id AS receivingAccountId,
      fa.name AS receivingAccountName
    FROM client_payment_submissions cp
    JOIN projects p ON p.id = cp.project_id
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    LEFT JOIN employees e ON e.id = cp.intended_recipient_employee_id
    LEFT JOIN financial_accounts fa ON (
      (cp.intended_recipient_type = 'COMPANY' AND fa.project_id = cp.project_id AND fa.holder_type = 'COMPANY')
      OR
      (cp.intended_recipient_type = 'CIVIL_ENGINEER' AND fa.project_id = cp.project_id AND fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = cp.intended_recipient_employee_id)
    )
    WHERE cp.status = 'PENDING_CONFIRMATION'
    ORDER BY cp.created_at DESC`
  ).all<any>();

  return context.json({ items: payments.results ?? [] });
});

adminRoutes.get("/departments", requireAnyModule("departments", "user_management", "projects"), requireAnyPermission("users.read", "settings.manage"), async (context) => {
  const activeOnly = context.req.query("activeOnly") === "true";
  const query = activeOnly
    ? `SELECT d.id, d.name, d.code, d.description, d.is_active isActive, d.created_at createdAt, d.updated_at updatedAt,
        (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.is_active = 1) employeeCount
       FROM departments d
       WHERE d.is_active = 1
       ORDER BY d.name ASC`
    : `SELECT d.id, d.name, d.code, d.description, d.is_active isActive, d.created_at createdAt, d.updated_at updatedAt,
        (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id AND u.is_active = 1) employeeCount
       FROM departments d
       ORDER BY d.name ASC`;
  const [result, stageDepts, subStageDepts] = await Promise.all([
    context.env.DB.prepare(query).all(),
    context.env.DB.prepare("SELECT department_id departmentId, stage_template_id stageTemplateId FROM stage_template_departments").all<{ departmentId: string; stageTemplateId: string }>(),
    context.env.DB.prepare("SELECT department_id departmentId, sub_stage_template_id subStageTemplateId FROM sub_stage_template_departments").all<{ departmentId: string; subStageTemplateId: string }>(),
  ]);

  const stagesByDept = new Map<string, string[]>();
  for (const row of stageDepts.results ?? []) {
    if (!stagesByDept.has(row.departmentId)) stagesByDept.set(row.departmentId, []);
    stagesByDept.get(row.departmentId)!.push(row.stageTemplateId);
  }

  const subStagesByDept = new Map<string, string[]>();
  for (const row of subStageDepts.results ?? []) {
    if (!subStagesByDept.has(row.departmentId)) subStagesByDept.set(row.departmentId, []);
    subStagesByDept.get(row.departmentId)!.push(row.subStageTemplateId);
  }

  return context.json({
    items: result.results.map((row: any) => ({
      ...row,
      isActive: Boolean(row.isActive),
      employeeCount: Number(row.employeeCount || 0),
      stageTemplateIds: stagesByDept.get(row.id) ?? [],
      subStageTemplateIds: subStagesByDept.get(row.id) ?? [],
    })),
  });
});

adminRoutes.post("/departments", requireAnyModule("departments", "configuration"), requireAnyPermission("users.create", "settings.manage"), async (context) => {
  const input = await parseJson(context, departmentInputSchema);
  const name = input.name.trim();
  const providedCode = (input.code ?? "").trim().toUpperCase();
  const description = (input.description ?? "").trim();

  const activeExistingName = await context.env.DB.prepare(
    "SELECT id FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND is_active = 1 LIMIT 1"
  ).bind(name).first();
  if (activeExistingName) {
    throw new ApiError(409, "DEPARTMENT_NAME_EXISTS", "A department with this name already exists");
  }

  // Handle any leftover soft-deleted records with this name from prior versions
  const inactiveExistingName = await context.env.DB.prepare(
    "SELECT id, name, code FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND is_active = 0 LIMIT 1"
  ).bind(name).first<{ id: string; name: string; code: string }>();

  if (inactiveExistingName) {
    const tableRows = await context.env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('employees', 'users', 'stage_template_departments', 'sub_stage_template_departments', 'expense_type_departments', 'project_departments')"
    ).all<{ name: string }>();
    const tables = new Set((tableRows.results || []).map((r) => r.name));

    let deps = 0;
    if (tables.has("employees")) {
      const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM employees WHERE department_id = ?").bind(inactiveExistingName.id).first<{ count: number }>();
      deps += Number(r?.count || 0);
    }
    if (tables.has("users")) {
      const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM users WHERE department_id = ?").bind(inactiveExistingName.id).first<{ count: number }>();
      deps += Number(r?.count || 0);
    }
    if (tables.has("stage_template_departments")) {
      const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM stage_template_departments WHERE department_id = ?").bind(inactiveExistingName.id).first<{ count: number }>();
      deps += Number(r?.count || 0);
    }

    if (deps === 0) {
      const cleanStmts: D1PreparedStatement[] = [];
      if (tables.has("stage_template_departments")) cleanStmts.push(context.env.DB.prepare("DELETE FROM stage_template_departments WHERE department_id = ?").bind(inactiveExistingName.id));
      if (tables.has("sub_stage_template_departments")) cleanStmts.push(context.env.DB.prepare("DELETE FROM sub_stage_template_departments WHERE department_id = ?").bind(inactiveExistingName.id));
      if (tables.has("expense_type_departments")) cleanStmts.push(context.env.DB.prepare("DELETE FROM expense_type_departments WHERE department_id = ?").bind(inactiveExistingName.id));
      if (tables.has("project_departments")) cleanStmts.push(context.env.DB.prepare("DELETE FROM project_departments WHERE department_id = ?").bind(inactiveExistingName.id));
      cleanStmts.push(context.env.DB.prepare("DELETE FROM departments WHERE id = ?").bind(inactiveExistingName.id));
      await context.env.DB.batch(cleanStmts);
    } else {
      const archiveSuffix = inactiveExistingName.id.slice(0, 8);
      await context.env.DB.prepare(
        "UPDATE departments SET name = name || ' [Archived ' || ? || ']', code = code || '-ARCH-' || ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).bind(archiveSuffix, archiveSuffix.slice(0, 4), inactiveExistingName.id).run();
    }
  }

  let code = providedCode;
  if (code) {
    const activeExistingCode = await context.env.DB.prepare(
      "SELECT id FROM departments WHERE LOWER(TRIM(code)) = LOWER(TRIM(?)) AND is_active = 1 LIMIT 1"
    ).bind(code).first();
    if (activeExistingCode) {
      const clean = name.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
      const prefix = (clean.length >= 3 ? clean.slice(0, 3) : clean.padEnd(3, "X")).toUpperCase();
      const isSeqPreview = new RegExp(`^${prefix}\\d+$`, "i").test(code);
      if (isSeqPreview) {
        const allCodeRows = await context.env.DB.prepare("SELECT code FROM departments WHERE is_active = 1").all<{ code: string }>();
        code = generateDepartmentCode(name, (allCodeRows.results || []).map((r) => r.code));
      } else {
        throw new ApiError(409, "DEPARTMENT_CODE_EXISTS", "A department with this code already exists");
      }
    }

    const inactiveExistingCode = await context.env.DB.prepare(
      "SELECT id FROM departments WHERE LOWER(TRIM(code)) = LOWER(TRIM(?)) AND is_active = 0 LIMIT 1"
    ).bind(code).first<{ id: string }>();
    if (inactiveExistingCode) {
      const archiveSuffix = inactiveExistingCode.id.slice(0, 8);
      await context.env.DB.prepare(
        "UPDATE departments SET code = code || '-ARCH-' || ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).bind(archiveSuffix.slice(0, 4), inactiveExistingCode.id).run();
    }
  } else {
    // Code is optional for users; generate a unique internal code.
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = "DEPT-" + crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
      const taken = await context.env.DB.prepare("SELECT id FROM departments WHERE LOWER(code) = LOWER(?) AND is_active = 1 LIMIT 1").bind(candidate).first();
      if (!taken) { code = candidate; break; }
    }
    if (!code) throw new ApiError(500, "DEPARTMENT_CODE_GENERATION_FAILED", "Unable to generate a department code. Please try again");
  }

  const id = crypto.randomUUID();
  let inserted = false;
  let attempts = 0;
  while (!inserted && attempts < 5) {
    attempts++;
    try {
      const statements: D1PreparedStatement[] = [
        context.env.DB.prepare(
          "INSERT INTO departments (id, name, code, description, is_active) VALUES (?, ?, ?, ?, 1)"
        ).bind(id, name, code, description),
      ];

      if (input.stageTemplateIds && input.stageTemplateIds.length > 0) {
        for (const stageId of input.stageTemplateIds) {
          statements.push(
            context.env.DB.prepare(
              "INSERT OR IGNORE INTO stage_template_departments (stage_template_id, department_id) VALUES (?, ?)"
            ).bind(stageId, id)
          );
        }
      }

      if (input.subStageTemplateIds && input.subStageTemplateIds.length > 0) {
        for (const subStageId of input.subStageTemplateIds) {
          statements.push(
            context.env.DB.prepare(
              "INSERT OR IGNORE INTO sub_stage_template_departments (sub_stage_template_id, department_id) VALUES (?, ?)"
            ).bind(subStageId, id)
          );
        }
      }

      await context.env.DB.batch(statements);
      inserted = true;
    } catch (err: any) {
      const errMsg = String(err?.message || "");
      if (errMsg.includes("departments.code") || errMsg.includes("departments_code_unique") || errMsg.includes("departments_code_active_unique")) {
        const allCodeRows = await context.env.DB.prepare("SELECT code FROM departments WHERE is_active = 1").all<{ code: string }>();
        code = generateDepartmentCode(name, (allCodeRows.results || []).map((r) => r.code));
      } else if (errMsg.includes("departments.name") || errMsg.includes("departments_name_unique") || errMsg.includes("departments_name_active_unique")) {
        // If an old soft-deleted row is still blocking due to legacy unique index, clean/disambiguate it
        const blocker = await context.env.DB.prepare(
          "SELECT id FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND is_active = 0 LIMIT 1"
        ).bind(name).first<{ id: string }>();
        if (blocker) {
          await context.env.DB.prepare("DELETE FROM departments WHERE id = ?").bind(blocker.id).run();
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "DEPARTMENT_CREATED",
    targetType: "DEPARTMENT",
    targetId: id,
    context: { name, code },
  });

  return context.json({
    id,
    name,
    code,
    description,
    isActive: true,
    stageTemplateIds: input.stageTemplateIds ?? [],
    subStageTemplateIds: input.subStageTemplateIds ?? [],
  }, 201);
});

adminRoutes.patch("/departments/:id", requireAnyModule("departments", "configuration"), requireAnyPermission("users.update", "settings.manage"), async (context) => {
  const departmentId = context.req.param("id");
  const input = await parseJson(context, departmentUpdateSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, description, is_active isActive FROM departments WHERE id = ?"
  ).bind(departmentId).first<{ id: string; name: string; code: string; description: string; isActive: number }>();

  if (!existing) {
    throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "Department not found");
  }

  const name = input.name !== undefined ? input.name.trim() : existing.name;
  const code = input.code !== undefined && input.code.trim() !== "" ? input.code.trim().toUpperCase() : existing.code;
  const description = input.description !== undefined ? input.description.trim() : existing.description;
  const isActive = input.isActive !== undefined ? input.isActive : Boolean(existing.isActive);

  if (isActive && (!existing.isActive || (input.name !== undefined && name.toLowerCase() !== existing.name.toLowerCase()))) {
    const duplicate = await context.env.DB.prepare(
      "SELECT id FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? AND is_active = 1 LIMIT 1"
    ).bind(name, departmentId).first();
    if (duplicate) {
      throw new ApiError(409, "DEPARTMENT_NAME_EXISTS", "A department with this name already exists");
    }
  }

  if (isActive && (!existing.isActive || code.toLowerCase() !== existing.code.toLowerCase())) {
    const duplicate = await context.env.DB.prepare(
      "SELECT id FROM departments WHERE LOWER(TRIM(code)) = LOWER(TRIM(?)) AND id != ? AND is_active = 1 LIMIT 1"
    ).bind(code, departmentId).first();
    if (duplicate) {
      throw new ApiError(409, "DEPARTMENT_CODE_EXISTS", "A department with this code already exists");
    }
  }

  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "UPDATE departments SET name = ?, code = ?, description = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).bind(name, code, description, isActive ? 1 : 0, departmentId),
  ];

  if (input.name !== undefined && name !== existing.name) {
    statements.push(
      context.env.DB.prepare(
        "UPDATE users SET department = ?, updated_at = CURRENT_TIMESTAMP WHERE department_id = ?"
      ).bind(name, departmentId)
    );
  }

  if (input.stageTemplateIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM stage_template_departments WHERE department_id = ?").bind(departmentId)
    );
    for (const stageId of input.stageTemplateIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO stage_template_departments (stage_template_id, department_id) VALUES (?, ?)"
        ).bind(stageId, departmentId)
      );
    }
  }

  if (input.subStageTemplateIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM sub_stage_template_departments WHERE department_id = ?").bind(departmentId)
    );
    for (const subStageId of input.subStageTemplateIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO sub_stage_template_departments (sub_stage_template_id, department_id) VALUES (?, ?)"
        ).bind(subStageId, departmentId)
      );
    }
  }

  await context.env.DB.batch(statements);

  const action = input.isActive !== undefined && input.isActive !== Boolean(existing.isActive)
    ? (isActive ? "DEPARTMENT_ACTIVATED" : "DEPARTMENT_DEACTIVATED")
    : "DEPARTMENT_UPDATED";

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action,
    targetType: "DEPARTMENT",
    targetId: departmentId,
    context: { name, code, isActive },
  });

  return context.json({
    id: departmentId,
    name,
    code,
    description,
    isActive,
    stageTemplateIds: input.stageTemplateIds,
    subStageTemplateIds: input.subStageTemplateIds,
  });
});

adminRoutes.get("/employees", requireAnyModule("user_management", "projects"), requirePermission("users.read"), async (context) => {
  const actor = context.get("user");
  if ((actor.modules?.includes("workspace_access_explicit") || actor.modules?.includes("clients")) &&
      !hasModulePermission(actor, "user_management")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "Employees access is required.");
  }
  const [employeesRes, stageAssignments] = await Promise.all([
    context.env.DB.prepare(
      "SELECT e.id, u.id userId, e.employee_code employeeCode, u.display_name fullName, u.email, u.address, u.emergency_contact_number emergencyContactNumber, u.bank_account_number bankAccountNumber, u.bank_name bankName, u.bank_ifsc_code bankIfscCode, u.bank_branch_name bankBranchName, e.contact_number contactNumber, e.designation, e.salary_paise salaryPaise, e.joining_date joiningDate, e.employment_status employmentStatus, e.assigned_shift_id assignedShiftId, u.role, COALESCE(d.name, u.department) department, u.department_id departmentId, d.code departmentCode, d.is_active departmentIsActive, u.is_active isActive, u.last_successful_login_at lastSuccessfulLoginAt, u.avatar_url avatarUrl FROM employees e JOIN users u ON u.id = e.user_id LEFT JOIN departments d ON d.id = u.department_id WHERE e.employment_status = 'ACTIVE' AND u.is_active = 1 AND u.role NOT IN ('OWNER','SUPER_ADMIN') ORDER BY u.display_name",
    ).all(),
    context.env.DB.prepare(
      "SELECT employee_id employeeId, stage_template_id stageTemplateId, sub_stage_template_id subStageTemplateId FROM employee_stage_assignments",
    ).all<{ employeeId: string; stageTemplateId: string; subStageTemplateId: string | null }>(),
  ]);

  const stagesByEmployee = new Map<string, string[]>();
  for (const sa of stageAssignments.results ?? []) {
    if (!stagesByEmployee.has(sa.employeeId)) stagesByEmployee.set(sa.employeeId, []);
    stagesByEmployee.get(sa.employeeId)!.push(sa.stageTemplateId);
  }

  return context.json({
    items: (employeesRes.results ?? []).map((row: any) => ({
      ...row,
      stageTemplateIds: stagesByEmployee.get(row.id) ?? [],
    })),
  });
});

adminRoutes.get("/employees/:employeeId/stages", requireModule("user_management"), requirePermission("users.read"), async (context) => {
  const employeeId = context.req.param("employeeId");
  const employee = await context.env.DB.prepare(
    "SELECT id, department_id departmentId FROM employees WHERE id = ?",
  ).bind(employeeId).first<{ id: string; departmentId: string | null }>();
  if (!employee) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");
  }

  const [assigned, deptStages] = await Promise.all([
    context.env.DB.prepare(
      "SELECT id, stage_template_id stageTemplateId, sub_stage_template_id subStageTemplateId FROM employee_stage_assignments WHERE employee_id = ?",
    ).bind(employeeId).all<any>(),
    employee.departmentId
      ? context.env.DB.prepare(
        "SELECT stage_template_id stageTemplateId FROM stage_template_departments WHERE department_id = ?",
      ).bind(employee.departmentId).all<{ stageTemplateId: string }>()
      : Promise.resolve({ results: [] }),
  ]);

  return context.json({
    employeeId,
    assignedStages: assigned.results ?? [],
    assignedStageTemplateIds: (assigned.results ?? []).map((r: any) => r.stageTemplateId),
    assignedSubStageTemplateIds: (assigned.results ?? []).filter((r: any) => r.subStageTemplateId).map((r: any) => r.subStageTemplateId),
    departmentStageTemplateIds: (deptStages.results ?? []).map((r: any) => r.stageTemplateId),
  });
});

adminRoutes.put("/employees/:employeeId/stages", requireModule("user_management"), requirePermission("users.update"), async (context) => {
  const employeeId = context.req.param("employeeId");
  const db = context.env.DB;
  const employee = await db.prepare(`SELECT e.id, e.department_id departmentId, u.department_id userDepartmentId, u.department
    FROM employees e JOIN users u ON e.user_id = u.id WHERE e.id = ?`).bind(employeeId)
    .first<{ id: string; departmentId: string | null; userDepartmentId: string | null; department: string | null }>();
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");
  if (await requiresEmployeeDepartmentSelection(db, employee.department, employee.userDepartmentId, employee.departmentId)) {
    throw new ApiError(422, "EMPLOYEE_DEPARTMENT_SELECTION_REQUIRED", "Select one department before saving this employee.");
  }

  const input = await context.req.json<{ stageTemplateIds?: string[]; subStageTemplateIds?: string[]; additionalStageIds?: string[] }>();
  const departmentId = employee.departmentId ?? employee.userDepartmentId ??
    (employee.department ? (await findDepartmentByName(db, employee.department))?.id : null) ?? null;
  const stageAssignments = await prepareEmployeeStageAssignments(db, employeeId, departmentId, input);
  await db.batch([
    db.prepare("DELETE FROM employee_stage_assignments WHERE employee_id = ?").bind(employeeId),
    ...stageAssignments,
  ]);

  return context.json({
    employeeId,
    stageTemplateIds: [...new Set([...(input.stageTemplateIds ?? []), ...(input.additionalStageIds ?? [])])],
    subStageTemplateIds: input.subStageTemplateIds ?? [],
  });
});

async function checkEmployeeDependencies(db: D1Database, employeeId?: string | null, userId?: string | null): Promise<number> {
  const tableRows = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (" +
      "'employee_attendance_records', 'standard_employee_attendance', 'employee_attendance_gps_attempts', 'employee_attendance_history', " +
      "'payroll_attendance', 'payroll_entries', 'payroll_payments', 'employee_payroll_config', " +
      "'financial_accounts', 'client_payment_submissions', 'employee_fund_requests', " +
      "'daily_task_updates', 'daily_site_reports', 'ledger_entries', 'expenses', 'employee_payments', " +
      "'reimbursement_claims', 'reimbursement_payments', 'payment_requests', " +
      "'fund_transfers', 'leave_requests', 'employee_tracking_sessions', 'project_tasks', " +
      "'construction_stage_evidence', 'activity_logs', 'projects', 'materials'" +
    ")"
  ).all<{ name: string }>();
  const tables = new Set((tableRows.results || []).map((r: any) => r.name));

  let totalDeps = 0;

  if (employeeId) {
    if (tables.has("standard_employee_attendance")) {
      const count = await db.prepare("SELECT COUNT(*) FROM standard_employee_attendance WHERE employee_id = ?")
        .bind(employeeId).first<number>("COUNT(*)");
      totalDeps += count ?? 0;
    }
    if (tables.has("employee_attendance_records")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM employee_attendance_records WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("employee_attendance_gps_attempts")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM employee_attendance_gps_attempts WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("employee_attendance_history")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM employee_attendance_history WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("payroll_attendance")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM payroll_attendance WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("payroll_entries")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM payroll_entries WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("payroll_payments")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM payroll_payments WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("financial_accounts")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM financial_accounts WHERE holder_employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("client_payment_submissions")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM client_payment_submissions WHERE intended_recipient_employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("employee_fund_requests")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM employee_fund_requests WHERE requester_employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("employee_payments")) {
      const paymentCount = await db.prepare(
        "SELECT COUNT(*) AS c FROM employee_payments WHERE employee_id = ?",
      ).bind(employeeId).first<{ c: number }>();
      totalDeps += Number(paymentCount?.c ?? 0);
    }
    if (tables.has("daily_task_updates")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM daily_task_updates WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("leave_requests")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM leave_requests WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("employee_tracking_sessions")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM employee_tracking_sessions WHERE employee_id = ?").bind(employeeId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
  }

  if (userId) {
    if (tables.has("client_payment_submissions")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM client_payment_submissions WHERE submitted_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("ledger_entries")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM ledger_entries WHERE created_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("expenses")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM expenses WHERE created_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("reimbursement_claims")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM reimbursement_claims WHERE submitted_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("reimbursement_payments")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM reimbursement_payments WHERE disbursed_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("payment_requests")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM payment_requests WHERE requester_user_id = ? OR decided_by = ?").bind(userId, userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("fund_transfers")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM fund_transfers WHERE initiated_by = ? OR decided_by = ?").bind(userId, userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("daily_site_reports")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM daily_site_reports WHERE created_by = ? OR reviewed_by = ?").bind(userId, userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("project_tasks")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM project_tasks WHERE created_by = ? OR completed_by = ?").bind(userId, userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("construction_stage_evidence")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM construction_stage_evidence WHERE uploaded_by = ? OR approved_by = ?").bind(userId, userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("activity_logs")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM activity_logs WHERE actor_id = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("projects")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM projects WHERE created_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
    if (tables.has("materials")) {
      try {
        const r = await db.prepare("SELECT COUNT(*) as c FROM materials WHERE created_by = ?").bind(userId).first<{ c: number }>();
        totalDeps += Number(r?.c || 0);
      } catch {}
    }
  }

  return totalDeps;
}

async function purgeEmployeeAndUser(db: D1Database, employeeId?: string | null, userId?: string | null): Promise<void> {
  const tableRows = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (" +
      "'project_employee_assignments', 'employee_stage_assignments', 'project_task_assignments', " +
      "'employee_leave_balances', 'employee_payroll_config', 'employee_payroll_config_history', " +
      "'notifications', 'sessions', 'password_reset_tokens', 'user_module_permissions', 'security_audit_logs', " +
      "'employees', 'users'" +
    ")"
  ).all<{ name: string }>();
  const tables = new Set((tableRows.results || []).map((r: any) => r.name));

  const stmts: any[] = [];

  if (userId) {
    if (tables.has("sessions")) stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId));
    if (tables.has("password_reset_tokens")) stmts.push(db.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").bind(userId));
    if (tables.has("user_module_permissions")) stmts.push(db.prepare("DELETE FROM user_module_permissions WHERE user_id = ?").bind(userId));
    if (tables.has("notifications")) stmts.push(db.prepare("DELETE FROM notifications WHERE user_id = ?").bind(userId));
    if (tables.has("security_audit_logs")) stmts.push(db.prepare("UPDATE security_audit_logs SET actor_id = NULL WHERE actor_id = ?").bind(userId));
  }

  if (employeeId) {
    if (tables.has("project_employee_assignments")) stmts.push(db.prepare("DELETE FROM project_employee_assignments WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employee_stage_assignments")) stmts.push(db.prepare("DELETE FROM employee_stage_assignments WHERE employee_id = ?").bind(employeeId));
    if (tables.has("project_task_assignments")) stmts.push(db.prepare("DELETE FROM project_task_assignments WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employee_leave_balances")) stmts.push(db.prepare("DELETE FROM employee_leave_balances WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employee_payroll_config_history")) stmts.push(db.prepare("DELETE FROM employee_payroll_config_history WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employee_payroll_config")) stmts.push(db.prepare("DELETE FROM employee_payroll_config WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employees")) stmts.push(db.prepare("DELETE FROM employees WHERE id = ?").bind(employeeId));
  }

  if (userId && tables.has("users")) {
    stmts.push(db.prepare("DELETE FROM users WHERE id = ?").bind(userId));
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

async function archiveInactiveEmployee(
  db: D1Database,
  employeeId?: string | null,
  userId?: string | null,
  archiveSuffix?: string,
  codeSuffix?: string
): Promise<void> {
  const tableRows = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('project_employee_assignments', 'employee_stage_assignments', 'sessions', 'password_reset_tokens', 'user_module_permissions', 'employees', 'users')"
  ).all<{ name: string }>();
  const tables = new Set((tableRows.results || []).map((r: any) => r.name));

  const suffix = archiveSuffix || `_deleted_${((employeeId || userId) ?? "rec").slice(0, 8)}_${Date.now()}`;
  const cSuffix = codeSuffix || `-DEL-${((employeeId || userId) ?? "rec").slice(0, 4)}_${Date.now().toString().slice(-4)}`;

  const stmts: any[] = [];

  if (userId) {
    if (tables.has("sessions")) stmts.push(db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId));
    if (tables.has("password_reset_tokens")) stmts.push(db.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").bind(userId));
    if (tables.has("user_module_permissions")) stmts.push(db.prepare("DELETE FROM user_module_permissions WHERE user_id = ?").bind(userId));
    if (tables.has("users")) {
      stmts.push(db.prepare("UPDATE users SET email = email || ?, is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(suffix, userId));
    }
  }

  if (employeeId) {
    if (tables.has("project_employee_assignments")) stmts.push(db.prepare("DELETE FROM project_employee_assignments WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employee_stage_assignments")) stmts.push(db.prepare("DELETE FROM employee_stage_assignments WHERE employee_id = ?").bind(employeeId));
    if (tables.has("employees")) {
      stmts.push(db.prepare("UPDATE employees SET email = email || ?, employee_code = employee_code || ?, employment_status = 'INACTIVE', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(suffix, cSuffix, employeeId));
    }
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

async function prepareEmailAndCodeForNewUser(
  db: D1Database,
  email: string,
  fullName: string,
  desiredEmployeeCode?: string | null
): Promise<{ employeeCode: string }> {
  // 1. Check if email belongs to any active user or client
  const activeUser = await db.prepare(
    "SELECT id, role FROM users WHERE LOWER(email) = LOWER(?) AND is_active = 1 LIMIT 1"
  ).bind(email).first<{ id: string; role: string }>();

  if (activeUser) {
    throw new ApiError(409, "USER_ALREADY_EXISTS", "Email or employee ID is already in use");
  }

  const activeClient = await db.prepare(
    "SELECT c.id FROM clients c JOIN users u ON u.id = c.user_id WHERE (LOWER(c.email) = LOWER(?) OR LOWER(u.email) = LOWER(?)) AND u.is_active = 1 LIMIT 1"
  ).bind(email, email).first();

  if (activeClient) {
    throw new ApiError(409, "USER_ALREADY_EXISTS", "Email or employee ID is already in use");
  }

  // 2. Check if desiredEmployeeCode belongs to an ACTIVE employee
  if (desiredEmployeeCode) {
    const activeCodeConflict = await db.prepare(
      "SELECT e.id FROM employees e JOIN users u ON u.id = e.user_id WHERE e.employee_code = ? AND e.employment_status = 'ACTIVE' AND u.is_active = 1 LIMIT 1"
    ).bind(desiredEmployeeCode.toUpperCase()).first();
    if (activeCodeConflict) {
      throw new ApiError(409, "USER_ALREADY_EXISTS", "Email or employee ID is already in use");
    }
  }

  // 3. Handle existing inactive/deleted records that have this email
  const inactiveUsers = await db.prepare(
    "SELECT u.id as userId, u.role, e.id as employeeId, e.employee_code as employeeCode FROM users u LEFT JOIN employees e ON e.user_id = u.id WHERE LOWER(u.email) = LOWER(?)"
  ).bind(email).all<{ userId: string; role: string; employeeId: string | null; employeeCode: string | null }>();

  for (const row of inactiveUsers.results ?? []) {
    if (isAdministrativeRole(row.role as UserRole)) {
      throw new ApiError(409, "USER_ALREADY_EXISTS", "Email or employee ID is already in use");
    }
    const deps = await checkEmployeeDependencies(db, row.employeeId, row.userId);
    if (deps === 0) {
      await purgeEmployeeAndUser(db, row.employeeId, row.userId);
    } else {
      await archiveInactiveEmployee(db, row.employeeId, row.userId);
    }
  }

  const inactiveEmployees = await db.prepare(
    "SELECT id as employeeId, user_id as userId, employee_code as employeeCode FROM employees WHERE LOWER(email) = LOWER(?)"
  ).bind(email).all<{ employeeId: string; userId: string | null; employeeCode: string }>();

  for (const row of inactiveEmployees.results ?? []) {
    const deps = await checkEmployeeDependencies(db, row.employeeId, row.userId);
    if (deps === 0) {
      await purgeEmployeeAndUser(db, row.employeeId, row.userId);
    } else {
      await archiveInactiveEmployee(db, row.employeeId, row.userId);
    }
  }

  // 4. Handle desiredEmployeeCode if it conflicts with inactive records
  let finalEmployeeCode = desiredEmployeeCode ? desiredEmployeeCode.toUpperCase() : null;
  if (finalEmployeeCode) {
    const inactiveCodeMatch = await db.prepare(
      "SELECT id as employeeId, user_id as userId FROM employees WHERE employee_code = ?"
    ).bind(finalEmployeeCode).all<{ employeeId: string; userId: string | null }>();

    for (const row of inactiveCodeMatch.results ?? []) {
      const deps = await checkEmployeeDependencies(db, row.employeeId, row.userId);
      if (deps === 0) {
        await purgeEmployeeAndUser(db, row.employeeId, row.userId);
      } else {
        await archiveInactiveEmployee(db, row.employeeId, row.userId);
      }
    }
  } else {
    // Generate valid unique employee ID
    finalEmployeeCode = makeCode("TAV-E", fullName, crypto.randomUUID());
    let attempts = 0;
    while (attempts < 5) {
      const codeExists = await db.prepare("SELECT 1 FROM employees WHERE employee_code = ? LIMIT 1").bind(finalEmployeeCode).first();
      if (!codeExists) break;
      finalEmployeeCode = makeCode("TAV-E", fullName, crypto.randomUUID());
      attempts++;
    }
  }

  return { employeeCode: finalEmployeeCode };
}

adminRoutes.get("/attendance-configuration", requireModule("user_management"), requireAnyPermission("users.create", "users.update"), async (context) => {
  if (!canManageAttendanceSettings(context.get("user"))) {
    throw new ApiError(403, "FORBIDDEN", "Permission required to manage employee attendance assignments.");
  }
  const employeeId = context.req.query("employeeId")?.trim();
  const plan = await getActivePlan(context);
  if (!plan.valid || !plan.features.includes("employee_attendance_automation")) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Attendance configuration requires the Business plan.");
  }
  if (employeeId && !await context.env.DB.prepare("SELECT 1 FROM employees WHERE id = ?").bind(employeeId).first()) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  }
  return context.json(await loadEmployeeAttendanceConfiguration(context.env.DB, plan, employeeId));
});

type EmployeeDepartmentInput = {
  department?: string | null;
  departmentId?: string | null;
  departmentIds?: string[];
};

function hasDepartmentList(name: string | null | undefined) {
  return (name?.split(",").filter((part) => part.trim()).length ?? 0) > 1;
}

async function findDepartmentByName(db: D1Database, name: string) {
  return db.prepare("SELECT id, name, is_active isActive FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1")
    .bind(name).first<{ id: string; name: string; isActive: number }>();
}

async function requiresEmployeeDepartmentSelection(
  db: D1Database, name: string | null, id: string | null, employeeDepartmentId: string | null,
) {
  if (id && employeeDepartmentId && id !== employeeDepartmentId) return true;
  if (!name || !hasDepartmentList(name)) return false;
  // A registered department name can itself contain commas.
  const match = await findDepartmentByName(db, name);
  const assignedId = id ?? employeeDepartmentId;
  return !match || (assignedId !== null && match.id !== assignedId);
}

async function resolveEmployeeDepartment(db: D1Database, input: EmployeeDepartmentInput) {
  const ids = input.departmentIds;
  if (ids && (ids.length > 1 || (input.departmentId !== undefined && input.departmentId !== (ids[0] ?? null)))) {
    throw new ApiError(422, "MULTIPLE_EMPLOYEE_DEPARTMENTS", "Select only one department for this employee.");
  }

  const id = ids ? (ids[0] ?? null) : input.departmentId;
  const name = input.department ?? null;
  const department = id
    ? await db.prepare("SELECT id, name, is_active isActive FROM departments WHERE id = ?")
      .bind(id).first<{ id: string; name: string; isActive: number }>()
    : id === undefined && name ? await findDepartmentByName(db, name) : null;
  if (id && !department) throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "The selected department does not exist.");
  if (department && (!department.isActive || department.name.includes("[Archived") || department.name.includes("[Deleted"))) {
    throw new ApiError(400, "DEPARTMENT_INACTIVE", "The selected department is inactive and cannot be assigned.");
  }
  if (hasDepartmentList(name) && name?.trim().toLowerCase() !== department?.name.trim().toLowerCase()) {
    throw new ApiError(422, "MULTIPLE_EMPLOYEE_DEPARTMENTS", "Select only one department for this employee.");
  }
  if (department) return { id: department.id, name: department.name };
  return { id: null, name: id === undefined ? name : null };
}

const employeeDepartmentStagesSql = `SELECT s.id stageId, sub.id subStageId
  FROM stage_templates s
  LEFT JOIN sub_stage_templates sub ON sub.master_stage_id = s.id AND sub.is_active = 1
    AND instr(sub.name, '[Archived') = 0 AND instr(sub.name, '[Deleted') = 0
    AND (
      EXISTS (SELECT 1 FROM sub_stage_template_departments m WHERE m.sub_stage_template_id = sub.id AND m.department_id = ?1)
      OR ((sub.department_id IS NULL OR sub.department_id = ?1) AND NOT EXISTS (
        SELECT 1 FROM sub_stage_template_departments m JOIN departments d ON d.id = m.department_id AND d.is_active = 1
        WHERE m.sub_stage_template_id = sub.id
      ))
    )
  WHERE s.is_active = 1 AND instr(s.name, '[Archived') = 0 AND instr(s.name, '[Deleted') = 0
    AND (
      EXISTS (SELECT 1 FROM stage_template_departments m WHERE m.stage_template_id = s.id AND m.department_id = ?1)
      OR (s.department_id = ?1 AND NOT EXISTS (
        SELECT 1 FROM stage_template_departments m JOIN departments d ON d.id = m.department_id AND d.is_active = 1
        WHERE m.stage_template_id = s.id
      ))
    )`;

async function prepareEmployeeStageAssignments(
  db: D1Database, employeeId: string, departmentId: string | null,
  input: { stageTemplateIds?: string[]; additionalStageIds?: string[]; subStageTemplateIds?: string[] },
) {
  const stages = new Set([...(input.stageTemplateIds ?? []), ...(input.additionalStageIds ?? [])]);
  const subStages = new Set(input.subStageTemplateIds ?? []);
  if (!stages.size && !subStages.size) return [];

  const { results } = await db.prepare(employeeDepartmentStagesSql).bind(departmentId)
    .all<{ stageId: string; subStageId: string | null }>();
  const allowedStages = new Set(results.map(({ stageId }) => stageId));
  const parentBySubStage = new Map(results.filter(({ subStageId }) => subStageId).map(({ stageId, subStageId }) => [subStageId, stageId]));
  if ([...stages].some((id) => !allowedStages.has(id)) || [...subStages].some((id) => !parentBySubStage.has(id))) {
    throw new ApiError(400, "INVALID_STAGE_ASSIGNMENT", "Submitted stage assignments must belong to the selected active department.");
  }

  const insert = (stageId: string, subStageId: string | null) => db.prepare(
    "INSERT OR IGNORE INTO employee_stage_assignments (id, employee_id, stage_template_id, sub_stage_template_id) VALUES (?, ?, ?, ?)",
  ).bind(crypto.randomUUID(), employeeId, stageId, subStageId);
  return [
    ...Array.from(stages, (id) => insert(id, null)),
    ...Array.from(subStages, (id) => insert(parentBySubStage.get(id)!, id)),
  ];
}

async function assertProjectStageAssignmentsRemainEligible(
  db: D1Database,
  employeeId: string,
  stageIds: Set<string>,
  subStageIds: Set<string>,
) {
  const rows = await db.prepare(`
    SELECT p.name projectName, ps.name_snapshot stageName, pss.name_snapshot subStageName,
           ps.stage_template_id stageTemplateId, pss.sub_stage_template_id subStageTemplateId
    FROM project_stage_employee_assignments psa
    JOIN projects p ON p.id=psa.project_id AND p.stage_assignment_mode='EXPLICIT'
    JOIN project_stages ps ON ps.id=psa.project_stage_id
    LEFT JOIN project_sub_stages pss ON pss.id=psa.project_sub_stage_id
    WHERE psa.employee_id=? AND psa.removed_at IS NULL
      AND ps.status NOT IN ('COMPLETED','SKIPPED')
  `).bind(employeeId).all<{ projectName: string; stageName: string; subStageName: string | null; stageTemplateId: string; subStageTemplateId: string | null }>();
  const invalid = (rows.results ?? []).find((row) =>
    !stageIds.has(row.stageTemplateId) || (row.subStageTemplateId !== null && !subStageIds.has(row.subStageTemplateId)),
  );
  if (invalid) {
    throw new ApiError(409, "EMPLOYEE_STAGE_ASSIGNMENT_CONFLICT", `Cannot remove this eligibility while ${invalid.projectName} still assigns the employee to ${invalid.subStageName || invalid.stageName}.`);
  }
}

function requireMonthlySalary(salaryPaise: number | null | undefined): number {
  if (salaryPaise == null || !Number.isSafeInteger(salaryPaise) || salaryPaise <= 0) {
    throw new ApiError(422, "INVALID_MONTHLY_SALARY", "Enter a monthly salary greater than zero.");
  }
  return salaryPaise;
}

adminRoutes.post("/employees", requireModule("user_management"), requirePermission("users.create"), async (context) => {
  const input = await parseJson(context, employeeInputSchema);
  const salaryPaise = requireMonthlySalary(input.salaryPaise);
  const id = crypto.randomUUID();
  const userId = crypto.randomUUID();
  if (input.role === "ADMIN" && !canAssignRole(context.get("user").role, input.role)) {
    throw new ApiError(403, "ROLE_ASSIGNMENT_FORBIDDEN", "Only an Owner or Super Admin can assign the Admin role.");
  }
  const assignedRole: UserRole = input.role ?? "EMPLOYEE";
  const planInfo = await getActivePlan(context);
  const attendance = await prepareEmployeeAttendanceConfiguration(context.env.DB, planInfo, context.get("user"), id, input.attendanceConfiguration);
  const email = input.email.toLowerCase();
  const { id: departmentId, name: departmentName } = await resolveEmployeeDepartment(context.env.DB, input);
  const stageAssignments = await prepareEmployeeStageAssignments(context.env.DB, id, departmentId, input);
  const { employeeCode } = await prepareEmailAndCodeForNewUser(
    context.env.DB,
    email,
    input.fullName,
    input.employeeCode
  );

  const explicitPassword = Boolean(input.password);
  const password = input.password || (assignedRole === "ADMIN" ? generateTemporaryPassword() : email);
  const isPermanent = input.isPermanent !== undefined
    ? Boolean(input.isPermanent)
    : (input.mustChangePassword !== undefined
        ? !input.mustChangePassword
        : true);
  const passwordHash = await hashPassword(password);
  const mustChangePassword = input.mustChangePassword !== undefined ? (input.mustChangePassword ? 1 : 0) : (isPermanent ? 0 : 1);
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, department, department_id, address, emergency_contact_number, bank_account_number, bank_name, bank_ifsc_code, bank_branch_name, must_change_password) VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      userId,
      email,
      passwordHash,
      assignedRole,
      input.fullName,
      departmentName,
      departmentId,
      input.address ?? null,
      input.emergencyContactNumber ?? null,
      input.bankAccountNumber ?? null,
      input.bankName ?? null,
      input.bankIfscCode ?? null,
      input.bankBranchName ?? null,
      mustChangePassword,
    ),
    context.env.DB.prepare(
      "INSERT INTO employees (id, employee_code, user_id, department_id, full_name, email, contact_number, designation, salary_paise, joining_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      id,
      employeeCode,
      userId,
      departmentId,
      input.fullName,
      email,
      input.contactNumber,
      input.designation,
      salaryPaise,
      input.joiningDate,
    ),
  ];

  statements.push(...stageAssignments);

  if (input.bankAccountHolderName) {
    statements.push(context.env.DB.prepare("UPDATE users SET bank_account_holder_name=? WHERE id=?")
      .bind(input.bankAccountHolderName, userId));
  }
  await context.env.DB.batch([...statements, ...attendance]);
  await writeSecurityAudit(context, { actorId: context.get("user").id, action: "USER_CREATED", targetType: "USER", targetId: userId, context: { role: assignedRole } });
  return context.json({ id, temporaryPassword: password, password, isPermanent: true }, 201);
});

adminRoutes.patch("/employees/:employeeId/status", requireModule("user_management"), requirePermission("users.disable"), async (context) => {
  const employeeId = context.req.param("employeeId");
  const input = await parseJson(context, employeeStatusSchema);
  const employee = await context.env.DB.prepare(
    "SELECT e.user_id userId, e.employment_status employmentStatus FROM employees e JOIN users u ON u.id=e.user_id WHERE e.id=? AND u.role NOT IN ('OWNER','SUPER_ADMIN')",
  )
    .bind(employeeId)
    .first<{ userId: string; employmentStatus: string }>();
  if (!employee) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");
  }
  if (input.employmentStatus === "INACTIVE") {
    const assignment = await context.env.DB.prepare(`
      SELECT p.name projectName, ps.name_snapshot stageName
      FROM project_stage_employee_assignments psa
      JOIN projects p ON p.id=psa.project_id AND p.stage_assignment_mode='EXPLICIT'
      JOIN project_stages ps ON ps.id=psa.project_stage_id
      WHERE psa.employee_id=? AND psa.removed_at IS NULL AND ps.status NOT IN ('COMPLETED','SKIPPED') LIMIT 1
    `).bind(employeeId).first<{ projectName: string; stageName: string }>();
    if (assignment) throw new ApiError(409, "EMPLOYEE_STAGE_ASSIGNMENT_CONFLICT", `Complete or reassign ${assignment.stageName} in ${assignment.projectName} before deactivating this employee.`);
  }
  await context.env.DB.batch([
    context.env.DB.prepare(
      "UPDATE employees SET employment_status = ? WHERE id = ?",
    ).bind(input.employmentStatus, employeeId),
    context.env.DB.prepare(
      "UPDATE users SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(input.employmentStatus === "ACTIVE" ? 1 : 0, employee.userId),
    ...(input.employmentStatus === "INACTIVE" ? [context.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(employee.userId)] : []),
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json) VALUES (?, ?, 'EMPLOYEE_STATUS_CHANGED', 'EMPLOYEE', ?, ?, ?)",
    ).bind(
      crypto.randomUUID(),
      context.get("user").id,
      employeeId,
      JSON.stringify({ employmentStatus: employee.employmentStatus }),
      JSON.stringify({ employmentStatus: input.employmentStatus }),
    ),
  ]);
  await writeSecurityAudit(context, { actorId: context.get("user").id, action: input.employmentStatus === "ACTIVE" ? "USER_ENABLED" : "USER_DISABLED", targetType: "USER", targetId: employee.userId });
  return context.json({
    id: employeeId,
    employmentStatus: input.employmentStatus,
  });
});

adminRoutes.get("/stage-templates", requireAnyModule("manage_stages", "user_management", "projects"), requireAnyPermission("settings.manage", "users.read", "users.create", "projects.create"), async (context) => {
  const [stages, subStages, masterDepts, subDepts] = await Promise.all([
    context.env.DB.prepare(
      `SELECT st.id, st.name, st.code, st.description, st.default_order defaultOrder, st.is_active isActive,
              st.department_id departmentId, d.name departmentName
       FROM stage_templates st
       LEFT JOIN departments d ON d.id = st.department_id
       ORDER BY st.default_order, st.name`,
    ).all<any>(),
    context.env.DB.prepare(
      `SELECT sst.id, sst.master_stage_id masterStageId, sst.name, sst.code, sst.description,
              sst.default_order defaultOrder, sst.is_active isActive,
              sst.department_id departmentId, d.name departmentName
       FROM sub_stage_templates sst
       LEFT JOIN departments d ON d.id = sst.department_id
       ORDER BY sst.default_order, sst.name`,
    ).all<any>(),
    context.env.DB.prepare(
      `SELECT std.stage_template_id stageTemplateId, d.id departmentId, d.name departmentName, d.code departmentCode
       FROM stage_template_departments std
       JOIN departments d ON d.id = std.department_id AND d.is_active = 1`,
    ).all<any>(),
    context.env.DB.prepare(
      `SELECT sstd.sub_stage_template_id subStageTemplateId, d.id departmentId, d.name departmentName, d.code departmentCode
       FROM sub_stage_template_departments sstd
       JOIN departments d ON d.id = sstd.department_id AND d.is_active = 1`,
    ).all<any>(),
  ]);

  const masterDeptsByStage = new Map<string, any[]>();
  for (const row of masterDepts.results ?? []) {
    if (!masterDeptsByStage.has(row.stageTemplateId)) masterDeptsByStage.set(row.stageTemplateId, []);
    masterDeptsByStage.get(row.stageTemplateId)!.push({ id: row.departmentId, name: row.departmentName, code: row.departmentCode });
  }

  const subDeptsByStage = new Map<string, any[]>();
  for (const row of subDepts.results ?? []) {
    if (!subDeptsByStage.has(row.subStageTemplateId)) subDeptsByStage.set(row.subStageTemplateId, []);
    subDeptsByStage.get(row.subStageTemplateId)!.push({ id: row.departmentId, name: row.departmentName, code: row.departmentCode });
  }

  const subStagesByMaster = new Map<string, any[]>();
  for (const sub of subStages.results ?? []) {
    if (!subStagesByMaster.has(sub.masterStageId)) {
      subStagesByMaster.set(sub.masterStageId, []);
    }
    const depts = subDeptsByStage.get(sub.id) ?? [];
    subStagesByMaster.get(sub.masterStageId)!.push({
      ...sub,
      isActive: Boolean(sub.isActive),
      departmentIds: depts.map((d: any) => d.id),
      departments: depts,
    });
  }

  const items = (stages.results ?? []).map((stage) => {
    const depts = masterDeptsByStage.get(stage.id) ?? [];
    return {
      ...stage,
      isActive: Boolean(stage.isActive),
      departmentIds: depts.map((d: any) => d.id),
      departments: depts,
      subStages: subStagesByMaster.get(stage.id) ?? [],
    };
  });

  return context.json({ items });
});

adminRoutes.post("/stage-templates", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const input = await parseJson(context, stageTemplateInputSchema);
  const deptIds = input.departmentIds && input.departmentIds.length > 0
    ? input.departmentIds
    : (input.departmentId ? [input.departmentId] : []);

  if (deptIds.length > 0) {
    const placeholders = deptIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders}) AND is_active = 1`,
    ).bind(...deptIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== deptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more active departments not found");
    }
  }

  const id = crypto.randomUUID();
  const primaryDeptId = deptIds[0] ?? input.departmentId ?? null;
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "INSERT INTO stage_templates (id, name, code, description, default_order, department_id) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, input.name, input.code ?? "", input.description ?? "", input.defaultOrder, primaryDeptId),
  ];

  for (const dId of deptIds) {
    statements.push(
      context.env.DB.prepare(
        "INSERT OR IGNORE INTO stage_template_departments (stage_template_id, department_id) VALUES (?, ?)",
      ).bind(id, dId),
    );
  }

  await context.env.DB.batch(statements);

  return context.json({
    id,
    name: input.name,
    code: input.code ?? "",
    description: input.description ?? "",
    defaultOrder: input.defaultOrder,
    departmentId: primaryDeptId,
    departmentIds: deptIds,
    subStages: [],
  }, 201);
});

adminRoutes.patch("/stage-templates/:stageId", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const stageId = context.req.param("stageId");
  const input = await parseJson(context, stageTemplateUpdateSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, description, default_order defaultOrder, department_id departmentId FROM stage_templates WHERE id = ?",
  ).bind(stageId).first<any>();
  if (!existing) {
    throw new ApiError(404, "STAGE_TEMPLATE_NOT_FOUND", "Stage template not found");
  }

  const deptIds = input.departmentIds !== undefined
    ? input.departmentIds
    : (input.departmentId !== undefined ? (input.departmentId ? [input.departmentId] : []) : undefined);

  if (deptIds && deptIds.length > 0) {
    const placeholders = deptIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders})`,
    ).bind(...deptIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== deptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more departments not found");
    }
  }

  const newName = input.name !== undefined ? input.name : existing.name;
  const newCode = input.code !== undefined ? input.code : existing.code;
  const newDesc = input.description !== undefined ? input.description : existing.description;
  const newOrder = input.defaultOrder !== undefined ? input.defaultOrder : existing.defaultOrder;
  const newDeptId = deptIds !== undefined
    ? (deptIds[0] ?? null)
    : (input.departmentId !== undefined ? input.departmentId : existing.departmentId);

  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "UPDATE stage_templates SET name = ?, code = ?, description = ?, default_order = ?, department_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(newName, newCode, newDesc, newOrder, newDeptId, stageId),
  ];

  if (deptIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM stage_template_departments WHERE stage_template_id = ?").bind(stageId),
    );
    for (const dId of deptIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO stage_template_departments (stage_template_id, department_id) VALUES (?, ?)",
        ).bind(stageId, dId),
      );
    }
  }

  statements.push(
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json) VALUES (?, ?, 'STAGE_TEMPLATE_UPDATED', 'STAGE_TEMPLATE', ?, ?, ?)",
    ).bind(
      crypto.randomUUID(),
      context.get("user").id,
      stageId,
      JSON.stringify(existing),
      JSON.stringify({ name: newName, code: newCode, description: newDesc, defaultOrder: newOrder, departmentId: newDeptId, departmentIds: deptIds }),
    ),
  );

  await context.env.DB.batch(statements);

  return context.json({
    id: stageId,
    name: newName,
    code: newCode,
    description: newDesc,
    defaultOrder: newOrder,
    departmentId: newDeptId,
    departmentIds: deptIds,
  });
});

adminRoutes.patch("/stage-templates/:stageId/status", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const stageId = context.req.param("stageId");
  const input = await parseJson(context, stageTemplateStatusSchema);
  const existing = await context.env.DB.prepare(
    "SELECT is_active isActive FROM stage_templates WHERE id = ?",
  ).bind(stageId).first<{ isActive: number }>();
  if (!existing) {
    throw new ApiError(404, "STAGE_TEMPLATE_NOT_FOUND", "Stage template not found");
  }
  await context.env.DB.batch([
    context.env.DB.prepare(
      "UPDATE stage_templates SET is_active = ? WHERE id = ?",
    ).bind(input.isActive ? 1 : 0, stageId),
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json) VALUES (?, ?, 'STAGE_TEMPLATE_STATUS_CHANGED', 'STAGE_TEMPLATE', ?, ?, ?)",
    ).bind(
      crypto.randomUUID(),
      context.get("user").id,
      stageId,
      JSON.stringify({ isActive: Boolean(existing.isActive) }),
      JSON.stringify({ isActive: input.isActive }),
    ),
  ]);
  return context.json({ id: stageId, isActive: input.isActive });
});

adminRoutes.put("/stage-templates/reorder", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const input = await parseJson(context, stageReorderSchema);
  const statements = input.items.map((item) =>
    context.env.DB.prepare("UPDATE stage_templates SET default_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(item.defaultOrder, item.id),
  );
  await context.env.DB.batch(statements);
  return context.json({ success: true });
});

adminRoutes.post("/stage-templates/:stageId/sub-stages", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const stageId = context.req.param("stageId");
  const master = await context.env.DB.prepare("SELECT id FROM stage_templates WHERE id = ?").bind(stageId).first();
  if (!master) throw new ApiError(404, "STAGE_TEMPLATE_NOT_FOUND", "Master stage template not found");

  const input = await parseJson(context, subStageTemplateInputSchema);
  const deptIds = input.departmentIds && input.departmentIds.length > 0
    ? input.departmentIds
    : (input.departmentId ? [input.departmentId] : []);

  if (deptIds.length > 0) {
    const placeholders = deptIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders}) AND is_active = 1`,
    ).bind(...deptIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== deptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more active departments not found");
    }
  }

  const id = crypto.randomUUID();
  const primaryDeptId = deptIds[0] ?? input.departmentId ?? null;
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "INSERT INTO sub_stage_templates (id, master_stage_id, name, code, description, default_order, department_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, stageId, input.name, input.code ?? "", input.description ?? "", input.defaultOrder, primaryDeptId),
  ];

  for (const dId of deptIds) {
    statements.push(
      context.env.DB.prepare(
        "INSERT OR IGNORE INTO sub_stage_template_departments (sub_stage_template_id, department_id) VALUES (?, ?)",
      ).bind(id, dId),
    );
  }

  await context.env.DB.batch(statements);

  return context.json({
    id,
    masterStageId: stageId,
    name: input.name,
    code: input.code ?? "",
    description: input.description ?? "",
    defaultOrder: input.defaultOrder,
    departmentId: primaryDeptId,
    departmentIds: deptIds,
  }, 201);
});

adminRoutes.patch("/sub-stage-templates/:subStageId", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const subStageId = context.req.param("subStageId");
  const input = await parseJson(context, subStageTemplateUpdateSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, master_stage_id masterStageId, name, code, description, default_order defaultOrder, department_id departmentId FROM sub_stage_templates WHERE id = ?",
  ).bind(subStageId).first<any>();
  if (!existing) {
    throw new ApiError(404, "SUB_STAGE_TEMPLATE_NOT_FOUND", "Sub-stage template not found");
  }

  const deptIds = input.departmentIds !== undefined
    ? input.departmentIds
    : (input.departmentId !== undefined ? (input.departmentId ? [input.departmentId] : []) : undefined);

  if (deptIds && deptIds.length > 0) {
    const placeholders = deptIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders})`,
    ).bind(...deptIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== deptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more departments not found");
    }
  }

  const newName = input.name !== undefined ? input.name : existing.name;
  const newCode = input.code !== undefined ? input.code : existing.code;
  const newDesc = input.description !== undefined ? input.description : existing.description;
  const newOrder = input.defaultOrder !== undefined ? input.defaultOrder : existing.defaultOrder;
  const newDeptId = deptIds !== undefined
    ? (deptIds[0] ?? null)
    : (input.departmentId !== undefined ? input.departmentId : existing.departmentId);

  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "UPDATE sub_stage_templates SET name = ?, code = ?, description = ?, default_order = ?, department_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(newName, newCode, newDesc, newOrder, newDeptId, subStageId),
  ];

  if (deptIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM sub_stage_template_departments WHERE sub_stage_template_id = ?").bind(subStageId),
    );
    for (const dId of deptIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO sub_stage_template_departments (sub_stage_template_id, department_id) VALUES (?, ?)",
        ).bind(subStageId, dId),
      );
    }
  }

  await context.env.DB.batch(statements);

  return context.json({
    id: subStageId,
    name: newName,
    code: newCode,
    description: newDesc,
    defaultOrder: newOrder,
    departmentId: newDeptId,
    departmentIds: deptIds,
  });
});

adminRoutes.patch("/sub-stage-templates/:subStageId/status", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const subStageId = context.req.param("subStageId");
  const input = await parseJson(context, subStageTemplateStatusSchema);
  const existing = await context.env.DB.prepare(
    "SELECT is_active isActive FROM sub_stage_templates WHERE id = ?",
  ).bind(subStageId).first<{ isActive: number }>();
  if (!existing) {
    throw new ApiError(404, "SUB_STAGE_TEMPLATE_NOT_FOUND", "Sub-stage template not found");
  }
  await context.env.DB.prepare(
    "UPDATE sub_stage_templates SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  ).bind(input.isActive ? 1 : 0, subStageId).run();
  return context.json({ id: subStageId, isActive: input.isActive });
});

adminRoutes.put("/stage-templates/:stageId/sub-stages/reorder", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const stageId = context.req.param("stageId");
  const input = await parseJson(context, stageReorderSchema);
  const statements = input.items.map((item) =>
    context.env.DB.prepare(
      "UPDATE sub_stage_templates SET default_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND master_stage_id = ?",
    ).bind(item.defaultOrder, item.id, stageId),
  );
  await context.env.DB.batch(statements);
  return context.json({ success: true });
});

adminRoutes.get("/project-types", requireAnyModule("manage_stages", "user_management", "projects"), requirePermission("settings.manage"), async (context) => {
  const types = await context.env.DB.prepare(
    "SELECT id, name, code, description, is_active AS isActive FROM project_types ORDER BY name",
  ).all<any>();

  const stages = await context.env.DB.prepare(
    `SELECT pts.project_type_id AS projectTypeId, pts.default_order AS defaultOrder,
            st.id, st.name, st.code, st.description, st.is_active AS isActive
     FROM project_type_stages pts
     JOIN stage_templates st ON st.id = pts.stage_template_id
     ORDER BY pts.default_order, st.name`,
  ).all<any>();

  const stagesByType = new Map<string, any[]>();
  for (const s of stages.results ?? []) {
    if (!stagesByType.has(s.projectTypeId)) {
      stagesByType.set(s.projectTypeId, []);
    }
    stagesByType.get(s.projectTypeId)!.push({
      id: s.id,
      name: s.name,
      code: s.code,
      description: s.description,
      defaultOrder: s.defaultOrder,
      isActive: Boolean(s.isActive),
    });
  }

  const items = (types.results ?? []).map((t) => {
    const typeStages = stagesByType.get(t.id) ?? [];
    return {
      ...t,
      isActive: Boolean(t.isActive),
      stages: typeStages,
      stageTemplateIds: typeStages.map((s) => s.id),
    };
  });

  return context.json({ items });
});

adminRoutes.post("/project-types", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const input = await parseJson(context, projectTypeCreateSchema);
  const existingName = await context.env.DB.prepare(
    "SELECT id FROM project_types WHERE LOWER(name) = LOWER(?)",
  ).bind(input.name).first();
  if (existingName) {
    throw new ApiError(409, "PROJECT_TYPE_NAME_EXISTS", "A project type with this name already exists");
  }

  let code = input.code?.trim().toUpperCase();
  if (code) {
    const existingCode = await context.env.DB.prepare(
      "SELECT id FROM project_types WHERE LOWER(code) = LOWER(?)",
    ).bind(code).first();
    if (existingCode) {
      throw new ApiError(409, "PROJECT_TYPE_CODE_EXISTS", "A project type with this code already exists");
    }
  } else {
    const rawSlug = input.name
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30);
    const baseCode = rawSlug.length >= 2 ? rawSlug : "PT";

    const direct = await context.env.DB.prepare(
      "SELECT id FROM project_types WHERE LOWER(code) = LOWER(?) LIMIT 1",
    ).bind(baseCode).first();
    if (!direct) {
      code = baseCode;
    } else {
      for (let i = 1; i <= 50; i++) {
        const candidate = `${baseCode.slice(0, 30)}_${i}`;
        const taken = await context.env.DB.prepare(
          "SELECT id FROM project_types WHERE LOWER(code) = LOWER(?) LIMIT 1",
        ).bind(candidate).first();
        if (!taken) {
          code = candidate;
          break;
        }
      }
      if (!code) {
        for (let attempt = 0; attempt < 10; attempt++) {
          const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 6).toUpperCase();
          const candidate = `${baseCode.slice(0, 30)}_${suffix}`;
          const taken = await context.env.DB.prepare(
            "SELECT id FROM project_types WHERE LOWER(code) = LOWER(?) LIMIT 1",
          ).bind(candidate).first();
          if (!taken) {
            code = candidate;
            break;
          }
        }
      }
    }
    if (!code) {
      throw new ApiError(500, "PROJECT_TYPE_CODE_GENERATION_FAILED", "Unable to generate a project type code. Please try again");
    }
  }

  const id = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "INSERT INTO project_types (id, name, code, description) VALUES (?, ?, ?, ?)",
    ).bind(id, input.name, code, input.description ?? ""),
  ];

  if (input.stageTemplateIds && input.stageTemplateIds.length > 0) {
    for (const [index, stageId] of input.stageTemplateIds.entries()) {
      statements.push(
        context.env.DB.prepare(
          "INSERT INTO project_type_stages (project_type_id, stage_template_id, default_order) VALUES (?, ?, ?)",
        ).bind(id, stageId, index + 1),
      );
    }
  }

  await context.env.DB.batch(statements);
  return context.json({
    id,
    name: input.name,
    code,
    description: input.description ?? "",
    stageTemplateIds: input.stageTemplateIds ?? [],
  }, 201);
});

adminRoutes.patch("/project-types/:id", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const input = await parseJson(context, projectTypeUpdateSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, description FROM project_types WHERE id = ?",
  ).bind(id).first<any>();
  if (!existing) {
    throw new ApiError(404, "PROJECT_TYPE_NOT_FOUND", "Project type not found");
  }

  const trimmedInputCode = input.code?.trim();
  if (trimmedInputCode && trimmedInputCode.toLowerCase() !== existing.code.toLowerCase()) {
    const existingCode = await context.env.DB.prepare(
      "SELECT id FROM project_types WHERE LOWER(code) = LOWER(?) AND id != ?",
    ).bind(trimmedInputCode, id).first();
    if (existingCode) {
      throw new ApiError(409, "PROJECT_TYPE_CODE_EXISTS", "A project type with this code already exists");
    }
  }

  if (input.name && input.name.toLowerCase() !== existing.name.toLowerCase()) {
    const existingName = await context.env.DB.prepare(
      "SELECT id FROM project_types WHERE LOWER(name) = LOWER(?) AND id != ?",
    ).bind(input.name, id).first();
    if (existingName) {
      throw new ApiError(409, "PROJECT_TYPE_NAME_EXISTS", "A project type with this name already exists");
    }
  }

  const newName = input.name !== undefined ? input.name : existing.name;
  const newCode = trimmedInputCode ? trimmedInputCode.toUpperCase() : existing.code;
  const newDesc = input.description !== undefined ? input.description : existing.description;

  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "UPDATE project_types SET name = ?, code = ?, description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(newName, newCode, newDesc, id),
  ];

  if (input.stageTemplateIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM project_type_stages WHERE project_type_id = ?").bind(id),
    );
    for (const [index, stageId] of input.stageTemplateIds.entries()) {
      statements.push(
        context.env.DB.prepare(
          "INSERT INTO project_type_stages (project_type_id, stage_template_id, default_order) VALUES (?, ?, ?)",
        ).bind(id, stageId, index + 1),
      );
    }
  }

  await context.env.DB.batch(statements);
  const updatedStageIds = input.stageTemplateIds !== undefined
    ? input.stageTemplateIds
    : (await context.env.DB.prepare("SELECT stage_template_id AS stageTemplateId FROM project_type_stages WHERE project_type_id = ? ORDER BY default_order").bind(id).all<{ stageTemplateId: string }>()).results.map((r) => r.stageTemplateId);
  return context.json({ id, name: newName, code: newCode, description: newDesc, stageTemplateIds: updatedStageIds });
});

adminRoutes.patch("/project-types/:id/status", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const input = await parseJson(context, projectTypeStatusSchema);
  const existing = await context.env.DB.prepare(
    "SELECT is_active isActive FROM project_types WHERE id = ?",
  ).bind(id).first<{ isActive: number }>();
  if (!existing) {
    throw new ApiError(404, "PROJECT_TYPE_NOT_FOUND", "Project type not found");
  }

  await context.env.DB.prepare(
    "UPDATE project_types SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  ).bind(input.isActive ? 1 : 0, id).run();

  return context.json({ id, isActive: input.isActive });
});

adminRoutes.get("/expense-types", requireAnyPermission("settings.manage", "users.read", "expenses.create"), async (context) => {
  const activeOnly = context.req.query("activeOnly") === "true";
  const deptFilter = context.req.query("departmentId");
  let query = `
    SELECT et.id, et.name, et.code, et.description, et.is_active isActive, et.created_at createdAt, et.updated_at updatedAt,
      (SELECT COUNT(*) FROM expenses e WHERE e.expense_type_id = et.id) usageCount
    FROM expense_types et
  `;
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (activeOnly) {
    conditions.push("et.is_active = 1");
  }
  if (deptFilter) {
    conditions.push("EXISTS (SELECT 1 FROM expense_type_departments etd WHERE etd.expense_type_id = et.id AND etd.department_id = ?)");
    params.push(deptFilter);
  }
  if (conditions.length > 0) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }
  query += " ORDER BY et.name ASC";

  const [types, deptMappings] = await Promise.all([
    context.env.DB.prepare(query).bind(...params).all<any>(),
    context.env.DB.prepare(
      "SELECT etd.expense_type_id expenseTypeId, etd.department_id departmentId, d.name departmentName, d.code departmentCode FROM expense_type_departments etd JOIN departments d ON d.id = etd.department_id",
    ).all<{ expenseTypeId: string; departmentId: string; departmentName: string; departmentCode: string }>(),
  ]);

  const deptsByType = new Map<string, { id: string; name: string; code: string }[]>();
  for (const row of deptMappings.results ?? []) {
    if (!deptsByType.has(row.expenseTypeId)) deptsByType.set(row.expenseTypeId, []);
    deptsByType.get(row.expenseTypeId)!.push({
      id: row.departmentId,
      name: row.departmentName,
      code: row.departmentCode,
    });
  }

  const items = (types.results ?? []).map((t) => {
    const depts = deptsByType.get(t.id) ?? [];
    return {
      ...t,
      isActive: Boolean(t.isActive),
      usageCount: Number(t.usageCount || 0),
      departments: depts,
      departmentIds: depts.map((d) => d.id),
    };
  });

  return context.json({ items });
});

adminRoutes.post("/expense-types", requirePermission("settings.manage"), async (context) => {
  const input = await parseJson(context, expenseTypeCreateSchema);
  const name = input.name.trim();

  let code = (input.code ?? "").trim().toUpperCase();
  if (!code) {
    let baseCode = name
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30);
    if (!baseCode) baseCode = "EXP_TYPE";
    code = baseCode;
    const existingByCode = await context.env.DB
      .prepare("SELECT id FROM expense_types WHERE LOWER(code) = LOWER(?)")
      .bind(code)
      .first();
    if (existingByCode) {
      code = `${baseCode.slice(0, 24)}_${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
    }
  } else {
    const existingCode = await context.env.DB.prepare(
      "SELECT id FROM expense_types WHERE LOWER(code) = LOWER(?)",
    ).bind(code).first();
    if (existingCode) {
      throw new ApiError(409, "EXPENSE_TYPE_CODE_EXISTS", "An expense type with this code already exists");
    }
  }

  const existingName = await context.env.DB.prepare(
    "SELECT id FROM expense_types WHERE LOWER(name) = LOWER(?)",
  ).bind(name).first();
  if (existingName) {
    throw new ApiError(409, "EXPENSE_TYPE_NAME_EXISTS", "An expense type with this name already exists");
  }

  const deptIds = input.departmentIds ?? [];
  if (deptIds.length > 0) {
    const placeholders = deptIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders})`,
    ).bind(...deptIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== deptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more departments not found");
    }
  }

  const id = crypto.randomUUID();
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "INSERT INTO expense_types (id, name, code, description, is_active) VALUES (?, ?, ?, ?, 1)",
    ).bind(id, name, code, input.description ?? ""),
  ];

  for (const deptId of deptIds) {
    statements.push(
      context.env.DB.prepare(
        "INSERT OR IGNORE INTO expense_type_departments (expense_type_id, department_id) VALUES (?, ?)",
      ).bind(id, deptId),
    );
  }

  await context.env.DB.batch(statements);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "EXPENSE_TYPE_CREATED",
    targetType: "EXPENSE_TYPE",
    targetId: id,
    context: { name, code, departmentCount: deptIds.length },
  });

  return context.json({
    id,
    name,
    code,
    description: input.description ?? "",
    isActive: true,
    departmentIds: deptIds,
  }, 201);
});

adminRoutes.patch("/expense-types/:id", requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const input = await parseJson(context, expenseTypeUpdateSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, description, is_active isActive FROM expense_types WHERE id = ?",
  ).bind(id).first<any>();
  if (!existing) {
    throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
  }

  if (input.code && input.code.toLowerCase() !== existing.code.toLowerCase()) {
    const existingCode = await context.env.DB.prepare(
      "SELECT id FROM expense_types WHERE LOWER(code) = LOWER(?) AND id != ?",
    ).bind(input.code, id).first();
    if (existingCode) {
      throw new ApiError(409, "EXPENSE_TYPE_CODE_EXISTS", "An expense type with this code already exists");
    }
  }

  if (input.name && input.name.toLowerCase() !== existing.name.toLowerCase()) {
    const existingName = await context.env.DB.prepare(
      "SELECT id FROM expense_types WHERE LOWER(name) = LOWER(?) AND id != ?",
    ).bind(input.name, id).first();
    if (existingName) {
      throw new ApiError(409, "EXPENSE_TYPE_NAME_EXISTS", "An expense type with this name already exists");
    }
  }

  if (input.departmentIds && input.departmentIds.length > 0) {
    const placeholders = input.departmentIds.map(() => "?").join(",");
    const validDepts = await context.env.DB.prepare(
      `SELECT COUNT(*) count FROM departments WHERE id IN (${placeholders})`,
    ).bind(...input.departmentIds).first<{ count: number }>();
    if (Number(validDepts?.count) !== input.departmentIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more departments not found");
    }
  }

  const newName = input.name !== undefined ? input.name.trim() : existing.name;
  const newCode = input.code !== undefined ? input.code.trim().toUpperCase() : existing.code;
  const newDesc = input.description !== undefined ? input.description.trim() : existing.description;
  const newActive = input.isActive !== undefined ? (input.isActive ? 1 : 0) : existing.isActive;

  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare(
      "UPDATE expense_types SET name = ?, code = ?, description = ?, is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(newName, newCode, newDesc, newActive, id),
  ];

  if (input.departmentIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM expense_type_departments WHERE expense_type_id = ?").bind(id),
    );
    for (const deptId of input.departmentIds) {
      statements.push(
        context.env.DB.prepare(
          "INSERT OR IGNORE INTO expense_type_departments (expense_type_id, department_id) VALUES (?, ?)",
        ).bind(id, deptId),
      );
    }
  }

  await context.env.DB.batch(statements);

  const action = input.isActive !== undefined && input.isActive !== Boolean(existing.isActive)
    ? (input.isActive ? "EXPENSE_TYPE_ACTIVATED" : "EXPENSE_TYPE_DEACTIVATED")
    : "EXPENSE_TYPE_UPDATED";

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action,
    targetType: "EXPENSE_TYPE",
    targetId: id,
    context: { name: newName, code: newCode, isActive: Boolean(newActive) },
  });

  const currentDeptRows = input.departmentIds !== undefined
    ? input.departmentIds
    : (await context.env.DB.prepare("SELECT department_id departmentId FROM expense_type_departments WHERE expense_type_id = ?").bind(id).all<{ departmentId: string }>()).results.map((r) => r.departmentId);

  return context.json({
    id,
    name: newName,
    code: newCode,
    description: newDesc,
    isActive: Boolean(newActive),
    departmentIds: currentDeptRows,
  });
});

adminRoutes.patch("/expense-types/:id/status", requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const input = await parseJson(context, expenseTypeStatusSchema);
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, is_active isActive FROM expense_types WHERE id = ?",
  ).bind(id).first<{ id: string; name: string; code: string; isActive: number }>();
  if (!existing) {
    throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
  }

  await context.env.DB.prepare(
    "UPDATE expense_types SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  ).bind(input.isActive ? 1 : 0, id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: input.isActive ? "EXPENSE_TYPE_ACTIVATED" : "EXPENSE_TYPE_DEACTIVATED",
    targetType: "EXPENSE_TYPE",
    targetId: id,
    context: { name: existing.name, code: existing.code, isActive: input.isActive },
  });

  return context.json({ id, isActive: input.isActive });
});

adminRoutes.get("/company-expenses", requirePermission("reports.read"), async (context) =>
  context.json({
    items: (
      await context.env.DB.prepare(
        "SELECT e.id, e.expense_type_id expenseTypeId, et.name expenseTypeName, e.category, e.description, e.amount_paise amountPaise, e.payment_status paymentStatus, e.expense_date expenseDate, e.payee_name payeeName FROM expenses e LEFT JOIN expense_types et ON et.id = e.expense_type_id WHERE e.project_id IS NULL AND (? OR NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_type IN ('EMPLOYEE_PAYMENT', 'PAYROLL_PAYMENT') AND le.reference_id = e.id AND le.direction = 'DEBIT')) ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 200",
      ).bind(Number(isAdministrativeRole(context.get("user").role))).all()
    ).results,
  }),
);
adminRoutes.post("/company-expenses", requirePermission("expenses.create"), async (context) => {
  const input = await parseJson(context, companyExpenseSchema);
  let expenseTypeId = input.expenseTypeId ?? null;
  let category = input.category ?? "";
  if (expenseTypeId) {
    const et = await context.env.DB.prepare(
      "SELECT id, name, code, is_active isActive FROM expense_types WHERE id = ?",
    ).bind(expenseTypeId).first<{ id: string; name: string; code: string; isActive: number }>();
    if (!et) throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");
    if (!et.isActive) throw new ApiError(422, "EXPENSE_TYPE_INACTIVE", "The selected expense type is inactive");
    if (!category) category = et.code || et.name;
  }
  const id = crypto.randomUUID();
  const user = context.get("user");
  const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
  if (walletMode.common && input.paymentStatus === "PAID" && (await getActivePlan(context)).features.includes("money_management")) {
    requireOperationalWalletActor(user, walletMode.canonical);
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "COMPANY_WALLET_FORBIDDEN", "Only administrators can pay expenses from the Company Wallet.");
    }
    if (!input.idempotencyKey) {
      throw new ApiError(422, "IDEMPOTENCY_KEY_REQUIRED", "A payment submission key is required.");
    }
    const db = context.env.DB;
    const wallet = walletMode.company
      ? await requireCompanyWalletFunds(db, input.amountPaise)
      : await requireEmployeeWallet(db, user.employeeId ?? "");
    const available = "availablePaise" in wallet ? wallet.availablePaise : wallet.available_paise;
    const noFunds = walletMode.company ? "The Company Wallet has insufficient available funds." : "The Employee Wallet has insufficient available funds.";
    if (available < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_FUNDS", noFunds);
    try {
      await db.batch([
        db.prepare("INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'CREATE_COMPANY_EXPENSE', ?, ?)")
          .bind(input.idempotencyKey, user.id, id),
        db.prepare(`UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND available_paise >= ?`).bind(input.amountPaise, wallet.id, input.amountPaise),
        db.prepare(`INSERT INTO expenses (id, project_id, account_id, expense_type_id, category, description,
          amount_paise, amount_paid_paise, payment_status, expense_date, payee_name, reference, created_by)
          VALUES (?, NULL, ?, ?, ?, ?, CASE WHEN changes() = 1 THEN ? END, ?, 'PAID', ?, ?, ?, ?)`)
          .bind(id, wallet.id, expenseTypeId, category, input.description, input.amountPaise, input.amountPaise,
            input.expenseDate, input.payeeName ?? null, input.reference, user.id),
        db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction,
          amount_paise, reference_type, reference_id, description, created_by)
          VALUES (?, NULL, ?, 'SITE_EXPENSE', 'DEBIT', ?, 'EXPENSE', ?, ?, ?)`)
          .bind(crypto.randomUUID(), wallet.id, input.amountPaise, id, input.description, user.id),
      ]);
    } catch (error) {
      if (String(error).includes("expenses.amount_paise")) {
        throw new ApiError(409, "INSUFFICIENT_FUNDS", noFunds);
      }
      if (String(error).includes("idempotency_records")) {
        throw new ApiError(409, "EXPENSE_CONFLICT", "This expense was already submitted.");
      }
      throw error;
    }
    return context.json({ id }, 201);
  }
  await context.env.DB.prepare(
    "INSERT INTO expenses (id, project_id, project_stage_id, account_id, expense_type_id, category, description, amount_paise, payment_status, expense_date, payee_name, reference, created_by) VALUES (?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      expenseTypeId,
      category,
      input.description,
      input.amountPaise,
      input.paymentStatus,
      input.expenseDate,
      input.payeeName ?? null,
      input.reference,
      context.get("user").id,
    )
    .run();
  return context.json({ id }, 201);
});

const clientAccountsAccess = requireWorkspaceModule("clients");
const employeeAccountsAccess = requireModule("user_management");
const accountReadAccess = requireAnyModule("user_management", "projects");
const accountListAccess = async (context: Context<AppBindings>, next: () => Promise<void>) => {
  if (context.req.query("scope") === "owners" || context.req.query("scope") === "admins") return requireRole("SUPER_ADMIN")(context, next);
  if (context.req.query("scope") === "clients") return clientAccountsAccess(context, next);
  if (context.req.query("scope") === "employees") return employeeAccountsAccess(context, next);
  return accountReadAccess(context, next);
};

function assertAccountVisibility(context: Context<AppBindings>, role: string) {
  if ((role === "SUPER_ADMIN" || role === "OWNER") && context.get("user").role !== "SUPER_ADMIN" &&
    !(role === "OWNER" && context.get("user").role === "OWNER")) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  }
}

function assertAccountScope(context: Context<AppBindings>, role: string) {
  assertAccountVisibility(context, role);
  const actor = context.get("user");
  if (role === "CLIENT" ? !hasWorkspaceModule(actor, "clients") : !hasModulePermission(actor, "user_management")) {
    throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have access to this account type.");
  }
}

const accountWriteAccess = async (context: Context<AppBindings>, next: () => Promise<void>) => {
  if (hasModulePermission(context.get("user"), "user_management")) return employeeAccountsAccess(context, next);
  return clientAccountsAccess(context, next);
};

adminRoutes.get("/users", accountListAccess, requirePermission("users.read"), async (context) => {
  const actor = context.get("user");
  const scope = context.req.query("scope");
  let modulePerms: any = { results: [] };
  try {
    modulePerms = await context.env.DB.prepare(
      "SELECT user_id userId, module_id moduleId FROM user_module_permissions",
    ).all<{ userId: string; moduleId: string }>();
  } catch {
    // Fallback if table not ready
  }

  const [result, stageAssignments] = await Promise.all([
    context.env.DB.prepare(`SELECT u.id, u.email, u.display_name displayName, u.role,
      COALESCE(d.name, u.department) department, u.department_id departmentId, d.code departmentCode, d.is_active departmentIsActive,
      u.is_active isActive, u.must_change_password mustChangePassword, u.created_at createdAt, u.address address,
      u.emergency_contact_number emergencyContactNumber, u.bank_account_number bankAccountNumber, u.bank_name bankName,
      u.bank_ifsc_code bankIfscCode, u.bank_branch_name bankBranchName,
      u.last_successful_login_at lastSuccessfulLoginAt, u.avatar_url avatarUrl, e.id employeeId, e.employee_code employeeCode,
      e.contact_number contactNumber, e.designation, e.employment_status employmentStatus, e.assigned_shift_id assignedShiftId,
      c.id clientId, c.client_code clientCode, c.contact_number clientContactNumber
      FROM users u
      LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN employees e ON e.user_id=u.id
      LEFT JOIN clients c ON c.user_id=u.id
      WHERE (? = 1 OR u.role NOT IN ('SUPER_ADMIN','OWNER') OR u.id = ?) AND (? IS NULL OR u.role = ?)
      ORDER BY u.display_name`).bind(Number(actor.role === "SUPER_ADMIN"), actor.id, scope === "owners" ? "OWNER" : scope === "admins" ? "ADMIN" : null, scope === "owners" ? "OWNER" : scope === "admins" ? "ADMIN" : null).all<any>(),
    context.env.DB.prepare(
      "SELECT employee_id employeeId, stage_template_id stageTemplateId, sub_stage_template_id subStageTemplateId FROM employee_stage_assignments",
    ).all<{ employeeId: string; stageTemplateId: string; subStageTemplateId: string | null }>(),
  ]);

  const stagesByEmployee = new Map<string, string[]>();
  const subStagesByEmployee = new Map<string, string[]>();
  for (const sa of stageAssignments.results ?? []) {
    if (!stagesByEmployee.has(sa.employeeId)) stagesByEmployee.set(sa.employeeId, []);
    stagesByEmployee.get(sa.employeeId)!.push(sa.stageTemplateId);
    if (sa.subStageTemplateId) {
      if (!subStagesByEmployee.has(sa.employeeId)) subStagesByEmployee.set(sa.employeeId, []);
      subStagesByEmployee.get(sa.employeeId)!.push(sa.subStageTemplateId);
    }
  }

  const modulesByUser = new Map<string, string[]>();
  for (const mp of modulePerms.results ?? []) {
    if (!modulesByUser.has(mp.userId)) modulesByUser.set(mp.userId, []);
    if (mp.moduleId !== "__NONE__") {
      modulesByUser.get(mp.userId)!.push(mp.moduleId);
    }
  }

  const planInfo = await getActivePlan(context);
  const scopedClients = scope === "clients";
  const scopedEmployees = scope === "employees";
  const canReadClients = hasWorkspaceModule(actor, "clients");
  const items = (result.results ?? []).filter((row) =>
    row.role === "CLIENT" ? !scopedEmployees && canReadClients : !scopedClients &&
      (!actor.modules?.includes("workspace_access_explicit") || hasModulePermission(actor, "user_management"))).map((row) => {
    let moduleIds: string[] = [];
    if (row.role === "SUPER_ADMIN" || row.role === "OWNER") {
      moduleIds = getDefaultModulesForRole(row.role);
    } else if (modulesByUser.has(row.id)) {
      moduleIds = modulesByUser.get(row.id)!;
    } else {
      moduleIds = getDefaultModulesForRole(row.role);
    }

    if (planInfo?.valid && planInfo?.plan) {
      moduleIds = moduleIds.filter((m) => isModuleAllowedForPlan(m, planInfo.plan, planInfo.developmentAttendanceMode ? planInfo.features : undefined));
    }

    return {
      ...row,
      stageTemplateIds: row.employeeId ? (stagesByEmployee.get(row.employeeId) ?? []) : [],
      subStageTemplateIds: row.employeeId ? (subStagesByEmployee.get(row.employeeId) ?? []) : [],
      moduleIds,
    };
  });

  return context.json({ items });
});

async function getUserById(context: Context<AppBindings>) {
  const userId = context.req.param("id") ?? context.req.param("userId");
  const user = await context.env.DB.prepare(`SELECT u.id, u.email, u.display_name displayName, u.role,
    COALESCE(d.name, u.department) department, u.department_id departmentId, d.code departmentCode, d.is_active departmentIsActive,
    u.is_active isActive, u.must_change_password mustChangePassword, u.created_at createdAt, u.address address,
    u.emergency_contact_number emergencyContactNumber, u.bank_account_number bankAccountNumber, u.bank_name bankName,
    u.bank_ifsc_code bankIfscCode, u.bank_branch_name bankBranchName,
    u.last_successful_login_at lastSuccessfulLoginAt, u.avatar_url avatarUrl, e.id employeeId, e.employee_code employeeCode,
    e.contact_number contactNumber, e.designation, e.employment_status employmentStatus, e.assigned_shift_id assignedShiftId,
    c.id clientId, c.client_code clientCode, c.contact_number clientContactNumber
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN employees e ON e.user_id=u.id
    LEFT JOIN clients c ON c.user_id=u.id
    WHERE u.id=? LIMIT 1`).bind(userId).first<any>();
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found");

  assertAccountVisibility(context, user.role);
  if (user.role === "CLIENT" || context.get("user").modules?.includes("workspace_access_explicit")) {
    assertAccountScope(context, user.role);
  }

  let moduleIds: string[] = [];
  if (user.role === "SUPER_ADMIN" || user.role === "OWNER") {
    moduleIds = getDefaultModulesForRole(user.role);
  } else {
    try {
      const rows = await context.env.DB.prepare(
        "SELECT module_id FROM user_module_permissions WHERE user_id = ?"
      ).bind(userId).all<{ module_id: string }>();
      if (rows.results && rows.results.length > 0) {
        moduleIds = rows.results.map((r: any) => r.module_id).filter((m: any) => m !== "__NONE__");
      } else {
        moduleIds = getDefaultModulesForRole(user.role);
      }
    } catch {
      moduleIds = getDefaultModulesForRole(user.role);
    }
  }

  const planInfo = await getActivePlan(context);
  if (planInfo?.valid && planInfo?.plan) {
    moduleIds = moduleIds.filter((m) => isModuleAllowedForPlan(m, planInfo.plan, planInfo.developmentAttendanceMode ? planInfo.features : undefined));
  }

  return context.json({ user: { ...user, moduleIds } });
}
adminRoutes.get("/users/:userId/employee-form", requireModule("user_management"), requirePermission("users.read"), async (context) => {
  const userId = context.req.param("userId");
  await assertProfileDocumentUser(context, userId);
  const user = await context.env.DB.prepare(`SELECT u.department departmentNames, u.department_id departmentId, u.role, e.id employeeId, e.department_id employeeDepartmentId, u.bank_account_holder_name bankAccountHolderName,
    e.salary_paise salaryPaise, e.joining_date joiningDate
    FROM users u LEFT JOIN employees e ON e.user_id=u.id WHERE u.id=?`)
    .bind(userId).first<{ departmentNames: string | null; departmentId: string | null; employeeId: string | null; employeeDepartmentId: string | null; role: UserRole }>();
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  context.header("Cache-Control", "no-store");
  const { employeeId, employeeDepartmentId, role, ...details } = user;
  const requiresDepartmentSelection = Boolean(employeeId || isEmployeeRole(role)) &&
    await requiresEmployeeDepartmentSelection(context.env.DB, details.departmentNames, details.departmentId, employeeDepartmentId);
  return context.json({ ...details, departmentId: details.departmentId ?? employeeDepartmentId, requiresDepartmentSelection });
});

adminRoutes.get("/users/:id", requireAnyModule("user_management", "projects"), requirePermission("users.read"), getUserById);
adminRoutes.get("/users/:userId", requireAnyModule("user_management", "projects"), requirePermission("users.read"), getUserById);

adminRoutes.post("/users/:userId/avatar", requireAnyModule("user_management"), requirePermission("users.update"), async (context) => {
  const userId = context.req.param("userId");
  const formData = await context.req.formData().catch(() => {
    throw new ApiError(400, "BAD_REQUEST", "Expected multipart/form-data upload");
  });
  const file = formData.get("file") || formData.get("avatar") || formData.get("photo") || formData.get("image");
  if (!file || typeof file === "string") {
    throw new ApiError(422, "MISSING_FILE", "Please provide an image file in the 'file' or 'avatar' field");
  }
  const result = await saveUserAvatar(context, userId, file);
  return context.json(result);
});

adminRoutes.delete("/users/:userId/avatar", requireAnyModule("user_management"), requirePermission("users.update"), async (context) => {
  const userId = context.req.param("userId");
  const result = await deleteUserAvatar(context, userId);
  return context.json(result);
});

async function assertProfileDocumentUser(context: Context<AppBindings>, userId: string) {
  const user = await context.env.DB.prepare("SELECT id, role FROM users WHERE id=?")
    .bind(userId).first<{ id: string; role: string }>();
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  assertAccountVisibility(context, user.role);
  if (user.role === "CLIENT") throw new ApiError(403, "PROFILE_DOCUMENTS_FORBIDDEN", "Profile documents are only available for employee and administrator accounts");
  const actor = context.get("user");
  if (!canManageAccount(actor.role, user.role as UserRole) && actor.id !== user.id) {
    throw new ApiError(403, "USER_UPDATE_FORBIDDEN", "Only a super administrator can modify administrators");
  }
  return user;
}

adminRoutes.get("/users/:userId/documents", requireModule("user_management"), requirePermission("users.read"), async (context) => {
  const userId = context.req.param("userId");
  await assertProfileDocumentUser(context, userId);
  const result = await context.env.DB.prepare(`SELECT d.id, d.file_name fileName, d.content_type contentType,
      d.size_bytes sizeBytes, d.created_at createdAt, u.display_name uploadedBy
    FROM user_documents d JOIN users u ON u.id=d.uploaded_by
    WHERE d.user_id=? ORDER BY d.created_at DESC`).bind(userId).all();
  return context.json({ items: result.results ?? [] });
});

adminRoutes.post("/users/:userId/documents", requireModule("user_management"), requirePermission("users.update"), async (context) => {
  const userId = context.req.param("userId");
  await assertProfileDocumentUser(context, userId);
  const body = await context.req.parseBody({ all: true });
  const rawFiles = body.file ?? body.files;
  const files = (Array.isArray(rawFiles) ? rawFiles : [rawFiles]).filter((value): value is File => value instanceof File && value.size > 0);
  if (files.length === 0) throw new ApiError(422, "FILE_REQUIRED", "Please provide one or more documents");
  const allowedExtensions = new Set(["pdf", "jpg", "jpeg", "png"]);
  const uploaded: string[] = [];
  const statements: D1PreparedStatement[] = [];
  try {
    for (const file of files) {
      const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
      if (!allowedExtensions.has(extension)) throw new ApiError(422, "FILE_NOT_ALLOWED", "Documents must be PDF, JPG, JPEG or PNG files");
      const validated = await validateUploadFile(file);
      const documentId = crypto.randomUUID();
      const prepared = await prepareR2Upload(context.env.IMAGES, file, `users/${safeStorageSegment(userId)}/documents/${documentId}`);
      const checksum = await sha256(prepared.body);
      await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, { httpMetadata: { contentType: prepared.contentType }, customMetadata: { userId, documentId, checksum } });
      uploaded.push(prepared.r2Key);
      statements.push(context.env.DB.prepare(`INSERT INTO user_documents (id, user_id, r2_key, file_name, content_type, size_bytes, checksum, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(documentId, userId, prepared.r2Key, prepared.fileName, prepared.contentType, prepared.sizeBytes, checksum, context.get("user").id));
    }
    await context.env.DB.batch(statements);
  } catch (error) {
    await Promise.all(uploaded.map((key) => context.env.DOCUMENTS.delete(key).catch(() => undefined)));
    throw error;
  }
  return context.json({ uploaded: files.length }, 201);
});

adminRoutes.get("/users/:userId/documents/:documentId/download", requireModule("user_management"), requirePermission("users.read"), async (context) => {
  const userId = context.req.param("userId");
  await assertProfileDocumentUser(context, userId);
  const documentId = context.req.param("documentId");
  const document = await context.env.DB.prepare("SELECT r2_key r2Key, file_name fileName, content_type contentType FROM user_documents WHERE id=? AND user_id=?")
    .bind(documentId, userId).first<{ r2Key: string; fileName: string; contentType: string }>();
  if (!document) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");
  const object = await context.env.DOCUMENTS.get(document.r2Key);
  if (!object) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document file not found");
  return new Response(object.body, { headers: { "Content-Type": document.contentType, "Content-Disposition": `attachment; filename="${safeStorageSegment(document.fileName)}"` } });
});

adminRoutes.delete("/users/:userId/documents/:documentId", requireModule("user_management"), requirePermission("users.update"), async (context) => {
  const userId = context.req.param("userId");
  await assertProfileDocumentUser(context, userId);
  const documentId = context.req.param("documentId");
  const document = await context.env.DB.prepare("SELECT r2_key r2Key FROM user_documents WHERE id=? AND user_id=?")
    .bind(documentId, userId).first<{ r2Key: string }>();
  if (!document) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");
  await context.env.DB.prepare("DELETE FROM user_documents WHERE id=? AND user_id=?").bind(documentId, userId).run();
  await context.env.DOCUMENTS.delete(document.r2Key).catch(() => undefined);
  return context.body(null, 204);
});

adminRoutes.post("/users", requireModule("user_management"), requirePermission("users.create"), async (context) => {
  const input = await parseJson(context, adminUserCreateSchema);
  const request = input.draftCompletion;
  if (!request) return createAdminUser(context, input);
  if (!context.get("user").permissions.includes("users.read") || input.role === "CLIENT" || input.role === "SUPER_ADMIN" || input.role === "OWNER") {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to complete this draft.");
  }

  const draft = await findEmployeeDraft(context, request.id);
  if (draft.completedUserId) return context.json({ id: draft.completedUserId, alreadyCompleted: true });
  if (draft.version !== request.version) throw employeeDraftConflict();
  try {
    return await createAdminUser(context, input, draft);
  } catch (error) {
    const latest = await findEmployeeDraft(context, request.id);
    if (latest.completedUserId) return context.json({ id: latest.completedUserId, alreadyCompleted: true });
    if (latest.version !== request.version) throw employeeDraftConflict();
    throw error;
  }
});

async function createAdminUser(context: Context<AppBindings>, input: AdminUserCreateInput, draft?: EmployeeDraftRow) {
  const actor = context.get("user");
  const planInfo = await getActivePlan(context);
  if (input.employeeForm) {
    const eligible = new Set<string>(getEmployeeAccessGroups({ name: planInfo.plan, valid: planInfo.valid, features: [...planInfo.features], developmentAttendanceMode: planInfo.developmentAttendanceMode },
      input.role ?? "EMPLOYEE").flatMap(({ options }) => options.map(({ id }) => id)));
    if (input.moduleIds?.some((id) => !eligible.has(id))) {
      throw new ApiError(403, "MODULE_PERMISSION_DENIED", "These modules are unavailable for the active plan or role.");
    }
    input = { ...input, moduleIds: [...(input.moduleIds ?? []), "workspace_access_explicit"] };
  }
  if (input.moduleIds !== undefined) {
    if (input.moduleIds.includes("admin_settings")) {
      throw new ApiError(403, "FORBIDDEN", "Admin Settings is reserved for Super Admin accounts.");
    }
    if (planInfo?.valid && planInfo?.plan) {
      const unauthorized = input.moduleIds.filter((m) => !isModuleAllowedForPlan(m, planInfo.plan, planInfo.developmentAttendanceMode ? planInfo.features : undefined));
      if (unauthorized.length > 0) {
        throw new ApiError(
          403,
          "MODULE_PERMISSION_DENIED",
          `The following modules are not available under your active subscription plan: ${unauthorized.join(", ")}`
        );
      }
    }
  }
  const inputRole = input.role ?? "EMPLOYEE";
  const isEmployee = isEmployeeRole(inputRole);
  const assignedRole: UserRole = isEmployee && inputRole !== "ADMIN" ? "EMPLOYEE" : inputRole;
  if (assignedRole === "OWNER" && input.employeeForm) {
    throw new ApiError(422, "OWNER_NOT_EMPLOYEE", "Create Owner accounts through Settings.");
  }

  if (!canAssignRole(actor.role, assignedRole)) throw new ApiError(403, "ROLE_ASSIGNMENT_FORBIDDEN", "You cannot assign this role");
  if (assignedRole === "CLIENT") assertAccountScope(context, assignedRole);
  const salaryPaise = isEmployee ? requireMonthlySalary(input.salaryPaise) : null;
  const email = input.email.toLowerCase();
  const userId = crypto.randomUUID();
  const employeeId = crypto.randomUUID();
  const draftCompletion = draft && input.draftCompletion
    ? prepareEmployeeDraftCompletion(context, draft, userId, input.draftCompletion.documentIds)
    : undefined;
  if (!isEmployee && input.attendanceConfiguration && Object.keys(input.attendanceConfiguration).length) {
    throw new ApiError(422, "EMPLOYEE_REQUIRED", "Attendance assignments apply to employee accounts.");
  }
  const attendance = await prepareEmployeeAttendanceConfiguration(context.env.DB, planInfo, actor, employeeId,
    input.attendanceConfiguration, isEmployee && input.employeeForm ? "create" : undefined, input.assignedShiftId,
    !draft || JSON.parse(draft.formData ?? "{}").attendanceVerificationDefaultsOff === true);
  let departmentId = input.departmentId ?? null;
  let departmentName = input.department ?? null;
  const rawDeptIds: string[] = (input as any).departmentIds && Array.isArray((input as any).departmentIds) && (input as any).departmentIds.length > 0
    ? (input as any).departmentIds
    : (departmentId ? [departmentId] : []);

  if (isEmployee) {
    const department = await resolveEmployeeDepartment(context.env.DB, input);
    departmentId = department.id;
    departmentName = department.name;
  } else if (rawDeptIds.length > 0) {
    const placeholders = rawDeptIds.map(() => "?").join(",");
    const activeDepts = await context.env.DB.prepare(
      `SELECT id, name, is_active isActive FROM departments WHERE id IN (${placeholders})`
    ).bind(...rawDeptIds).all<{ id: string; name: string; isActive: number }>();
    const found = activeDepts.results ?? [];
    if (found.length !== rawDeptIds.length) {
      throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more selected departments do not exist");
    }
    const inactive = found.filter((d) => !d.isActive || d.name.includes("[Archived") || d.name.includes("[Deleted"));
    if (inactive.length > 0) {
      throw new ApiError(400, "DEPARTMENT_INACTIVE", "One or more selected departments are inactive or archived");
    }
    departmentId = rawDeptIds[0] ?? null;
    departmentName = rawDeptIds.map((id) => found.find((d) => d.id === id)?.name).filter(Boolean).join(", ");
  } else if (departmentName) {
    const dept = await context.env.DB.prepare("SELECT id, name, is_active isActive FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1").bind(departmentName).first<{ id: string; name: string; isActive: number }>();
    if (dept) {
      if (!dept.isActive) throw new ApiError(400, "DEPARTMENT_INACTIVE", "The selected department is inactive and cannot be assigned");
      departmentId = dept.id;
      departmentName = dept.name;
    }
  }

  const stageAssignments = isEmployee ? await prepareEmployeeStageAssignments(context.env.DB, employeeId, departmentId, input) : [];
  const { employeeCode } = await prepareEmailAndCodeForNewUser(
    context.env.DB,
    email,
    input.fullName,
    isEmployee ? input.employeeCode : null
  );

  const explicitPassword = Boolean((input as any).password);
  const explicitMustChange = typeof (input as any).mustChangePassword === "boolean"
    ? (input as any).mustChangePassword
    : undefined;
  if (assignedRole === "OWNER" && input.password?.trim().toLowerCase() === email) {
    throw new ApiError(422, "OWNER_PASSWORD_MATCHES_EMAIL", "Choose an Owner password different from the account email.");
  }
  const isEmployeeRoleType = isEmployeeRole(assignedRole) && assignedRole !== "ADMIN";
  const isPermanent = explicitMustChange !== undefined
    ? !explicitMustChange
    : (isEmployeeRoleType
        ? true
        : (explicitPassword || assignedRole === "CLIENT"));
  const temporaryPassword = (input as any).password || (isEmployeeRoleType ? email : (assignedRole === "CLIENT" ? email : generateTemporaryPassword()));
  const passwordHash = await hashPassword(temporaryPassword);
  const mustChangePassword = isPermanent ? 0 : 1;
  const statements: D1PreparedStatement[] = [
    context.env.DB.prepare("INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, department, department_id, address, emergency_contact_number, bank_account_number, bank_name, bank_ifsc_code, bank_branch_name, must_change_password) VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(userId, email, passwordHash, assignedRole, input.fullName, departmentName, departmentId, input.address ?? null, input.emergencyContactNumber ?? null, input.bankAccountNumber ?? null, input.bankName ?? null, input.bankIfscCode ?? null, input.bankBranchName ?? null, mustChangePassword),
  ];
  let clientId: string | null = null;
  let clientCode: string | null = null;

  if (assignedRole === "CLIENT") {
    clientId = crypto.randomUUID();
    clientCode = makeCode("TAV", input.fullName, clientId);
    statements.push(
      context.env.DB.prepare(
        "INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(clientId, clientCode, userId, input.fullName, email, input.contactNumber ?? "N/A")
    );
    statements.push(...await prepareNewClientPermissionStatements(context.env.DB, clientId, actor.id, clientPortalNewClientDefaults));
  } else if (isEmployee || isEmployeeRole(assignedRole)) {
    const today = new Date().toISOString().split("T")[0]!;
    statements.push(
      context.env.DB.prepare("INSERT INTO employees (id, employee_code, user_id, department_id, full_name, email, contact_number, designation, salary_paise, joining_date, assigned_shift_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(employeeId, employeeCode, userId, departmentId, input.fullName, email, input.contactNumber ?? "N/A", input.designation ?? assignedRole, salaryPaise, input.joiningDate ?? today, input.assignedShiftId ?? null),
    );
    statements.push(...stageAssignments);
  }
  if (input.moduleIds !== undefined) {
    if (input.moduleIds.length === 0) {
      statements.push(
        context.env.DB.prepare(
          "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, '__NONE__')"
        ).bind(crypto.randomUUID(), userId)
      );
    } else {
      for (const modId of input.moduleIds) {
        if (erpModuleIds.includes(modId as any)) {
          statements.push(
            context.env.DB.prepare(
              "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, ?)"
            ).bind(crypto.randomUUID(), userId, modId)
          );
        }
      }
    }
  } else if (assignedRole !== "SUPER_ADMIN") {
    const defaultMods = getDefaultModulesForRole(inputRole);
    for (const modId of defaultMods) {
      if (erpModuleIds.includes(modId as any)) {
        statements.push(
          context.env.DB.prepare(
            "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, ?)"
          ).bind(crypto.randomUUID(), userId, modId)
        );
      }
    }
  }
  if (input.bankAccountHolderName) {
    statements.push(context.env.DB.prepare("UPDATE users SET bank_account_holder_name=? WHERE id=?")
      .bind(input.bankAccountHolderName, userId));
  }
  await context.env.DB.batch(draftCompletion
    ? [draftCompletion.guard, ...statements, ...attendance, ...draftCompletion.statements]
    : [...statements, ...attendance]);
  if (draftCompletion) await removeEmployeeDraftFiles(context, draftCompletion.removed);
  await writeSecurityAudit(context, { actorId: actor.id, action: "USER_CREATED", targetType: "USER", targetId: userId, context: { role: assignedRole } });

  let setupToken: string | undefined;
  let setupUrl: string | undefined;
  try {
    const tokenInfo = await createPasswordResetToken(context.env, userId, actor.id);
    setupToken = tokenInfo.token;
    setupUrl = `/reset-password?token=${tokenInfo.token}`;
  } catch {
    // non-fatal
  }

  return context.json({
    id: userId,
    employeeId: isEmployeeRole(assignedRole) ? employeeId : null,
    employeeCode: isEmployeeRole(assignedRole) ? employeeCode : null,
    clientId,
    clientCode,
    temporaryPassword,
    setupToken,
    setupUrl,
  }, 201);
}

function parseClientPermissionValues(raw: Record<string, boolean> | undefined): ClientPortalPermissionValues {
  const values = { ...clientPortalCompatibilityDefaults, ...(raw ?? {}) } as ClientPortalPermissionValues;
  const unknown = Object.keys(raw ?? {}).find((key) => !clientPortalPermissionKeys.includes(key as any));
  if (unknown) throw new ApiError(422, "CLIENT_PERMISSION_KEY_INVALID", `Unknown client portal permission '${unknown}'`);
  if (Object.values(raw ?? {}).some((value) => typeof value !== "boolean")) throw new ApiError(422, "CLIENT_PERMISSION_VALUE_INVALID", "Permission values must be boolean");
  try { assertValidClientPortalPermissionConfiguration(values); }
  catch (error) { throw new ApiError(422, "CLIENT_PERMISSION_DEPENDENCY_INVALID", error instanceof Error ? error.message : "Invalid client permission dependencies"); }
  return values;
}

adminRoutes.get("/clients/:clientId/permissions", clientAccountsAccess, requirePermission("users.read"), async (context) => {
  const clientId = context.req.param("clientId");
  const resolved = await resolveClientPortalPermissions(context.env.DB, { clientId });
  return context.json({ clientId, permissions: Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, resolved[key].enabled])), resolved });
});

adminRoutes.post("/clients/:clientId/permissions/impact", clientAccountsAccess, requirePermission("users.update"), async (context) => {
  const input = await parseJson(context, z.object({ permissions: z.record(z.string(), z.boolean()) }));
  const permissions = parseClientPermissionValues(input.permissions);
  return context.json(await previewClientPortalPermissionChanges(context.env.DB, context.req.param("clientId"), permissions));
});

adminRoutes.patch("/clients/:clientId", clientAccountsAccess, requirePermission("users.update"), async (context) => {
  const clientId = context.req.param("clientId");
  const input = await parseJson(context, z.object({
    fullName: z.string().trim().min(2).max(120),
    contactNumber: z.string().trim().min(7).max(24),
    permissions: z.record(z.string(), z.boolean()),
  }));
  const permissions = parseClientPermissionValues(input.permissions);
  const client = await context.env.DB.prepare("SELECT c.user_id userId FROM clients c JOIN users u ON u.id=c.user_id WHERE c.id=? AND u.role='CLIENT'").bind(clientId).first<{ userId: string }>();
  if (!client) throw new ApiError(404, "CLIENT_NOT_FOUND", "Client not found");
  const actor = context.get("user");
  const auditId = crypto.randomUUID();
  const next = await setClientPortalPermissionDefaults(context.env.DB, actor, clientId, permissions, { prependStatements: [
    context.env.DB.prepare("UPDATE clients SET full_name=?,contact_number=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(input.fullName, input.contactNumber, clientId),
    context.env.DB.prepare("UPDATE users SET display_name=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND role='CLIENT'").bind(input.fullName, client.userId),
    await prepareSecurityAudit(context, {actorId:actor.id, action:"CLIENT_UPDATED", targetType:"CLIENT", targetId:clientId}, auditId),
  ] });
  return context.json({ id: clientId, permissions: next });
});

const projectClientAccess = async (context: Context<AppBindings>, next: () => Promise<void>) => {
  const actor = context.get("user");
  if (actor.modules?.includes("workspace_access_explicit") ||
      actor.modules?.includes(workspaceModuleDenial("clients"))) return clientAccountsAccess(context, next);
  return next();
};

adminRoutes.get("/projects/:projectId/client-permissions", requireAnyModule("user_management", "projects"), projectClientAccess, requirePermission("users.read"), async (context) => {
  const projectId = context.req.param("projectId");
  const assigned = await context.env.DB.prepare(`SELECT c.id clientId,c.full_name fullName,pc.is_primary isPrimary
    FROM project_clients pc JOIN clients c ON c.id=pc.client_id WHERE pc.project_id=? ORDER BY pc.is_primary DESC,c.full_name`)
    .bind(projectId).all<{ clientId: string; fullName: string; isPrimary: number }>();
  const clients = await Promise.all((assigned.results ?? []).map(async (client) => {
    const defaults = await resolveClientPortalPermissions(context.env.DB, { clientId: client.clientId });
    const effective = await resolveClientPortalPermissions(context.env.DB, { clientId: client.clientId, projectId });
    return { ...client, defaults, effective };
  }));
  return context.json({ projectId, clients });
});

adminRoutes.post("/projects/:projectId/clients/:clientId/permissions/impact", requireAnyModule("user_management", "projects"), projectClientAccess, requirePermission("users.update"), async (context) => {
  const input = await parseJson(context, z.object({ permissions: z.record(z.string(), z.boolean()) }));
  return context.json(await previewClientPortalPermissionChanges(context.env.DB, context.req.param("clientId"), input.permissions, context.req.param("projectId")));
});

adminRoutes.put("/projects/:projectId/clients/:clientId/permissions", requireModule("user_management"), projectClientAccess, requirePermission("users.update"), async (context) => {
  const input = await parseJson(context, z.object({ overrides: z.record(z.string(), z.boolean()) }));
  const permissions = await setProjectClientPermissionOverrides(context.env.DB, context.get("user"), context.req.param("projectId"), context.req.param("clientId"), input.overrides);
  return context.json({ permissions });
});

adminRoutes.patch("/projects/:projectId/clients/:clientId/permissions", requireAnyModule("user_management", "projects"), projectClientAccess, requirePermission("users.update"), async (context) => {
  const input = await parseJson(context, z.object({ overrides: z.record(z.string(), z.boolean()), inherit: z.array(z.string()) }));
  const permissions = await replaceProjectClientPermissionOverrides(context.env.DB, context.get("user"), context.req.param("projectId"), context.req.param("clientId"), input.overrides, input.inherit);
  return context.json({ permissions });
});

adminRoutes.delete("/projects/:projectId/clients/:clientId/permissions", requireModule("user_management"), projectClientAccess, requirePermission("users.update"), async (context) => {
  const input = await parseJson(context, z.object({ keys: z.array(z.string()).min(1) }));
  const permissions = await removeProjectClientPermissionOverrides(context.env.DB, context.get("user"), context.req.param("projectId"), context.req.param("clientId"), input.keys);
  return context.json({ permissions });
});

adminRoutes.post("/clients", clientAccountsAccess, requirePermission("users.create"), async (context) => {
  const input = await parseJson(context, z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    contactNumber: z.string().trim().min(7).max(24),
    address: z.string().trim().max(300).optional(),
    password: z.string().max(128).optional(),
    permissions: z.record(z.string(), z.boolean()).optional(),
  }));
  const actor = context.get("user");
  const email = input.email.toLowerCase();
  const userId = crypto.randomUUID();
  const clientId = crypto.randomUUID();
  const clientCode = makeCode("TAV", input.fullName, clientId);
  const permissions = parseClientPermissionValues({ ...clientPortalNewClientDefaults, ...input.permissions });
  const permissionStatements = await prepareNewClientPermissionStatements(context.env.DB, clientId, actor.id, permissions);

  const duplicate = await context.env.DB.prepare(
    "SELECT 1 FROM users u LEFT JOIN clients c ON c.user_id=u.id WHERE u.email=? OR c.email=? LIMIT 1"
  ).bind(email, email).first();
  if (duplicate) throw new ApiError(409, "CLIENT_EMAIL_CONFLICT", "This email address is already registered to an existing user account");

  // Client default password is the client's registered email address
  const temporaryPassword = input.password?.trim() || email;
  const passwordHash = await hashPassword(temporaryPassword);

  await context.env.DB.batch([
    context.env.DB.prepare(
      "INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password) VALUES (?, ?, ?, CURRENT_TIMESTAMP, 'CLIENT', ?, 0)"
    ).bind(userId, email, passwordHash, input.fullName),
    context.env.DB.prepare(
      "INSERT INTO clients (id, client_code, user_id, full_name, email, contact_number) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(clientId, clientCode, userId, input.fullName, email, input.contactNumber),
    ...permissionStatements,
  ]);

  await writeSecurityAudit(context, { actorId: actor.id, action: "CLIENT_CREATED", targetType: "CLIENT", targetId: clientId, context: { clientCode } });

  let setupToken: string | undefined;
  let setupUrl: string | undefined;
  try {
    const tokenInfo = await createPasswordResetToken(context.env, userId, actor.id);
    setupToken = tokenInfo.token;
    setupUrl = `/reset-password?token=${tokenInfo.token}`;
  } catch {
    // non-fatal
  }

  return context.json({
    id: userId,
    clientId,
    clientCode,
    temporaryPassword,
    setupToken,
    setupUrl,
  }, 201);
});

async function handleUserUpdate(context: Context<AppBindings>) {

  const actor = context.get("user");
  const userId = context.req.param("id") ?? context.req.param("userId");
  const input = await parseJson(context, adminUserUpdateSchema);
  const target = await context.env.DB.prepare(`SELECT u.id, u.role, u.display_name displayName, u.department, u.department_id departmentId, u.address,
    u.emergency_contact_number emergencyContactNumber, u.bank_account_number bankAccountNumber, u.bank_name bankName,
    u.bank_ifsc_code bankIfscCode, u.bank_branch_name bankBranchName, e.id employeeId, e.department_id employeeDepartmentId, e.contact_number contactNumber, e.designation, e.salary_paise salaryPaise, e.joining_date joiningDate
    FROM users u LEFT JOIN employees e ON e.user_id = u.id WHERE u.id=?`)
    .bind(userId)
    .first<{
      id: string;
      employeeId: string | null;
      employeeDepartmentId: string | null;
      role: AppBindings["Variables"]["user"]["role"];
      displayName: string;
      department: string | null;
      departmentId: string | null;
      address: string | null;
      emergencyContactNumber: string | null;
      bankAccountNumber: string | null;
      bankName: string | null;
      bankIfscCode: string | null;
      bankBranchName: string | null;
      contactNumber: string | null;
      designation: string | null;
      salaryPaise: number | null;
      joiningDate: string | null;
    }>();
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  assertAccountScope(context, target.role);
  if (input.role && actor.id === target.id) throw new ApiError(403, "SELF_ROLE_CHANGE_FORBIDDEN", "You cannot change your own role");
  if (input.role && !canAssignRole(actor.role, input.role)) throw new ApiError(403, "ROLE_ASSIGNMENT_FORBIDDEN", "You cannot assign this role");
  if (!canManageAccount(actor.role, target.role)) throw new ApiError(403, "USER_UPDATE_FORBIDDEN", "You cannot manage this account.");
  if (input.role && input.role !== target.role && (!target.employeeId || !isEmployeeRole(input.role) || !isEmployeeRole(target.role))) {
    throw new ApiError(422, "EMPLOYEE_ROLE_CHANGE_REQUIRED", "Role changes must retain an existing employee account.");
  }
  const displayName = input.displayName ?? target.displayName;
  const role = input.role ?? target.role;
  const salaryPaise = input.salaryPaise === undefined ? target.salaryPaise : input.salaryPaise;
  if (target.employeeId) requireMonthlySalary(salaryPaise);
  let attendance: D1PreparedStatement[] = [];
  const validateEmployeeForm = input.employeeForm && target.employeeId && isEmployeeRole(role);
  const updatesAssignments = input.assignedShiftId !== undefined || Boolean(input.attendanceConfiguration && Object.keys(input.attendanceConfiguration).length);
  const attendancePlan = validateEmployeeForm || updatesAssignments ? await getActivePlan(context) : undefined;
  if (attendancePlan) {
    if (!target.employeeId || !isEmployeeRole(role)) throw new ApiError(422, "EMPLOYEE_REQUIRED", "Attendance assignments apply to employee accounts.");
    attendance = await prepareEmployeeAttendanceConfiguration(context.env.DB, attendancePlan, actor,
      target.employeeId, input.attendanceConfiguration, validateEmployeeForm ? "edit" : undefined, input.assignedShiftId);
  }
  const contactNumber = input.contactNumber ?? target.contactNumber ?? "N/A";
  const designation = input.designation ?? target.designation ?? role;

  let departmentId: string | null = target.departmentId;
  let departmentName: string | null = target.department;
  const updateDeptIds: string[] | undefined = (input as any).departmentIds && Array.isArray((input as any).departmentIds)
    ? (input as any).departmentIds
    : (input.departmentId !== undefined ? (input.departmentId ? [input.departmentId] : []) : undefined);

  const departmentProvided = updateDeptIds !== undefined || input.department !== undefined;
  if (target.employeeId || isEmployeeRole(role)) {
    if (departmentProvided) {
      const department = await resolveEmployeeDepartment(context.env.DB, input);
      departmentId = department.id;
      departmentName = department.name;
    }
    if ((!departmentProvided || !departmentId) &&
      await requiresEmployeeDepartmentSelection(context.env.DB, target.department, target.departmentId, target.employeeDepartmentId)) {
      throw new ApiError(422, "EMPLOYEE_DEPARTMENT_SELECTION_REQUIRED", "Select one department before saving this employee.");
    }
  } else if (updateDeptIds !== undefined) {
    if (updateDeptIds.length === 0) {
      departmentId = null;
      departmentName = null;
    } else {
      const placeholders = updateDeptIds.map(() => "?").join(",");
      const activeDepts = await context.env.DB.prepare(
        `SELECT id, name, is_active isActive FROM departments WHERE id IN (${placeholders})`
      ).bind(...updateDeptIds).all<{ id: string; name: string; isActive: number }>();
      const found = activeDepts.results ?? [];
      if (found.length !== updateDeptIds.length) {
        throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "One or more selected departments do not exist");
      }
      const inactive = found.filter((d) => !d.isActive || d.name.includes("[Archived") || d.name.includes("[Deleted"));
      if (inactive.length > 0) {
        throw new ApiError(400, "DEPARTMENT_INACTIVE", "One or more selected departments are inactive or archived");
      }
      departmentId = updateDeptIds[0] ?? null;
      departmentName = updateDeptIds.map((id) => found.find((d) => d.id === id)?.name).filter(Boolean).join(", ");
    }
  } else if (input.department !== undefined) {
    if (!input.department) {
      departmentId = null;
      departmentName = null;
    } else {
      const dept = await context.env.DB.prepare("SELECT id, name FROM departments WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1").bind(input.department).first<{ id: string; name: string }>();
      if (dept) {
        departmentId = dept.id;
        departmentName = dept.name;
      } else {
        departmentId = null;
        departmentName = input.department;
      }
    }
  }

  const statements = [
    context.env.DB.prepare("UPDATE users SET display_name=?, department=?, department_id=?, address=?, emergency_contact_number=?, bank_account_number=?, bank_name=?, bank_ifsc_code=?, bank_branch_name=?, role=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(displayName, departmentName, departmentId, input.address !== undefined ? input.address : target.address, input.emergencyContactNumber !== undefined ? input.emergencyContactNumber : target.emergencyContactNumber, input.bankAccountNumber !== undefined ? input.bankAccountNumber : target.bankAccountNumber, input.bankName !== undefined ? input.bankName : target.bankName, input.bankIfscCode !== undefined ? input.bankIfscCode : target.bankIfscCode, input.bankBranchName !== undefined ? input.bankBranchName : target.bankBranchName, role, userId),
  ];
  if (input.bankAccountHolderName !== undefined) {
    statements.push(context.env.DB.prepare("UPDATE users SET bank_account_holder_name=? WHERE id=?")
      .bind(input.bankAccountHolderName, userId));
  }
  const employeeDepartmentId = departmentProvided ? departmentId : target.employeeDepartmentId;
  if (attendancePlan?.features.includes("employee_attendance_automation") && input.assignedShiftId !== undefined) {
    const shiftIdToSet = input.assignedShiftId ? String(input.assignedShiftId).trim() : null;
      statements.push(
      context.env.DB.prepare("UPDATE employees SET full_name=?, department_id=?, contact_number=?, designation=?, salary_paise=?, joining_date=?, assigned_shift_id=?, updated_at=CURRENT_TIMESTAMP WHERE user_id=?").bind(displayName, employeeDepartmentId, contactNumber, designation, salaryPaise, input.joiningDate !== undefined ? input.joiningDate : target.joiningDate, shiftIdToSet, userId)
    );
  } else {
    statements.push(
      context.env.DB.prepare("UPDATE employees SET full_name=?, department_id=?, contact_number=?, designation=?, salary_paise=?, joining_date=?, updated_at=CURRENT_TIMESTAMP WHERE user_id=?").bind(displayName, employeeDepartmentId, contactNumber, designation, salaryPaise, input.joiningDate !== undefined ? input.joiningDate : target.joiningDate, userId)
    );
  }
  if (role !== target.role) statements.push(context.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(userId));

  if (input.moduleIds !== undefined) {
    if (input.moduleIds.includes("admin_settings")) {
      throw new ApiError(403, "FORBIDDEN", "Admin Settings is reserved for Super Admin accounts.");
    }
    const planInfo = await getActivePlan(context);
    if (planInfo?.valid && planInfo?.plan) {
      const unauthorized = input.moduleIds.filter((m) => !isModuleAllowedForPlan(m, planInfo.plan, planInfo.developmentAttendanceMode ? planInfo.features : undefined));
      if (unauthorized.length > 0) {
        throw new ApiError(
          403,
          "MODULE_PERMISSION_DENIED",
          `The following modules are not available under your active subscription plan: ${unauthorized.join(", ")}`
        );
      }
    }
  }

  if (target.employeeId) {
    if (input.stageTemplateIds !== undefined || input.additionalStageIds !== undefined || input.subStageTemplateIds !== undefined) {
      const stageAssignments = await prepareEmployeeStageAssignments(context.env.DB, target.employeeId, employeeDepartmentId ?? departmentId, input);
      await assertProjectStageAssignmentsRemainEligible(
        context.env.DB,
        target.employeeId,
        new Set([...(input.stageTemplateIds ?? []), ...(input.additionalStageIds ?? [])]),
        new Set(input.subStageTemplateIds ?? []),
      );
      statements.push(
        context.env.DB.prepare("DELETE FROM employee_stage_assignments WHERE employee_id = ?").bind(target.employeeId),
        ...stageAssignments,
      );
    } else if (departmentProvided && (departmentId !== target.departmentId || departmentId !== target.employeeDepartmentId || departmentName !== target.department)) {
      statements.push(context.env.DB.prepare(`WITH allowed AS (${employeeDepartmentStagesSql})
        DELETE FROM employee_stage_assignments WHERE employee_id = ?2 AND NOT EXISTS (
          SELECT 1 FROM allowed WHERE allowed.stageId = employee_stage_assignments.stage_template_id
            AND (employee_stage_assignments.sub_stage_template_id IS NULL OR allowed.subStageId = employee_stage_assignments.sub_stage_template_id)
        )`).bind(departmentId, target.employeeId));
    }
  }

  const accessChanges = input.moduleAccessChanges;
  if (accessChanges && (accessChanges.add.length || accessChanges.remove.length)) {
    if (role === "CLIENT" || target.role === "SUPER_ADMIN" || !canManageAccount(actor.role, target.role)) {
      throw new ApiError(403, "MODULE_PERMISSION_DENIED", "Module access for this account cannot be changed.");
    }
    const plan = await getActivePlan(context);
    const eligible = new Set(getEmployeeAccessGroups({ name: plan.plan, valid: plan.valid, features: [...plan.features], developmentAttendanceMode: plan.developmentAttendanceMode }, role)
      .flatMap(({ options }) => options.map(({ id }) => id)));
    const canRevokeFullPayroll = actor.role === "SUPER_ADMIN" && plan.valid && plan.features.includes("payroll_management");
    if (accessChanges.add.some((id) => !eligible.has(id)) ||
        accessChanges.remove.some((id) => !eligible.has(id) && !(canRevokeFullPayroll && id === "payroll_management"))) {
      throw new ApiError(403, "MODULE_PERMISSION_DENIED", "These module changes are unavailable for the active plan or role.");
    }

    // Accounts without explicit grants inherit their role defaults. Materialize those first so
    // an edit changes only the requested grants, including when some defaults are unavailable today.
    const defaults = getDefaultModulesForRole(target.role).map((moduleId) => ({ id: crypto.randomUUID(), moduleId }));
    statements.push(context.env.DB.prepare(`INSERT INTO user_module_permissions (id, user_id, module_id)
      SELECT json_extract(entry.value, '$.id'), ?1, json_extract(entry.value, '$.moduleId')
      FROM json_each(?2) AS entry WHERE NOT EXISTS (SELECT 1 FROM user_module_permissions WHERE user_id = ?1)`)
      .bind(userId, JSON.stringify(defaults)));
    if (accessChanges.remove.length) {
      statements.push(context.env.DB.prepare(`DELETE FROM user_module_permissions WHERE user_id = ?1
        AND module_id IN (SELECT value FROM json_each(?2))`).bind(userId, JSON.stringify(accessChanges.remove)));
    }
    const restored = accessChanges.add.filter(isWorkspaceModule).map(workspaceModuleDenial);
    if (restored.length) {
      statements.push(context.env.DB.prepare(`DELETE FROM user_module_permissions WHERE user_id = ?1
        AND module_id IN (SELECT value FROM json_each(?2))`).bind(userId, JSON.stringify(restored)));
    }
    const denied = accessChanges.remove.filter(isWorkspaceModule).map(workspaceModuleDenial);
    for (const id of [...accessChanges.add, ...denied]) {
      statements.push(context.env.DB.prepare(`INSERT INTO user_module_permissions (id, user_id, module_id)
        VALUES (?, ?, ?) ON CONFLICT(user_id, module_id) DO NOTHING`).bind(crypto.randomUUID(), userId, id));
    }
    statements.push(
      context.env.DB.prepare(`DELETE FROM user_module_permissions WHERE user_id = ?1 AND module_id = '__NONE__'
        AND EXISTS (SELECT 1 FROM user_module_permissions WHERE user_id = ?1 AND module_id <> '__NONE__')`).bind(userId),
      context.env.DB.prepare(`INSERT INTO user_module_permissions (id, user_id, module_id)
        SELECT ?2, ?1, '__NONE__' WHERE NOT EXISTS (SELECT 1 FROM user_module_permissions WHERE user_id = ?1)`)
        .bind(userId, crypto.randomUUID()),
    );
  }

  if (input.moduleIds !== undefined) {
    statements.push(
      context.env.DB.prepare("DELETE FROM user_module_permissions WHERE user_id = ?").bind(userId)
    );
    if (input.moduleIds.length === 0) {
      statements.push(
        context.env.DB.prepare(
          "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, '__NONE__')"
        ).bind(crypto.randomUUID(), userId)
      );
    } else {
      for (const modId of input.moduleIds) {
        if (erpModuleIds.includes(modId as any)) {
          statements.push(
            context.env.DB.prepare(
              "INSERT INTO user_module_permissions (id, user_id, module_id) VALUES (?, ?, ?)"
            ).bind(crypto.randomUUID(), userId, modId)
          );
        }
      }
    }
  }

  await context.env.DB.batch([...statements, ...attendance]);
  if (input.moduleIds !== undefined || accessChanges) {
    await writeSecurityAudit(context, {
      actorId: actor.id,
      action: "USER_PERMISSIONS_UPDATED",
      targetType: "USER",
      targetId: userId,
      context: accessChanges
        ? { addedModules: accessChanges.add.join(","), removedModules: accessChanges.remove.join(",") }
        : { moduleIds: input.moduleIds?.join(",") ?? "" },
    });
  }
  await writeSecurityAudit(context, { actorId: actor.id, action: role === target.role ? "USER_UPDATED" : "USER_ROLE_CHANGED", targetType: "USER", targetId: userId, context: { previousRole: target.role, role,
    ...(target.role === "OWNER" && displayName !== target.displayName ? { previousName: target.displayName, displayName } : {}) } });
  return context.json({ id: userId, displayName, department: departmentName, departmentId, role, moduleIds: input.moduleIds });
}
adminRoutes.patch("/users/:id", requireModule("user_management"), requirePermission("users.update"), handleUserUpdate);
adminRoutes.patch("/users/:userId", requireModule("user_management"), requirePermission("users.update"), handleUserUpdate);

async function handlePasswordReset(context: Context<AppBindings>) {
  const actor = context.get("user");
  const rawId = context.req.param("id") ?? context.req.param("userId") ?? context.req.param("employeeId");
  if (!rawId) throw new ApiError(400, "INVALID_REQUEST", "Target identifier is required");

  let target = await context.env.DB.prepare(
    "SELECT id, role, email, display_name, is_active FROM users WHERE id=?"
  ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN employees e ON e.user_id=u.id WHERE e.id=?"
    ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN clients c ON c.user_id=u.id WHERE c.id=?"
    ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN clients c ON c.user_id=u.id WHERE lower(c.email)=? OR lower(c.client_code)=?"
    ).bind(rawId.toLowerCase(), rawId.toLowerCase()).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN employees e ON e.user_id=u.id WHERE lower(e.email)=? OR lower(e.employee_code)=?"
    ).bind(rawId.toLowerCase(), rawId.toLowerCase()).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT id, role, email, display_name, is_active FROM users WHERE lower(email)=?"
    ).bind(rawId.toLowerCase()).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  assertAccountScope(context, target.role);

  const userId = target.id;
  if (actor.id === userId) throw new ApiError(403, "SELF_RESET_FORBIDDEN", "Use the change-password endpoint for your own account");

  if (!canManageAccount(actor.role, target.role)) {
    throw new ApiError(403, "FORBIDDEN", "You cannot manage credentials for this account.");
  }

  if (!target.is_active) {
    throw new ApiError(400, "ACCOUNT_INACTIVE", "Cannot reset password for a deactivated account. Reactivate the account first");
  }

  if (!target.email || !target.email.trim()) {
    throw new ApiError(400, "CREDENTIAL_DELIVERY_UNAVAILABLE", "Cannot deliver credentials: User has no registered email address");
  }

  const input = await parseJsonOptional(context, adminPasswordResetSchema, {});

  const recent = await context.env.DB.prepare(
    "SELECT COUNT(*) count FROM security_audit_logs WHERE actor_id=? AND action='USER_PASSWORD_RESET' AND created_at > datetime('now','-1 hour')"
  ).bind(actor.id).first<{ count: number }>();
  if (Number(recent?.count) >= 20) throw new ApiError(429, "RESET_RATE_LIMITED", "Too many password resets. Try again later");

  const explicitPassword = (input.password?.trim() || input.permanentPassword?.trim() || input.newPassword?.trim() || input.temporaryPassword?.trim()) || undefined;
  const isTemporaryRequest = input.isPermanent === false || Boolean(input.temporaryPassword?.trim());
  if (target.role === "OWNER" && explicitPassword?.toLowerCase() === target.email.trim().toLowerCase()) {
    throw new ApiError(422, "OWNER_PASSWORD_MATCHES_EMAIL", "Choose an Owner password different from the account email.");
  }
  const password = explicitPassword || (isTemporaryRequest || target.role === "OWNER" ? generateTemporaryPassword() : target.email);

  const isPermanent = input.isPermanent !== undefined ? Boolean(input.isPermanent) : (input.temporaryPassword && input.temporaryPassword.trim() ? false : true);
  const mustChangePassword = isPermanent ? 0 : 1;
  const passwordHash = await hashPassword(password);

  await context.env.DB.batch([
    context.env.DB.prepare(
      "UPDATE users SET password_hash=?, password_version=password_version+1, password_changed_at=CURRENT_TIMESTAMP, must_change_password=?, updated_at=CURRENT_TIMESTAMP WHERE id=?"
    ).bind(passwordHash, mustChangePassword, userId),
    context.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(userId),
  ]);

  try {
    await context.env.DB.prepare(
      "UPDATE password_reset_tokens SET used_at=CURRENT_TIMESTAMP WHERE user_id=? AND used_at IS NULL"
    ).bind(userId).run();
  } catch {
    // Non-fatal if table not initialized
  }

  const verifiedUser = await context.env.DB.prepare(
    "SELECT id, password_hash, must_change_password FROM users WHERE id=?"
  ).bind(userId).first<{ id: string; password_hash: string; must_change_password: number }>();

  if (!verifiedUser || verifiedUser.password_hash !== passwordHash) {
    throw new ApiError(500, "PASSWORD_RESET_PERSISTENCE_FAILED", "Failed to update user password in database");
  }

  await writeSecurityAudit(context, {
    actorId: actor.id,
    action: "USER_PASSWORD_RESET",
    targetType: "USER",
    targetId: userId,
    context: { isPermanent },
  });

  let setupToken: string | undefined;
  let setupUrl: string | undefined;
  try {
    const tokenInfo = await createPasswordResetToken(context.env, userId, actor.id);
    setupToken = tokenInfo.token;
    setupUrl = `/reset-password?token=${tokenInfo.token}`;
  } catch {
    // non-fatal
  }

  return context.json({
    success: true,
    id: userId,
    email: target.email,
    temporaryPassword: password,
    password,
    setupToken,
    setupUrl,
    isPermanent: Boolean(isPermanent),
    mustChangePassword: Boolean(mustChangePassword),
    message: "Password reset successfully. The user can log in directly.",
  });
}
adminRoutes.post("/users/:id/reset-password", accountWriteAccess, requirePermission("users.update"), handlePasswordReset);
adminRoutes.post("/users/:userId/reset-password", accountWriteAccess, requirePermission("users.update"), handlePasswordReset);
adminRoutes.post("/employees/:id/reset-password", requireModule("user_management"), requirePermission("users.update"), handlePasswordReset);
adminRoutes.post("/employees/:employeeId/reset-password", requireModule("user_management"), requirePermission("users.update"), handlePasswordReset);
adminRoutes.post("/clients/:id/reset-password", clientAccountsAccess, requirePermission("users.update"), handlePasswordReset);
adminRoutes.post("/clients/:clientId/reset-password", clientAccountsAccess, requirePermission("users.update"), handlePasswordReset);

async function handleSetupToken(context: Context<AppBindings>) {
  const actor = context.get("user");
  const rawId = context.req.param("id") ?? context.req.param("userId") ?? context.req.param("employeeId") ?? context.req.param("clientId") ?? "";

  let target = await context.env.DB.prepare(
    "SELECT id, role, email, display_name, is_active FROM users WHERE id=?"
  ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN clients c ON c.user_id=u.id WHERE c.id=?"
    ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT u.id, u.role, u.email, u.display_name, u.is_active FROM users u JOIN employees e ON e.user_id=u.id WHERE e.id=?"
    ).bind(rawId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) {
    target = await context.env.DB.prepare(
      "SELECT id, role, email, display_name, is_active FROM users WHERE lower(email)=?"
    ).bind(rawId.toLowerCase()).first<{ id: string; role: AppBindings["Variables"]["user"]["role"]; email: string; display_name: string; is_active: number }>();
  }

  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  assertAccountScope(context, target.role);

  if (!canManageAccount(actor.role, target.role)) {
    throw new ApiError(403, "FORBIDDEN", "You cannot manage credentials for this account.");
  }

  if (!target.is_active) {
    throw new ApiError(400, "ACCOUNT_INACTIVE", "Cannot generate setup token for a deactivated account. Reactivate the account first");
  }

  if (!target.email || !target.email.trim()) {
    throw new ApiError(400, "EMAIL_REQUIRED", "User has no registered email address");
  }

  const tokenInfo = await createPasswordResetToken(context.env, target.id, actor.id);

  if (isEmailServiceConfigured(context.env)) {
    try {
      const origin = context.req.header("origin") || "";
      const fullResetUrl = origin ? `${origin}/reset-password?token=${tokenInfo.token}` : `/reset-password?token=${tokenInfo.token}`;
      await sendPasswordResetEmail(context.env, {
        to: target.email,
        displayName: target.display_name,
        resetLink: fullResetUrl,
      });
    } catch (err) {
      console.warn("Failed to send reset email:", err);
    }
  }

  await writeSecurityAudit(context, {
    actorId: actor.id,
    action: "USER_SETUP_TOKEN_GENERATED",
    targetType: "USER",
    targetId: target.id,
    context: { email: target.email },
  });

  return context.json({
    success: true,
    userId: target.id,
    email: target.email,
    displayName: target.display_name,
    token: tokenInfo.token,
    setupUrl: `/reset-password?token=${tokenInfo.token}`,
    expiresAt: tokenInfo.expiresAt,
  });
}
adminRoutes.post("/users/:id/setup-token", accountWriteAccess, requirePermission("users.update"), handleSetupToken);
adminRoutes.post("/users/:userId/setup-token", accountWriteAccess, requirePermission("users.update"), handleSetupToken);
adminRoutes.post("/employees/:id/setup-token", requireModule("user_management"), requirePermission("users.update"), handleSetupToken);
adminRoutes.post("/employees/:employeeId/setup-token", requireModule("user_management"), requirePermission("users.update"), handleSetupToken);
adminRoutes.post("/clients/:id/setup-token", clientAccountsAccess, requirePermission("users.update"), handleSetupToken);
adminRoutes.post("/clients/:clientId/setup-token", clientAccountsAccess, requirePermission("users.update"), handleSetupToken);

async function handleUserDisable(context: Context<AppBindings>) {
  const actor = context.get("user");
  const userId = context.req.param("id") ?? context.req.param("userId");
  if (actor.id === userId) throw new ApiError(403, "SELF_DISABLE_FORBIDDEN", "You cannot disable your own account");
  const input = await parseJson(context, adminDisableSchema);
  const target = await context.env.DB.prepare("SELECT id, role FROM users WHERE id=?").bind(userId).first<{ id: string; role: AppBindings["Variables"]["user"]["role"] }>();
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  assertAccountScope(context, target.role);
  if (!canManageAccount(actor.role, target.role)) throw new ApiError(403, "USER_DISABLE_FORBIDDEN", "Only a super administrator can disable administrators");
  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE users SET is_active=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(input.disabled ? 0 : 1, userId),
    context.env.DB.prepare("UPDATE employees SET employment_status=?, updated_at=CURRENT_TIMESTAMP WHERE user_id=?").bind(input.disabled ? "INACTIVE" : "ACTIVE", userId),
    ...(input.disabled ? [context.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(userId)] : []),
  ]);
  await writeSecurityAudit(context, { actorId: actor.id, action: input.disabled ? "USER_DISABLED" : "USER_ENABLED", targetType: "USER", targetId: userId, context: { role: target.role, isActive: !input.disabled } });
  return context.json({ id: userId, disabled: input.disabled });
}
adminRoutes.post("/users/:id/disable", accountWriteAccess, requirePermission("users.disable"), handleUserDisable);
adminRoutes.post("/users/:userId/disable", accountWriteAccess, requirePermission("users.disable"), handleUserDisable);

async function handleLoginHistory(context: Context<AppBindings>) {
  const userId = context.req.param("id") ?? context.req.param("userId");
  const target = await context.env.DB.prepare("SELECT role, email, last_successful_login_at lastSuccessfulLoginAt FROM users WHERE id=?").bind(userId).first();
  if (!target) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  if (!canManageAccount(context.get("user").role, target.role as UserRole)) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  }
  const events = await context.env.DB.prepare("SELECT action, outcome, context_json context, created_at createdAt FROM security_audit_logs WHERE target_type='USER' AND target_id=? AND action LIKE 'AUTH_%' ORDER BY created_at DESC LIMIT 50").bind(userId).all();
  return context.json({ user: target, events: events.results });
}
adminRoutes.get("/users/:id/login-history", requireModule("user_management"), requirePermission("users.read"), handleLoginHistory);
adminRoutes.get("/users/:userId/login-history", requireModule("user_management"), requirePermission("users.read"), handleLoginHistory);

// ==========================================
// GUARDED RECORD DELETION HANDLERS
// ==========================================

// 1. Delete Department (Permanent Physical Deletion for unused departments; protected when referenced)
adminRoutes.delete("/departments/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), requireAnyModule("departments", "configuration"), async (context) => {
  const id = context.req.param("id");
  const existing = await context.env.DB.prepare(
    "SELECT id, name, code, is_active FROM departments WHERE id = ?"
  ).bind(id).first<{ id: string; name: string; code: string; is_active: number }>();
  if (!existing) throw new ApiError(404, "DEPARTMENT_NOT_FOUND", "Department not found");

  // Check existing tables to prevent errors in different migration environments
  const tableRows = await context.env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('employees', 'users', 'stage_templates', 'sub_stage_templates', 'project_sub_stages', 'stage_template_departments', 'sub_stage_template_departments', 'shifts', 'project_departments', 'expense_type_departments')"
  ).all<{ name: string }>();
  const tables = new Set((tableRows.results || []).map((r) => r.name));

  let employeeRefs = 0;
  let stageRefs = 0;
  let shiftRefs = 0;
  let projectRefs = 0;

  if (tables.has("employees")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM employees WHERE department_id = ?").bind(id).first<{ count: number }>();
    employeeRefs += Number(r?.count || 0);
  }
  if (tables.has("users")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM users WHERE department_id = ?").bind(id).first<{ count: number }>();
    employeeRefs += Number(r?.count || 0);
  }
  if (tables.has("stage_templates")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM stage_templates WHERE department_id = ?").bind(id).first<{ count: number }>();
    stageRefs += Number(r?.count || 0);
  }
  if (tables.has("sub_stage_templates")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM sub_stage_templates WHERE department_id = ?").bind(id).first<{ count: number }>();
    stageRefs += Number(r?.count || 0);
  }
  if (tables.has("project_sub_stages")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM project_sub_stages WHERE department_id = ?").bind(id).first<{ count: number }>();
    stageRefs += Number(r?.count || 0);
  }
  if (tables.has("stage_template_departments")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM stage_template_departments WHERE department_id = ?").bind(id).first<{ count: number }>();
    stageRefs += Number(r?.count || 0);
  }
  if (tables.has("sub_stage_template_departments")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM sub_stage_template_departments WHERE department_id = ?").bind(id).first<{ count: number }>();
    stageRefs += Number(r?.count || 0);
  }
  if (tables.has("shifts")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM shifts WHERE department_id = ?").bind(id).first<{ count: number }>();
    shiftRefs += Number(r?.count || 0);
  }
  if (tables.has("project_departments")) {
    const r = await context.env.DB.prepare("SELECT COUNT(*) as count FROM project_departments WHERE department_id = ?").bind(id).first<{ count: number }>();
    projectRefs += Number(r?.count || 0);
  }

  const reasons: string[] = [];
  if (employeeRefs > 0) reasons.push(`${employeeRefs} employee(s)`);
  if (stageRefs > 0) reasons.push(`${stageRefs} stage(s) or stage template(s)`);
  if (shiftRefs > 0) reasons.push(`${shiftRefs} shift(s)`);
  if (projectRefs > 0) reasons.push(`${projectRefs} project(s)`);

  if (reasons.length > 0) {
    throw new ApiError(
      409,
      "DEPARTMENT_IN_USE",
      `Cannot delete department "${existing.name}": it is currently referenced by ${reasons.join(", ")}. Please reassign or remove these dependencies before deleting.`
    );
  }

  // Unused department: permanently remove mapping records and the department itself
  const deleteStatements: D1PreparedStatement[] = [];
  if (tables.has("stage_template_departments")) deleteStatements.push(context.env.DB.prepare("DELETE FROM stage_template_departments WHERE department_id = ?").bind(id));
  if (tables.has("sub_stage_template_departments")) deleteStatements.push(context.env.DB.prepare("DELETE FROM sub_stage_template_departments WHERE department_id = ?").bind(id));
  if (tables.has("expense_type_departments")) deleteStatements.push(context.env.DB.prepare("DELETE FROM expense_type_departments WHERE department_id = ?").bind(id));
  if (tables.has("project_departments")) deleteStatements.push(context.env.DB.prepare("DELETE FROM project_departments WHERE department_id = ?").bind(id));
  deleteStatements.push(context.env.DB.prepare("DELETE FROM departments WHERE id = ?").bind(id));
  await context.env.DB.batch(deleteStatements);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "DEPARTMENT_DELETED",
    targetType: "DEPARTMENT",
    targetId: id,
    context: { name: existing.name, code: existing.code },
  });

  return context.json({ success: true, message: `Department "${existing.name}" permanently deleted.` });
});

// 2. Delete Employee (Safe Soft-Delete preserving historical records)
adminRoutes.delete("/employees/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requireModule("user_management"), requirePermission("users.disable"), async (context) => {
  const id = context.req.param("id");
  const employee = await context.env.DB.prepare(
    "SELECT id, user_id, full_name, employee_code FROM employees WHERE id = ? OR user_id = ?"
  ).bind(id, id).first<{ id: string; user_id: string; full_name: string; employee_code: string }>();

  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");

  const targetUser = await context.env.DB.prepare("SELECT id, role, email FROM users WHERE id = ?").bind(employee.user_id).first<{ id: string; role: string; email: string }>();
  if (targetUser?.role === "SUPER_ADMIN") {
    throw new ApiError(400, "CANNOT_DELETE_SUPER_ADMIN", "Super Administrator accounts cannot be deleted.");
  }
  if (targetUser && !canManageAccount(context.get("user").role, targetUser.role as UserRole)) {
    throw new ApiError(403, "USER_DELETE_FORBIDDEN", "You cannot delete this account.");
  }

  const deps = await checkEmployeeDependencies(context.env.DB, employee.id, employee.user_id);

  try {
    if (deps === 0) {
      await purgeEmployeeAndUser(context.env.DB, employee.id, employee.user_id);
      await context.env.DB.prepare(
        "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json) VALUES (?, ?, 'EMPLOYEE_DELETED', 'EMPLOYEE', ?, ?, ?)"
      ).bind(
        crypto.randomUUID(),
        context.get("user").id,
        employee.id,
        JSON.stringify({ employmentStatus: "ACTIVE", isActive: 1, mode: "PERMANENT" }),
        JSON.stringify({ deleted: true })
      ).run();
    } else {
      await archiveInactiveEmployee(context.env.DB, employee.id, employee.user_id);
      await context.env.DB.prepare(
        "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, before_json, after_json) VALUES (?, ?, 'EMPLOYEE_DELETED', 'EMPLOYEE', ?, ?, ?)"
      ).bind(
        crypto.randomUUID(),
        context.get("user").id,
        employee.id,
        JSON.stringify({ employmentStatus: "ACTIVE", isActive: 1, mode: "ARCHIVED" }),
        JSON.stringify({ employmentStatus: "INACTIVE", isActive: 0, preservedRecords: deps })
      ).run();
    }
  } catch (dbErr: any) {
    console.error("Failed to delete employee from database:", dbErr);
    throw new ApiError(
      500,
      "EMPLOYEE_DELETE_FAILED",
      dbErr?.message || "Employee could not be deleted. Please try again."
    );
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "EMPLOYEE_DELETED",
    targetType: "EMPLOYEE",
    targetId: employee.id,
    context: { fullName: employee.full_name, employeeCode: employee.employee_code, userId: employee.user_id, mode: deps === 0 ? "PERMANENT" : "ARCHIVED" },
  });

  return context.json({ success: true, message: "Employee deleted successfully." });
});

// 3. Delete Client & User Account
adminRoutes.delete("/clients/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), clientAccountsAccess, requirePermission("users.disable"), async (context) => {
  const id = context.req.param("id");
  const client = await context.env.DB.prepare(
    `SELECT c.id, c.user_id, c.full_name, c.client_code FROM clients c JOIN users u ON u.id=c.user_id
     WHERE (c.id=? OR c.user_id=?) AND u.role='CLIENT'`
  ).bind(id, id).first<{ id: string; user_id: string; full_name: string; client_code: string }>();

  if (!client) throw new ApiError(404, "CLIENT_NOT_FOUND", "Client not found");

  const [projectClients, payments] = await Promise.all([
    context.env.DB.prepare("SELECT count(*) as c FROM project_clients WHERE client_id = ?").bind(client.id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM client_payment_submissions WHERE client_id = ?").bind(client.id).first<{ c: number }>(),
  ]);

  const projCount = projectClients?.c ?? 0;
  const payCount = payments?.c ?? 0;

  if (projCount > 0 || payCount > 0) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", `Cannot delete client "${client.full_name}": Client is linked to ${projCount} project(s) or payment records. Deactivate the client instead.`);
  }

  try {
    await context.env.DB.batch([
      context.env.DB.prepare("DELETE FROM clients WHERE id = ?").bind(client.id),
      context.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(client.user_id),
      context.env.DB.prepare("DELETE FROM notifications WHERE user_id = ?").bind(client.user_id),
      context.env.DB.prepare("UPDATE security_audit_logs SET actor_id = NULL WHERE actor_id = ?").bind(client.user_id),
      context.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(client.user_id),
    ]);
  } catch (dbErr) {
    console.error("Failed to delete client from database:", dbErr);
    throw new ApiError(
      500,
      "CLIENT_DELETE_FAILED",
      "Client could not be deleted. Please try again."
    );
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "CLIENT_DELETED",
    targetType: "CLIENT",
    targetId: client.id,
    context: { fullName: client.full_name, clientCode: client.client_code, userId: client.user_id },
  });

  return context.json({ success: true, message: `Client "${client.full_name}" deleted successfully` });
});

// 4. Delete General User Account
adminRoutes.delete("/users/:id", requireRole("SUPER_ADMIN"), requireModule("user_management"), async (context) => {
  const id = context.req.param("id");
  const user = await context.env.DB.prepare("SELECT id, role, email, display_name FROM users WHERE id = ?").bind(id).first<{ id: string; role: string; email: string; display_name: string }>();
  if (!user) throw new ApiError(404, "USER_NOT_FOUND", "User not found");

  if (user.role === "SUPER_ADMIN") {
    throw new ApiError(400, "CANNOT_DELETE_SUPER_ADMIN", "Super Administrator accounts cannot be deleted.");
  }

  // Check if employee or client
  const [employee, client, ledger] = await Promise.all([
    context.env.DB.prepare("SELECT id FROM employees WHERE user_id = ?").bind(id).first(),
    context.env.DB.prepare("SELECT id FROM clients WHERE user_id = ?").bind(id).first(),
    context.env.DB.prepare("SELECT count(*) as c FROM ledger_entries WHERE created_by = ?").bind(id).first<{ c: number }>(),
  ]);

  if (employee) throw new ApiError(400, "EMPLOYEE_RECORD_EXISTS", "This user is an employee. Please use the employee deletion action.");
  if (client) throw new ApiError(400, "CLIENT_RECORD_EXISTS", "This user is a client. Please use the client deletion action.");
  if ((ledger?.c ?? 0) > 0) throw new ApiError(400, "CANNOT_DELETE_REFERENCED", "User has created financial ledger records. Deactivate the user instead to preserve audit history.");

  try {
    await context.env.DB.batch([
      context.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
      context.env.DB.prepare("DELETE FROM notifications WHERE user_id = ?").bind(id),
      context.env.DB.prepare("DELETE FROM user_module_permissions WHERE user_id = ?").bind(id),
      context.env.DB.prepare("UPDATE security_audit_logs SET actor_id = NULL WHERE actor_id = ?").bind(id),
      context.env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
    ]);
  } catch (dbErr) {
    console.error("Failed to delete user from database:", dbErr);
    throw new ApiError(
      500,
      "USER_DELETE_FAILED",
      "User could not be deleted. Please try again."
    );
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "USER_DELETED",
    targetType: "USER",
    targetId: id,
    context: { email: user.email, role: user.role },
  });

  return context.json({ success: true, message: `User "${user.display_name}" deleted successfully` });
});

// 5. Delete Project Type
adminRoutes.delete("/project-types/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), requireAnyModule("manage_stages", "configuration"), async (context) => {
  const id = context.req.param("id");
  const projectType = await context.env.DB.prepare("SELECT id, name FROM project_types WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!projectType) throw new ApiError(404, "PROJECT_TYPE_NOT_FOUND", "Project type not found");

  const inUse = await context.env.DB.prepare("SELECT count(*) as c FROM projects WHERE project_type_id = ?").bind(id).first<{ c: number }>();
  if ((inUse?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", `Cannot delete project type "${projectType.name}": Currently in use by ${inUse?.c} project(s). Deactivate it instead.`);
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM project_type_stages WHERE project_type_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM project_types WHERE id = ?").bind(id),
  ]);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "PROJECT_TYPE_DELETED",
    targetType: "PROJECT_TYPE",
    targetId: id,
    context: { name: projectType.name },
  });

  return context.json({ success: true, message: `Project type "${projectType.name}" deleted successfully` });
});

// 5a. Get Projects Using Project Type
adminRoutes.get("/project-types/:id/projects", requireAnyModule("manage_stages", "configuration"), requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const projectType = await context.env.DB.prepare("SELECT id, name FROM project_types WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!projectType) throw new ApiError(404, "PROJECT_TYPE_NOT_FOUND", "Project type not found");

  const projects = await context.env.DB.prepare(
    "SELECT id, name, project_code AS projectCode FROM projects WHERE project_type_id = ? OR project_type = ? ORDER BY name"
  ).bind(id, projectType.name).all<{ id: string; name: string; projectCode?: string }>();

  return context.json({
    count: projects.results?.length ?? 0,
    items: projects.results ?? [],
  });
});

// 5b. Reassign Projects to Another Project Type
adminRoutes.post("/project-types/:id/reassign", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), requireAnyModule("manage_stages", "configuration"), async (context) => {
  const id = context.req.param("id");
  const projectType = await context.env.DB.prepare("SELECT id, name FROM project_types WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!projectType) throw new ApiError(404, "PROJECT_TYPE_NOT_FOUND", "Source project type not found");

  const body = await parseJson(context, z.object({ targetProjectTypeId: z.string().min(1) }));
  if (body.targetProjectTypeId === id) {
    throw new ApiError(400, "INVALID_TARGET", "Target project type must be different from source project type");
  }

  const target = await context.env.DB.prepare(
    "SELECT id, name, is_active AS isActive FROM project_types WHERE id = ?"
  ).bind(body.targetProjectTypeId).first<{ id: string; name: string; isActive: number }>();
  if (!target) throw new ApiError(404, "TARGET_NOT_FOUND", "Target project type not found");
  if (!target.isActive) throw new ApiError(400, "TARGET_INACTIVE", "Target project type must be active");

  const updateRes = await context.env.DB.prepare(
    "UPDATE projects SET project_type_id = ?, project_type = ? WHERE project_type_id = ? OR (project_type_id IS NULL AND project_type = ?)"
  ).bind(target.id, target.name, id, projectType.name).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "PROJECT_TYPE_REASSIGNED",
    targetType: "PROJECT_TYPE",
    targetId: id,
    context: { source: projectType.name, target: target.name, count: updateRes.meta?.changes ?? 0 },
  });

  return context.json({
    success: true,
    message: `Reassigned associated projects to "${target.name}"`,
    reassignedCount: updateRes.meta?.changes ?? 0,
  });
});

// 6. Delete Master Stage Template
adminRoutes.delete("/stage-templates/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), requireAnyModule("manage_stages", "configuration"), async (context) => {
  const id = context.req.param("id");
  const stage = await context.env.DB.prepare(
    "SELECT id, name, default_order FROM stage_templates WHERE id = ?"
  ).bind(id).first<{ id: string; name: string; default_order: number }>();
  if (!stage) throw new ApiError(404, "STAGE_NOT_FOUND", "Stage template not found");

  // Check if stage is referenced by active projects (Case B)
  const referencedProjects = await context.env.DB.prepare(
    `SELECT DISTINCT p.id, p.name, p.project_code
     FROM projects p
     JOIN project_stages ps ON ps.project_id = p.id
     WHERE ps.stage_template_id = ?
     LIMIT 5`
  ).bind(id).all<{ id: string; name: string; project_code: string }>();

  // Check sub-stage templates
  const subStages = await context.env.DB.prepare(
    "SELECT id, name FROM sub_stage_templates WHERE master_stage_id = ?"
  ).bind(id).all<{ id: string; name: string }>();
  const subIds = (subStages.results ?? []).map((s) => s.id);

  let referencedSubProjects: { results?: { id: string; name: string; project_code: string }[] } = { results: [] };
  if (subIds.length > 0) {
    referencedSubProjects = await context.env.DB.prepare(
      `SELECT DISTINCT p.id, p.name, p.project_code
       FROM projects p
       JOIN project_sub_stages pss ON pss.project_id = p.id
       WHERE pss.sub_stage_template_id IN (${subIds.map(() => "?").join(",")})
       LIMIT 5`
    ).bind(...subIds).all<{ id: string; name: string; project_code: string }>();
  }

  const allReferencedProjects = [
    ...(referencedProjects.results ?? []),
    ...(referencedSubProjects.results ?? []),
  ];

  if (allReferencedProjects.length > 0) {
    const uniqueCodes = Array.from(new Set(allReferencedProjects.map((p) => p.project_code || p.name)));
    const sample = uniqueCodes.slice(0, 3).join(", ");
    throw new ApiError(
      400,
      "CANNOT_DELETE_REFERENCED",
      `This stage is used by an existing project (${sample}) and cannot be deleted. Deactivate it instead.`
    );
  }

  // Case A & C: Unused by live projects or referenced only by configuration.
  // Clean up configuration associations and cascade safely:
  const statements = [
    // Remove project type stage mappings
    context.env.DB.prepare("DELETE FROM project_type_stages WHERE stage_template_id = ?").bind(id),
    // Remove employee stage eligibility mappings
    context.env.DB.prepare("DELETE FROM employee_stage_assignments WHERE stage_template_id = ?").bind(id),
    // Remove department mappings for this stage
    context.env.DB.prepare("DELETE FROM stage_template_departments WHERE stage_template_id = ?").bind(id),
  ];

  if (subIds.length > 0) {
    statements.push(
      context.env.DB.prepare(
        `DELETE FROM employee_stage_assignments WHERE sub_stage_template_id IN (${subIds.map(() => "?").join(",")})`
      ).bind(...subIds),
      context.env.DB.prepare(
        `DELETE FROM sub_stage_template_departments WHERE sub_stage_template_id IN (${subIds.map(() => "?").join(",")})`
      ).bind(...subIds),
      context.env.DB.prepare("DELETE FROM sub_stage_templates WHERE master_stage_id = ?").bind(id)
    );
  }

  // Delete the master stage template
  statements.push(context.env.DB.prepare("DELETE FROM stage_templates WHERE id = ?").bind(id));

  // Update ordering for remaining stages without gaps
  statements.push(
    context.env.DB.prepare(
      "UPDATE stage_templates SET default_order = default_order - 1 WHERE default_order > ?"
    ).bind(stage.default_order)
  );

  await context.env.DB.batch(statements);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "STAGE_TEMPLATE_DELETED",
    targetType: "STAGE_TEMPLATE",
    targetId: id,
    context: { name: stage.name },
  });

  return context.json({ success: true, message: "Stage deleted successfully." });
});

// 7. Delete Sub-Stage Template
adminRoutes.delete("/sub-stage-templates/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), requireAnyModule("manage_stages", "configuration"), async (context) => {
  const id = context.req.param("id");
  const sub = await context.env.DB.prepare(
    "SELECT id, name, master_stage_id, default_order FROM sub_stage_templates WHERE id = ?"
  ).bind(id).first<{ id: string; name: string; master_stage_id: string; default_order: number }>();
  if (!sub) throw new ApiError(404, "SUB_STAGE_NOT_FOUND", "Sub-stage template not found");

  const inUse = await context.env.DB.prepare(
    `SELECT DISTINCT p.name, p.project_code
     FROM projects p
     JOIN project_sub_stages pss ON pss.project_id = p.id
     WHERE pss.sub_stage_template_id = ?
     LIMIT 5`
  ).bind(id).all<{ name: string; project_code: string }>();

  if ((inUse.results ?? []).length > 0) {
    const projectCodes = inUse.results!.map((p) => p.project_code || p.name).join(", ");
    throw new ApiError(
      400,
      "CANNOT_DELETE_REFERENCED",
      `This sub-stage is used by an existing project (${projectCodes}) and cannot be deleted. Deactivate it instead.`
    );
  }

  const statements = [
    context.env.DB.prepare("DELETE FROM employee_stage_assignments WHERE sub_stage_template_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM sub_stage_template_departments WHERE sub_stage_template_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM sub_stage_templates WHERE id = ?").bind(id),
    context.env.DB.prepare(
      "UPDATE sub_stage_templates SET default_order = default_order - 1 WHERE master_stage_id = ? AND default_order > ?"
    ).bind(sub.master_stage_id, sub.default_order),
  ];
  await context.env.DB.batch(statements);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "SUB_STAGE_TEMPLATE_DELETED",
    targetType: "SUB_STAGE_TEMPLATE",
    targetId: id,
    context: { name: sub.name },
  });

  return context.json({ success: true, message: "Sub-stage deleted successfully." });
});

// 8. Delete Expense Type
adminRoutes.delete("/expense-types/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const expenseType = await context.env.DB.prepare("SELECT id, name FROM expense_types WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!expenseType) throw new ApiError(404, "EXPENSE_TYPE_NOT_FOUND", "Expense type not found");

  const inUse = await context.env.DB.prepare("SELECT count(*) as c FROM expenses WHERE expense_type_id = ?").bind(id).first<{ c: number }>();
  if ((inUse?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", `Cannot delete expense type "${expenseType.name}": Currently referenced by ${inUse?.c} expense record(s). Deactivate it instead.`);
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM expense_type_departments WHERE expense_type_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM expense_types WHERE id = ?").bind(id),
  ]);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "EXPENSE_TYPE_DELETED",
    targetType: "EXPENSE_TYPE",
    targetId: id,
    context: { name: expenseType.name },
  });

  return context.json({ success: true, message: `Expense type "${expenseType.name}" deleted successfully` });
});

// 9. Delete Company Expense
adminRoutes.delete("/company-expenses/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("expenses.approve"), async (context) => {
  const id = context.req.param("id");
  const expense = await context.env.DB.prepare("SELECT id, description, payment_status, receipt_r2_key FROM expenses WHERE id = ? AND project_id IS NULL").bind(id).first<{ id: string; description: string; payment_status: string; receipt_r2_key?: string }>();
  if (!expense) throw new ApiError(404, "EXPENSE_NOT_FOUND", "Company expense not found");

  if (expense.payment_status === "APPROVED" || expense.payment_status === "PAID") {
    throw new ApiError(400, "CANNOT_DELETE_FINANCIAL_RECORD", "Approved or paid company expenses cannot be deleted. Completed financial transactions must be preserved.");
  }

  const ledger = await context.env.DB.prepare("SELECT count(*) as c FROM ledger_entries WHERE reference_id = ?").bind(id).first<{ c: number }>();
  if ((ledger?.c ?? 0) > 0) {
    throw new ApiError(400, "CANNOT_DELETE_FINANCIAL_RECORD", "Expense has posted ledger transactions and cannot be deleted.");
  }

  if (expense.receipt_r2_key && context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.delete(expense.receipt_r2_key).catch(() => { });
  }

  await context.env.DB.prepare("DELETE FROM expenses WHERE id = ?").bind(id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "COMPANY_EXPENSE_DELETED",
    targetType: "EXPENSE",
    targetId: id,
    context: { description: expense.description },
  });

  return context.json({ success: true, message: `Expense "${expense.description}" deleted successfully` });
});

// 10. Delete Employee Stage Assignment
adminRoutes.delete("/employees/:employeeId/stages/:assignmentId", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("users.update"), requireModule("user_management"), async (context) => {
  const { employeeId, assignmentId } = context.req.param();
  await context.env.DB.prepare("DELETE FROM employee_stage_assignments WHERE id = ? AND employee_id = ?").bind(assignmentId, employeeId).run();
  return context.json({ success: true, message: "Stage assignment removed successfully" });
});

const sidebarOrderSchema = z.object({
  order: z.array(z.string().min(1).max(100)).max(100),
  labels: z.record(z.string().min(1).max(100), z.string().trim().min(1).max(50)).optional(),
});

adminRoutes.get("/sidebar-order", async (context) => {
  try {
    await context.env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_by TEXT
      )
    `).run();

    const row = await context.env.DB.prepare(
      "SELECT value FROM system_settings WHERE key = 'sidebar_module_order'"
    ).first<{ value: string }>();

    if (!row || !row.value) {
      return context.json({ order: null, labels: {} });
    }

    try {
      const parsed = JSON.parse(row.value);
      if (Array.isArray(parsed)) {
        return context.json({ order: parsed, labels: {} });
      }
      if (parsed && typeof parsed === "object") {
        return context.json({
          order: Array.isArray(parsed.order) ? parsed.order : null,
          labels: parsed.labels && typeof parsed.labels === "object" ? parsed.labels : {},
        });
      }
    } catch {
      // Fallback
    }

    return context.json({ order: null, labels: {} });
  } catch {
    return context.json({ order: null, labels: {} });
  }
});

adminRoutes.put("/sidebar-order", requireRole("SUPER_ADMIN"), async (context) => {
  const actor = context.get("user");
  const input = await parseJson(context, sidebarOrderSchema);
  const labels = input.labels ?? {};

  await context.env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      updated_by TEXT
    )
  `).run();

  const payload = {
    order: input.order,
    labels,
  };

  await context.env.DB.prepare(`
    INSERT INTO system_settings (key, value, updated_at, updated_by)
    VALUES ('sidebar_module_order', ?, datetime('now'), ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).bind(JSON.stringify(payload), actor.id).run();

  return context.json({
    success: true,
    message: "Sidebar navigation order and labels saved successfully",
    order: input.order,
    labels,
  });
});

adminRoutes.delete("/sidebar-order", requireRole("SUPER_ADMIN"), async (context) => {
  try {
    await context.env.DB.prepare("DELETE FROM system_settings WHERE key = 'sidebar_module_order'").run();
  } catch {
    // Ignore error
  }
  return context.json({
    success: true,
    message: "Sidebar navigation order and labels reset to default",
    order: null,
    labels: {},
  });
});

adminRoutes.get("/branding", async (context) => {
  try {
    await context.env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
        updated_by TEXT
      )
    `).run();

    const row = await context.env.DB.prepare(
      "SELECT value FROM system_settings WHERE key = 'company_branding'"
    ).first<{ value: string }>();

    if (!row || !row.value) {
      return context.json({
        companyName: "G2C Construction",
        companySubtitle: "CONSTRUCTION MANAGEMENT ERP",
        logoUrl: null,
        hasCustomLogo: false,
      });
    }

    const branding = JSON.parse(row.value);
    const hasCustomLogo = Boolean(branding.hasCustomLogo && (branding.logoKey || branding.logoBase64));
    return context.json({
      companyName: branding.companyName || "G2C Construction",
      companySubtitle: branding.companySubtitle !== undefined ? branding.companySubtitle : "CONSTRUCTION MANAGEMENT ERP",
      logoUrl: hasCustomLogo ? `/api/admin/branding/logo?t=${new Date(branding.updatedAt || Date.now()).getTime()}` : null,
      hasCustomLogo,
    });
  } catch {
    return context.json({
      companyName: "G2C Construction",
      companySubtitle: "CONSTRUCTION MANAGEMENT ERP",
      logoUrl: null,
      hasCustomLogo: false,
    });
  }
});

adminRoutes.get("/branding/logo", async (context) => {
  try {
    const row = await context.env.DB.prepare(
      "SELECT value FROM system_settings WHERE key = 'company_branding'"
    ).first<{ value: string }>();

    if (!row || !row.value) {
      throw new ApiError(404, "LOGO_NOT_FOUND", "No custom company logo found");
    }

    const branding = JSON.parse(row.value);
    if (!branding.hasCustomLogo) {
      throw new ApiError(404, "LOGO_NOT_FOUND", "No custom company logo found");
    }

    if (branding.logoKey && context.env.DOCUMENTS?.get) {
      const object = await context.env.DOCUMENTS.get(branding.logoKey);
      if (object) {
        return new Response(object.body, {
          headers: {
            "Content-Type": branding.logoContentType || "image/png",
            "Cache-Control": "private, max-age=3600",
          },
        });
      }
    }

    if (branding.logoBase64) {
      const binaryString = atob(branding.logoBase64);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return new Response(bytes, {
        headers: {
          "Content-Type": branding.logoContentType || "image/png",
          "Cache-Control": "private, max-age=3600",
        },
      });
    }

    throw new ApiError(404, "LOGO_NOT_FOUND", "No custom company logo found");
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(404, "LOGO_NOT_FOUND", "Unable to retrieve company logo");
  }
});

adminRoutes.post("/branding", async (context) => {
  const actor = context.get("user");
  const canManage = isAdministrativeRole(actor.role) || actor.permissions?.includes("settings.manage");
  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can update company branding");
  }

  const contentTypeHeader = context.req.header("content-type") || "";
  let companyName = "G2C Construction";
  let companySubtitle = "CONSTRUCTION MANAGEMENT ERP";
  let removeLogo = false;
  let file: File | null = null;

  if (contentTypeHeader.includes("multipart/form-data")) {
    const body = await context.req.parseBody();
    if (typeof body.companyName === "string") companyName = body.companyName.trim() || "G2C Construction";
    if (typeof body.companySubtitle === "string") companySubtitle = body.companySubtitle.trim();
    if (body.removeLogo === "true" || (body.removeLogo as unknown) === true) removeLogo = true;
    if (body.logo instanceof File && body.logo.size > 0) {
      file = body.logo;
    }
  } else {
    const json = await context.req.json().catch(() => ({}));
    if (typeof json.companyName === "string") companyName = json.companyName.trim() || "G2C Construction";
    if (typeof json.companySubtitle === "string") companySubtitle = json.companySubtitle.trim();
    if (json.removeLogo === true) removeLogo = true;
  }

  if (companyName.length > 50) {
    throw new ApiError(422, "VALIDATION_ERROR", "Company name cannot exceed 50 characters");
  }
  if (companySubtitle.length > 50) {
    throw new ApiError(422, "VALIDATION_ERROR", "Company subtitle cannot exceed 50 characters");
  }

  await context.env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP NOT NULL,
      updated_by TEXT
    )
  `).run();

  const existingRow = await context.env.DB.prepare(
    "SELECT value FROM system_settings WHERE key = 'company_branding'"
  ).first<{ value: string }>();

  let branding: Record<string, any> = {};
  if (existingRow?.value) {
    try {
      branding = JSON.parse(existingRow.value);
    } catch {
      branding = {};
    }
  }

  branding.companyName = companyName;
  branding.companySubtitle = companySubtitle;

  if (removeLogo) {
    if (branding.logoKey && context.env.DOCUMENTS?.delete) {
      await context.env.DOCUMENTS.delete(branding.logoKey).catch(() => {});
    }
    branding.logoKey = null;
    branding.logoUrl = null;
    branding.logoContentType = null;
    branding.logoBase64 = null;
    branding.hasCustomLogo = false;
  } else if (file) {
    const maxSizeBytes = 5 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      throw new ApiError(422, "FILE_TOO_LARGE", "Company logo must be under 5 MB");
    }

    const prepared = await prepareR2Upload(context.env.IMAGES, file, `branding/logo_${Date.now()}`);
    if (!prepared.convertedImage) throw new ApiError(422, "INVALID_FILE_TYPE", "Company logo must be a supported image");
    const r2Key = prepared.r2Key;

    if (branding.logoKey && context.env.DOCUMENTS?.delete) {
      await context.env.DOCUMENTS.delete(branding.logoKey).catch(() => {});
    }

    if (context.env?.DOCUMENTS?.put) {
      await context.env.DOCUMENTS.put(r2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
      });
      branding.logoKey = r2Key;
    } else {
      branding.logoKey = r2Key;
    }

    const uint8 = new Uint8Array(prepared.body);
    let binary = "";
    for (let i = 0; i < uint8.byteLength; i++) {
      binary += String.fromCharCode(uint8[i] ?? 0);
    }
    branding.logoBase64 = btoa(binary);
    branding.logoContentType = prepared.contentType;
    branding.hasCustomLogo = true;
  }

  branding.updatedAt = new Date().toISOString();

  await context.env.DB.prepare(`
    INSERT INTO system_settings (key, value, updated_at, updated_by)
    VALUES ('company_branding', ?, datetime('now'), ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by
  `).bind(JSON.stringify(branding), actor.id).run();

  const hasCustomLogo = Boolean(branding.hasCustomLogo && (branding.logoKey || branding.logoBase64));

  return context.json({
    success: true,
    message: "Company branding updated successfully",
    branding: {
      companyName: branding.companyName,
      companySubtitle: branding.companySubtitle,
      logoUrl: hasCustomLogo ? `/api/admin/branding/logo?t=${Date.now()}` : null,
      hasCustomLogo,
    },
  });
});

adminRoutes.put("/branding", async (context) => {
  return adminRoutes.fetch(context.req.raw, context.env, context.executionCtx);
});

adminRoutes.delete("/branding/logo", async (context) => {
  const actor = context.get("user");
  const canManage = isAdministrativeRole(actor.role) || actor.permissions?.includes("settings.manage");
  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "Only authorized administrators can remove company logo");
  }

  const existingRow = await context.env.DB.prepare(
    "SELECT value FROM system_settings WHERE key = 'company_branding'"
  ).first<{ value: string }>();

  if (existingRow?.value) {
    try {
      const branding = JSON.parse(existingRow.value);
      if (branding.logoKey && context.env.DOCUMENTS?.delete) {
        await context.env.DOCUMENTS.delete(branding.logoKey).catch(() => {});
      }
      branding.logoKey = null;
      branding.logoUrl = null;
      branding.logoContentType = null;
      branding.logoBase64 = null;
      branding.hasCustomLogo = false;
      branding.updatedAt = new Date().toISOString();

      await context.env.DB.prepare(`
        INSERT INTO system_settings (key, value, updated_at, updated_by)
        VALUES ('company_branding', ?, datetime('now'), ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by
      `).bind(JSON.stringify(branding), actor.id).run();
    } catch {
      // Ignore
    }
  }

  return context.json({
    success: true,
    message: "Company logo removed and reverted to default icon",
    hasCustomLogo: false,
    logoUrl: null,
  });
});



