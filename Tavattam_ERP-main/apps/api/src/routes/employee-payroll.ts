import { Hono } from "hono";
import { z } from "zod";
import { ApiError } from "../lib/http";
import { isEmployeeRole } from "../lib/permissions";
import { getActivePlan } from "../services/plan-validator.service";
import { readIssuedBusinessPayslips, withCurrentPayslipSettlement } from "../services/business-payroll.service";
import { hasSalaryDateOwnership, hasUnifiedSalarySettlement } from "../services/employee-salary-date.service";
import { readBusinessSalaryStatement } from "../services/business-salary-statement.service";
import { hasSharedSalaryAdvanceHistory } from "../services/salary-wallet.service";
import { getKolkataTodayIso } from "@tavattam/shared";
import { loadFinalizedPayroll } from "../services/payroll-reporting.service";
import type { AppBindings } from "../types";
import type { MySalaryRecord } from "@tavattam/shared";

export const employeePayrollRoutes = new Hono<AppBindings>();
const periodFilter = z.object({
  year: z.coerce.number().int().min(2020).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

employeePayrollRoutes.use("*", async (context, next) => {
  const user = context.get("user");
  if (!user || !isEmployeeRole(user.role) || !user.employeeId) {
    throw new ApiError(403, "EMPLOYEE_PAYROLL_FORBIDDEN", "An employee profile is required");
  }
  const plan = await getActivePlan(context);
  if (!plan.valid || (!plan.features.includes("payroll_management") && !await hasSalaryDateOwnership(context.env.DB))) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Salary records are unavailable.");
  }
  context.header("Cache-Control", "private, no-store");
  await next();
});

employeePayrollRoutes.get("/records", async (context) => {
  const filter = periodFilter.safeParse(context.req.query());
  if (!filter.success) throw new ApiError(422, "INVALID_PAYROLL_FILTER", "Choose a valid payroll year or month");
  const slips = await loadFinalizedPayroll(context.env.DB, filter.data, { ownerUserId: context.get("user").id });
  if (await hasUnifiedSalarySettlement(context.env.DB)) slips.push(...await readIssuedBusinessPayslips(context.env.DB,
    context.get("user").employeeId!,filter.data));
  slips.sort((a,b) => b.period.year-a.period.year || b.period.month-a.period.month);
  const items: MySalaryRecord[] = slips.map(({ id, period, summary }) => ({
    id, year: period.year, month: period.month, approvedSalaryPaise: summary.netPayablePaise,
    recordedPaymentsPaise: summary.paidAmountPaise, outstandingPaise: summary.balancePaise, paymentStatus: summary.paymentStatus,
  }));
  return context.json({ items });
});

employeePayrollRoutes.get("/records/:entryId/payslip", async (context) => {
  const entryId=context.req.param("entryId");
  if (entryId.startsWith("dated-payslip:") && await hasUnifiedSalarySettlement(context.env.DB)) {
    const [issued]=await readIssuedBusinessPayslips(context.env.DB,context.get("user").employeeId!,{id:entryId});
    if (!issued) throw new ApiError(404,"ENTRY_NOT_FOUND","Finalized payroll entry not found");
    return context.json({payslip:await withCurrentPayslipSettlement(context.env.DB,issued)});
  }
  const [payslip] = await loadFinalizedPayroll(context.env.DB, {}, {
    ownerUserId: context.get("user").id, entryId: context.req.param("entryId"),
  });
  if (!payslip) throw new ApiError(404, "ENTRY_NOT_FOUND", "Finalized payroll entry not found");
  return context.json({ payslip });
});


employeePayrollRoutes.get("/salary-statement", async (context) => {
  const requested = periodFilter.safeParse(context.req.query());
  if (!requested.success) throw new ApiError(422, "INVALID_PAYROLL_FILTER", "Choose a valid payroll year or month");
  const db = context.env.DB;
  const user = context.get("user");
  const [currentYear, currentMonth] = getKolkataTodayIso().split("-").map(Number);
  const { year = currentYear, month = currentMonth } = requested.data;
  const period = `${year}-${String(month).padStart(2, "0")}-01`;
  const { statement, outstandingAdvancePaise } = await readBusinessSalaryStatement(db, user.employeeId!, period,
    await hasSharedSalaryAdvanceHistory(db), false);
  return context.json({ statement, outstandingAdvancePaise });
});
