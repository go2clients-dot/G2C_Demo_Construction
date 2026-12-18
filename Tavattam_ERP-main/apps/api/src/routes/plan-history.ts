import { getKolkataTodayIso } from "@tavattam/shared";
import { Hono } from "hono";
import { z } from "zod";
import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { requireRole, requirePermission } from "../middleware/auth";
import { settleUnifiedSalary } from "../services/unified-salary-settlement.service";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { readIssuedBusinessPayslips, withCurrentPayslipSettlement } from "../services/business-payroll.service";
import { hasPlanChangeSchema } from "../services/system-integrity.service";
import { getActivePlan } from "../services/plan-validator.service";
import type { AppBindings } from "../types";

export const planHistoryRoutes = new Hono<AppBindings>();

planHistoryRoutes.use("*", async (context, next) => {
  const plan = await getActivePlan(context);
  if (!plan.valid || !await hasPlanChangeSchema(context.env.DB)) {
    throw new ApiError(403, "PLAN_HISTORY_UNAVAILABLE", "Historical records are unavailable.");
  }
  context.header("Cache-Control", "private, no-store");
  await next();
});

planHistoryRoutes.get("/attendance", async context => {
  const db = context.env.DB;
  const user = context.get("user");
  const admin = isAdministrativeRole(user.role) && user.permissions.includes("payroll.view");
  if (!admin && (!user.employeeId || user.role === "CLIENT")) {
    throw new ApiError(403, "FORBIDDEN", "You cannot view employee attendance history.");
  }
  const filter = z.object({ month:z.iso.date(), employeeId:z.string().max(128).optional() }).safeParse({
    month:(context.req.query("month") ?? getKolkataTodayIso().slice(0,7))+"-01",
    employeeId:context.req.query("employeeId"),
  });
  if (!filter.success) throw new ApiError(422,"INVALID_HISTORY_FILTER","Choose a valid employee and month.");
  const employeeId = admin ? filter.data.employeeId : user.employeeId;
  const month = filter.data.month.slice(0,7);
  const [employees, attendance] = await db.batch([
    db.prepare(`SELECT id,full_name AS name,designation FROM employees e
      WHERE (? IS NULL OR id=?) AND (EXISTS (SELECT 1 FROM employee_salary_date_ownership WHERE employee_id=e.id)
        OR EXISTS (SELECT 1 FROM payroll_entries WHERE employee_id=e.id AND status IN ('APPROVED','PARTIALLY_PAID','PAID')))
      ORDER BY full_name,id`).bind(admin ? null : employeeId,employeeId ?? null),
    db.prepare(`SELECT d.attendance_date AS date,d.source,
      CASE d.source WHEN 'BUSINESS' THEN b.status ELSE s.status END AS status,
      b.check_in_time AS checkIn,b.check_out_time AS checkOut
      FROM employee_salary_date_ownership d
      LEFT JOIN employee_attendance_records b ON b.employee_id=d.employee_id AND b.attendance_date=d.attendance_date AND d.source='BUSINESS'
      LEFT JOIN standard_employee_attendance s ON s.employee_id=d.employee_id AND s.attendance_date=d.attendance_date AND d.source='STANDARD'
      WHERE d.employee_id=? AND substr(d.attendance_date,1,7)=? ORDER BY d.attendance_date DESC`).bind(employeeId ?? null,month),
  ]);
  const payslips = employeeId ? await db.prepare(`SELECT id FROM payroll_entries
    WHERE employee_id=? AND printf('%04d-%02d',year,month)=? AND status IN ('APPROVED','PARTIALLY_PAID','PAID') ORDER BY id`)
    .bind(employeeId,month).all<{id:string}>() : null;
  return context.json({ employees:employees?.results ?? [], attendance:attendance?.results ?? [], legacyPayslips:payslips?.results ?? [] });
});

planHistoryRoutes.get("/employees/:employeeId/payslips", async context => {
  const user = context.get("user");
  const employeeId = context.req.param("employeeId");
  if (user.role === "CLIENT" || (user.employeeId !== employeeId &&
      !(isAdministrativeRole(user.role) && user.permissions.includes("payroll.view")))) {
    throw new ApiError(403,"FORBIDDEN","You cannot view this employee’s payslips.");
  }
  const parsed = z.iso.date().safeParse((context.req.query("month") ?? "")+"-01");
  if (!parsed.success) throw new ApiError(422,"INVALID_HISTORY_FILTER","Choose a valid salary month.");
  const [year, month] = parsed.data.split("-").map(Number) as [number, number];
  const db = context.env.DB;
  const slips = await readIssuedBusinessPayslips(db,employeeId,{year,month});
  return context.json({items:await Promise.all(slips.map(slip => withCurrentPayslipSettlement(db,slip)))});
});

planHistoryRoutes.get("/financial", async context => {
  const db = context.env.DB;
  const user = context.get("user");
  if (!isAdministrativeRole(user.role) || !user.permissions.includes("reports.read")) {
    throw new ApiError(403,"FORBIDDEN","You cannot view financial history.");
  }
  const parsed = z.object({ month:z.iso.date(), kind:z.enum(["purchases","ledger"]), page:z.coerce.number().int().min(0).max(10_000) }).safeParse({
    month:(context.req.query("month") ?? getKolkataTodayIso().slice(0,7))+"-01",
    kind:context.req.query("kind"),page:context.req.query("page") ?? 0,
  });
  if (!parsed.success) throw new ApiError(422,"INVALID_HISTORY_FILTER","Choose a valid month and record type.");
  const {month,kind,page} = parsed.data;
  const scope = `(?2=1 OR (r.project_id IS NULL AND r.created_by=?3) OR r.project_id IN (SELECT project_id FROM project_employee_assignments
    WHERE employee_id=?4 AND removed_at IS NULL) OR r.project_id IN (SELECT id FROM projects WHERE created_by=?3))`;
  const {results} = await db.prepare(kind==="purchases" ? `
    SELECT r.id,r.expense_date AS date,r.description,v.name AS detail,r.amount_paise AS amountPaise,
      MAX(0,r.amount_paise-r.amount_paid_paise) AS outstandingPaise
    FROM expenses r JOIN vendors v ON v.id=r.vendor_id
    WHERE r.expense_date>=?1 AND r.expense_date<date(?1,'+1 month') AND ${scope}
    ORDER BY r.expense_date DESC,r.id DESC LIMIT 51 OFFSET ?5` : `
    SELECT r.id,substr(r.created_at,1,10) AS date,r.description,r.direction AS detail,r.amount_paise AS amountPaise
    FROM ledger_entries r WHERE r.created_at>=?1 AND r.created_at<date(?1,'+1 month') AND ${scope}
    ORDER BY r.created_at DESC,r.id DESC LIMIT 51 OFFSET ?5`)
    .bind(month,Number(user.role==="SUPER_ADMIN" || user.role==="OWNER"),user.id,user.employeeId ?? "",page*50).all();
  return context.json({items:results.slice(0,50),hasNext:results.length>50});
});

// Basic has no new employee payroll. This endpoint settles only existing
// employee-date ownership through the external-expense path.
planHistoryRoutes.post("/employees/:employeeId/salary-payments",
  requireRole("SUPER_ADMIN","OWNER","ADMIN"), requirePermission("payroll.payments.record"), async context => {
    if ((await getActivePlan(context)).plan !== "BASIC") {
      throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Use the active plan’s salary settlement workflow.");
    }
    const user = context.get("user");
    const employeeId = context.req.param("employeeId");
    assertIndependentEmploymentAction(user,employeeId);
    const input = await parseJson(context,z.strictObject({
      date:z.iso.date(),
      amountPaise:z.number().int().positive().max(100_000_000_00),
      paymentMode:z.enum(["CASH","BANK_TRANSFER","UPI","CHEQUE"]),
      reference:z.string().trim().max(160).default(""),
      notes:z.string().trim().max(500).default(""),
      idempotencyKey:z.uuid(),
    }));
    const receipt = await settleUnifiedSalary(context.env.DB,user.id,{
      ...input,employeeId,advanceOffsetPaise:0,recoveryReference:"",
    },true);
    return context.json(receipt,receipt.replayed ? 200 : 201);
  },
);
