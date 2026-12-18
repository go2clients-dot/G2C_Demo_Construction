import { activityLogRoutes } from "./routes/activity-log";
import { writeSecurityAudit } from "./lib/security-audit";
import { auditSuperAdminRequests } from "./middleware/super-admin-audit";
import { planHistoryRoutes } from "./routes/plan-history";
import { getKolkataTodayIso, isOperationalExpenseCategory, manualExpenseCategoryMessage } from "@tavattam/shared";
import { processDueLeavePolicyChanges } from "./services/employee-leave-transitions.service";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { ApiError, parseJson } from "./lib/http";
import {
  requireAuth,
  requireCsrf,
  requirePasswordChanged,
} from "./middleware/auth";
import { isAdministrativeRole } from "./lib/permissions";
import { adminRoutes } from "./routes/admin";
import { resetRoutes } from "./routes/erp-reset";
import { planManagementRoutes } from "./routes/plan-management";
import { authRoutes } from "./routes/auth";
import { documentRoutes } from "./routes/documents";
import { handleClientDashboard, projectRoutes } from "./routes/projects";
import { handleEmployeeDashboard } from "./routes/employee-dashboard";
import { handleExpenseReporting, handleExpensesOverview, reportRoutes } from "./routes/reports";
import { siteOperationsRoutes } from "./routes/site-operations";
import { labourAttendanceRoutes } from "./routes/labour-attendance";
import { vendorRoutes } from "./routes/vendors";
import { moneyManagementRoutes } from "./routes/money-management";
import { galleryReceiptRoutes } from "./routes/gallery-receipts";
import { employeeMoneyManagementRoutes } from "./routes/employee-money-management";
import { payrollRoutes } from "./routes/payroll";
import { unifiedSalaryRoutes } from "./routes/unified-salary";
import { employeePayrollRoutes } from "./routes/employee-payroll";
import { standardEmployeeAttendanceRoutes } from "./routes/standard-employee-attendance";
import { retryAutomatedAttendancePayroll } from "./services/automated-attendance-sync.service";
import { allowHistoricalBusinessAttendance, employeeAttendanceRoutes, processAutomatedAttendanceNoShows, processMissedEmployeeCheckouts } from "./routes/employee-attendance";
import { getActivePlan, getEffectivePlan, requirePlanFeature, requireAnyPlanFeature } from "./services/plan-validator.service";
import { allowsDevelopmentAttendanceMode, developmentAttendanceModeSchema, saveDevelopmentAttendanceMode } from "./services/development-attendance-mode.service";
import { taskRoutes } from "./routes/tasks";
import { notificationRoutes } from "./routes/notifications";
import { paymentRoutes } from "./routes/payments";
import { materialRoutes } from "./routes/materials";
import { labourRoleRoutes } from "./routes/labour-roles";
import { employeeTrackingRoutes, mobileEmployeeTrackingRoutes } from "./routes/employee-tracking";
import { actionRequiredRoutes } from "./routes/action-required";
import { userRoutes } from "./routes/users";
import { mobileVersionRoutes } from "./routes/mobile-version";
import { boqRoutes } from "./routes/boq";
import { enforceClientVersion } from "./middleware/client-version";
import { hasUnifiedSalarySettlement } from "./services/employee-salary-date.service";
import { cleanupEmployeeTracking } from "./services/employee-tracking.service";
import type { AppBindings } from "./types";
import { finishRequestPerformance, getRequestPerformance, instrumentDatabase, measurePerformancePhase, startRequestPerformance } from "./lib/performance-instrumentation";
import { ErpResetWorkflow, ensureActiveResetWorkflow } from "./services/erp-reset-orchestrator";
import { activeReset } from "./services/erp-reset.service";
import { z, ZodError } from "zod";
// Test
const app = new Hono<AppBindings>();
export { ErpResetWorkflow };
// Keep the Durable Object export/binding stable until its Cloudflare migration
// is explicitly executed. No application route depends on it anymore.
export { MaintenanceGate } from "./services/maintenance-gate.service";
app.use("*", secureHeaders());
app.use("*", async (context, next) =>
  cors({
    origin: context.env.WEB_ORIGIN,
    credentials: true,
    allowHeaders: [
      "Content-Type",
      "Authorization",
      "X-CSRF-Token",
      "X-App-Platform",
      "X-App-Version",
      "X-App-Version-Code",
    ],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })(context, next),
);
app.use("/api/*", async (context, next) => {
  const state = startRequestPerformance(context.env);
  if (!state) return next();
  context.set("performance", state);
  // Keep instrumentation request-scoped. The Worker environment object may be
  // reused while overlapping requests are in flight, so never replace its DB
  // binding in place.
  const originalEnv = context.env;
  context.env = { ...originalEnv, DB: instrumentDatabase(originalEnv.DB, state) };
  try {
    return await next();
  } finally {
    context.env = originalEnv;
    finishRequestPerformance(context, state, context.res.status);
  }
});
app.get("/api/health", async (context) => {
  // Lightweight readiness probe used by deployment smoke tests. It reports only
  // non-sensitive identifiers and never exposes binding names or database IDs.
  let database: "ok" | "unavailable" = "ok";
  try {
    await context.env.DB.prepare("SELECT 1 AS ok").first();
  } catch {
    database = "unavailable";
  }
  return context.json(
    {
      status: database === "ok" ? "ok" : "degraded",
      environment: context.env.ENVIRONMENT,
      deployment: context.env.DEPLOY_ENVIRONMENT ?? "local",
      revision: context.env.DEPLOYED_COMMIT ?? null,
      database,
    },
    database === "ok" ? 200 : 503,
  );
});
app.use("/api/*", async (context, next) => {
  const path = context.req.path;
  // Reset status/control requests remain reachable while a reset is active so
  // the existing Super Admin session can monitor recovery until the database
  // phase revokes sessions. Operational routes are blocked before routing.
  const recoveryLogin = ["/api/auth/me", "/api/auth/login", "/api/auth/super-admin/login"].includes(path);
  if (recoveryLogin) return next();
  // Reset control/status calls are the recovery plane. They must remain
  // reachable while the workspace is draining so the reset can advance or
  // fail safely; they do not enter the operational request lease below.
  const resetRequest = path === "/api/admin/reset-data" || path.startsWith("/api/admin/reset-data/");
  if (resetRequest) return next();
  if (await activeReset(context.env)) {
    throw new ApiError(503, "RESET_IN_PROGRESS", "Data reset is in progress. Workspace operations are temporarily unavailable.");
  }
  return next();
});
app.use("/api/*", async (context, next) => {
  const path = context.req.path;
  const recoveryLogin = ["/api/auth/me", "/api/auth/login", "/api/auth/super-admin/login"].includes(path);
  const resetRequest = path === "/api/admin/reset-data" || path.startsWith("/api/admin/reset-data/");
  const planManagementRequest = path === "/api/admin/plan-management" || path.startsWith("/api/admin/plan-management/");
  if (resetRequest || planManagementRequest) context.set("observePlanChanges", false);
  return next();
});
app.use("/api/*", auditSuperAdminRequests);
app.route("/api/mobile", mobileVersionRoutes);
app.route("/api/mobile/employee-tracking", mobileEmployeeTrackingRoutes);
app.route("/api/auth", authRoutes);
app.use("/api/*", requireAuth);
app.use("/api/*", requirePasswordChanged);
app.use("/api/*", requireCsrf);
app.use("/api/*", enforceClientVersion);
app.use("/api/*", async (context, next) => {
  const user = context.get("user");
  const isExpenseEndpoint = /\/(?:expenses?|expense-types|company-expenses)(?:\/|$)/.test(
    context.req.path.toLowerCase(),
  );
  if (user.role === "CLIENT" && isExpenseEndpoint) {
    throw new ApiError(403, "CLIENT_EXPENSE_ACCESS_FORBIDDEN", "Expense records are not available in the client portal");
  }
  return await next();
});
app.use("/api/expense-types", requirePlanFeature("expense_types"));
app.use("/api/expense-types/*", requirePlanFeature("expense_types"));
app.get("/api/expense-types", async (context) => {
  const user = context.get("user");
  const isAdminOrAccounts = isAdministrativeRole(user.role) || user.role === "ACCOUNTS";

  let query = `
    SELECT DISTINCT et.id, et.name, et.code, et.description, et.is_active isActive
    FROM expense_types et
  `;
  const params: unknown[] = [];

  if (isAdminOrAccounts) {
    query += " WHERE et.is_active = 1 ORDER BY et.name ASC";
  } else {
    if (user.departmentId) {
      query += `
        LEFT JOIN expense_type_departments etd ON etd.expense_type_id = et.id
        WHERE et.is_active = 1
          AND (
            etd.department_id = ?
            OR NOT EXISTS (SELECT 1 FROM expense_type_departments sub WHERE sub.expense_type_id = et.id)
          )
        ORDER BY et.name ASC
      `;
      params.push(user.departmentId);
    } else {
      query += `
        WHERE et.is_active = 1
          AND NOT EXISTS (SELECT 1 FROM expense_type_departments sub WHERE sub.expense_type_id = et.id)
        ORDER BY et.name ASC
      `;
    }
  }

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

  const items = (types.results ?? []).map((t) => ({
    ...t,
    isActive: Boolean(t.isActive),
    departments: deptsByType.get(t.id) ?? [],
    departmentIds: (deptsByType.get(t.id) ?? []).map((d) => d.id),
  }));

  return context.json({ items });
});

app.post("/api/expense-types", async (context) => {
  const user = context.get("user");
  const canCreate =
    isAdministrativeRole(user.role) ||
    (user.permissions as string[])?.includes("*") ||
    user.permissions?.includes("expenses.create") ||
    user.permissions?.includes("site_expenses.create") ||
    user.permissions?.includes("settings.manage") ||
    Boolean(user.employeeId);

  if (!canCreate) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to create expense types");
  }

  const body = await parseJson(
    context,
    z.object({
      name: z.string().trim().min(1, "Expense type name is required").max(100),
      description: z.string().trim().max(500).optional().default(""),
    }),
  );

  const trimmedName = body.name.trim();
  if (isOperationalExpenseCategory(trimmedName)) {
    throw new ApiError(422, "OPERATIONAL_EXPENSE_CATEGORY", manualExpenseCategoryMessage);
  }

  // Case-insensitive duplicate check by name
  const existingByName = await context.env.DB
    .prepare("SELECT id, name, code, is_active FROM expense_types WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))")
    .bind(trimmedName)
    .first<{ id: string; name: string; code: string; is_active: number }>();

  if (existingByName) {
    if (!existingByName.is_active) {
      await context.env.DB
        .prepare("UPDATE expense_types SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .bind(existingByName.id)
        .run();
    }
    return context.json({
      id: existingByName.id,
      name: existingByName.name,
      code: existingByName.code,
      isActive: true,
    }, 200);
  }

  // Generate code
  let baseCode = trimmedName
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 30);
  if (!baseCode) baseCode = "EXP_TYPE";

  let code = baseCode;
  const existingByCode = await context.env.DB
    .prepare("SELECT id FROM expense_types WHERE LOWER(code) = LOWER(?)")
    .bind(code)
    .first();

  if (existingByCode) {
    code = `${baseCode.slice(0, 24)}_${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  }

  const id = `et_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await context.env.DB
    .prepare(
      "INSERT INTO expense_types (id, name, code, description, is_active) VALUES (?, ?, ?, ?, 1)",
    )
    .bind(id, trimmedName, code, body.description ?? "")
    .run();

  return context.json({
    id,
    name: trimmedName,
    code,
    isActive: true,
  }, 201);
});

app.patch("/api/expense-types/:id", async (context) => {
  const user = context.get("user");
  const canManage =
    isAdministrativeRole(user.role) ||
    user.role === "ACCOUNTS" ||
    (user.permissions as string[])?.includes("*") ||
    user.permissions?.includes("settings.manage") ||
    user.permissions?.includes("expenses.create");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to edit expense types");
  }

  const id = context.req.param("id");
  const body = await parseJson(
    context,
    z.object({
      name: z.string().trim().min(1, "Expense type name is required").max(100),
    }),
  );

  const newName = body.name.trim();

  const existing = await context.env.DB
    .prepare("SELECT id, name, code FROM expense_types WHERE id = ?")
    .bind(id)
    .first<{ id: string; name: string; code: string }>();

  if (!existing) {
    throw new ApiError(404, "NOT_FOUND", "Expense type not found");
  }

  // Duplicate check (case-insensitive) excluding current id
  const dup = await context.env.DB
    .prepare("SELECT id FROM expense_types WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ?")
    .bind(newName, id)
    .first();

  if (dup) {
    throw new ApiError(409, "DUPLICATE_NAME", `An expense type named "${newName}" already exists`);
  }

  await context.env.DB
    .prepare("UPDATE expense_types SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
    .bind(newName, id)
    .run();

  return context.json({ id, name: newName, code: existing.code });
});

app.delete("/api/expense-types/:id", async (context) => {
  const user = context.get("user");
  const canDelete =
    isAdministrativeRole(user.role) ||
    user.role === "ACCOUNTS" ||
    (user.permissions as string[])?.includes("*") ||
    user.permissions?.includes("settings.manage") ||
    user.permissions?.includes("expenses.create");

  if (!canDelete) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete expense types");
  }

  const id = context.req.param("id");
  const existing = await context.env.DB
    .prepare("SELECT id, name FROM expense_types WHERE id = ?")
    .bind(id)
    .first<{ id: string; name: string }>();

  if (!existing) {
    throw new ApiError(404, "NOT_FOUND", "Expense type not found");
  }

  // Check if referenced by existing expenses
  const inUse = await context.env.DB
    .prepare(
      "SELECT count(*) as c FROM expenses WHERE expense_type_id = ? OR LOWER(TRIM(category)) = LOWER(TRIM(?))",
    )
    .bind(id, existing.name)
    .first<{ c: number }>();

  const count = Number(inUse?.c ?? 0);
  if (count > 0) {
    throw new ApiError(
      400,
      "CANNOT_DELETE_REFERENCED",
      `Cannot delete expense type "${existing.name}": Currently referenced by ${count} expense record(s). It cannot be removed to preserve historical records.`,
    );
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM expense_type_departments WHERE expense_type_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM expense_types WHERE id = ?").bind(id),
  ]);

  return context.json({ success: true, message: `Expense type "${existing.name}" deleted successfully` });
});
app.put("/api/development/employee-attendance-mode", async (context) => {
  if (!allowsDevelopmentAttendanceMode(context.env)) {
    throw new ApiError(404, "NOT_FOUND", "Route not found");
  }
  const user = context.get("user");
  if (user.role !== "SUPER_ADMIN") throw new ApiError(403, "FORBIDDEN", "Super Admin access is required.");
  const plan = await getActivePlan(context);
  if (!plan.valid) throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "An active subscription is required.");
  const { mode } = await parseJson(context, developmentAttendanceModeSchema);
  await saveDevelopmentAttendanceMode(context.env.DB, mode, user.id);
  await writeSecurityAudit(context,{actorId:user.id,action:"TECHNICAL_ATTENDANCE_MODE_UPDATED",targetType:"DEVELOPMENT_SETTINGS",
    context:{previousMode:plan.developmentAttendanceMode ?? null,mode}});
  return context.json({ mode });
});

app.use("/api/money-management/*", requirePlanFeature("money_management"));
app.use("/api/employee-money-management/*", async (context, next) => {
  const path = context.req.path.slice("/api/employee-money-management".length);
  if (path === "/other-expenses" || path === "/other-expenses/manual") return requirePlanFeature("expenses")(context, next);
  if (path.startsWith("/purchases") || (path === "/workspace" && context.req.query("purchasesOnly") === "true")) {
    return requirePlanFeature("purchases")(context, next);
  }
  return requirePlanFeature("employee_money_management")(context, next);
});
app.use("/api/admin/available-balance", requirePlanFeature("money_management"));
app.use("/api/admin/company-wallet", requirePlanFeature("money_management"));
app.use("/api/admin/company-wallet/*", requirePlanFeature("money_management"));
app.use("/api/admin/company-expenses", requirePlanFeature("company_expenses"));
app.use("/api/admin/company-expenses/*", requirePlanFeature("company_expenses"));
app.use("/api/payroll/*", async (context, next) => {
  const plan = await getActivePlan(context);
  const { method, path } = context.req;
  const historical = (method === "GET" && /^\/api\/payroll\/entries\/[^/]+\/(payslip|payments)$/.test(path)) ||
    (method === "POST" && path === "/api/payroll/payments/reconcile");
  if (plan.valid && !plan.features.includes("payroll_management") && historical &&
      isAdministrativeRole(context.get("user").role) && await hasUnifiedSalarySettlement(context.env.DB)) return next();
  return requirePlanFeature("payroll_management")(context,next);
});
app.use("/api/employee-attendance/*", async (context, next) => {
  const plan = await getActivePlan(context);
  if (plan.valid && !plan.features.includes("employee_attendance_automation") &&
      await allowHistoricalBusinessAttendance(context)) return next();
  return requirePlanFeature("employee_attendance_automation")(context,next);
});
app.use("/api/employee-tracking/*", requirePlanFeature("employee_tracking"));
app.use("/api/projects/*", requirePlanFeature("projects"));
for (const path of ["payments", "payments/*", "payments-breakdown", "payment-requests", "payment-requests/*"]) {
  app.use(`/api/projects/:projectId/${path}`, requirePlanFeature("payments"));
}
for (const path of ["transfers", "transfers/*", "transactions"]) {
  app.use(`/api/projects/:projectId/${path}`, requirePlanFeature("money_management"));
}
app.use("/api/vendor-types", requirePlanFeature("vendors"));
app.use("/api/vendors", requirePlanFeature("vendors"));
app.use("/api/vendors/*", requirePlanFeature("vendors"));
app.use("/api/projects/:projectId/vendor-payables", requirePlanFeature("vendors"));
app.use("/api/projects/:projectId/vendor-payments", requirePlanFeature("purchases"));
app.use("/api/gallery/*", requirePlanFeature("projects"));
app.use("/api/reports/project-approvals", requireAnyPlanFeature("projects", "reports", "financial_reports"));
app.use("/api/reports/*", async (c, next) => {
  const path = c.req.path;
  if (path === "/api/reports/project-approvals" || path.startsWith("/api/reports/project-approvals/")) {
    return await next();
  }
  return requireAnyPlanFeature("reports", "financial_reports")(c, next);
});
app.use("/api/site/*", requirePlanFeature("site_reviews"));
app.use("/api/tasks/*", requirePlanFeature("update_task"));
app.use("/api/payments/*", requirePlanFeature("payments"));
app.use("/api/employee-salary/:employeeId/payments", async (context, next) =>
  context.req.method === "POST" ? requirePlanFeature("money_management")(context,next) : next());
app.use("/api/materials", requirePlanFeature("materials"));
app.use("/api/materials/*", requirePlanFeature("materials"));
app.use("/api/api/materials", requirePlanFeature("materials"));
app.use("/api/api/materials/*", requirePlanFeature("materials"));

app.use("/api/*", async (context, next) => measurePerformancePhase(context.get("performance"), "route_handler", next));
app.route("/api/money-management", moneyManagementRoutes);
app.route("/api/gallery", galleryReceiptRoutes);
app.route("/api/employee-money-management", employeeMoneyManagementRoutes);
app.route("/api/admin/plan-management", planManagementRoutes);
app.route("/api/plan-history", planHistoryRoutes);
app.route("/api/admin/reset-data", resetRoutes);
app.route("/api/admin/activity-log", activityLogRoutes);
app.route("/api/admin", adminRoutes);
app.route("/api/users", userRoutes);
app.get("/api/branding", (c) => adminRoutes.fetch(new Request("http://localhost/branding", c.req.raw), c.env, c.executionCtx));
app.get("/api/branding/logo", (c) => adminRoutes.fetch(new Request("http://localhost/branding/logo", c.req.raw), c.env, c.executionCtx));
app.route("/api/payroll", payrollRoutes);
app.route("/api/employee/payroll", employeePayrollRoutes);
app.route("/api/employee-salary", unifiedSalaryRoutes);
app.route("/api/standard-employee-attendance", standardEmployeeAttendanceRoutes);
app.route("/api/employee-attendance", employeeAttendanceRoutes);
app.route("/api/employee-tracking", employeeTrackingRoutes);
app.route("/api/projects", projectRoutes);
app.route("/api/boq", boqRoutes);
app.route("/api/projects", documentRoutes);
app.route("/api/reports", reportRoutes);
app.get("/api/expenses/overview", requirePlanFeature("expenses"), handleExpensesOverview);
app.get("/api/expenses/reporting", requirePlanFeature("expenses"), handleExpenseReporting);
app.route("/api/site", siteOperationsRoutes);
app.route("/api/tasks", taskRoutes);
app.route("/api/notifications", notificationRoutes);
app.route("/api/action-required", actionRequiredRoutes);
app.route("/api/payments", paymentRoutes);
app.get("/api/client/dashboard", handleClientDashboard);
app.get("/api/employee/dashboard", handleEmployeeDashboard);
app.route("/", labourAttendanceRoutes);
app.route("/", labourRoleRoutes);
app.route("/", vendorRoutes);
app.route("/", materialRoutes);
app.notFound((context) =>
  context.json(
    { error: { code: "NOT_FOUND", message: "Route not found" } },
    404,
  ),
);
app.onError((error, context) => {
  if (!(error instanceof ApiError) && /AUTOMATED_ATTENDANCE_PERIOD_LOCKED/.test(String(error))) {
    return context.json({ error: { code: "ATTENDANCE_LOCKED", message: "Automated attendance is locked for this period." } }, 409);
  }
  if (!(error instanceof ApiError) && /SALARY_PERIOD_RECONCILIATION_REQUIRED/.test(String(error))) {
    return context.json({ error: {
      code: "SALARY_PERIOD_RECONCILIATION_REQUIRED",
      message: "This salary period belongs to a different settlement workflow or has conflicting payments. Reconcile it before proceeding.",
    } }, 409);
  }
  if (error instanceof ZodError) {
    return context.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: error.issues[0]?.message ?? "Invalid request",
          details: error.flatten(),
        },
      },
      422,
    );
  }
  // Worker bundling and service-boundary errors can produce an Error object
  // from a different module realm. Preserve the typed API response when its
  // public status/code shape is still valid instead of turning 401/403/503
  // responses into generic 500 errors.
  const errorShape = error as Partial<ApiError>;
  const isApiError = error instanceof ApiError || (
    error instanceof Error &&
    typeof errorShape.status === "number" &&
    typeof errorShape.code === "string"
  );
  if (isApiError) {
    const errorBody: { code: string; message: string; details?: unknown } = {
      code: errorShape.code!,
      message: errorShape.message ?? "Request failed",
    };
    if (errorShape.details !== undefined) errorBody.details = errorShape.details;
    return context.json({ error: errorBody }, errorShape.status as ApiError["status"]);
  }
  const message = error instanceof Error ? error.message : "";
  console.error("Unhandled request error:", message, error);

  if (message.includes("UNIQUE constraint failed")) {
    if (message.includes("users.email") || message.includes("clients.email") || message.includes("employees.email")) {
      return context.json(
        {
          error: {
            code: "CONFLICT",
            message:
              "An account or client with this email address already exists",
          },
        },
        409,
      );
    }
    if (message.includes("projects.project_code")) {
      return context.json(
        {
          error: {
            code: "CONFLICT",
            message:
              "A project with this code already exists. Please try again",
          },
        },
        409,
      );
    }
    if (message.includes("employees.employee_code")) {
      return context.json(
        {
          error: {
            code: "CONFLICT",
            message: "An employee with this employee code already exists",
          },
        },
        409,
      );
    }
    if (message.includes("project_assignment_unique")) {
      return context.json(
        {
          error: {
            code: "CONFLICT",
            message: "Duplicate employee assignments detected on this project",
          },
        },
        409,
      );
    }
    return context.json(
      {
        error: {
          code: "CONFLICT",
          message: "A conflicting record already exists in the system",
        },
      },
      409,
    );
  }

  if (message.includes("UNIFIED_SALARY_SETTLEMENT_REQUIRED")) {
    return context.json({ error: { code: "UNIFIED_SALARY_SETTLEMENT_REQUIRED",
      message: "Settle these attendance dates through the combined salary balance." } }, 409);
  }
  if (message.includes("DATED_SALARY_ATTENDANCE_LOCKED")) {
    return context.json({ error: { code: "ATTENDANCE_LOCKED",
      message: "Salary settlement protects this attendance date." } }, 409);
  }
  if (message.includes("FOREIGN KEY constraint failed")) {
    console.error(`[Database Error] Foreign key constraint violation on ${context.req.method} ${context.req.path}:`, error);
    const isDelete = context.req.method === "DELETE";
    return context.json(
      {
        error: {
          code: isDelete ? "DEPENDENCY_EXISTS" : "NOT_FOUND",
          message: isDelete
            ? "Cannot delete this record because other records depend on it"
            : "One or more referenced records could not be found",
        },
      },
      isDelete ? 409 : 404,
    );
  }

  if (message.includes("no such table")) {
    console.error(`[Database Error] Missing table on ${context.req.method} ${context.req.path}:`, error);
    return context.json(
      {
        error: {
          code: "DATABASE_MIGRATION_REQUIRED",
          message: "Database migration required: missing database table. Please apply pending migrations.",
        },
      },
      503,
    );
  }

  return context.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "The request could not be completed",
      },
    },
    500,
  );
});

export default Object.assign(app, {
  scheduled(_event: ScheduledController, env: AppBindings["Bindings"], context: ExecutionContext) {
    // Reset recovery is independent of ordinary application requests and runs
    // on the five-minute recovery cron as well as the hourly cron.
    context.waitUntil(ensureActiveResetWorkflow(env).catch(error => {
      console.error("Could not ensure server-side reset orchestration", error);
    }));
    context.waitUntil((async () => {
      try {
        // The reset Workflow is the only permitted work while a reset is
        // active. Scheduled payroll, attendance, leave and tracking jobs can
        // otherwise repopulate resettable tables between deletion and verify.
        if (await activeReset(env)) return;
        const plan = await getEffectivePlan(env);
        if (plan.valid && plan.features.includes("employee_attendance_automation")) {
          await processDueLeavePolicyChanges(env.DB, getKolkataTodayIso()).catch((error) => {
            console.error("Could not process scheduled leave policy changes", error);
          });
          try {
            await processMissedEmployeeCheckouts(env.DB, plan);
            await processAutomatedAttendanceNoShows(env.DB, plan);
          } finally {
            await retryAutomatedAttendancePayroll(env.DB, plan);
          }
        } else {
          await processAutomatedAttendanceNoShows(env.DB, plan);
        }
      } finally {
        await cleanupEmployeeTracking(env.DB);
      }
    })());
  },
});
