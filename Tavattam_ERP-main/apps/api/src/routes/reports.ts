import { hasWorkspaceModule } from "@tavattam/shared";
import { Hono, type Context } from "hono";
import { calculateDateRange, dateRangePresetSchema, type DateRangePreset } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { hasModulePermission, requirePermission } from "../middleware/auth";
import { createExpenseReport, expenseReportCategories, expenseReportScope } from "../services/expense-reporting.service";
import { FinancialReportsService } from "../services/financial-reports.service";
import { getActivePlan } from "../services/plan-validator.service";
import { getProfitLossSummary } from "../services/profit-loss.service";
import type { AppBindings } from "../types";

export const reportRoutes = new Hono<AppBindings>();

reportRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  const isApprovals = context.req.path === "/project-approvals" || context.req.path.endsWith("/project-approvals") || context.req.path.includes("project-approvals");
  const isProjectSpecific = isApprovals || context.req.path.includes("/projects/") || context.req.path.includes("/project-expense-report/");
  if (isApprovals && user.role !== "CLIENT") {
    if (!hasWorkspaceModule(user, "approvals")) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "Approvals access is required.");
    }
    if (user.role === "SUPER_ADMIN" || user.modules?.includes("approvals")) {
      await next();
      return;
    }
  }
  if (isProjectSpecific) {
    if (!hasModulePermission(user, "financial_reports") && !hasModulePermission(user, "projects")) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
    }
  } else {
    if (!hasModulePermission(user, "financial_reports")) {
      throw new ApiError(403, "MODULE_ACCESS_DENIED", "You do not have permission to access this module.");
    }
  }
  await next();
});
reportRoutes.use("*", async (context, next) => {
  const isApprovals = context.req.path === "/project-approvals" || context.req.path.endsWith("/project-approvals") || context.req.path.includes("project-approvals");
  if (isApprovals) {
    const user = context.get("user");
    if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
    const perms = (user.permissions as string[]) || [];
    const hasApprovalRead =
      user.role === "SUPER_ADMIN" ||
      user.role === "ADMIN" ||
      perms.includes("projects.read") ||
      perms.includes("projects.approve") ||
      perms.includes("project_stages.approve") ||
      perms.includes("reports.read");
    if (!hasApprovalRead) {
      throw new ApiError(403, "FORBIDDEN", "Insufficient permissions for project approvals");
    }
    await next();
  } else {
    await requirePermission("reports.read")(context, next);
  }
});

function parseDateFilter(context: any, defaultPreset: DateRangePreset = "THIS_MONTH") {
  const rawPreset = context.req.query("preset");
  const parsedPreset = dateRangePresetSchema.safeParse(rawPreset);
  const preset: DateRangePreset = parsedPreset.success ? parsedPreset.data : defaultPreset;
  const customStart = context.req.query("startDate");
  const customEnd = context.req.query("endDate");

  const range = calculateDateRange(preset, customStart, customEnd);
  return range;
}

export async function handleExpensesOverview(context: Context<AppBindings>) {
  const user = context.get("user");
  if (user.role === "CLIENT" || !hasModulePermission(user, "company_expenses")) {
    throw new ApiError(403, "FORBIDDEN", "Expense overview access is required");
  }
  const plan = await getActivePlan(context);
  const service = new FinancialReportsService(context.env.DB, user);
  return context.json(await service.getExpensesOverview(
    parseDateFilter(context),
    context.req.query("projectId") || undefined,
    plan.features,
    user.permissions.includes("payroll.view"),
  ));
}

export async function handleExpenseReporting(context: Context<AppBindings>) {
  const user = context.get("user");
  if (user.role === "CLIENT" || !hasModulePermission(user, "company_expenses")) {
    throw new ApiError(403, "FORBIDDEN", "Expense access is required.");
  }
  const query = context.req.query();
  const plan = await getActivePlan(context);
  const canExport = plan.features.includes("financial_reports") && hasModulePermission(user, "financial_reports") &&
    (user.role === "SUPER_ADMIN" || user.permissions.includes("reports.read"));
  if (query.view === "export" && !canExport) {
    throw new ApiError(403, "FORBIDDEN", "Financial report access is required.");
  }
  if (query.category && !expenseReportCategories.some(category => category === query.category) ||
      query.status && !["settled","partial","unpaid"].includes(query.status) ||
      query.preset === "CUSTOM" && (!query.startDate || !query.endDate ||
        ![query.startDate,query.endDate].every(date => /^\d{4}-\d{2}-\d{2}$/.test(date) &&
          Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date) ||
        query.startDate > query.endDate)) {
    throw new ApiError(400, "INVALID_FILTER", "Select a valid expense filter and date range.");
  }
  const financial = new FinancialReportsService(context.env.DB,user);
  const projects = await financial.getVisibleProjectIds();
  const report = await createExpenseReport(context.env.DB, {
    ...parseDateFilter(context), projectId: query.projectId, category: query.category, typeId: query.typeId,
    search: query.search, status: query.status,
    recordId: query.view === "detail" || query.view === "receipt" ? query.id : undefined,
  }, expenseReportScope(user,projects,plan.features));
  const integer = (value: string | undefined, fallback: number, max: number) => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(max,parsed) : fallback;
  };
  switch (query.view) {
    case "options": return context.json({...await report.options(),canExport});
    case "records": return context.json(await report.records(integer(query.page,1,1000000),integer(query.pageSize,20,100)));
    case "detail": return context.json(await report.detail(query.id ?? ""));
    case "receipt": {
      const receipt = await report.settlementReceipt(query.id ?? "",query.paymentId ?? "");
      const object = receipt?.key && await context.env.DOCUMENTS?.get(receipt.key);
      if (!object) throw new ApiError(404,"RECEIPT_NOT_FOUND","Receipt file not found.");
      const filename = encodeURIComponent(receipt.name || "expense-receipt").replace(/'/g,"%27");
      return new Response(object.body,{headers:{
        "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
        "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
        "Cache-Control": "private, no-store",
      }});
    }
    case "group": return context.json(await report.breakdown(query.category ? "party" : "category"));
    case "export": return context.json(await report.exportRows());
    case "summary":
    case undefined: {
      const [summary, paidLabourWagesPaise] = await Promise.all([report.summary(), report.paidLabourWages()]);
      return context.json({ ...summary, paidLabourWagesPaise });
    }
    default: throw new ApiError(400,"INVALID_FILTER","Unknown expense report view.");
  }
}

// 1. Company-wide summary cards
reportRoutes.get("/summary", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const service = new FinancialReportsService(context.env.DB, user);
  const summary = await service.getDashboardSummary(filter);
  return context.json(summary);
});

// 2. Client Payment Report
reportRoutes.get("/client-payments", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 20)));
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getClientPaymentReport(filter, page, pageSize, projectId);
  return context.json({ ...report, filter });
});

// 3. Expense Report (Category breakdown + Project breakdown)
reportRoutes.get("/expenses", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 20)));
  const category = context.req.query("category") || undefined;
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getExpenseReport(filter, page, pageSize, category, projectId, (await getActivePlan(context)).features);
  return context.json({ ...report, filter });
});

// 4. Company Cash Flow Report
reportRoutes.get("/company-cash-flow", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getCompanyCashFlowReport(filter);
  return context.json({ ...report, filter });
});

// Read-only management summary. Profit is intentionally expressed as a
// collections-based operating result until a revenue-recognition policy exists.
reportRoutes.get("/profit-loss", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const plan = await getActivePlan(context);
  const report = await getProfitLossSummary(context.env.DB, user, {
    ...filter,
    projectId: context.req.query("projectId") || undefined,
  }, plan.features);
  return context.json(report);
});

// 5. Project Financial Details (Overview, Client Payments, Expenses, Cash Flow, Departments, Stages, Labour, Vendors, Reimbursements, Transfers, Unified Transactions)
reportRoutes.get("/projects/:projectId", async (context) => {
  const user = context.get("user");
  const projectId = context.req.param("projectId");
  const filter = parseDateFilter(context);

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getProjectFinancialDetails(projectId, filter);
  return context.json({ ...report, filter });
});

// 6. Labour Financial Report
reportRoutes.get("/labour", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getLabourFinancialReport(filter, page, pageSize, projectId);
  return context.json({ ...report, filter });
});

// 7. Vendor Financial Report
reportRoutes.get("/vendors", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;
  const vendorId = context.req.query("vendorId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getVendorFinancialReport(filter, page, pageSize, projectId, vendorId);
  return context.json({ ...report, filter });
});

// 8. Supervisor Reimbursements Report
reportRoutes.get("/reimbursements", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getSupervisorReimbursementsReport(filter, page, pageSize, projectId);
  return context.json({ ...report, filter });
});

// 9. Fund Transfers Report
reportRoutes.get("/transfers", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getFundTransfersReport(filter, page, pageSize, projectId);
  return context.json({ ...report, filter });
});

// 10. Unified Ledger Reconciliation Report
reportRoutes.get("/reconciliation", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context);
  const projectId = context.req.query("projectId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getLedgerReconciliationReport(filter, projectId);
  return context.json({ ...report, filter });
});

// 11. Project Expense Report - Projects Selection
reportRoutes.get("/project-expense-report/projects", async (context) => {
  const user = context.get("user");
  const service = new FinancialReportsService(context.env.DB, user);
  const projects = await service.getProjectExpenseReportProjects((await getActivePlan(context)).features);
  return context.json({ projects });
});

// 12. Project Expense Report - Specific Project Comprehensive Breakdown
reportRoutes.get("/project-expense-report/:projectId", async (context) => {
  const user = context.get("user");
  const projectId = context.req.param("projectId");
  const filter = parseDateFilter(context, "ALL_TIME");
  const service = new FinancialReportsService(context.env.DB, user);
  const plan = await getActivePlan(context);
  const report = await service.getProjectExpenseReport(projectId, filter,
    plan.features.includes("payroll_management") && user.permissions.includes("payroll.view"), plan.features);
  return context.json(report);
});

// 13. Project Approval Report (Admin and Client approvals, stages, status, dates, remarks)
reportRoutes.get("/project-approvals", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context, "ALL_TIME");
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(1000, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;
  const status = context.req.query("status") || undefined;

  const planInfo = await getActivePlan(context);
  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getProjectApprovalReport(filter, page, pageSize, projectId, status, planInfo.features);
  return context.json(report);
});

// 14. Transaction Report (Income, outgoing payments, transfers, transaction history)
reportRoutes.get("/transactions", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context, "THIS_MONTH");
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const projectId = context.req.query("projectId") || undefined;
  const type = context.req.query("type") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getTransactionsReport(filter, page, pageSize, projectId, type);
  return context.json(report);
});

// 15. Employee Summary Report (Attendance, payroll, employee-wise summaries)
reportRoutes.get("/employee-summary", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context, "THIS_MONTH");
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const departmentId = context.req.query("departmentId") || undefined;
  const employeeId = context.req.query("employeeId") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const plan = await getActivePlan(context);
  const report = await service.getEmployeeSummaryReport(filter, page, pageSize, departmentId, employeeId,
    plan.features.includes("payroll_management") && user.permissions.includes("payroll.view"));
  return context.json(report);
});

// 16. Project Progress Report (Project progress, stages, completion, and cost information)
reportRoutes.get("/project-progress", async (context) => {
  const user = context.get("user");
  const filter = parseDateFilter(context, "ALL_TIME");
  const page = Math.max(1, Number(context.req.query("page") ?? 1));
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize") ?? 50)));
  const status = context.req.query("status") || undefined;

  const service = new FinancialReportsService(context.env.DB, user);
  const report = await service.getProjectProgressReport(filter, page, pageSize, status);
  return context.json(report);
});
