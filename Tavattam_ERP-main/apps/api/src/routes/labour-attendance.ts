import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { readBusinessSalaryStatement } from "../services/business-salary-statement.service";
import { hasUnifiedSalarySettlement } from "../services/employee-salary-date.service";
import { confirmUnifiedSalary, quoteUnifiedSalary, settleUnifiedSalary } from "../services/unified-salary-settlement.service";
import { hasScopedWorkerAdvances, hasWorkerAdvances, ownWorkerAdvanceCashSql, postWorkerAdvance, readWorkerAdvances, workerAdvanceBalancesSql, type LabourPaymentReceipt } from "../services/labour-worker-advances.service";
import { hasLabourFines, labourFineSchema, labourFineSelect, labourNetWageSql } from "../services/labour-fines.service";
import { getLabourRecordProjects, readLabourAttendanceHistory, readLabourWageStatement } from "../services/labour-records.service";
import { hasLabourWageAllocations, labourSettledWageSql, labourWagePaymentConfirmation, labourWagePaymentExceedsPayable, readLabourWageQuote, unresolvedLabourWages } from "../services/labour-wage-settlement.service";
import { hasDailySalarySettlement, prepareStandardFifoPayment, salaryPaymentExceedsPayable, standardSalaryFifoQuote } from "../services/standard-salary-settlement.service";
import { readManualSalaryStatement } from "../services/manual-salary-statement.service";
import {
  hasSharedSalaryAdvanceHistory, hasUnreconciledPayrollRecovery, noLaterSalaryAdvanceRecovery,
  prepareSalaryWalletDisbursement, salaryAdvanceMovements, salaryAdvanceRecoveryAvailable, salaryAdvanceReconciliationError,
} from "../services/salary-wallet.service";
import { companyWalletAccountId, companyWalletAccountFilter, readCompanyWallet, requireCompanyWalletFunds, operationalWalletMode, requireOperationalWalletActor, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { requireWorkspaceModule } from "../middleware/auth";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { usesSimpleEmployeeAttendance,
  correctAttendanceSchema,
  formatCurrencyInr,
  formatDateIso,
  getKolkataDateParts,
  labourInputSchema,
  labourPaymentSchema,
  labourStatusSchema,
  labourTypeSchema,
  labourUpdateSchema,
  overtimeHoursToMultiplier,
  overtimeMultiplierToHours,
  overtimeMultiplierToValue,
  type OvertimeMultiplier,
  type LabourWagePaymentReview,
  recordAttendanceSchema,
} from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { isAdministrativeRole } from "../lib/permissions";
import { ensureLabourRolesTable } from "./labour-roles";
import { writeSecurityAudit } from "../lib/security-audit";
import { activeEmployeeFilter, employeeSalaryQuery, standardAttendanceToday, standardFineCoverageIsCurrent, standardSalaryPaymentQuote } from "../services/standard-employee-salary.service";
import { getActivePlan } from "../services/plan-validator.service";
import {
  assertActiveProjectAssignment,
  assertProjectAccess,
  requireAnyModule,
  requireModule,
  requireAnyPermission,
  requirePermission, requireRole,
} from "../middleware/auth";
import type { AppBindings, AuthUser } from "../types";

export const labourAttendanceRoutes = new Hono<AppBindings>();

const employeePaymentPath = "/api/projects/:projectId/employee-payments";
const employeePaymentsListPath = "/api/employee-payments";
const employeePaymentConfirmationPath = `${employeePaymentsListPath}/confirmation`;
const requireEmployeePaymentsAccess: MiddlewareHandler<AppBindings> = async (context, next) => {
  const plan = await getActivePlan(context);
  const user = context.get("user");
  if (!usesSimpleEmployeeAttendance(plan) || !isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "Employee Payments requires administrator access and Manual Attendance");
  }
  const projectId = context.req.param("projectId");
  if (projectId) await assertProjectAccess(context, projectId);
  await next();
};
labourAttendanceRoutes.use(employeePaymentPath, requireEmployeePaymentsAccess);
labourAttendanceRoutes.use(employeePaymentsListPath, requireEmployeePaymentsAccess);
labourAttendanceRoutes.use(employeePaymentConfirmationPath, requireEmployeePaymentsAccess);

const salaryPeriodSchema = z.object({
  salaryYear: z.coerce.number().int().min(2000).max(9999),
  salaryMonth: z.coerce.number().int().min(1).max(12),
});

async function listEmployeePayments(context: Context<AppBindings>) {
  context.header("Cache-Control", "private, no-store");
  const projectId = context.req.param("projectId") ?? null;
  const today = getKolkataDateParts();
  const period = salaryPeriodSchema.safeParse({
    salaryYear: context.req.query("salaryYear") ?? today.year,
    salaryMonth: context.req.query("salaryMonth") ?? today.month,
  });
  if (!period.success) throw new ApiError(400, "INVALID_SALARY_PERIOD", "Select a valid salary month and year");
  const { salaryYear, salaryMonth } = period.data;
  const todayIso = standardAttendanceToday();
  const paymentDate = context.req.query("paymentDate") ?? todayIso;
  if (!z.iso.date().safeParse(paymentDate).success || paymentDate > todayIso) {
    throw new ApiError(422, "INVALID_PAYMENT_DATE", "Select a valid payment date through today.");
  }
  const employeeId = context.req.query("employeeId")?.trim() || null;
  const balancesOnly = context.req.query("balancesOnly") === "1" && !projectId;
  const unified = !projectId && Boolean(employeeId) &&
    await hasUnifiedSalarySettlement(context.env.DB);
  const salaryEnd = new Date(Date.UTC(salaryYear,salaryMonth,0)).toISOString().slice(0,10);
  if (unified && employeeId && balancesOnly && context.req.query("paymentDate")) {
    const quote = await quoteUnifiedSalary(context.env.DB,employeeId,paymentDate,salaryEnd);
    return context.json({ employees: [{
      id:employeeId,fifoCashAvailablePaise:quote.payablePaise,automaticAdvanceOffsetPaise:0,
      settlementReconciliationRequired:Number(quote.outstandingLegacy || quote.reconciliation.some(flag => flag.reason !== "FINALIZED_BUSINESS_PERIOD")),
    }] });
  }
  const [sharedAdvances, dailySettlement] = await Promise.all([
    hasSharedSalaryAdvanceHistory(context.env.DB), hasDailySalarySettlement(context.env.DB),
  ]);
  const salary = employeeSalaryQuery(salaryYear, salaryMonth, employeeId, sharedAdvances, dailySettlement);
  if (balancesOnly && !context.req.query("paymentDate")) {
    const balances = await context.env.DB.prepare(salary.sql).bind(...salary.params).all();
    return context.json({ employees: balances.results });
  }
  const start = formatDateIso(salaryYear, salaryMonth, 1);
  const quote = standardSalaryPaymentQuote(salary, sharedAdvances, paymentDate);
  const fifoQuote = standardSalaryFifoQuote(start.slice(0,7), paymentDate, sharedAdvances);
  if (balancesOnly) {
    const balances = dailySettlement ? await context.env.DB.prepare(`${fifoQuote.sql}
      SELECT id, CASE WHEN blocked THEN 0 ELSE MAX(0,due-offset_cap) END AS fifoCashAvailablePaise,
        CASE WHEN blocked THEN 0 ELSE offset_cap END AS automaticAdvanceOffsetPaise
      FROM quotes WHERE id=?`).bind(...fifoQuote.params,employeeId).all()
      : await context.env.DB.prepare(quote.sql).bind(...quote.params).all();
    return context.json({ employees: balances.results });
  }
  const [employees, payments, salaries, fifoBalances] = await Promise.all([
    context.env.DB.prepare(`
      SELECT DISTINCT e.id, e.full_name AS name, e.salary_paise AS salaryPaise, d.name AS department
      FROM employees e LEFT JOIN users u ON u.id = e.user_id
      LEFT JOIN departments d ON d.id = e.department_id
      WHERE (${activeEmployeeFilter} OR EXISTS (
        SELECT 1 FROM employee_salary_settlement_periods sp WHERE sp.employee_id = e.id AND sp.salary_year = ? AND sp.salary_month = ? AND sp.owner = 'STANDARD'
        UNION ALL
        SELECT 1 FROM employee_payments ep WHERE ep.employee_id = e.id AND ((ep.salary_year = ? AND ep.salary_month = ?)
          OR (ep.payment_kind = 'ADVANCE' AND ep.payment_date >= ? AND ep.payment_date < date(?, '+1 month')))
      )) AND (? IS NULL OR EXISTS (
        SELECT 1 FROM project_employee_assignments a
        WHERE a.employee_id = e.id AND a.project_id = ? AND a.removed_at IS NULL
      )) AND (? IS NULL OR e.id = ?)
      ORDER BY e.full_name
    `).bind(salaryYear, salaryMonth, salaryYear, salaryMonth, start, start, projectId, projectId, employeeId, employeeId).all(),
    context.env.DB.prepare(`
      SELECT ep.id, ep.employee_id AS employeeId, e.full_name AS employeeName,
        ep.amount_paise AS amountPaise, ep.payment_date AS paymentDate,
        ep.payment_mode AS paymentMode, ep.reference, ep.notes, p.name AS projectName, ep.salary_year AS salaryYear, ep.salary_month AS salaryMonth,
        ep.monthly_salary_paise AS monthlySalaryPaise, ep.payment_kind AS paymentKind,
        ep.advance_recovered_paise AS advanceRecoveredPaise, ep.advance_recovery_reference AS advanceRecoveryReference
      FROM employee_payments ep JOIN employees e ON e.id = ep.employee_id
      LEFT JOIN projects p ON p.id = ep.project_id
      WHERE (? IS NULL OR ep.project_id = ?)
        AND (? IS NULL OR ep.employee_id = ?)
        AND ((ep.salary_year = ? AND ep.salary_month = ?)
          OR (ep.payment_kind = 'ADVANCE' AND ep.payment_date >= ? AND ep.payment_date < date(?, '+1 month'))
          OR (ep.payment_kind = 'SALARY' AND ep.salary_year IS NULL AND ? IS NULL)
          ${dailySettlement ? `OR EXISTS (SELECT 1 FROM standard_salary_daily_allocations a
            WHERE a.payment_id=ep.id AND a.attendance_date>=date(?) AND a.attendance_date<date(?, '+1 month'))` : ""})
      ORDER BY ep.payment_date DESC, ep.created_at DESC, ep.id
    `).bind(projectId, projectId, employeeId, employeeId, salaryYear, salaryMonth, start, start, employeeId, ...(dailySettlement ? [start,start] : [])).all(),
    context.env.DB.prepare(quote.sql).bind(...quote.params).all<{ id: string }>(),
    dailySettlement && !projectId ? context.env.DB.prepare(`${fifoQuote.sql}
      SELECT id, blocked AS settlementReconciliationRequired,
        CASE WHEN blocked THEN 0 ELSE MAX(0,due-offset_cap) END AS fifoCashAvailablePaise,
        CASE WHEN blocked THEN 0 ELSE offset_cap END AS automaticAdvanceOffsetPaise
      FROM quotes WHERE (? IS NULL OR id=?)`).bind(...fifoQuote.params,employeeId,employeeId).all<{id:string}>() : null,
  ]);
  const byEmployee = new Map(salaries.results.map((row) => [row.id, row]));
  const fifoByEmployee = new Map(fifoBalances?.results.map(row => [row.id,row]));
  const statement = !projectId && employeeId && byEmployee.has(employeeId) && context.req.query("statement") === "1"
    ? unified ? (await readBusinessSalaryStatement(context.env.DB,employeeId,start,true,false)).statement
      : await readManualSalaryStatement(context.env.DB, employeeId, salaryYear, salaryMonth, sharedAdvances) : undefined;
  const runningBalancePaise = !projectId && employeeId && byEmployee.has(employeeId) && context.req.query("runningBalance") === "1"
    ? unified ? (await readBusinessSalaryStatement(context.env.DB,employeeId,formatDateIso(today.year,today.month,1),true,false)).statement.closingPaise
      : (await readManualSalaryStatement(context.env.DB, employeeId, today.year, today.month, sharedAdvances)).closingPaise : undefined;
  if (unified && employeeId && byEmployee.has(employeeId)) {
    const dated = await quoteUnifiedSalary(context.env.DB,employeeId,paymentDate,salaryEnd);
    fifoByEmployee.set(employeeId, Object.assign({ id:employeeId }, {
      fifoCashAvailablePaise:dated.payablePaise,automaticAdvanceOffsetPaise:0,
      settlementReconciliationRequired:Number(dated.outstandingLegacy || dated.reconciliation.some(flag => flag.reason !== "FINALIZED_BUSINESS_PERIOD")),
    }));
  }
  return context.json({ employees: employees.results.map((row) => ({ ...row, ...byEmployee.get(String(row.id)), ...fifoByEmployee.get(String(row.id)) })), payments: payments.results, statement, runningBalancePaise });
}
labourAttendanceRoutes.get(employeePaymentsListPath, listEmployeePayments);
labourAttendanceRoutes.get(employeePaymentPath, listEmployeePayments);

const employeePaymentSchema = labourPaymentSchema.pick({
  amountPaise: true, reference: true, notes: true, idempotencyKey: true,
}).extend({
  amountPaise: z.number().int().positive("Payment amount must be greater than zero"),
  ...salaryPeriodSchema.shape,
  employeeId: z.string().min(1),
  paymentDate: z.string().date(),
  paymentMode: z.enum(["CASH", "BANK_TRANSFER", "UPI", "CHEQUE"]),
  paymentKind: z.enum(["SALARY", "ADVANCE"]).default("SALARY"),
  advanceRecoveryPaise: z.number().int().min(0).max(100_000_000_000).default(0),
  recoveryLimitPaise: z.number().int().min(0).max(100_000_000_000).default(0),
  recoveryReference: z.string().trim().max(500).default(""),
  confirmationToken: z.string().min(1).max(128).optional(),
}).refine((value) => value.advanceRecoveryPaise === 0 ||
  (value.paymentKind === "SALARY" && value.advanceRecoveryPaise <= value.recoveryLimitPaise && value.recoveryReference.length > 0),
  "Enter an applicable recovery limit and reference for the advance deduction.");

labourAttendanceRoutes.post(employeePaymentPath, () => {
  throw new ApiError(409, "COMPANY_FUNDING_REQUIRED", "Record employee payments from Employee Payments using Company Funds.");
});

function prepareEmployeeFifoPayment(db: D1Database, input: z.infer<typeof employeePaymentSchema>, actor: string, shared: boolean, id = crypto.randomUUID()) {
  return prepareStandardFifoPayment(db, {
    id, actor, employeeId: input.employeeId, year: input.salaryYear, month: input.salaryMonth,
    date: input.paymentDate, mode: input.paymentMode, amount: input.amountPaise, reference: input.reference,
    notes: input.notes, key: input.idempotencyKey, explicitOffset: input.advanceRecoveryPaise, offsetLimit: input.recoveryLimitPaise,
    offsetReference: input.recoveryReference, shared, confirmationToken: input.confirmationToken,
  });
}

function unifiedEmployeePayment(input: z.infer<typeof employeePaymentSchema>) {
  return {
    employeeId:input.employeeId, date:input.paymentDate, amountPaise:input.amountPaise, paymentMode:input.paymentMode,
    reference:input.reference, notes:input.notes, recoveryReference:input.recoveryReference, advanceOffsetPaise:input.advanceRecoveryPaise,
    idempotencyKey:input.idempotencyKey, confirmationToken:input.confirmationToken,
    salaryThrough:new Date(Date.UTC(input.salaryYear,input.salaryMonth,0)).toISOString().slice(0,10),
  };
}

labourAttendanceRoutes.post(employeePaymentConfirmationPath, async (context) => {
  context.header("Cache-Control", "private, no-store");
  const input = await parseJson(context, employeePaymentSchema);
  assertIndependentEmploymentAction(context.get("user"), input.employeeId);
  if (input.paymentKind !== "SALARY") throw new ApiError(422, "SALARY_PAYMENT_REQUIRED", "Select Salary Payment to review attendance locks.");
  if (input.paymentDate > standardAttendanceToday()) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  const db = context.env.DB;
  if (await hasUnifiedSalarySettlement(db)) {
    return context.json(await confirmUnifiedSalary(db,context.get("user").id,unifiedEmployeePayment(input)));
  }
  const [daily, shared] = await Promise.all([hasDailySalarySettlement(db), hasSharedSalaryAdvanceHistory(db)]);
  if (!daily) throw new ApiError(503, "DAILY_SETTLEMENT_REQUIRED", "Daily salary settlement is unavailable.");
  const { confirmation } = await prepareEmployeeFifoPayment(db, input, context.get("user").id, shared);
  return context.json(confirmation);
});

labourAttendanceRoutes.post(employeePaymentsListPath, async (context) => {
  const user = context.get("user");
  const input = await parseJson(context, employeePaymentSchema);
  assertIndependentEmploymentAction(user, input.employeeId);
  const db = context.env.DB;
  const id = crypto.randomUUID();
  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  const commonWallet = !expenseOnly && usesCommonCompanyWallet(context.env);
  if ((expenseOnly || commonWallet) && input.paymentKind === "SALARY" && await hasUnifiedSalarySettlement(db)) {
    const payment = await settleUnifiedSalary(db,user.id,unifiedEmployeePayment(input),expenseOnly);
    return context.json({ payment },payment.replayed ? 200 : 201);
  }
  const [sharedAdvances, dailySettlement] = await Promise.all([
    hasSharedSalaryAdvanceHistory(db), hasDailySalarySettlement(db),
  ]);
  if (commonWallet && !sharedAdvances) {
    throw new ApiError(503, "SALARY_WALLET_SCHEMA_REQUIRED", "Apply the salary wallet migration before enabling wallet payments.");
  }
  const salary = employeeSalaryQuery(input.salaryYear, input.salaryMonth, input.employeeId, sharedAdvances);
  const movements = salaryAdvanceMovements(sharedAdvances);
  const recoveryReconciliation = sharedAdvances ? hasUnreconciledPayrollRecovery("balance.id") : "0";
  const advance = input.paymentKind === "ADVANCE";
  const recovery = input.advanceRecoveryPaise;
  const today = standardAttendanceToday();
  if (input.paymentDate > today) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  if (expenseOnly && !advance) {
    throw new ApiError(503,"UNIFIED_SALARY_MIGRATION_REQUIRED","Apply the dated salary settlement migrations.");
  }
  const fifo = dailySettlement && !advance ? await prepareEmployeeFifoPayment(db, input, user.id, sharedAdvances, id) : null;
  const quote = standardSalaryPaymentQuote(salary, sharedAdvances, input.paymentDate);
  // A caller using the original explicit recovery contract keeps its supplied evidence.
  const automatic = !advance && recovery === 0;
  const recoveryAmount = automatic ? "balance.automaticAdvanceOffsetPaise" : "requested.recovery";
  const result = await db.batch([
    ...(fifo ? fifo.statements : [db.prepare(`
      WITH requested(recovery, reference, recoveryLimit) AS (VALUES (?, ?, ?))
      INSERT INTO employee_payments (id, employee_id, project_id, source_account_id,
        amount_paise, payment_date, payment_mode, reference, notes, recorded_by, idempotency_key,
        salary_year, salary_month, monthly_salary_paise, payment_kind, advance_recovered_paise, advance_recovery_reference, advance_recovery_limit_paise)
      SELECT ?, balance.id, NULL, fa.id, ?, ?, ?, ?, ?, ?, ?,
        CASE WHEN NOT ? THEN balance.salaryYear END, CASE WHEN NOT ? THEN balance.salaryMonth END,
        CASE WHEN NOT ? THEN balance.salaryPaise END, ?, ${recoveryAmount},
        CASE WHEN ${recoveryAmount} > 0 THEN ${automatic ? "'Automatic salary advance offset'" : "requested.reference"} END,
        CASE WHEN ${recoveryAmount} > 0 THEN ${automatic ? "balance.automaticAdvanceOffsetPaise" : "requested.recoveryLimit"} END
      FROM (${quote.sql}) balance CROSS JOIN requested
      LEFT JOIN financial_accounts fa ON fa.${companyWalletAccountFilter}
      WHERE (? OR fa.available_paise >= ?)
        AND ((? AND ? BETWEEN balance.joiningDate AND ?) OR (NOT ? AND balance.pendingPaise >= ? + MAX(balance.automaticAdvanceOffsetPaise, requested.recovery)
          AND (balance.fineRecoveryEnd IS NULL OR (? = balance.pendingPaise
            AND ? BETWEEN balance.fineRecoveryStart AND MIN(balance.fineRecoveryEnd, ?)))
          AND (? = 0 OR (balance.approvedDeductionPaise = 0 AND ? <= ?
            AND NOT ${recoveryReconciliation}
            AND ${noLaterSalaryAdvanceRecovery("balance.id", movements)}
            AND ? <= MIN(CAST(balance.earnedPaise / 2 AS INTEGER) - balance.advanceRecoveredPaise,
              (${salaryAdvanceRecoveryAvailable("balance.id", movements)}))
          ))))
        AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE key = ?)
        AND NOT EXISTS (SELECT 1 FROM employee_payments WHERE idempotency_key = ?)
        AND EXISTS (
          SELECT 1 FROM employees e LEFT JOIN users u ON u.id = e.user_id
          WHERE e.id = balance.id AND (e.user_id IS NULL OR u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT'))
            AND (NOT ? OR (e.salary_paise > 0 AND ${activeEmployeeFilter})) AND balance.salaryPaise > 0
        )
    `).bind(recovery, input.recoveryReference, input.recoveryLimitPaise, id, input.amountPaise, input.paymentDate, input.paymentMode, input.reference, input.notes, user.id, input.idempotencyKey,
      Number(advance), Number(advance), Number(advance), input.paymentKind,
      ...quote.params, expenseOnly ? null : companyWalletAccountId, Number(expenseOnly), input.amountPaise, Number(advance), input.paymentDate, today, Number(advance),
      input.amountPaise, input.amountPaise, input.paymentDate, today, recovery, input.paymentDate, today, input.paymentDate, recovery, input.paymentDate,
      input.idempotencyKey, input.idempotencyKey, Number(advance)),
    db.prepare(`
      UPDATE manual_employee_fine_clearances AS c
      SET recovered_payment_id = ?
      WHERE recovered_payment_id IS NULL AND ? BETWEEN c.cleared_on AND c.recover_by
        AND ${standardFineCoverageIsCurrent}
        AND EXISTS (
          SELECT 1 FROM employee_payments p JOIN standard_employee_attendance a ON a.employee_id = p.employee_id
          WHERE p.id = ? AND a.employee_id = c.employee_id AND a.attendance_date = c.attendance_date
            AND substr(a.attendance_date, 1, 7) = printf('%04d-%02d', p.salary_year, p.salary_month)
            AND p.payment_date BETWEEN c.cleared_on AND c.recover_by
            AND a.fine_validated_by IS NOT NULL AND a.fine_reason = c.reason
            AND a.fine_clearance_reference = c.evidence_reference
        )
    `).bind(id, standardAttendanceToday(), id)]),
    db.prepare(`
      INSERT INTO idempotency_records (key, operation, actor_id, request_hash)
      SELECT idempotency_key, 'EMPLOYEE_PAYMENT', recorded_by, id FROM employee_payments WHERE id = ?
    `).bind(id),
    ...(commonWallet ? prepareSalaryWalletDisbursement(db, id, "EMPLOYEE_PAYMENT") : [
      ...(!expenseOnly ? [db.prepare(`
        UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = (SELECT source_account_id FROM employee_payments WHERE id = ?)
      `).bind(input.amountPaise, id)] : []),
      db.prepare(`
        INSERT INTO expenses (id, project_id, account_id, category, description, amount_paise,
          amount_paid_paise, payment_status, expense_date, payee_name, reference, payment_method, notes, created_by)
        SELECT ep.id, NULL, ep.source_account_id,
          CASE ep.payment_kind WHEN 'ADVANCE' THEN 'Employee Advance' ELSE 'Employee Salary' END,
          CASE ep.payment_kind WHEN 'ADVANCE' THEN 'Salary advance' ELSE 'Salary payment' END,
          ep.amount_paise, ep.amount_paise, 'PAID', ep.payment_date, e.full_name, ep.reference, ep.payment_mode, ep.notes, ep.recorded_by
        FROM employee_payments ep JOIN employees e ON e.id = ep.employee_id WHERE ep.id = ?
      `).bind(id),
      db.prepare(`
        INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction,
          amount_paise, reference_type, reference_id, description, created_by)
        SELECT ?, ep.project_id, ep.source_account_id, 'EMPLOYEE_PAYMENT', 'DEBIT', ep.amount_paise,
          'EMPLOYEE_PAYMENT', ep.id, CASE ep.payment_kind WHEN 'ADVANCE' THEN 'Employee salary advance to ' ELSE 'Employee salary payment to ' END || e.full_name, ep.recorded_by
        FROM employee_payments ep JOIN employees e ON e.id = ep.employee_id WHERE ep.id = ? AND ep.source_account_id IS NOT NULL
      `).bind(crypto.randomUUID(), id),
    ]),
  ]);
  if (!result[0]?.meta.changes) {
    const [duplicate, funds, balance] = await Promise.all([
      db.prepare(`SELECT EXISTS(SELECT 1 FROM idempotency_records WHERE key = ?)
        OR EXISTS(SELECT 1 FROM employee_payments WHERE idempotency_key = ?) AS found`)
        .bind(input.idempotencyKey, input.idempotencyKey).first<number>("found"),
      db.prepare("SELECT available_paise FROM financial_accounts WHERE id = ? AND project_id IS NULL AND holder_type = 'COMPANY'")
        .bind(companyWalletAccountId).first<number>("available_paise"),
      db.prepare(`SELECT balance.*, e.salary_paise AS currentSalaryPaise, ${activeEmployeeFilter} AS active,
          u.role AS linkedRole
        FROM (${quote.sql}) balance JOIN employees e ON e.id = balance.id LEFT JOIN users u ON u.id = e.user_id`)
        .bind(...quote.params).first<{ fineRecoveryStart: string | null; fineRecoveryEnd: string | null; automaticAdvanceOffsetPaise: number;
          pendingPaise: number; salaryPaise: number; currentSalaryPaise: number; active: number;
          joiningDate: string; linkedRole: string | null; settlementOwner: string | null }>(),
    ]);
    if (duplicate) throw new ApiError(409, "DUPLICATE_EMPLOYEE_PAYMENT", "This payment has already been recorded.");
    if (fifo) {
      if (funds == null || funds < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_COMPANY_FUNDS", "Company Funds has insufficient available balance.");
      throw new ApiError(409, "EMPLOYEE_PAYMENT_CHANGED", "The payment balance changed or the employee is ineligible. Refresh Employee Payments and try again.");
    }
    if (!balance || balance.salaryPaise <= 0 || ["ADMIN", "SUPER_ADMIN", "CLIENT"].includes(balance.linkedRole ?? "") ||
        (advance && (!balance.active || balance.currentSalaryPaise <= 0))) {
      throw new ApiError(409, "EMPLOYEE_PAYMENT_UNAVAILABLE", "This employee is not eligible for the selected payment.");
    }
    if (advance && input.paymentDate < balance.joiningDate) {
      throw new ApiError(422, "PAYMENT_BEFORE_JOINING", "An advance cannot be dated before the employee joined.");
    }
    if (!advance && balance.settlementOwner && balance.settlementOwner !== "STANDARD") {
      throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", "Reconcile this salary period with Business Payroll before recording a payment.");
    }
    const payable = Math.max(0, balance.pendingPaise - Math.max(balance.automaticAdvanceOffsetPaise, recovery));
    if (!advance && input.amountPaise > payable) {
      throw salaryPaymentExceedsPayable(input.amountPaise, payable);
    }
    if (!advance && balance.fineRecoveryStart && balance.fineRecoveryEnd && (input.amountPaise !== balance.pendingPaise ||
        input.paymentDate < balance.fineRecoveryStart || input.paymentDate > balance.fineRecoveryEnd)) {
      throw new ApiError(409, "FINE_SETTLEMENT_REQUIRED", "Settle the salary balance in one payment within the fine recovery window.");
    }
    if (!expenseOnly && funds == null) throw new ApiError(409, "COMPANY_FUNDS_UNAVAILABLE", "The Company Funds account is unavailable.");
    if (!expenseOnly && Number(funds) < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_COMPANY_FUNDS", "Company Funds has insufficient available balance.");
    if (recovery > 0 && sharedAdvances && await db.prepare(
      `SELECT ${hasUnreconciledPayrollRecovery("e.id")} AS found FROM employees e WHERE e.id = ?`
    ).bind(input.employeeId).first<number>("found")) throw salaryAdvanceReconciliationError();
    if (recovery > 0) {
      throw new ApiError(409, "ADVANCE_RECOVERY_NOT_AVAILABLE", "The recovery exceeds the available advance or the permitted deduction.");
    }
    throw new ApiError(409, "EMPLOYEE_PAYMENT_CHANGED", "The payment balance changed. Refresh Employee Payments and try again.");
  }
  return context.json({ payment: { id } }, 201);
});

const labourRegisterAccess = requireWorkspaceModule("labour_register");
const laboursRead = requireAnyPermission("labours.read", "attendance.record", "attendance.manage");
const labourDirectoryRead = (context: Context<AppBindings>, next: () => Promise<void>) =>
  context.get("user").modules?.includes("labour_register") ? next() : laboursRead(context, next);
const labourAttendanceAccess = requireWorkspaceModule("labour_records");
const labourPaymentAccess = requireWorkspaceModule("labour_payments");

labourAttendanceRoutes.use("/api/labours", labourRegisterAccess);
labourAttendanceRoutes.use("/api/labours/*", async (context, next) => {
  if (context.req.path.endsWith("/payment-history") || context.req.path.endsWith("/wage-statement")) return labourPaymentAccess(context, next);
  if (context.req.path.endsWith("/attendance-records")) return labourAttendanceAccess(context, next);
  return labourRegisterAccess(context, next);
});
labourAttendanceRoutes.use("/api/projects/:projectId/attendance", labourAttendanceAccess);
labourAttendanceRoutes.use("/api/projects/:projectId/attendance/*", labourAttendanceAccess);
for (const suffix of ["labour-balances", "labour-payments", "labour-payments/quote", "financial-accounts", "labours/:labourId/payment-history"]) {
  labourAttendanceRoutes.use(`/api/projects/:projectId/${suffix}`, labourPaymentAccess);
}

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

function getTodayIso(): string {
  const { year, month, day } = getKolkataDateParts();
  return formatDateIso(year, month, day);
}

const ensuredLabourDatabases = new WeakSet<D1Database>();

async function ensureLabourAttendanceTables(db: D1Database) {
  if (ensuredLabourDatabases.has(db)) return;
  try {
    const [plaColsRes, lahColsRes] = await Promise.all([
      db.prepare("PRAGMA table_info(project_labour_attendance)").all<{ name: string }>(),
      db.prepare("PRAGMA table_info(labour_attendance_history)").all<{ name: string }>(),
    ]);
    const plaCols = new Set((plaColsRes.results ?? []).map((c) => c.name));
    if (!plaCols.has("overtime_multiplier")) {
      try {
        await db.prepare("ALTER TABLE project_labour_attendance ADD COLUMN overtime_multiplier text DEFAULT 'NONE' NOT NULL").run();
      } catch { }
    }
    const lahCols = new Set((lahColsRes.results ?? []).map((c) => c.name));
    if (!lahCols.has("previous_overtime_multiplier")) {
      try {
        await db.prepare("ALTER TABLE labour_attendance_history ADD COLUMN previous_overtime_multiplier text").run();
      } catch { }
    }
    if (!lahCols.has("new_overtime_multiplier")) {
      try {
        await db.prepare("ALTER TABLE labour_attendance_history ADD COLUMN new_overtime_multiplier text DEFAULT 'NONE' NOT NULL").run();
      } catch { }
    }
    ensuredLabourDatabases.add(db);
  } catch { }
}

labourAttendanceRoutes.use("*", async (context, next) => {
  await ensureLabourAttendanceTables(context.env.DB);
  await next();
});

// Calculate base wage from session and daily wage
export function calculateBaseWage(session: string, dailyWagePaise: number): number {
  if (session === "FULL_DAY") {
    return dailyWagePaise;
  }
  if (session === "HALF_DAY_MORNING") return Math.ceil(dailyWagePaise / 2);
  if (session === "HALF_DAY_AFTERNOON") return Math.floor(dailyWagePaise / 2);
  return 0;
}

// Calculate overtime wage accrued
// Supports both multiplier (NONE, HALF_DAY = 0.5X, FULL_DAY = 1.0X) and legacy hourly rate
export function calculateOvertimeWage(
  dailyWagePaise: number,
  overtimePercentage: number,
  overtimeHours: number,
  overtimeMultiplier?: string | null,
): number {
  if (overtimeMultiplier === "FULL_DAY" || overtimeMultiplier === "1X") {
    return Math.round(dailyWagePaise * 1.0);
  }
  if (overtimeMultiplier === "HALF_DAY" || overtimeMultiplier === "0.5X") {
    return Math.round(dailyWagePaise * 0.5);
  }
  if (overtimeMultiplier === "1.5X" || overtimeMultiplier === "ONE_AND_HALF") {
    return Math.round(dailyWagePaise * 1.5);
  }
  if (overtimeMultiplier === "2X" || overtimeMultiplier === "DOUBLE") {
    return Math.round(dailyWagePaise * 2.0);
  }
  if (overtimeMultiplier === "2.5X" || overtimeMultiplier === "TWO_AND_HALF") {
    return Math.round(dailyWagePaise * 2.5);
  }
  if (overtimeMultiplier === "NONE") {
    return 0;
  }
  if (overtimeMultiplier && !["HALF_DAY", "FULL_DAY", "1.5X", "2X", "2.5X", "0.5X", "1X", "ONE_AND_HALF", "DOUBLE", "TWO_AND_HALF", "NONE"].includes(overtimeMultiplier)) {
    return 0;
  }
  if (overtimeHours <= 0) return 0;
  const hourlyRate = dailyWagePaise / 8;
  const otMultiplier = overtimePercentage / 100;
  return Math.round(hourlyRate * otMultiplier * overtimeHours);
}

type LabourAttendanceWageRecord = {
  attendance_session: string;
  base_wage_paise: number;
  daily_wage_paise_snapshot: number;
  overtime_percentage_snapshot: number;
  overtime_hours: number;
  overtime_multiplier: OvertimeMultiplier | null;
  overtime_fixed_paise: number | null;
  overtime_wage_paise: number;
};
type LabourWageInput = { session: string; payHoliday?: boolean; overtimeHours?: number; overtimeMultiplier?: OvertimeMultiplier; overtimeFixedPaise?: number | null };
type ProjectAttendanceSlot = { session: string; baseWagePaise: number; dailyWagePaiseSnapshot: number };

function calculateLabourAttendanceWages(input: LabourWageInput, rate: {dailyWagePaise: number; overtimePercentage: number},
  existing?: LabourAttendanceWageRecord | null, otherSlots: ProjectAttendanceSlot[] = []) {
  const dailyWage = existing?.daily_wage_paise_snapshot ?? rate.dailyWagePaise;
  const overtimeRate = existing?.overtime_percentage_snapshot ?? rate.overtimePercentage;
  const defaultBase = calculateBaseWage(input.session, dailyWage);
  const oppositeSession = input.session === "HALF_DAY_MORNING" ? "HALF_DAY_AFTERNOON"
    : input.session === "HALF_DAY_AFTERNOON" ? "HALF_DAY_MORNING" : null;
  const opposite = otherSlots.find(slot => slot.session === oppositeSession && slot.dailyWagePaiseSnapshot === dailyWage
    && Math.abs(slot.baseWagePaise - dailyWage / 2) <= 0.5);
  const baseWagePaise = input.session === "HOLIDAY" && input.payHoliday !== undefined
    ? input.payHoliday ? dailyWage : 0
    : existing?.attendance_session === input.session ? existing.base_wage_paise
      : opposite ? dailyWage - opposite.baseWagePaise : defaultBase;

  let overtimeHours = 0;
  let overtimeMultiplier: OvertimeMultiplier = "NONE";
  let overtimeFixedPaise: number | null = null;
  let overtimeWagePaise = 0;
  if (input.session !== "ABSENT" && input.session !== "UNMARKED") {
    // Older hourly records can also have a derived multiplier. Preserve their saved
    // amounts when a caller leaves OT alone or echoes the original values.
    const unchanged = existing && (input.overtimeFixedPaise === undefined || input.overtimeFixedPaise === existing.overtime_fixed_paise)
      && (input.overtimeHours === undefined || input.overtimeHours === existing.overtime_hours)
      && (input.overtimeMultiplier === undefined || (input.overtimeHours !== undefined
        && input.overtimeMultiplier === (existing.overtime_multiplier ?? "NONE")));
    if (unchanged) {
      overtimeHours = existing.overtime_hours;
      overtimeMultiplier = existing.overtime_multiplier ?? "NONE";
      overtimeFixedPaise = existing.overtime_fixed_paise;
      overtimeWagePaise = existing.overtime_wage_paise;
    } else if (input.overtimeFixedPaise != null) {
      overtimeFixedPaise = input.overtimeFixedPaise;
      overtimeWagePaise = overtimeFixedPaise;
    } else {
      overtimeHours = input.overtimeMultiplier === undefined ? input.overtimeHours ?? 0 : overtimeMultiplierToHours(input.overtimeMultiplier);
      overtimeMultiplier = input.overtimeMultiplier ?? overtimeHoursToMultiplier(overtimeHours);
      overtimeWagePaise = calculateOvertimeWage(dailyWage, overtimeRate, overtimeHours, input.overtimeMultiplier);
    }
  }
  return { baseWagePaise, overtimeWagePaise, overtimeHours, overtimeMultiplier, overtimeFixedPaise,
    totalWagePaise: baseWagePaise + overtimeWagePaise };
}

const labourAttendanceWageLocked = () => new ApiError(409, "ATTENDANCE_PAYMENT_FINALIZED",
  "Attendance is locked by a wage settlement.");

async function assertLabourAttendanceUnpaid(db: D1Database, attendanceId: string, labourId: string, projectId: string, date: string) {
  const daily = await hasLabourWageAllocations(db);
  const locked = daily ? await db.prepare(`
    SELECT 1 FROM labour_attendance_wage_settlement WHERE id=? AND (settled_paise>0 OR historical_lock=1)
  `).bind(attendanceId).first() : await db.prepare(`
    SELECT 1 FROM labour_payments WHERE labour_id=? AND project_id=? AND payment_date>=? AND wage_settlement_paise>0 LIMIT 1
  `).bind(labourId,projectId,date).first();
  if (locked) throw labourAttendanceWageLocked();
}

async function writeLabourAttendance(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (/LABOUR_ATTENDANCE_WAGE_LOCKED/i.test(String(error))) throw labourAttendanceWageLocked();
    if (/LABOUR_FINE_REMOVE_FIRST/i.test(String(error))) throw new ApiError(409, "LABOUR_FINE_REMOVE_FIRST", "Remove the recorded fine before clearing attendance.");
    if (/LABOUR_ATTENDANCE_SLOT_CONFLICT/i.test(String(error))) {
      throw new ApiError(409, "CROSS_PROJECT_ATTENDANCE_CONFLICT", "This attendance slot is already marked in another project.");
    }
    if (/UNIQUE constraint failed: project_labour_attendance/i.test(String(error))) {
      throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance was recorded concurrently. Reload and try again.");
    }
    throw error;
  }
}

// Cross-project attendance rule validator
// Returns null if valid, or an error message if invalid
export function validateCrossProjectAttendanceRule(
  candidateSession: string,
  existingSessionsInOtherProjects: { projectId: string; projectName?: string; session: string }[],
): { valid: boolean; reason?: string } {
  // Only worked sessions occupy attendance slots.
  if (candidateSession === "ABSENT" || candidateSession === "UNMARKED" || candidateSession === "HOLIDAY") {
    return { valid: true };
  }

  // Only attendance for this labourer/date in other projects reaches this helper.
  // Model regular attendance as two independently occupied slots.
  const activeOtherSessions = existingSessionsInOtherProjects.filter(
    (s) => s.session === "FULL_DAY" || s.session === "HALF_DAY_MORNING" || s.session === "HALF_DAY_AFTERNOON",
  );

  if (activeOtherSessions.length === 0) {
    return { valid: true };
  }

  const candidateSlots = candidateSession === "FULL_DAY"
    ? ["MORNING", "AFTERNOON"]
    : candidateSession === "HALF_DAY_MORNING"
      ? ["MORNING"]
      : candidateSession === "HALF_DAY_AFTERNOON"
        ? ["AFTERNOON"]
        : [];

  for (const other of activeOtherSessions) {
    const occupiedSlots = other.session === "FULL_DAY"
      ? ["MORNING", "AFTERNOON"]
      : other.session === "HALF_DAY_MORNING"
        ? ["MORNING"]
        : other.session === "HALF_DAY_AFTERNOON"
          ? ["AFTERNOON"]
          : [];
    const conflictingSlot = candidateSlots.find((slot) => occupiedSlots.includes(slot));
    if (!conflictingSlot) continue;

    const projName = other.projectName ? ` "${other.projectName}"` : "";
    if (candidateSession === "FULL_DAY") {
      return {
        valid: false,
        reason: `Labourer already occupies the ${conflictingSlot.toLowerCase()} slot at project${projName}. Full Day requires both slots.`,
      };
    }
    return {
      valid: false,
      reason: `Labourer already occupies the ${conflictingSlot.toLowerCase()} slot at project${projName} for this date.`,
    };
  }

  return { valid: true };
}

// Helper to check if a user is assigned as SITE_SUPERVISOR or staff to a project
async function checkUserProjectAssignment(
  db: any,
  userId: string,
  projectId: string,
  role?: string,
): Promise<boolean> {
  const query = role
    ? "SELECT 1 FROM project_employee_assignments a JOIN employees e ON e.id = a.employee_id WHERE a.project_id = ? AND e.user_id = ? AND a.role = ? AND a.removed_at IS NULL LIMIT 1"
    : "SELECT 1 FROM project_employee_assignments a JOIN employees e ON e.id = a.employee_id WHERE a.project_id = ? AND e.user_id = ? AND a.removed_at IS NULL LIMIT 1";
  const bindings = role ? [projectId, userId, role] : [projectId, userId];
  const row = await db.prepare(query).bind(...bindings).first();
  return Boolean(row);
}

// -------------------------------------------------------------
// 1. LABOUR MANAGEMENT ENDPOINTS
// -------------------------------------------------------------

// GET /api/labours - List labour profiles
labourAttendanceRoutes.get("/api/labours", labourDirectoryRead, async (context) => {
  await ensureLabourRolesTable(context.env.DB);
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role) || user.role === "ACCOUNTS";
  const search = context.req.query("search")?.trim().toLowerCase();
  const status = context.req.query("status")?.trim().toUpperCase();
  const projectId = context.req.query("projectId")?.trim();
  const labourType = context.req.query("labourType")?.trim().toUpperCase();

  let sql = `
    SELECT DISTINCT
      l.id,
      l.name,
      l.age,
      l.phone_number phoneNumber,
      l.aadhaar_photo_key aadhaarPhotoKey,
      l.aadhaar_photo_url aadhaarPhotoUrl,
      l.labour_type labourType,
      l.status,
      l.daily_wage_paise dailyWagePaise,
      l.overtime_percentage overtimePercentage,
      l.role_id roleId,
      lr.name roleName,
      l.created_at createdAt,
      l.updated_at updatedAt
    FROM labours l
    LEFT JOIN labour_roles lr ON lr.id = l.role_id
  `;

  const whereClauses: string[] = [];
  const bindings: any[] = [];

  // Site Supervisor scope check: only view labourers on their assigned projects
  if (!isAdmin && user.role === "SITE_SUPERVISOR") {
    sql += `
      JOIN labour_project_assignments lpa ON lpa.labour_id = l.id AND lpa.is_active = 1
      JOIN project_employee_assignments pea ON pea.project_id = lpa.project_id AND pea.removed_at IS NULL
      JOIN employees e ON e.id = pea.employee_id AND e.user_id = ?
    `;
    bindings.push(user.id);
  } else if (projectId) {
    sql += `
      JOIN labour_project_assignments lpa ON lpa.labour_id = l.id AND lpa.is_active = 1 AND lpa.project_id = ?
    `;
    bindings.push(projectId);
  }

  if (status) {
    whereClauses.push("l.status = ?");
    bindings.push(status);
  }
  if (labourType) {
    whereClauses.push("l.labour_type = ?");
    bindings.push(labourType);
  }
  if (search) {
    whereClauses.push("(LOWER(l.name) LIKE ? OR l.phone_number LIKE ?)");
    bindings.push(`%${search}%`, `%${search}%`);
  }

  if (whereClauses.length > 0) {
    sql += " WHERE " + whereClauses.join(" AND ");
  }

  sql += " ORDER BY l.name ASC";

  const rows = await context.env.DB.prepare(sql).bind(...bindings).all<any>();
  const labourList = rows.results ?? [];

  // Fetch project assignments for the returned labourers
  if (labourList.length > 0) {
    const placeholders = labourList.map(() => "?").join(",");
    const labourIds = labourList.map((l: any) => l.id);
    const assignSql = `
      SELECT
        lpa.labour_id labourId,
        p.id projectId,
        p.name projectName,
        p.project_code projectCode
      FROM labour_project_assignments lpa
      JOIN projects p ON p.id = lpa.project_id
      WHERE lpa.labour_id IN (${placeholders}) AND lpa.is_active = 1
      ORDER BY p.name ASC
    `;
    const assignRows = await context.env.DB.prepare(assignSql).bind(...labourIds).all<any>();
    const assignmentsByLabour = new Map<string, any[]>();
    for (const a of assignRows.results ?? []) {
      if (!assignmentsByLabour.has(a.labourId)) {
        assignmentsByLabour.set(a.labourId, []);
      }
      assignmentsByLabour.get(a.labourId)!.push({
        id: a.projectId,
        name: a.projectName,
        projectCode: a.projectCode,
      });
    }

    for (const l of labourList) {
      l.assignedProjects = assignmentsByLabour.get(l.id) ?? [];
    }
  }

  return context.json({ items: labourList });
});

// GET /api/labours/:id - Single labour profile
labourAttendanceRoutes.get("/api/labours/:id", labourDirectoryRead, async (context) => {
  await ensureLabourRolesTable(context.env.DB);
  const labourId = context.req.param("id");
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);

  const labour = await context.env.DB.prepare(`
    SELECT
      l.id,
      l.name,
      l.age,
      l.phone_number phoneNumber,
      l.aadhaar_photo_key aadhaarPhotoKey,
      l.aadhaar_photo_url aadhaarPhotoUrl,
      l.labour_type labourType,
      l.status,
      l.daily_wage_paise dailyWagePaise,
      l.overtime_percentage overtimePercentage,
      l.role_id roleId,
      lr.name roleName,
      l.created_at createdAt,
      l.updated_at updatedAt
    FROM labours l
    LEFT JOIN labour_roles lr ON lr.id = l.role_id
    WHERE l.id = ?
  `).bind(labourId).first<any>();

  if (!labour) {
    throw new ApiError(404, "LABOUR_NOT_FOUND", "Labour profile not found");
  }

  const assignments = await context.env.DB.prepare(`
    SELECT
      p.id,
      p.name,
      p.project_code projectCode
    FROM labour_project_assignments lpa
    JOIN projects p ON p.id = lpa.project_id
    WHERE lpa.labour_id = ? AND lpa.is_active = 1
  `).bind(labourId).all<any>();

  labour.assignedProjects = assignments.results ?? [];

  // Scoped authorization for supervisor: must be assigned to at least one of their projects
  if (!isAdmin && user.role === "SITE_SUPERVISOR") {
    const isAssignedToSupervisor = (labour.assignedProjects as any[]).some(async (proj) => {
      return checkUserProjectAssignment(context.env.DB, user.id, proj.id, "SITE_SUPERVISOR");
    });
    // Check if supervisor has access
    const supervisorHasAccess = await context.env.DB.prepare(`
      SELECT 1
      FROM labour_project_assignments lpa
      JOIN project_employee_assignments pea ON pea.project_id = lpa.project_id AND pea.removed_at IS NULL
      JOIN employees e ON e.id = pea.employee_id AND e.user_id = ?
      WHERE lpa.labour_id = ? AND lpa.is_active = 1
      LIMIT 1
    `).bind(user.id, labourId).first();

    if (!supervisorHasAccess) {
      throw new ApiError(403, "ACCESS_DENIED", "You do not have access to this labour profile");
    }
  }

  return context.json({ labour });
});

// POST /api/labours - Create labour profile
// Authorized employees may add labour to their accessible projects.
labourAttendanceRoutes.post("/api/labours", async (context) => {
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const canManageLabour =
    isAdmin ||
    user.role === "SITE_SUPERVISOR" ||
    user.permissions.includes("labours.manage") || user.modules?.includes("labour_register");
  const input = await parseJson(context, labourInputSchema);

  const targetProjectIds = [...new Set(input.projectIds ?? [])];
  if (!canManageLabour) {
    throw new ApiError(403, "PERMISSION_DENIED", "You are not authorized to create labour profiles");
  }
  if (!isAdmin && targetProjectIds.length === 0) throw new ApiError(400, "PROJECT_REQUIRED", "Select at least one project");
  for (const projectId of targetProjectIds) {
    if (user.role === "SITE_SUPERVISOR") {
      const assigned = await checkUserProjectAssignment(context.env.DB, user.id, projectId, "SITE_SUPERVISOR");
      if (!assigned) throw new ApiError(403, "UNASSIGNED_PROJECT", "You can only add labour to projects assigned to you");
    } else {
      await assertProjectAccess(context, projectId);
    }
  }

  // 1. Check for duplicate phone number
  const existingLabour = await context.env.DB.prepare(
    "SELECT id, name, phone_number phoneNumber, status, daily_wage_paise dailyWagePaise, overtime_percentage overtimePercentage FROM labours WHERE phone_number = ? LIMIT 1",
  ).bind(input.phoneNumber).first<any>();

  if (existingLabour) {
    // Check if existing labour is already assigned to any of the target projects
    if (targetProjectIds.length > 0) {
      const alreadyAssigned = await context.env.DB.prepare(
        `SELECT project_id projectId FROM labour_project_assignments WHERE labour_id = ? AND project_id IN (${targetProjectIds.map(() => "?").join(",")}) AND is_active = 1 LIMIT 1`,
      ).bind(existingLabour.id, ...targetProjectIds).first<any>();

      if (alreadyAssigned) {
        return context.json(
          {
            error: {
              code: "LABOUR_ALREADY_ASSIGNED",
              message: `Labourer with phone number ${input.phoneNumber} (${existingLabour.name}) is already assigned to this project.`,
              details: { existingLabour },
              existingLabour,
            },
          },
          409,
        );
      }
    }

    // Existing labour found, not yet assigned to target project
    if (input.confirmAssignExisting) {
      // Safe assignment workflow of existing profile to target project
      const assignStatements = targetProjectIds.map((pid) =>
        context.env.DB.prepare(`
          INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
          VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 1)
          ON CONFLICT(labour_id, project_id) DO UPDATE SET is_active = 1
        `).bind(crypto.randomUUID(), existingLabour.id, pid, user.id),
      );
      if (assignStatements.length > 0) {
        await context.env.DB.batch(assignStatements);
      }
      return context.json({
        labour: existingLabour,
        assignedExisting: true,
        message: `Existing labour profile for "${existingLabour.name}" safely attached to project.`,
      }, 200);
    } else {
      return context.json(
        {
          error: {
            code: "LABOUR_EXISTS_UNASSIGNED",
            message: `A labour profile with phone number ${input.phoneNumber} already exists for "${existingLabour.name}". Would you like to assign this existing profile to your project?`,
            details: { existingLabour },
            existingLabour,
          },
        },
        409,
      );
    }
  }

  // 2. Create new Labour profile
  await ensureLabourRolesTable(context.env.DB);
  if (input.roleId) {
    const role = await context.env.DB.prepare(
      "SELECT id, status, name FROM labour_roles WHERE id = ? LIMIT 1",
    ).bind(input.roleId).first<any>();
    if (!role) {
      throw new ApiError(400, "INVALID_ROLE", "Selected labour role does not exist");
    }
    if (role.status !== "ACTIVE") {
      throw new ApiError(400, "INACTIVE_ROLE", "Selected labour role is inactive");
    }
  }

  const newLabourId = crypto.randomUUID();

  // Enforce Basic Plan defaults on backend: Temporary, Active, 100% OT
  const planInfo = await getActivePlan(context);
  const isBasicPlan = planInfo.valid && planInfo.plan === "BASIC";
  const finalLabourType = isBasicPlan ? "TEMPORARY" : input.labourType;
  const finalStatus = isBasicPlan ? "ACTIVE" : input.status;
  const finalOvertimePercentage = isBasicPlan ? 100 : input.overtimePercentage;

  const insertLabourStmt = context.env.DB.prepare(`
    INSERT INTO labours (
      id, name, age, phone_number, aadhaar_photo_key, aadhaar_photo_url,
      labour_type, status, daily_wage_paise, overtime_percentage, role_id, created_by,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  `).bind(
    newLabourId,
    input.name,
    input.age ?? null,
    input.phoneNumber,
    input.aadhaarPhotoKey ?? null,
    input.aadhaarPhotoUrl ?? null,
    finalLabourType,
    finalStatus,
    input.dailyWagePaise,
    finalOvertimePercentage,
    input.roleId ?? null,
    user.id,
  );

  const assignStmts = targetProjectIds.map((pid) =>
    context.env.DB.prepare(`
      INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 1)
    `).bind(crypto.randomUUID(), newLabourId, pid, user.id),
  );

  await context.env.DB.batch([insertLabourStmt, ...assignStmts]);

  const createdLabour = await context.env.DB.prepare(`
    SELECT
      l.id, l.name, l.age, l.phone_number phoneNumber, l.aadhaar_photo_key aadhaarPhotoKey,
      l.aadhaar_photo_url aadhaarPhotoUrl, l.labour_type labourType, l.status,
      l.daily_wage_paise dailyWagePaise, l.overtime_percentage overtimePercentage,
      l.role_id roleId, lr.name roleName,
      l.created_at createdAt
    FROM labours l
    LEFT JOIN labour_roles lr ON lr.id = l.role_id
    WHERE l.id = ?
  `).bind(newLabourId).first<any>();

  return context.json({ labour: createdLabour }, 201);
});

// PATCH /api/labours/:id - Update labour profile
labourAttendanceRoutes.patch("/api/labours/:id", async (context) => {
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const canManageLabour =
    isAdmin ||
    user.role === "SITE_SUPERVISOR" ||
    user.permissions.includes("labours.manage") || user.modules?.includes("labour_register");
  const labourId = context.req.param("id");
  const input = await parseJson(context, labourUpdateSchema);

  const existing = await context.env.DB.prepare("SELECT * FROM labours WHERE id = ?").bind(labourId).first<any>();
  if (!existing) {
    throw new ApiError(404, "LABOUR_NOT_FOUND", "Labour profile not found");
  }

  if (!canManageLabour) {
    throw new ApiError(403, "PERMISSION_DENIED", "You are not authorized to modify labour profiles");
  }

  if (!isAdmin) {
    if (!user.employeeId) {
      throw new ApiError(403, "PERMISSION_DENIED", "An employee project assignment is required");
    }
    const accessibleLabour = await context.env.DB.prepare(`
      SELECT 1
      FROM labour_project_assignments lpa
      JOIN project_employee_assignments pea
        ON pea.project_id = lpa.project_id
       AND pea.employee_id = ?
       AND pea.removed_at IS NULL
      WHERE lpa.labour_id = ? AND lpa.is_active = 1
      LIMIT 1
    `).bind(user.employeeId, labourId).first();
    if (!accessibleLabour) {
      throw new ApiError(403, "ACCESS_DENIED", "You do not have project access to this labour profile");
    }
  }

  if ((await getActivePlan(context)).plan === "BASIC" && (
    (input.labourType !== undefined && input.labourType !== existing.labour_type) ||
    (input.status !== undefined && input.status !== existing.status) ||
    (input.overtimePercentage !== undefined && input.overtimePercentage !== existing.overtime_percentage)
  )) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Basic does not allow changes to labour type, status or overtime percentage.");
  }

  const updates: string[] = [];
  const bindings: any[] = [];

  if (input.name !== undefined) {
    updates.push("name = ?");
    bindings.push(input.name);
  }
  if (input.age !== undefined) {
    updates.push("age = ?");
    bindings.push(input.age);
  }
  if (input.phoneNumber !== undefined) {
    // Verify phone uniqueness if changed
    if (input.phoneNumber !== existing.phone_number) {
      const duplicate = await context.env.DB.prepare(
        "SELECT id FROM labours WHERE phone_number = ? AND id != ? LIMIT 1",
      ).bind(input.phoneNumber, labourId).first();
      if (duplicate) {
        throw new ApiError(409, "PHONE_EXISTS", "Another labourer already uses this phone number");
      }
    }
    updates.push("phone_number = ?");
    bindings.push(input.phoneNumber);
  }
  if (input.aadhaarPhotoKey !== undefined) {
    updates.push("aadhaar_photo_key = ?");
    bindings.push(input.aadhaarPhotoKey);
  }
  if (input.aadhaarPhotoUrl !== undefined) {
    updates.push("aadhaar_photo_url = ?");
    bindings.push(input.aadhaarPhotoUrl);
  }
  if (input.labourType !== undefined) {
    updates.push("labour_type = ?");
    bindings.push(input.labourType);
  }
  if (input.status !== undefined) {
    updates.push("status = ?");
    bindings.push(input.status);
  }
  if (input.dailyWagePaise !== undefined) {
    updates.push("daily_wage_paise = ?");
    bindings.push(input.dailyWagePaise);
  }
  if (input.overtimePercentage !== undefined) {
    updates.push("overtime_percentage = ?");
    bindings.push(input.overtimePercentage);
  }
  if (input.roleId !== undefined) {
    if (input.roleId) {
      const role = await context.env.DB.prepare(
        "SELECT id, status, name FROM labour_roles WHERE id = ? LIMIT 1",
      ).bind(input.roleId).first<any>();
      if (!role) {
        throw new ApiError(400, "INVALID_ROLE", "Selected labour role does not exist");
      }
      if (role.status !== "ACTIVE") {
        throw new ApiError(400, "INACTIVE_ROLE", "Selected labour role is inactive");
      }
      updates.push("role_id = ?");
      bindings.push(input.roleId);
    } else {
      updates.push("role_id = NULL");
    }
  }

  updates.push("updated_at = CURRENT_TIMESTAMP");

  const batchOps: any[] = [];

  if (updates.length > 0) {
    const updateSql = `UPDATE labours SET ${updates.join(", ")} WHERE id = ?`;
    batchOps.push(context.env.DB.prepare(updateSql).bind(...bindings, labourId));
  }

  // If Admin updated assigned projectIds:
  if (input.projectIds !== undefined) {
    const effectiveStatus = input.status ?? existing.status;
    if (effectiveStatus !== "ACTIVE") {
      throw new ApiError(409, "INACTIVE_LABOUR", "Activate this labourer before changing project assignments");
    }
    const projectIds = [...new Set(input.projectIds)];
    for (const projectId of projectIds) {
      await assertProjectAccess(context, projectId);
      const project = await context.env.DB.prepare("SELECT id FROM projects WHERE id = ?").bind(projectId).first();
      if (!project) throw new ApiError(422, "PROJECT_NOT_FOUND", "A selected project does not exist");
    }
    if (isAdmin) {
      batchOps.push(
        context.env.DB.prepare(
          "UPDATE labour_project_assignments SET is_active = 0 WHERE labour_id = ?",
        ).bind(labourId),
      );
    } else {
      batchOps.push(
        context.env.DB.prepare(`
          UPDATE labour_project_assignments
          SET is_active = 0
          WHERE labour_id = ?
            AND project_id IN (
              SELECT project_id
              FROM project_employee_assignments
              WHERE employee_id = ? AND removed_at IS NULL
            )
        `).bind(labourId, user.employeeId),
      );
    }
    // Add/reactivate new assignments
    for (const pid of projectIds) {
      batchOps.push(
        context.env.DB.prepare(`
          INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
          VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 1)
          ON CONFLICT(labour_id, project_id) DO UPDATE SET is_active = 1
        `).bind(crypto.randomUUID(), labourId, pid, user.id),
      );
    }
  }

  if (batchOps.length > 0) {
    await context.env.DB.batch(batchOps);
  }

  const updatedLabour = await context.env.DB.prepare(`
    SELECT
      l.id, l.name, l.age, l.phone_number phoneNumber, l.aadhaar_photo_key aadhaarPhotoKey,
      l.aadhaar_photo_url aadhaarPhotoUrl, l.labour_type labourType, l.status,
      l.daily_wage_paise dailyWagePaise, l.overtime_percentage overtimePercentage,
      l.role_id roleId, lr.name roleName,
      l.created_at createdAt, l.updated_at updatedAt
    FROM labours l
    LEFT JOIN labour_roles lr ON lr.id = l.role_id
    WHERE l.id = ?
  `).bind(labourId).first<any>();

  return context.json({ labour: updatedLabour });
});

// POST /api/labours/document - Upload Aadhaar document (PDF, JPG, PNG) securely to R2
labourAttendanceRoutes.post("/api/labours/document", async (context) => {
  const user = context.get("user") as AuthUser;
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }

  const body = await context.req.parseBody();
  const file = body.file;

  if (!(file instanceof File)) {
    throw new ApiError(422, "FILE_REQUIRED", "Document file is required");
  }

  const allowedTypes = new Set([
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
      "INVALID_FILE",
      "Aadhaar document must be a PDF or image (JPG, PNG, WEBP) under 10MB",
    );
  }

  const prepared = await prepareR2Upload(context.env.IMAGES, file, `labours/aadhaar/${crypto.randomUUID()}/${file.name}`);
  if (!prepared.convertedImage && !allowedTypes.has(file.type)) {
    throw new ApiError(422, "INVALID_FILE", "Aadhaar document must be a PDF or supported image under 10MB");
  }

  if (context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
      httpMetadata: { contentType: prepared.contentType },
      customMetadata: { uploadedBy: user.id, fileName: prepared.fileName },
    });
  }

  return context.json({ r2Key: prepared.r2Key, fileName: prepared.fileName }, 201);
});

// GET /api/labours/document - Securely stream Aadhaar document from R2 with access control
labourAttendanceRoutes.get("/api/labours/document", async (context) => {
  const user = context.get("user") as AuthUser;
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }

  const key = context.req.query("key");
  if (!key) {
    throw new ApiError(400, "KEY_REQUIRED", "Document key is required");
  }

  // Ensure key path security
  if (!key.startsWith("labours/aadhaar/") && !key.startsWith("labours/")) {
    throw new ApiError(403, "ACCESS_DENIED", "Invalid document path requested");
  }

  if (!context.env.DOCUMENTS) {
    throw new ApiError(503, "STORAGE_UNAVAILABLE", "Document storage is not configured");
  }

  const object = await context.env.DOCUMENTS.get(key);
  if (!object) {
    throw new ApiError(404, "FILE_NOT_FOUND", "Document not found");
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("Cache-Control", "private, no-cache, no-store, must-revalidate");

  return context.body(object.body, 200, Object.fromEntries(headers.entries()));
});

// POST /api/labours/:id/assign-project - Assign labourer to a project
labourAttendanceRoutes.post("/api/labours/:id/assign-project", async (context) => {
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const canManageLabour =
    isAdmin ||
    user.role === "SITE_SUPERVISOR" ||
    user.permissions.includes("labours.manage") || user.modules?.includes("labour_register");
  const labourId = context.req.param("id");
  const body = await parseJson(context, z.object({ projectId: z.string().min(1) }));

  const labour = await context.env.DB.prepare("SELECT id, name, status FROM labours WHERE id = ?").bind(labourId).first<any>();
  if (!labour) {
    throw new ApiError(404, "LABOUR_NOT_FOUND", "Labour profile not found");
  }
  if (labour.status !== "ACTIVE") {
    throw new ApiError(409, "INACTIVE_LABOUR", "Activate this labourer before assigning a project");
  }

  if (!canManageLabour) throw new ApiError(403, "FORBIDDEN", "Unauthorized");
  await assertProjectAccess(context, body.projectId);

  await context.env.DB.prepare(`
    INSERT INTO labour_project_assignments (id, labour_id, project_id, assigned_by, assigned_at, is_active)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, 1)
    ON CONFLICT(labour_id, project_id) DO UPDATE SET is_active = 1
  `).bind(crypto.randomUUID(), labourId, body.projectId, user.id).run();

  return context.json({ success: true, message: "Labourer assigned to project successfully" });
});

// -------------------------------------------------------------
// 2. PROJECT-WISE ATTENDANCE ENDPOINTS
// -------------------------------------------------------------

const labourRecordRangeSchema = z.object({ from: z.iso.date(), to: z.iso.date(), projectId: z.string().default("ALL") });

async function readLabourRecordRange(context: Context<AppBindings>, labourId: string) {
  const range = labourRecordRangeSchema.safeParse(context.req.query());
  if (!range.success || range.data.from > range.data.to || range.data.to > getTodayIso()) {
    throw new ApiError(422, "INVALID_DATE_RANGE", "Choose a valid date range through today.");
  }
  const projects = await getLabourRecordProjects(context.env.DB, context.get("user"), labourId);
  const scope = range.data.projectId === "ALL" ? projects : projects.filter(project => project.id === range.data.projectId);
  if (!scope.length) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  context.header("Cache-Control", "private, no-store");
  return { ...range.data, projects, projectIds: scope.map(project => project.id) };
}

labourAttendanceRoutes.get("/api/labours/:labourId/attendance-records", async context => {
  const labourId = context.req.param("labourId");
  const { from, to, projects, projectIds } = await readLabourRecordRange(context, labourId);
  const rows = await readLabourAttendanceHistory(context.env.DB, labourId, projectIds, from, to);
  return context.json({ projects, rows });
});

labourAttendanceRoutes.get("/api/labours/:labourId/wage-statement", async context => {
  const labourId = context.req.param("labourId");
  const { from, to, projects, projectIds, projectId } = await readLabourRecordRange(context, labourId);
  const user = context.get("user");
  const statement = await readLabourWageStatement(context.env.DB, labourId, projectIds, from, to,
    projectId === "ALL" ? { actorId: user.id, all: isAdministrativeRole(user.role) } : undefined);
  return context.json({ projects, ...statement });
});

// GET /api/projects/:projectId/attendance - Retrieve attendance for all assigned labourers on a date
labourAttendanceRoutes.get("/api/projects/:projectId/attendance", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);

  const targetDate = context.req.query("date") || getTodayIso();
  if (!dateRegex.test(targetDate)) {
    throw new ApiError(400, "INVALID_DATE", "Date must be in YYYY-MM-DD format");
  }

  // 1. Fetch project info and primary client
  const project = await context.env.DB.prepare(`
    SELECT
      p.id,
      p.name,
      p.project_code projectCode,
      COALESCE(c.full_name, '') clientName
    FROM projects p
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    WHERE p.id = ?
  `).bind(projectId).first<any>();
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");

  // 2. Fetch all ACTIVE labourers assigned to this project
  await ensureLabourRolesTable(context.env.DB);
  const labourers = await context.env.DB.prepare(`
    SELECT
      l.id,
      l.name,
      l.age,
      l.phone_number phoneNumber,
      l.labour_type labourType,
      l.status,
      l.daily_wage_paise dailyWagePaise,
      l.overtime_percentage overtimePercentage,
      l.aadhaar_photo_url aadhaarPhotoUrl,
      lpa.assigned_at projectAssignedAt,
      lr.name roleName
    FROM labours l
    JOIN labour_project_assignments lpa ON lpa.labour_id = l.id
    LEFT JOIN labour_roles lr ON lr.id=l.role_id
    WHERE lpa.project_id = ? AND lpa.is_active = 1 AND l.status = 'ACTIVE'
    ORDER BY l.name ASC
  `).bind(projectId).all<any>();

  const labourList = labourers.results ?? [];

  if (labourList.length === 0) {
    return context.json({
      project,
      date: targetDate,
      labourers: [],
      summary: { total: 0, fullDay: 0, halfDay: 0, absent: 0, holidays: 0, overtimeHours: 0, accruedWagesPaise: 0 },
    });
  }

  const labourIds = labourList.map((l: any) => l.id);
  const placeholders = labourIds.map(() => "?").join(",");

  const viewer = context.get("user");
  const assignments = await context.env.DB.prepare(`
    SELECT lpa.labour_id AS labourId, p.id, p.name
    FROM labour_project_assignments lpa JOIN projects p ON p.id=lpa.project_id
    WHERE lpa.is_active=1 AND lpa.labour_id IN (SELECT value FROM json_each(?))
      AND (p.id=? OR ? OR EXISTS (
        SELECT 1 FROM project_employee_assignments pea WHERE pea.project_id=p.id AND pea.removed_at IS NULL
          AND (pea.employee_id=? OR pea.employee_id=(SELECT id FROM employees WHERE user_id=?))
          AND (? <> 'SITE_SUPERVISOR' OR pea.role='SITE_SUPERVISOR')
      ))
    ORDER BY p.name,p.id
  `).bind(JSON.stringify(labourIds), projectId, Number(isAdministrativeRole(viewer.role)), viewer.employeeId ?? "", viewer.id, viewer.role)
    .all<{ labourId: string; id: string; name: string }>();
  const assignmentsByLabour = new Map<string, Array<{ id: string; name: string }>>();
  for (const { labourId, id, name } of assignments.results) {
    const projects = assignmentsByLabour.get(labourId) ?? [];
    projects.push({ id, name });
    assignmentsByLabour.set(labourId, projects);
  }

  const [dailySettlement, fineEnabled] = await Promise.all([hasLabourWageAllocations(context.env.DB), hasLabourFines(context.env.DB)]);
  // 3. Fetch attendance records for this project on targetDate
  const currentAttendance = await context.env.DB.prepare(`
    SELECT
      id,
      labour_id labourId,
      attendance_session session,
      overtime_hours overtimeHours,
      overtime_multiplier overtimeMultiplier,
      overtime_fixed_paise overtimeFixedPaise,
      overtime_percentage_snapshot overtimePercentageSnapshot,
      daily_wage_paise_snapshot dailyWagePaiseSnapshot,
      base_wage_paise baseWagePaise,
      overtime_wage_paise overtimeWagePaise,
      ${labourNetWageSql(fineEnabled, "project_labour_attendance")} totalWagePaise,
      ${labourFineSelect(fineEnabled, "project_labour_attendance.id")} AS fineJson,
      ${dailySettlement ? `EXISTS (SELECT 1 FROM labour_attendance_wage_settlement s
        WHERE s.id=project_labour_attendance.id AND (s.settled_paise>0 OR s.historical_lock=1))` : "0"} AS wageLocked,
      notes,
      updated_at updatedAt
    FROM project_labour_attendance
    WHERE project_id = ? AND attendance_date = ? AND labour_id IN (${placeholders})
  `).bind(projectId, targetDate, ...labourIds).all<any>();

  const currentMap = new Map<string, any>();
  for (const a of currentAttendance.results ?? []) {
    currentMap.set(a.labourId, a);
  }

  // 4. Fetch cross-project attendance for these labourers on the same date (excluding this project)
  // Ensures labourers assigned to multiple projects remain visible and provides context for validation
  const crossAttendance = await context.env.DB.prepare(`
    SELECT
      pla.labour_id labourId,
      pla.project_id projectId,
      p.name projectName,
      pla.attendance_session session
    FROM project_labour_attendance pla
    JOIN projects p ON p.id = pla.project_id
    WHERE pla.attendance_date = ? AND pla.project_id != ? AND pla.labour_id IN (${placeholders})
      AND pla.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
  `).bind(targetDate, projectId, ...labourIds).all<any>();

  const crossMap = new Map<string, any[]>();
  for (const c of crossAttendance.results ?? []) {
    if (!crossMap.has(c.labourId)) crossMap.set(c.labourId, []);
    crossMap.get(c.labourId)!.push({
      projectId: c.projectId,
      projectName: c.projectName,
      session: c.session,
    });
  }

  // 5. Combine and calculate project summary
  let fullDayCount = 0;
  let halfDayCount = 0;
  let absentCount = 0;
  let holidayCount = 0;
  let totalOtHours = 0;
  let accruedWagesPaise = 0;

  const resultItems = labourList.map((l: any) => {
    const record = currentMap.get(l.id) ?? null;
    const crossRecords = crossMap.get(l.id) ?? [];

    if (record) {
      if (record.session === "FULL_DAY") fullDayCount++;
      else if (record.session.startsWith("HALF_DAY")) halfDayCount++;
      else if (record.session === "ABSENT") absentCount++;
      else if (record.session === "HOLIDAY") holidayCount++;
      totalOtHours += record.overtimeHours || 0;
      accruedWagesPaise += record.totalWagePaise || 0;
    }

    const effectiveMultiplier = record
      ? (record.overtimeMultiplier || (record.overtimeHours >= 6 ? "FULL_DAY" : (record.overtimeHours >= 2 ? "HALF_DAY" : "NONE")))
      : "NONE";

    return {
      ...l,
      clientName: project.clientName || "N/A",
      attendanceLocation: project.name,
      attendance: record && record.session !== "UNMARKED" ? {
        ...record,
        fine: record.fineJson ? JSON.parse(record.fineJson) : null,
        clientName: project.clientName || "N/A",
        attendanceLocation: project.name,
        overtimeMultiplier: effectiveMultiplier,
      } : null,
      assignedProjects: assignmentsByLabour.get(l.id) ?? [],
      crossProjectAttendance: crossRecords,
    };
  });

  return context.json({
    project,
    date: targetDate,
    labourers: resultItems,
    summary: {
      total: labourList.length,
      fullDay: fullDayCount,
      halfDay: halfDayCount,
      absent: absentCount,
      holidays: holidayCount,
      overtimeHours: totalOtHours,
      accruedWagesPaise,
    },
  });
});

// POST /api/projects/:projectId/attendance - Record or bulk submit attendance
labourAttendanceRoutes.post("/api/projects/:projectId/attendance", async (context) => {
  const projectId = context.req.param("projectId");
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);

  // Authorize supervisor on this project
  if (!isAdmin) {
    if (user.role === "SITE_SUPERVISOR") {
      await assertActiveProjectAssignment(context, projectId, "SITE_SUPERVISOR");
    } else {
      await assertProjectAccess(context, projectId);
    }
  }

  const input = await parseJson(context, recordAttendanceSchema);

  // Check project exists
  const project = await context.env.DB.prepare(
    "SELECT id, name FROM projects WHERE id = ?",
  ).bind(projectId).first<any>();
  if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");

  const batchStatements: any[] = [];
  const results: any[] = [];

  for (const entry of input.entries) {
    // 1. Fetch labourer details & verify active assignment to this project
    const labour = await context.env.DB.prepare(`
      SELECT l.id, l.name, l.status, l.daily_wage_paise dailyWagePaise, l.overtime_percentage overtimePercentage
      FROM labours l
      JOIN labour_project_assignments lpa ON lpa.labour_id = l.id
      WHERE l.id = ? AND lpa.project_id = ? AND lpa.is_active = 1
    `).bind(entry.labourId, projectId).first<any>();

    if (!labour) {
      throw new ApiError(400, "UNASSIGNED_LABOUR", `Labourer ${entry.labourId} is not assigned to this project`);
    }

    if (labour.status !== "ACTIVE") {
      throw new ApiError(400, "INACTIVE_LABOUR", `Labourer ${labour.name} is currently inactive and cannot be marked present`);
    }

    // 2. Fetch attendance recorded in OTHER projects for this labourer on this date
    const otherProjectsAttendance = await context.env.DB.prepare(`
      SELECT pla.project_id projectId, p.name projectName, pla.attendance_session session,
        pla.base_wage_paise baseWagePaise, pla.daily_wage_paise_snapshot dailyWagePaiseSnapshot
      FROM project_labour_attendance pla
      JOIN projects p ON p.id = pla.project_id
      WHERE pla.labour_id = ? AND pla.attendance_date = ? AND pla.project_id != ?
        AND pla.attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON')
    `).bind(entry.labourId, input.date, projectId).all<any>();

    // 3. Validate cross-project attendance rules
    const ruleCheck = validateCrossProjectAttendanceRule(
      entry.session,
      otherProjectsAttendance.results ?? [],
    );
    if (!ruleCheck.valid) {
      throw new ApiError(409, "CROSS_PROJECT_ATTENDANCE_CONFLICT", ruleCheck.reason ?? "Cross-project conflict");
    }

    const existingRecord = await context.env.DB.prepare(`
      SELECT * FROM project_labour_attendance
      WHERE labour_id = ? AND project_id = ? AND attendance_date = ?
    `).bind(entry.labourId, projectId, input.date).first<LabourAttendanceWageRecord & { id: string; total_wage_paise: number }>();
    const wages = calculateLabourAttendanceWages(entry, labour, existingRecord, otherProjectsAttendance.results);
    const { baseWagePaise, overtimeWagePaise, overtimeHours, overtimeMultiplier, overtimeFixedPaise, totalWagePaise } = wages;

    if (existingRecord) {
      await assertLabourAttendanceUnpaid(context.env.DB, existingRecord.id, entry.labourId, projectId, input.date);
      if (existingRecord.attendance_session === "HOLIDAY" && existingRecord.base_wage_paise > 0 && entry.session !== "HOLIDAY") {
        throw new ApiError(409, "PAID_HOLIDAY_CORRECTION_REQUIRED", "Use Audit Correct to change a paid holiday.");
      }

      // Create audit history entry if changing
      if (
        existingRecord.attendance_session !== entry.session ||
        existingRecord.overtime_hours !== overtimeHours ||
        (existingRecord.overtime_multiplier ?? "NONE") !== overtimeMultiplier ||
        existingRecord.overtime_fixed_paise !== overtimeFixedPaise
      ) {
        batchStatements.push(
          context.env.DB.prepare(`
            INSERT INTO labour_attendance_history (
              id, attendance_id, labour_id, project_id, attendance_date,
              previous_session, new_session, previous_overtime_hours, new_overtime_hours,
              previous_overtime_multiplier, new_overtime_multiplier, previous_overtime_fixed_paise, new_overtime_fixed_paise,
              previous_wage_paise, new_wage_paise, changed_by, change_reason, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          `).bind(
            crypto.randomUUID(),
            existingRecord.id,
            entry.labourId,
            projectId,
            input.date,
            existingRecord.attendance_session,
            entry.session,
            existingRecord.overtime_hours,
            overtimeHours,
            existingRecord.overtime_multiplier ?? "NONE",
            overtimeMultiplier,
            existingRecord.overtime_fixed_paise, overtimeFixedPaise,
            existingRecord.total_wage_paise,
            totalWagePaise,
            user.id,
            entry.notes || "Attendance record updated",
          ),
        );
      }

      // Update record
      batchStatements.push(
        context.env.DB.prepare(`
          UPDATE project_labour_attendance SET
            attendance_session = ?,
            overtime_hours = ?,
            overtime_multiplier = ?,
            overtime_fixed_paise = ?,
            base_wage_paise = ?,
            overtime_wage_paise = ?,
            total_wage_paise = ?,
            notes = ?,
            recorded_by = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(
          entry.session,
          overtimeHours,
          overtimeMultiplier,
          overtimeFixedPaise,
          baseWagePaise,
          overtimeWagePaise,
          totalWagePaise,
          entry.notes || "",
          user.id,
          existingRecord.id,
        ),
      );

      results.push({
        id: existingRecord.id,
        labourId: entry.labourId,
        session: entry.session,
        overtimeHours,
        overtimeMultiplier,
        overtimeFixedPaise, baseWagePaise, overtimeWagePaise,
        dailyWagePaiseSnapshot: existingRecord.daily_wage_paise_snapshot,
        overtimePercentageSnapshot: existingRecord.overtime_percentage_snapshot,
        totalWagePaise,
      });
    } else {
      // Insert new record
      const attendanceId = crypto.randomUUID();
      batchStatements.push(
        context.env.DB.prepare(`
          INSERT INTO project_labour_attendance (
            id, labour_id, project_id, attendance_date, attendance_session,
            overtime_hours, overtime_multiplier, overtime_fixed_paise, overtime_percentage_snapshot, daily_wage_paise_snapshot,
            base_wage_paise, overtime_wage_paise, total_wage_paise, notes,
            recorded_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        `).bind(
          attendanceId,
          entry.labourId,
          projectId,
          input.date,
          entry.session,
          overtimeHours,
          overtimeMultiplier,
          overtimeFixedPaise,
          labour.overtimePercentage,
          labour.dailyWagePaise,
          baseWagePaise,
          overtimeWagePaise,
          totalWagePaise,
          entry.notes || "",
          user.id,
        ),
      );

      results.push({
        id: attendanceId,
        labourId: entry.labourId,
        session: entry.session,
        overtimeHours,
        overtimeMultiplier,
        overtimeFixedPaise, baseWagePaise, overtimeWagePaise,
        dailyWagePaiseSnapshot: labour.dailyWagePaise, overtimePercentageSnapshot: labour.overtimePercentage,
        totalWagePaise,
      });
    }
  }

  if (batchStatements.length > 0) {
    await writeLabourAttendance(context.env.DB, batchStatements);
  }

  return context.json({
    success: true,
    savedCount: results.length,
    date: input.date,
    entries: results,
  });
});

labourAttendanceRoutes.put("/api/projects/:projectId/attendance/:attendanceId/fine", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async context => {
  const { projectId, attendanceId } = context.req.param();
  await assertProjectAccess(context, projectId);
  const { fine } = await parseJson(context, labourFineSchema);
  const db = context.env.DB;
  if (!await hasLabourFines(db)) throw new ApiError(503, "LABOUR_FINE_SCHEMA_REQUIRED", "Labour fine storage is unavailable.");
  const row = await db.prepare(`
    SELECT labour_id,attendance_date,daily_wage_paise_snapshot,attendance_session FROM project_labour_attendance WHERE id=? AND project_id=?
  `).bind(attendanceId, projectId).first<{ labour_id: string; attendance_date: string; daily_wage_paise_snapshot: number; attendance_session: string }>();
  if (!row || row.attendance_session === "UNMARKED") throw new ApiError(404, "ATTENDANCE_NOT_FOUND", "Mark attendance before recording a fine.");
  await assertLabourAttendanceUnpaid(db, attendanceId, row.labour_id, projectId, row.attendance_date);
  const actor = context.get("user").id;
  const auditId = crypto.randomUUID();
  const audit = db.prepare(`
    INSERT INTO labour_fine_history (id,attendance_id,project_id,labour_id,attendance_date,actor_id,previous_value)
    SELECT ?,a.id,a.project_id,a.labour_id,a.attendance_date,?,
      (SELECT json_object('rate',rate,'fixedPaise',fixed_paise,'reason',reason,'recordedPaise',recorded_paise,
        'approvedPaise',approved_paise,'evidenceReference',evidence_reference) FROM labour_attendance_fines WHERE attendance_id=a.id)
    FROM project_labour_attendance a WHERE a.id=? AND a.attendance_session<>'UNMARKED'
  `).bind(auditId, actor, attendanceId);
  if (!fine) {
    await writeLabourAttendance(db, [audit, db.prepare("DELETE FROM labour_attendance_fines WHERE attendance_id=?").bind(attendanceId)]);
    return context.json({ fine: null });
  }
  const rate = "rate" in fine ? fine.rate : null;
  const fixed = "fixedPaise" in fine ? fine.fixedPaise : null;
  const amount = fixed ?? Math.round(row.daily_wage_paise_snapshot * (rate ?? 0) / 2);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new ApiError(422, "INVALID_LABOUR_FINE", "Enter a positive fine amount.");

  await writeLabourAttendance(db, [
    audit,
    db.prepare(`
      INSERT INTO labour_attendance_fines (attendance_id,rate,fixed_paise,reason,recorded_paise,approved_paise,evidence_reference,recorded_by)
      SELECT id,?,?,?,?,?,NULL,? FROM project_labour_attendance WHERE id=? AND attendance_session<>'UNMARKED'
      ON CONFLICT(attendance_id) DO UPDATE SET rate=excluded.rate,fixed_paise=excluded.fixed_paise,reason=excluded.reason,
        recorded_paise=excluded.recorded_paise,approved_paise=excluded.approved_paise,evidence_reference=NULL,recorded_by=excluded.recorded_by,updated_at=CURRENT_TIMESTAMP
    `).bind(rate, fixed, fine.reason, amount, amount, actor, attendanceId),
    db.prepare(`
      UPDATE labour_attendance_fines SET approved_paise=CASE
        WHEN recorded_paise<=(SELECT maximum_paise FROM labour_fine_eligibility WHERE attendance_id=?) THEN recorded_paise
        ELSE 0 END
      WHERE attendance_id=?
    `).bind(attendanceId, attendanceId),
    db.prepare(`
      UPDATE labour_fine_history SET new_value=(SELECT json_object('rate',rate,'fixedPaise',fixed_paise,'reason',reason,
        'recordedPaise',recorded_paise,'appliedPaise',applied_paise,'evidenceReference',evidence_reference)
        FROM labour_fine_amounts WHERE attendance_id=?) WHERE id=?
    `).bind(attendanceId, auditId),
  ]);
  const saved = await db.prepare(`SELECT ${labourFineSelect(true, "?")} AS fine`).bind(attendanceId).first<{ fine: string | null }>();
  if (!saved?.fine) throw new ApiError(409, "ATTENDANCE_CHANGED", "Attendance changed. Refresh and try again.");
  return context.json({ fine: JSON.parse(saved.fine) });
});

// PATCH /api/projects/:projectId/attendance/:attendanceId - Correct attendance record with mandatory audit trail
labourAttendanceRoutes.patch("/api/projects/:projectId/attendance/:attendanceId", async (context) => {
  const projectId = context.req.param("projectId");
  const attendanceId = context.req.param("attendanceId");
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);

  if (!isAdmin) {
    if (user.role === "SITE_SUPERVISOR") {
      await assertActiveProjectAssignment(context, projectId, "SITE_SUPERVISOR");
    } else {
      await assertProjectAccess(context, projectId);
    }
  }

  const input = await parseJson(context, correctAttendanceSchema);
  if (input.payHoliday !== undefined && !isAdmin) {
    throw new ApiError(403, "HOLIDAY_PAY_FORBIDDEN", "Only an administrator can change holiday pay.");
  }

  // 1. Fetch existing attendance record
  const current = await context.env.DB.prepare(`
    SELECT pla.* FROM project_labour_attendance pla
    WHERE pla.id = ? AND pla.project_id = ?
  `).bind(attendanceId, projectId).first<LabourAttendanceWageRecord & {
    id: string; labour_id: string; attendance_date: string; notes: string; total_wage_paise: number;
  }>();

  if (!current) {
    throw new ApiError(404, "ATTENDANCE_NOT_FOUND", "Attendance record not found");
  }

  await assertLabourAttendanceUnpaid(context.env.DB, current.id, current.labour_id, projectId, current.attendance_date);

  if (!isAdmin && current.attendance_session === "HOLIDAY" && current.base_wage_paise > 0 && input.session !== "HOLIDAY") {
    throw new ApiError(403, "HOLIDAY_PAY_FORBIDDEN", "Only an administrator can change holiday pay.");
  }

  // 2. Fetch cross-project attendance to re-validate rules
  const otherProjectsAttendance = await context.env.DB.prepare(`
    SELECT pla.project_id projectId, p.name projectName, pla.attendance_session session,
        pla.base_wage_paise baseWagePaise, pla.daily_wage_paise_snapshot dailyWagePaiseSnapshot
    FROM project_labour_attendance pla
    JOIN projects p ON p.id = pla.project_id
    WHERE pla.labour_id = ? AND pla.attendance_date = ? AND pla.project_id != ?
  `).bind(current.labour_id, current.attendance_date, projectId).all<any>();

  const ruleCheck = validateCrossProjectAttendanceRule(
    input.session,
    otherProjectsAttendance.results ?? [],
  );
  if (!ruleCheck.valid) {
    throw new ApiError(409, "CROSS_PROJECT_ATTENDANCE_CONFLICT", ruleCheck.reason ?? "Cross-project conflict");
  }

  const { baseWagePaise, overtimeWagePaise, overtimeHours, overtimeMultiplier, overtimeFixedPaise, totalWagePaise } =
    calculateLabourAttendanceWages(input, {
      dailyWagePaise: current.daily_wage_paise_snapshot, overtimePercentage: current.overtime_percentage_snapshot,
    }, current, otherProjectsAttendance.results);

  // 4. Record history & update
  const historyStmt = context.env.DB.prepare(`
    INSERT INTO labour_attendance_history (
      id, attendance_id, labour_id, project_id, attendance_date,
      previous_session, new_session, previous_overtime_hours, new_overtime_hours,
      previous_overtime_multiplier, new_overtime_multiplier, previous_overtime_fixed_paise, new_overtime_fixed_paise,
      previous_wage_paise, new_wage_paise, changed_by, change_reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
  `).bind(
    crypto.randomUUID(),
    current.id,
    current.labour_id,
    projectId,
    current.attendance_date,
    current.attendance_session,
    input.session,
    current.overtime_hours,
    overtimeHours,
    current.overtime_multiplier ?? "NONE",
    overtimeMultiplier,
    current.overtime_fixed_paise, overtimeFixedPaise,
    current.total_wage_paise,
    totalWagePaise,
    user.id,
    input.changeReason,
  );

  const updateStmt = context.env.DB.prepare(`
    UPDATE project_labour_attendance SET
      attendance_session = ?,
      overtime_hours = ?,
      overtime_multiplier = ?,
      overtime_fixed_paise = ?,
      base_wage_paise = ?,
      overtime_wage_paise = ?,
      total_wage_paise = ?,
      notes = ?,
      recorded_by = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).bind(
    input.session,
    overtimeHours,
    overtimeMultiplier,
    overtimeFixedPaise,
    baseWagePaise,
    overtimeWagePaise,
    totalWagePaise,
    input.notes ?? current.notes ?? "",
    user.id,
    current.id,
  );

  await writeLabourAttendance(context.env.DB, [historyStmt, updateStmt]);

  return context.json({
    success: true,
    correctedRecord: {
      id: current.id,
      session: input.session,
      overtimeHours,
      overtimeMultiplier,
      overtimeFixedPaise, baseWagePaise, overtimeWagePaise,
      totalWagePaise,
      changeReason: input.changeReason,
    },
  });
});

// GET /api/projects/:projectId/attendance/history - View correction audit trail
labourAttendanceRoutes.get("/api/projects/:projectId/attendance/history", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);

  const date = context.req.query("date");
  let sql = `
    SELECT
      h.id,
      h.attendance_id attendanceId,
      h.labour_id labourId,
      l.name labourName,
      h.attendance_date attendanceDate,
      h.previous_session previousSession,
      h.new_session newSession,
      h.previous_overtime_hours previousOvertimeHours,
      h.new_overtime_hours newOvertimeHours,
      h.previous_overtime_multiplier previousOvertimeMultiplier,
      h.new_overtime_multiplier newOvertimeMultiplier,
      h.previous_overtime_fixed_paise previousOvertimeFixedPaise,
      h.new_overtime_fixed_paise newOvertimeFixedPaise,
      h.previous_wage_paise previousWagePaise,
      h.new_wage_paise newWagePaise,
      h.change_reason changeReason,
      h.created_at createdAt,
      u.display_name changedBy
    FROM labour_attendance_history h
    JOIN labours l ON l.id = h.labour_id
    JOIN users u ON u.id = h.changed_by
    WHERE h.project_id = ?
  `;
  const bindings: any[] = [projectId];
  if (date) {
    sql += " AND h.attendance_date = ?";
    bindings.push(date);
  }
  sql += " ORDER BY h.created_at DESC LIMIT 100";

  const rows = await context.env.DB.prepare(sql).bind(...bindings).all<any>();
  return context.json({ items: rows.results ?? [] });
});

// -------------------------------------------------------------
// 3. LABOUR PAYMENTS, ADVANCES & FINANCIAL INTEGRATION
// -------------------------------------------------------------

// GET /api/projects/:projectId/labour-balances - Project-wise wage balances per labourer
labourAttendanceRoutes.get("/api/projects/:projectId/labour-balances", async (context) => {
  const projectId = context.req.param("projectId");
  const isAll = projectId.toUpperCase() === "ALL";
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients are not authorized to view internal labour balances");
  }

  let projectsToQuery: { id: string; name: string; projectCode: string }[] = [];

  if (isAll) {
    if (user.role === "SITE_SUPERVISOR") {
      const supProjects = await context.env.DB.prepare(`
        SELECT p.id, p.name, p.project_code AS projectCode
        FROM projects p
        JOIN project_employee_assignments pea ON pea.project_id = p.id
        WHERE (pea.employee_id = ? OR pea.employee_id = (SELECT id FROM employees WHERE user_id = ?))
          AND pea.removed_at IS NULL
          AND pea.role = 'SITE_SUPERVISOR'
        ORDER BY p.name ASC
      `).bind(user.employeeId ?? "", user.id).all<any>();
      projectsToQuery = supProjects.results ?? [];
    } else {
      const allProjects = isAdmin
        ? await context.env.DB.prepare(`
            SELECT id, name, project_code AS projectCode
            FROM projects WHERE status NOT IN ('DRAFT', 'CANCELLED') ORDER BY name ASC
          `).all<any>()
        : await context.env.DB.prepare(`
            SELECT DISTINCT p.id, p.name, p.project_code AS projectCode
            FROM projects p
            JOIN project_employee_assignments pea ON pea.project_id = p.id
            WHERE pea.employee_id = ? AND pea.removed_at IS NULL
              AND p.status NOT IN ('DRAFT', 'CANCELLED')
            ORDER BY p.name ASC
          `).bind(user.employeeId ?? "").all<any>();
      projectsToQuery = allProjects.results ?? [];
    }
  } else {
    await assertProjectAccess(context, projectId);
    if (user.role === "SITE_SUPERVISOR") {
      const isAssigned = await checkUserProjectAssignment(context.env.DB, user.id, projectId, "SITE_SUPERVISOR");
      if (!isAssigned) {
        throw new ApiError(403, "FORBIDDEN", "You can only view labour balances for assigned projects");
      }
    }

    const project = await context.env.DB.prepare(
      "SELECT id, name, project_code projectCode FROM projects WHERE id = ?"
    ).bind(projectId).first<any>();
    if (!project) throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    projectsToQuery = [project];
  }

  if (projectsToQuery.length === 0) {
    return context.json({
      project: isAll ? { id: "ALL", name: "All Projects", projectCode: "ALL" } : null,
      items: [],
      summary: {
        totalLabourers: 0,
        totalEarnedPaise: 0,
        totalSettledPaise: 0,
        totalOutstandingAdvancePaise: 0,
        totalNetPayablePaise: 0,
      },
    });
  }

  const projectIds = projectsToQuery.map((p) => p.id);
  const placeholders = projectIds.map(() => "?").join(",");

  // Fetch all labourers assigned to these projects
  const labourersRes = await context.env.DB.prepare(`
    SELECT DISTINCT
      l.id AS labourId,
      l.name AS labourName,
      l.labour_type AS labourType,
      l.phone_number AS phoneNumber,
      l.daily_wage_paise AS dailyWagePaise,
      l.overtime_percentage AS overtimePercentage,
      l.status,
      p.id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode
    FROM labours l
    JOIN labour_project_assignments lpa ON lpa.labour_id = l.id AND COALESCE(lpa.is_active, 1) = 1
    JOIN projects p ON p.id = lpa.project_id
    WHERE lpa.project_id IN (${placeholders})
    ORDER BY p.name ASC, l.name ASC
  `).bind(...projectIds).all<any>();

  const labourList = labourersRes.results ?? [];
  if (labourList.length === 0) {
    return context.json({
      project: isAll ? { id: "ALL", name: "All Projects", projectCode: "ALL" } : projectsToQuery[0],
      items: [],
      summary: {
        totalLabourers: 0,
        totalEarnedPaise: 0,
        totalSettledPaise: 0,
        totalOutstandingAdvancePaise: 0,
        totalNetPayablePaise: 0,
      },
    });
  }

  // 1. Grouped attendance earnings for these projects
  const fineEnabled = await hasLabourFines(context.env.DB);
  const earningsRes = await context.env.DB.prepare(`
    SELECT
      project_id AS projectId,
      labour_id AS labourId,
      COALESCE(SUM(${labourNetWageSql(fineEnabled, "project_labour_attendance")}), 0) AS totalEarnedWagesPaise,
      COALESCE(SUM(base_wage_paise), 0) AS totalBaseWagesPaise,
      COALESCE(SUM(overtime_wage_paise), 0) AS totalOvertimeWagesPaise
    FROM project_labour_attendance
    WHERE project_id IN (${placeholders})
    GROUP BY project_id, labour_id
  `).bind(...projectIds).all<any>();
  const earningsMap = new Map<string, any>();
  for (const row of earningsRes.results ?? []) {
    earningsMap.set(`${row.projectId}:${row.labourId}`, row);
  }

  // 2. Grouped settlements & cash paid for these projects
  const settledWage = labourSettledWageSql(await hasLabourWageAllocations(context.env.DB));
  const settlementsRes = await context.env.DB.prepare(`
    SELECT
      project_id AS projectId,
      labour_id AS labourId,
      COALESCE(SUM(${settledWage}), 0) AS totalSettledWagesPaise,
      COALESCE(SUM(amount_paise), 0) AS totalPaidCashPaise,
      MAX(payment_date) AS lastPaymentDate
    FROM labour_payments
    WHERE project_id IN (${placeholders})
    GROUP BY project_id, labour_id
  `).bind(...projectIds).all<any>();
  const settlementsMap = new Map<string, any>();
  for (const row of settlementsRes.results ?? []) {
    settlementsMap.set(`${row.projectId}:${row.labourId}`, row);
  }
  const workerFeature = await hasWorkerAdvances(context.env.DB);
  const showWorkerPool = workerFeature && isAll && isAdmin;
  const workerOffsets = workerFeature ? await context.env.DB.prepare(`
    SELECT p.project_id AS projectId,p.labour_id AS labourId,SUM(a.amount_paise) AS amount
    FROM labour_worker_advance_allocations a JOIN labour_payments p ON p.id=a.payment_id
    WHERE p.project_id IN (${placeholders}) GROUP BY p.project_id,p.labour_id
  `).bind(...projectIds).all<{ projectId: string; labourId: string; amount: number }>() : null;
  const workerOffsetMap = new Map(workerOffsets?.results.map(row => [`${row.projectId}:${row.labourId}`, row.amount]));
  const workerPool = showWorkerPool ? await context.env.DB.prepare(`
    SELECT a.labour_id AS labourId,SUM(a.amount_paise) AS issued,
      SUM(COALESCE((SELECT SUM(r.amount_paise) FROM labour_worker_advance_allocations r WHERE r.advance_id=a.id),0)) AS allocated
    FROM labour_worker_advances a GROUP BY a.labour_id
  `).all<{ labourId: string; issued: number; allocated: number }>() : null;
  const workerPoolMap = new Map(workerPool?.results.map(row => [row.labourId, row]));

  // 3. Grouped advances for these projects
  const advancesRes = await context.env.DB.prepare(`
    SELECT
      project_id AS projectId,
      labour_id AS labourId,
      COALESCE(SUM(original_amount_paise), 0) AS totalAdvancesIssuedPaise,
      COALESCE(SUM(recovered_amount_paise), 0) AS totalAdvancesRecoveredPaise,
      COALESCE(SUM(remaining_amount_paise), 0) AS outstandingAdvancePaise
    FROM labour_advances
    WHERE project_id IN (${placeholders})
    GROUP BY project_id, labour_id
  `).bind(...projectIds).all<any>();
  const advancesMap = new Map<string, any>();
  for (const row of advancesRes.results ?? []) {
    advancesMap.set(`${row.projectId}:${row.labourId}`, row);
  }

  const projectBalancesRes = await context.env.DB.prepare(`
    SELECT p.id AS projectId,
      COALESCE((SELECT SUM(amount_paise) FROM client_payment_submissions cp WHERE cp.project_id = p.id AND cp.status = 'CONFIRMED'), 0)
      - COALESCE((SELECT SUM(amount_paise) FROM expenses e WHERE e.project_id = p.id AND e.payment_status = 'PAID' AND e.corrected_by_id IS NULL), 0)
      - COALESCE((SELECT SUM(amount_paise) FROM labour_payments lp WHERE lp.project_id = p.id), 0) AS projectBalancePaise
    FROM projects p WHERE p.id IN (${placeholders})
  `).bind(...projectIds).all<any>();
  const projectBalancesMap = new Map<string, number>(
    (projectBalancesRes.results ?? []).map((row) => [String(row.projectId), Number(row.projectBalancePaise ?? 0)]),
  );

  let totalEarnedSum = 0;
  let totalSettledSum = 0;
  let totalAdvanceSum = 0;
  let totalNetPayableSum = 0;

  const projectItems = labourList.map((l: any) => {
    const key = `${l.projectId}:${l.labourId}`;
    const e = earningsMap.get(key) || { totalEarnedWagesPaise: 0, totalBaseWagesPaise: 0, totalOvertimeWagesPaise: 0 };
    const s = settlementsMap.get(key) || { totalSettledWagesPaise: 0, totalPaidCashPaise: 0, lastPaymentDate: null };
    const a = advancesMap.get(key) || { totalAdvancesIssuedPaise: 0, totalAdvancesRecoveredPaise: 0, outstandingAdvancePaise: 0 };

    const totalEarnedWagesPaise = Number(e.totalEarnedWagesPaise || 0);
    const totalBaseWagesPaise = Number(e.totalBaseWagesPaise || 0);
    const totalOvertimeWagesPaise = Number(e.totalOvertimeWagesPaise || 0);
    const totalSettledWagesPaise = Number(s.totalSettledWagesPaise || 0);
    const totalPaidCashPaise = Number(s.totalPaidCashPaise || 0);
    const totalAdvancesIssuedPaise = Number(a.totalAdvancesIssuedPaise || 0);
    const totalAdvancesRecoveredPaise = Number(a.totalAdvancesRecoveredPaise || 0);
    const outstandingAdvancePaise = Number(a.outstandingAdvancePaise || 0);

    const unsettledWagesPaise = Math.max(0, totalEarnedWagesPaise - totalSettledWagesPaise);
    const netPayablePaise = Math.max(0, unsettledWagesPaise - outstandingAdvancePaise);
    const runningBalancePaise = totalEarnedWagesPaise - totalPaidCashPaise - (workerOffsetMap.get(key) ?? 0);

    let paymentStatus: "SETTLED" | "PARTIALLY_PAID" | "UNPAID" | "ADVANCE_OUTSTANDING";
    if (runningBalancePaise === 0) {
      paymentStatus = "SETTLED";
    } else if (runningBalancePaise < 0) {
      paymentStatus = "ADVANCE_OUTSTANDING";
    } else if (totalSettledWagesPaise > 0) {
      paymentStatus = "PARTIALLY_PAID";
    } else {
      paymentStatus = "UNPAID";
    }

    totalEarnedSum += totalEarnedWagesPaise;
    totalSettledSum += totalSettledWagesPaise;
    totalAdvanceSum += outstandingAdvancePaise;
    totalNetPayableSum += netPayablePaise;

    return {
      labourId: l.labourId,
      labourName: l.labourName,
      labourType: l.labourType,
      phoneNumber: l.phoneNumber,
      dailyWagePaise: l.dailyWagePaise,
      overtimePercentage: l.overtimePercentage,
      status: l.status,
      projectId: l.projectId,
      projectName: l.projectName,
      projectCode: l.projectCode,
      totalEarnedWagesPaise,
      totalBaseWagesPaise,
      totalOvertimeWagesPaise,
      totalSettledWagesPaise,
      totalPaidCashPaise,
      totalAdvancesIssuedPaise,
      totalAdvancesRecoveredPaise,
      outstandingAdvancePaise,
      unsettledWagesPaise,
      netPayablePaise,
      runningBalancePaise,
      paymentStatus,
      lastPaymentDate: s.lastPaymentDate || null,
      projectBalancePaise: projectBalancesMap.get(String(l.projectId)) ?? 0,
    };
  });

  const items = isAll
    ? [...projectItems.reduce((groups, item: any) => {
        const existing = groups.get(item.labourId);
        if (!existing) {
          groups.set(item.labourId, {
            ...item,
            projectId: "ALL",
            projectName: "All Projects",
            projectCode: "ALL",
            projectBalancePaise: null,
            projectBreakdown: [item],
          });
          return groups;
        }
        existing.totalEarnedWagesPaise += item.totalEarnedWagesPaise;
        existing.totalBaseWagesPaise += item.totalBaseWagesPaise;
        existing.totalOvertimeWagesPaise += item.totalOvertimeWagesPaise;
        existing.totalSettledWagesPaise += item.totalSettledWagesPaise;
        existing.totalPaidCashPaise += item.totalPaidCashPaise;
        existing.totalAdvancesIssuedPaise += item.totalAdvancesIssuedPaise;
        existing.totalAdvancesRecoveredPaise += item.totalAdvancesRecoveredPaise;
        existing.outstandingAdvancePaise += item.outstandingAdvancePaise;
        existing.unsettledWagesPaise += item.unsettledWagesPaise;
        existing.netPayablePaise += item.netPayablePaise;
        existing.runningBalancePaise += item.runningBalancePaise;
        existing.lastPaymentDate = [existing.lastPaymentDate, item.lastPaymentDate]
          .filter(Boolean)
          .sort()
          .at(-1) ?? null;
        existing.projectBreakdown.push(item);
        return groups;
      }, new Map<string, any>()).values()].map((item: any) => {
        const pool = workerPoolMap.get(item.labourId);
        const outstanding = pool ? pool.issued - pool.allocated : 0;
        const attributed = showWorkerPool ? item.projectBreakdown.reduce((sum: number, project: { projectId: string }) =>
          sum + (workerOffsetMap.get(`${project.projectId}:${item.labourId}`) ?? 0), 0) : 0;
        const runningBalancePaise = item.runningBalancePaise + attributed - (pool?.issued ?? 0);
        const netPayablePaise = Math.max(0, item.netPayablePaise - outstanding);
        totalAdvanceSum += outstanding;
        totalNetPayableSum -= item.netPayablePaise - netPayablePaise;
        return {
          ...item,
          runningBalancePaise,
          netPayablePaise,
          outstandingAdvancePaise: item.outstandingAdvancePaise + outstanding,
          totalPaidCashPaise: item.totalPaidCashPaise + (pool?.issued ?? 0),
          totalAdvancesIssuedPaise: item.totalAdvancesIssuedPaise + (pool?.issued ?? 0),
          totalAdvancesRecoveredPaise: item.totalAdvancesRecoveredPaise + (pool?.allocated ?? 0),
          paymentStatus:
            runningBalancePaise === 0
              ? "SETTLED"
              : runningBalancePaise < 0
                ? "ADVANCE_OUTSTANDING"
                : item.totalSettledWagesPaise > 0
                  ? "PARTIALLY_PAID"
                  : "UNPAID",
        };
      })
    : projectItems;

  return context.json({
    project: isAll ? { id: "ALL", name: "All Projects", projectCode: "ALL" } : projectsToQuery[0],
    items,
    summary: {
      totalLabourers: isAll ? new Set(items.map((i: any) => i.labourId)).size : items.length,
      totalEarnedPaise: totalEarnedSum,
      totalSettledPaise: totalSettledSum,
      totalOutstandingAdvancePaise: totalAdvanceSum,
      totalNetPayablePaise: totalNetPayableSum,
    },
  });
});

// GET /api/projects/:projectId/financial-accounts - Project financial accounts for funding payments
labourAttendanceRoutes.get("/api/projects/:projectId/financial-accounts", async (context) => {
  const projectId = context.req.param("projectId");
  const isAll = projectId.toUpperCase() === "ALL";
  const user = context.get("user") as AuthUser;

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Unauthorized");
  }

  if (!(await getActivePlan(context)).features.includes("money_management")) {
    return context.json({ expenseOnly: true, accounts: [] });
  }
  const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
  if (walletMode.common) {
    if (!isAll) await assertProjectAccess(context, projectId);
    if (walletMode.company) {
      const wallet = await readCompanyWallet(context.env.DB);
      return context.json({ usesCommonCompanyWallet: true, accounts: wallet ? [{
        ...wallet, projectId: null, name: "Company Wallet", holderType: "COMPANY", holderEmployeeId: null,
      }] : [] });
    }
    const accounts = await context.env.DB.prepare(`
      SELECT id, project_id AS projectId, name, holder_type AS holderType,
        holder_employee_id AS holderEmployeeId, available_paise AS availablePaise, reserved_paise AS reservedPaise
      FROM financial_accounts WHERE holder_type='EMPLOYEE' AND holder_employee_id=? AND available_paise > 0
      ORDER BY available_paise DESC, id
    `).bind(user.employeeId ?? "").all();
    return context.json({ usesCommonCompanyWallet: true, accounts: accounts.results ?? [] });
  }

  if (isAll) {
    await assertLabourPaymentAccess(context, projectId, user);
    const admin = isAdministrativeRole(user.role);
    const { results } = await context.env.DB.prepare(`
      SELECT id,project_id AS projectId,name,holder_type AS holderType,
        holder_employee_id AS holderEmployeeId,available_paise AS availablePaise,reserved_paise AS reservedPaise
      FROM financial_accounts WHERE available_paise>0 AND
        ${admin ? "holder_type='COMPANY' AND id<>'company-funds'" : "holder_type='EMPLOYEE' AND holder_employee_id=?"}
      ORDER BY available_paise DESC,id
    `).bind(...(admin ? [] : [user.employeeId ?? ""])).all();
    return context.json({ accounts: results });
  }
  let accounts: any[] = [];
  {
    await assertProjectAccess(context, projectId);
    const res = user.employeeId && !isAdministrativeRole(user.role) && user.role !== "ACCOUNTS"
      ? await context.env.DB.prepare(`
      SELECT
        fa.id, fa.project_id AS projectId, fa.name,
        fa.holder_type AS holderType, fa.holder_employee_id AS holderEmployeeId,
        fa.available_paise AS availablePaise, fa.reserved_paise AS reservedPaise,
        e.full_name AS employeeName
      FROM financial_accounts fa
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      WHERE fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = ? AND fa.available_paise > 0
      ORDER BY fa.available_paise DESC, fa.name ASC
    `).bind(user.employeeId).all<any>()
      : await context.env.DB.prepare(`
      SELECT
        fa.id,
        fa.project_id AS projectId,
        fa.name,
        fa.holder_type AS holderType,
        fa.holder_employee_id AS holderEmployeeId,
        fa.available_paise AS availablePaise,
        fa.reserved_paise AS reservedPaise,
        e.full_name AS employeeName
      FROM financial_accounts fa
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      WHERE fa.project_id = ?
      ORDER BY fa.holder_type DESC, fa.name ASC
    `).bind(projectId).all<any>();
    accounts = res.results ?? [];
  }

  return context.json({
    accounts,
  });
});

// GET /api/projects/:projectId/labour-payments - List payment transactions on this project
labourAttendanceRoutes.get("/api/projects/:projectId/labour-payments", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user") as AuthUser;

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients are not authorized to view internal labour payments");
  }
  if (user.role === "SITE_SUPERVISOR") {
    const isAssigned = await checkUserProjectAssignment(context.env.DB, user.id, projectId, "SITE_SUPERVISOR");
    if (!isAssigned) {
      throw new ApiError(403, "FORBIDDEN", "You can only view labour payments for assigned projects");
    }
  }

  const labourId = context.req.query("labourId");
  let sql = `
    SELECT
      lp.id,
      lp.labour_id AS labourId,
      l.name AS labourName,
      lp.project_id AS projectId,
      p.name AS projectName,
      lp.funding_source AS fundingSource,
      lp.source_account_id AS sourceAccountId,
      fa.name AS sourceAccountName,
      lp.amount_paise AS amountPaise,
      lp.wage_settlement_paise AS wageSettlementPaise,
      lp.advance_paise AS advancePaise,
      lp.advance_recovered_paise AS advanceRecoveredPaise,
      lp.payment_date AS paymentDate,
      lp.payment_mode AS paymentMode,
      lp.reference,
      lp.notes,
      lp.receipt_file_name AS receiptFileName,
      u.display_name AS recordedByName,
      lp.idempotency_key AS idempotencyKey,
      lp.created_at AS createdAt
    FROM labour_payments lp
    JOIN labours l ON l.id = lp.labour_id
    JOIN projects p ON p.id = lp.project_id
    LEFT JOIN financial_accounts fa ON fa.id = lp.source_account_id
    LEFT JOIN users u ON u.id = lp.recorded_by
    WHERE lp.project_id = ?
  `;
  const bindings: any[] = [projectId];
  if (labourId) {
    sql += " AND lp.labour_id = ?";
    bindings.push(labourId);
  }
  sql += " ORDER BY lp.payment_date DESC, lp.created_at DESC";

  const rows = await context.env.DB.prepare(sql).bind(...bindings).all<any>();
  return context.json({ items: rows.results ?? [] });
});

// GET /api/projects/:projectId/labours/:labourId/payment-history - Detailed labour payment and advance history
labourAttendanceRoutes.get("/api/projects/:projectId/labours/:labourId/payment-history", async (context) => {
  const projectId = context.req.param("projectId");
  const labourId = context.req.param("labourId");
  await assertProjectAccess(context, projectId);
  const user = context.get("user") as AuthUser;

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients are not authorized to view labour history");
  }
  if (user.role === "SITE_SUPERVISOR") {
    const isAssigned = await checkUserProjectAssignment(context.env.DB, user.id, projectId, "SITE_SUPERVISOR");
    if (!isAssigned) {
      throw new ApiError(403, "FORBIDDEN", "You can only view labour history for assigned projects");
    }
  }

  const labour = await context.env.DB.prepare(
    "SELECT id, name, labour_type labourType, phone_number phoneNumber, daily_wage_paise dailyWagePaise, overtime_percentage overtimePercentage FROM labours WHERE id = ?"
  ).bind(labourId).first<any>();
  if (!labour) throw new ApiError(404, "LABOUR_NOT_FOUND", "Labourer not found");

  const project = await context.env.DB.prepare(
    "SELECT id, name, project_code projectCode FROM projects WHERE id = ?"
  ).bind(projectId).first<any>();

  // Payments
  const payments = await context.env.DB.prepare(`
    SELECT
      lp.id, lp.amount_paise amountPaise, lp.wage_settlement_paise wageSettlementPaise,
      lp.advance_paise advancePaise, lp.advance_recovered_paise advanceRecoveredPaise,
      lp.payment_date paymentDate, lp.payment_mode paymentMode, lp.funding_source fundingSource,
      lp.source_account_id sourceAccountId, fa.name sourceAccountName,
      lp.reference, lp.notes, lp.receipt_file_name receiptFileName,
      u.display_name recordedByName, lp.created_at createdAt
    FROM labour_payments lp
    LEFT JOIN financial_accounts fa ON fa.id = lp.source_account_id
    LEFT JOIN users u ON u.id = lp.recorded_by
    WHERE lp.project_id = ? AND lp.labour_id = ?
    ORDER BY lp.payment_date DESC, lp.created_at DESC
  `).bind(projectId, labourId).all<any>();

  // Advances
  const advances = await context.env.DB.prepare(`
    SELECT
      id, payment_id paymentId, original_amount_paise originalAmountPaise,
      recovered_amount_paise recoveredAmountPaise, remaining_amount_paise remainingAmountPaise,
      status, notes, created_at createdAt
    FROM labour_advances
    WHERE project_id = ? AND labour_id = ?
    ORDER BY created_at DESC
  `).bind(projectId, labourId).all<any>();

  // Recoveries
  const recoveries = await context.env.DB.prepare(`
    SELECT
      ar.id, ar.advance_id advanceId, ar.payment_id paymentId, ar.amount_paise amountPaise,
      ar.created_at createdAt, lp.payment_date paymentDate
    FROM labour_advance_recoveries ar
    JOIN labour_advances a ON a.id = ar.advance_id
    JOIN labour_payments lp ON lp.id = ar.payment_id
    WHERE a.project_id = ? AND a.labour_id = ?
    ORDER BY ar.created_at DESC
  `).bind(projectId, labourId).all<any>();

  // Earned summary
  const fineEnabled = await hasLabourFines(context.env.DB);
  const earned = await context.env.DB.prepare(`
    SELECT
      COALESCE(SUM(${labourNetWageSql(fineEnabled, "project_labour_attendance")}), 0) totalEarnedWagesPaise,
      COALESCE(SUM(base_wage_paise), 0) totalBaseWagesPaise,
      COALESCE(SUM(overtime_wage_paise), 0) totalOvertimeWagesPaise,
      COUNT(CASE WHEN attendance_session IN ('FULL_DAY', 'HALF_DAY_MORNING', 'HALF_DAY_AFTERNOON') THEN 1 END) totalSessions,
      COUNT(CASE WHEN attendance_session = 'HOLIDAY' THEN 1 END) totalHolidays
    FROM project_labour_attendance
    WHERE project_id = ? AND labour_id = ?
  `).bind(projectId, labourId).first<any>();

  const totalEarned = Number(earned?.totalEarnedWagesPaise || 0);
  const totalSettled = (payments.results ?? []).reduce((sum: number, p: any) => sum + Number(p.wageSettlementPaise || 0), 0);
  const totalOutstandingAdvance = (advances.results ?? []).filter((a: any) => a.status !== 'RECOVERED').reduce((sum: number, a: any) => sum + Number(a.remainingAmountPaise || 0), 0);
  const unsettledWages = Math.max(0, totalEarned - totalSettled);
  const netPayable = Math.max(0, unsettledWages - totalOutstandingAdvance);

  return context.json({
    labour,
    project,
    earnings: {
      totalEarnedWagesPaise: totalEarned,
      totalBaseWagesPaise: Number(earned?.totalBaseWagesPaise || 0),
      totalOvertimeWagesPaise: Number(earned?.totalOvertimeWagesPaise || 0),
      totalSessionsWorked: Number(earned?.totalSessions || 0),
      totalHolidays: Number(earned?.totalHolidays || 0),
    },
    balances: {
      totalSettledWagesPaise: totalSettled,
      unsettledWagesPaise: unsettledWages,
      outstandingAdvancePaise: totalOutstandingAdvance,
      netPayablePaise: netPayable,
      runningBalancePaise: totalEarned - (payments.results ?? []).reduce((sum, payment) => sum + Number(payment.amountPaise), 0),
    },
    payments: payments.results ?? [],
    advances: advances.results ?? [],
    recoveries: recoveries.results ?? [],
  });
});

// GET /api/labours/:labourId/payment-history - Consolidated cross-project labour payment history
labourAttendanceRoutes.get("/api/labours/:labourId/payment-history", async (context) => {
  const labourId = context.req.param("labourId");
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);

  if (user.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Unauthorized");
  }

  const labour = await context.env.DB.prepare(
    "SELECT id, name, labour_type labourType, phone_number phoneNumber, daily_wage_paise dailyWagePaise, overtime_percentage overtimePercentage FROM labours WHERE id = ?"
  ).bind(labourId).first<any>();
  if (!labour) throw new ApiError(404, "LABOUR_NOT_FOUND", "Labourer not found");

  let projectFilter = "";
  const bindings: any[] = [labourId];
  if (!isAdmin && user.role === "SITE_SUPERVISOR") {
    projectFilter = `
      AND lp.project_id IN (
        SELECT pea.project_id FROM project_employee_assignments pea
        JOIN employees e ON e.id = pea.employee_id
        WHERE e.user_id = ? AND pea.removed_at IS NULL
      )
    `;
    bindings.push(user.id);
  }

  const payments = await context.env.DB.prepare(`
    SELECT
      lp.id, lp.project_id projectId, p.name projectName, p.project_code projectCode,
      lp.amount_paise amountPaise, lp.wage_settlement_paise wageSettlementPaise,
      lp.advance_paise advancePaise, lp.advance_recovered_paise advanceRecoveredPaise,
      lp.payment_date paymentDate, lp.payment_mode paymentMode, lp.funding_source fundingSource,
      lp.reference, lp.notes, u.display_name recordedByName, lp.created_at createdAt
    FROM labour_payments lp
    JOIN projects p ON p.id = lp.project_id
    LEFT JOIN users u ON u.id = lp.recorded_by
    WHERE lp.labour_id = ? ${projectFilter}
    ORDER BY lp.payment_date DESC, lp.created_at DESC
  `).bind(...bindings).all<any>();

  return context.json({
    labour,
    payments: payments.results ?? [],
  });
});

// Validate the inputs to the existing wage and advance calculation inside the payment batch.
const labourSettlementUnchanged = `
  (SELECT COALESCE(SUM(total_wage_paise), 0) FROM project_labour_attendance WHERE labour_id=? AND project_id=?) = ?
  AND (SELECT COALESCE(SUM(wage_settlement_paise), 0) FROM labour_payments WHERE labour_id=? AND project_id=?) = ?
  AND (SELECT COALESCE(SUM(remaining_amount_paise), 0) FROM labour_advances
    WHERE labour_id=? AND project_id=? AND status != 'RECOVERED') = ?
`;

function assertLabourWageConfirmation(provided: string, current: string) {
  if (provided !== current) {
    throw new ApiError(409, "LABOUR_WAGE_CONFIRMATION_CHANGED", "Outstanding wages changed. Review the payment again.");
  }
}

function recordExternalLabourExpense(db: D1Database, paymentId: string) {
  return db.prepare(`INSERT INTO expenses (id,project_id,category,description,amount_paise,amount_paid_paise,
    payment_status,expense_date,payee_name,reference,payment_method,notes,receipt_r2_key,receipt_file_name,created_by)
    SELECT p.id,p.project_id,CASE WHEN p.advance_paise>0 THEN 'Labour Advance' ELSE 'LABOUR' END,
      CASE WHEN p.advance_paise>0 THEN 'Labour advance' ELSE 'Labour wage payment' END,
      p.amount_paise,p.amount_paise,'PAID',p.payment_date,l.name,p.reference,p.payment_mode,p.notes,
      p.receipt_r2_key,p.receipt_file_name,p.recorded_by
    FROM labour_payments p JOIN labours l ON l.id=p.labour_id WHERE p.id=? AND p.amount_paise>0`).bind(paymentId);
}

async function planOrRecordCombinedLabourPayment(
  context: Context<AppBindings>,
  input: z.infer<typeof labourPaymentSchema>,
  user: AuthUser,
  reviewProjectId?: string,
  settlementProjectId?: string,
  receipt?: LabourPaymentReceipt,
) {
  const db = context.env.DB;
  const isAdmin = isAdministrativeRole(user.role);
  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
  if (!expenseOnly) requireOperationalWalletActor(user, walletMode.canonical);
  const commonWallet = !expenseOnly && walletMode.company;
  const companyFunding = isAdmin && !walletMode.common;
  const fundingSource = expenseOnly ? "EXTERNAL" : commonWallet ? "FINANCIAL_ACCOUNT" : input.fundingSource;
  if (!reviewProjectId) {
    const existingIdempotency = await db.prepare("SELECT 1 FROM idempotency_records WHERE key=? LIMIT 1").bind(input.idempotencyKey).first();
    if (existingIdempotency) throw new ApiError(409, "PAYMENT_CONFLICT", "Payment with this idempotency key was already recorded or retried");
  }
  const scopeProjectId = reviewProjectId ?? settlementProjectId;
  const allProjects = !scopeProjectId || scopeProjectId.toUpperCase() === "ALL";
  const projects = (await getLabourRecordProjects(db, user, input.labourId))
    .filter(project => project.payable && (allProjects || (project.active && project.id === scopeProjectId)));
  if (projects.length === 0) throw new ApiError(403, "PROJECT_ACCESS_REQUIRED", "No authorized projects are available for this payment");
  const projectIds = projects.map((row) => row.id);
  const ph = projectIds.map(() => "?").join(",");

  const labour = (await db.prepare("SELECT id,name FROM labours WHERE id=?").bind(input.labourId)
    .first<{ id: string; name: string }>())!;

  if (input.paymentKind === "ADVANCE") {
    throw new ApiError(422, "INVALID_PROJECT_ALLOCATION", "Select a project to record a project-specific advance.");
  }
  const daily = await hasLabourWageAllocations(db);
  if (reviewProjectId && !daily) throw new ApiError(503, "DAILY_SETTLEMENT_REQUIRED", "Date-wise wage settlement is unavailable.");
  const quote = daily ? await readLabourWageQuote(db, input.labourId, projectIds, input.paymentDate) : null;
  const workerFeature = await hasWorkerAdvances(db);
  const scopedAdvances = workerFeature && await hasScopedWorkerAdvances(db);
  const workerVisible = workerFeature && (isAdmin || scopedAdvances);
  const workerActor = isAdmin ? undefined : user.id;
  const workerAdvances = workerVisible ? await readWorkerAdvances(db, input.labourId, input.paymentDate, scopedAdvances, workerActor) : [];
  const workerSources = workerAdvances.map(row => ({
    ...row, projectIds: row.projectScope ? new Set<string>(JSON.parse(row.projectScope)) : null,
  }));
  const workerSourcesByProject = new Map<string, Map<string, number>>();
  const [earnedRows, settledRows, advanceRows] = await Promise.all([
    db.prepare(`SELECT project_id projectId, COALESCE(SUM(total_wage_paise),0) total FROM project_labour_attendance WHERE labour_id=? AND project_id IN (${ph}) GROUP BY project_id`).bind(input.labourId, ...projectIds).all<any>(),
    db.prepare(`SELECT project_id projectId, COALESCE(SUM(wage_settlement_paise),0) total FROM labour_payments WHERE labour_id=? AND project_id IN (${ph}) GROUP BY project_id`).bind(input.labourId, ...projectIds).all<any>(),
    db.prepare(`SELECT id, project_id projectId, remaining_amount_paise remaining, recovered_amount_paise recovered, (SELECT payment_date FROM labour_payments p WHERE p.id=labour_advances.payment_id) paymentDate FROM labour_advances WHERE labour_id=? AND project_id IN (${ph}) AND status!='RECOVERED' ORDER BY created_at`).bind(input.labourId, ...projectIds).all<any>(),
  ]);
  const earned = new Map((earnedRows.results ?? []).map((row) => [String(row.projectId), Number(row.total ?? 0)]));
  const settled = new Map((settledRows.results ?? []).map((row) => [String(row.projectId), Number(row.total ?? 0)]));
  const advancesByProject = new Map<string, any[]>();
  for (const row of advanceRows.results ?? []) {
    const list = advancesByProject.get(String(row.projectId)) ?? [];
    list.push(row);
    advancesByProject.set(String(row.projectId), list);
  }
  const allocations: Array<{ projectId: string; amountPaise: number; wageSettlementPaise: number; advancePaise: number; advanceRecoveredPaise: number; advances: any[]; workerOffset?: number }> = [];
  const projectStates = projects.map((project) => {
    const unsettled = quote ? quote.due.get(project.id) ?? 0
      : Math.max(0, (earned.get(project.id) ?? 0) - (settled.get(project.id) ?? 0));
    const allAdvances = advancesByProject.get(project.id) ?? [];
    const advances = daily ? allAdvances.filter(advance => advance.paymentDate <= input.paymentDate) : allAdvances;
    const remainingAdvance = advances.reduce((sum, row) => sum + Number(row.remaining ?? 0), 0);
    const recoverable = Math.min(unsettled, remainingAdvance);
    return { projectId: project.id, unsettled, advances, recoverable, net: unsettled - recoverable };
  });
  let remainingCash = input.amountPaise;
  let totalNetPayable = 0;
  for (const state of projectStates) totalNetPayable += state.net;
  if (!quote && input.projectAllocations.length > 0) {
    const seen = new Set<string>();
    let requestedTotal = 0;
    for (const requested of input.projectAllocations) {
      if (seen.has(requested.projectId)) {
        throw new ApiError(422, "INVALID_PROJECT_ALLOCATION", "Each project may appear only once in the wage breakdown");
      }
      seen.add(requested.projectId);
      const state = projectStates.find((candidate) => candidate.projectId === requested.projectId);
      if (!state) throw new ApiError(403, "PROJECT_ACCESS_REQUIRED", "One or more selected projects are not authorized");
      if (requested.amountPaise > state.net) {
        throw new ApiError(422, "INVALID_PROJECT_ALLOCATION", `Payment cannot exceed outstanding wages for project ${requested.projectId}`);
      }
      requestedTotal += requested.amountPaise;
      if (requested.amountPaise > 0) {
        allocations.push({
          projectId: state.projectId,
          amountPaise: requested.amountPaise,
          wageSettlementPaise: requested.amountPaise + state.recoverable,
          advancePaise: 0,
          advanceRecoveredPaise: state.recoverable,
          advances: state.advances,
        });
      }
    }
    if (requestedTotal !== input.amountPaise) {
      throw new ApiError(422, "ALLOCATION_TOTAL_MISMATCH", "Project payment amounts must equal the total payment amount");
    }
    remainingCash = 0;
  } else if (quote) {
    const states = new Map(projectStates.map(state => [state.projectId, state]));
    const offsets = new Map(projectStates.map(state => [state.projectId, state.recoverable]));
    const workerOffsets = new Map<string, number>();
    const cashByProject = new Map<string, number>();
    // Apply project advances first, then the worker pool across the oldest eligible earnings.
    for (const row of quote.eligible) {
      const due = row.earnings - row.settled;
      const local = Math.min(due, offsets.get(row.projectId) ?? 0);
      offsets.set(row.projectId, (offsets.get(row.projectId) ?? 0) - local);
      let remaining = due - local;
      for (const source of workerSources) {
        if (remaining === 0) break;
        if (source.projectIds && !source.projectIds.has(row.projectId)) continue;
        const applied = Math.min(remaining, source.remaining);
        if (applied === 0) continue;
        const sources = workerSourcesByProject.get(row.projectId) ?? new Map<string, number>();
        sources.set(source.id, (sources.get(source.id) ?? 0) + applied);
        workerSourcesByProject.set(row.projectId, sources);
        source.remaining -= applied;
        remaining -= applied;
      }
      workerOffsets.set(row.projectId, (workerOffsets.get(row.projectId) ?? 0) + due - local - remaining);
      const cash = Math.min(remainingCash, remaining);
      if (cash > 0) cashByProject.set(row.projectId, (cashByProject.get(row.projectId) ?? 0) + cash);
      remainingCash -= cash;
    }
    for (const [projectId, state] of states) {
      const worker = workerOffsets.get(projectId) ?? 0;
      const cash = cashByProject.get(projectId) ?? 0;
      state.net -= worker;
      totalNetPayable -= worker;
      const offset = state.recoverable + worker;
      if (cash > 0 || (workerFeature && offset > 0)) allocations.push({ projectId, amountPaise: cash,
        wageSettlementPaise: cash + offset, advancePaise: 0, advanceRecoveredPaise: offset, advances: state.advances, workerOffset: worker });
    }
  } else {
    for (const state of projectStates) {
      const cash = Math.min(remainingCash, state.net);
      if (cash > 0) {
        allocations.push({ projectId: state.projectId, amountPaise: cash, wageSettlementPaise: cash + state.recoverable, advancePaise: 0, advanceRecoveredPaise: state.recoverable, advances: state.advances });
        remainingCash -= cash;
      }
    }
  }
  if (quote && input.projectAllocations.length) {
    const requested = new Map(input.projectAllocations.map(item => [item.projectId, item.amountPaise]));
    const planned = new Map(allocations.map(item => [item.projectId, item.amountPaise]));
    if (requested.size !== input.projectAllocations.length
      || [...requested].some(([projectId, amount]) => !projectIds.includes(projectId) || amount !== (planned.get(projectId) ?? 0))
      || allocations.some(item => item.amountPaise > 0 && !requested.has(item.projectId))) {
      throw new ApiError(422, "INVALID_PROJECT_ALLOCATION", "Combined payments settle the oldest eligible attendance first.");
    }
  }
  if (remainingCash > 0) {
    if (quote?.blocked.size) throw unresolvedLabourWages();
    throw labourWagePaymentExceedsPayable(input.amountPaise, totalNetPayable);
  }
  const advanceOffsetPaise = allocations.reduce((sum, row) => sum + row.advanceRecoveredPaise, 0);
  const canSettleWithoutCash = workerFeature && totalNetPayable === 0 && advanceOffsetPaise > 0;
  if (!reviewProjectId && (input.amountPaise === 0 && !canSettleWithoutCash || allocations.some(item => item.workerOffset || !item.amountPaise) && workerFeature && !input.confirmationToken)) {
    throw new ApiError(422, "LABOUR_SETTLEMENT_CONFIRMATION_REQUIRED", "Review and confirm the advance allocation before settling wages.");
  }
  if (scopeProjectId && scopeProjectId !== "ALL" && quote?.blocked.has(scopeProjectId) && !reviewProjectId) throw unresolvedLabourWages();
  if (reviewProjectId && quote) {
    const fineEnabled = await hasLabourFines(db);
    const cutoffBalance = await db.prepare(`
      WITH earned AS (SELECT COALESCE(SUM(${labourNetWageSql(fineEnabled, "project_labour_attendance")}),0) AS wages FROM project_labour_attendance
        WHERE labour_id=? AND project_id IN (${ph}) AND attendance_date<=?),
      paid AS (SELECT COALESCE(SUM(amount_paise-advance_paise),0) AS wages, COALESCE(SUM(advance_paise),0) AS advances
        FROM labour_payments WHERE labour_id=? AND project_id IN (${ph}) AND payment_date<=?),
      breakdown AS (
        SELECT COALESCE(SUM(a.total_wage_paise),0) AS gross,
          ${fineEnabled ? "COALESCE(SUM(a.total_wage_paise-s.earnings_paise),0)" : "0"} AS fine,
          ${fineEnabled ? "COALESCE(SUM(CASE WHEN f.recorded_paise>COALESCE(f.approved_paise,0) THEN f.recorded_paise-COALESCE(f.approved_paise,0) ELSE 0 END),0)" : "0"} AS pending
        FROM project_labour_attendance a
        ${fineEnabled ? "JOIN labour_attendance_wage_settlement s ON s.id=a.id LEFT JOIN labour_fine_eligibility f ON f.attendance_id=a.id" : ""}
        WHERE a.labour_id=? AND a.project_id IN (${ph}) AND a.attendance_date<=?
      )
      SELECT earned.wages AS earnedPaise,paid.wages AS wagesPaidPaise,paid.advances AS advancesPaidPaise,
        breakdown.gross AS grossEarnedPaise,breakdown.fine AS fineDeductionPaise,breakdown.pending AS pendingFinePaise
        FROM earned,paid,breakdown
    `).bind(labour.id, ...projectIds, input.paymentDate, labour.id, ...projectIds, input.paymentDate,
      labour.id, ...projectIds, input.paymentDate)
      .first<{ earnedPaise: number; wagesPaidPaise: number; advancesPaidPaise: number; grossEarnedPaise: number; fineDeductionPaise: number; pendingFinePaise: number }>();
    const earnedPaise = cutoffBalance?.earnedPaise ?? 0;
    const wagesPaidPaise = cutoffBalance?.wagesPaidPaise ?? 0;
    const showOwnCash = allProjects && !isAdmin && scopedAdvances;
    const showAllCash = allProjects && isAdmin;
    const workerBalance = workerFeature ? await db.prepare(`
      WITH cash AS (
        SELECT a.id,a.amount_paise FROM labour_worker_advances a WHERE a.labour_id=? AND a.payment_date<=?
          AND (${showOwnCash ? ownWorkerAdvanceCashSql() : showAllCash ? "1" : "0"})
      )
      SELECT (SELECT COALESCE(SUM(amount_paise),0) FROM cash) AS paid,
        (SELECT COALESCE(SUM(r.amount_paise),0) FROM labour_worker_advance_allocations r
          JOIN labour_payments p ON p.id=r.payment_id WHERE p.labour_id=? AND p.project_id IN (${ph})
          AND p.payment_date<=? AND r.advance_id NOT IN (SELECT id FROM cash)) AS attributed
    `).bind(labour.id, input.paymentDate, ...(showOwnCash ? [user.id, JSON.stringify(projectIds)] : []),
      labour.id, ...projectIds, input.paymentDate).first<{ paid: number; attributed: number }>() : null;
    const advancesPaidPaise = (cutoffBalance?.advancesPaidPaise ?? 0) + (workerBalance?.paid ?? 0);
    const confirmation = input.amountPaise || canSettleWithoutCash
      ? await labourWagePaymentConfirmation(quote, user.id, labour.id, input.paymentDate, allocations)
      : { datesToLock: [] };
    return context.json({
      runningBalancePaise: earnedPaise - wagesPaidPaise - advancesPaidPaise - (workerBalance?.attributed ?? 0),
      earnedPaise, wagesPaidPaise, advancesPaidPaise,
      grossEarnedPaise: cutoffBalance?.grossEarnedPaise ?? earnedPaise,
      fineDeductionPaise: cutoffBalance?.fineDeductionPaise ?? 0,
      pendingFinePaise: cutoffBalance?.pendingFinePaise ?? 0,
      netPayablePaise: totalNetPayable,
      remainingPayablePaise: totalNetPayable - input.amountPaise,
      advanceOffsetPaise, canSettleWithoutCash,
      projects: projectStates.map(state => {
        const portion = allocations.find(item => item.projectId === state.projectId);
        return {
          projectId: state.projectId, name: projects.find(project => project.id === state.projectId)!.name,
          netPayablePaise: state.net, paymentPaise: portion?.amountPaise ?? 0,
          advanceOffsetPaise: portion?.advanceRecoveredPaise ?? 0,
          requiresReconciliation: quote.blocked.has(state.projectId),
        };
      }).filter(project => project.netPayablePaise > 0 || project.advanceOffsetPaise > 0 || project.requiresReconciliation),
      ...confirmation,
    } satisfies LabourWagePaymentReview);
  }
  if (quote && input.confirmationToken) {
    const { token } = await labourWagePaymentConfirmation(quote, user.id, labour.id, input.paymentDate, allocations);
    assertLabourWageConfirmation(input.confirmationToken, token);
  }
  if (allocations.length === 0) throw new ApiError(400, "NO_OUTSTANDING_WAGES", "Labour has no outstanding wages payable");

  const accounts = expenseOnly || input.amountPaise === 0 ? [] : commonWallet
    ? [await requireCompanyWalletFunds(db, input.amountPaise)]
    : fundingSource === "SUPERVISOR_PERSONAL" ? [] : (await db.prepare(`
        SELECT id, available_paise availablePaise FROM financial_accounts
        WHERE holder_type=? AND available_paise > 0 ${companyFunding ? "AND id <> 'company-funds'" : "AND holder_employee_id=?"}
        ORDER BY available_paise DESC, project_id, id
      `).bind(companyFunding ? "COMPANY" : "EMPLOYEE", ...(companyFunding ? [] : [user.employeeId ?? ""]))
      .all<{ id: string; availablePaise: number }>()).results ?? [];
  const available = accounts.reduce((sum, row) => sum + Number(row.availablePaise ?? 0), 0);
  if (!expenseOnly && available < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_FUNDS", `Available vault balance is ${formatCurrencyInr(available)}, but payment requires ${formatCurrencyInr(input.amountPaise)}`);

  const paymentReference = input.reference || `LAB-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const paymentIdByProject = new Map<string, string>();
  const accountDebits: Array<{ account: { id: string; availablePaise: number }; amountPaise: number; projectId: string }> = [];
  let accountIndex = 0;
  let accountRemaining = Number(accounts[0]?.availablePaise ?? 0);
  for (const allocation of allocations) {
    let outstanding = expenseOnly ? 0 : allocation.amountPaise;
    while (outstanding > 0) {
      while (accountIndex < accounts.length && accountRemaining <= 0) {
        accountIndex++;
        accountRemaining = Number(accounts[accountIndex]?.availablePaise ?? 0);
      }
      const account = accounts[accountIndex];
      if (!account) throw new ApiError(409, "INSUFFICIENT_FUNDS", "Insufficient available vault balance");
      const debit = Math.min(outstanding, accountRemaining);
      accountDebits.push({ account, amountPaise: debit, projectId: allocation.projectId });
      accountRemaining -= debit;
      outstanding -= debit;
    }
    paymentIdByProject.set(allocation.projectId, crypto.randomUUID());
  }

  const statements: D1PreparedStatement[] = [
    ...(quote ? [quote.assertUnchanged] : []),
    ...(workerVisible ? [db.prepare(`
      INSERT INTO labour_worker_advance_allocations (advance_id,payment_id,amount_paise)
      SELECT '','',0 WHERE (SELECT json_group_array(json_array(id,remaining,projectScope))
        FROM (${workerAdvanceBalancesSql(scopedAdvances, Boolean(workerActor))}))<>?
    `).bind(labour.id, input.paymentDate, ...(workerActor ? [workerActor] : []),
      JSON.stringify(workerAdvances.map(row => [row.id, row.remaining, row.projectScope])))] : []),
    db.prepare("INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'LABOUR_PAYMENT_COMBINED', ?, ?)").bind(input.idempotencyKey, user.id, paymentReference),
  ];
  const accountIds = [...new Set(accountDebits.map((row) => row.account.id))];
  if (accountIds.length > 0) {
    const accountPh = accountIds.map(() => "?").join(",");
    const accountTotals = new Map<string, number>();
    for (const debit of accountDebits) accountTotals.set(debit.account.id, (accountTotals.get(debit.account.id) ?? 0) + debit.amountPaise);
    const debitCase = [...accountTotals.entries()].reduce((sql, [accountId, amountPaise]) => `${sql} WHEN ? THEN ?`, "CASE id") + " ELSE 0 END";
    const debitBindings = [...accountTotals.entries()].flatMap(([accountId, amountPaise]) => [accountId, amountPaise]);
    statements.push(db.prepare(`UPDATE financial_accounts
      SET available_paise=available_paise-(${debitCase}), updated_at=CURRENT_TIMESTAMP
      WHERE id IN (${accountPh}) AND (
        SELECT COUNT(*) FROM financial_accounts WHERE id IN (${accountPh}) AND available_paise >= (${debitCase})
      ) = ?`).bind(...debitBindings, ...accountIds, ...accountIds, ...debitBindings, accountIds.length));
  }
  for (const [index, debit] of accountDebits.entries()) {
    statements.push(db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by) VALUES (?, ?, ?, 'LABOUR_PAYMENT', 'DEBIT', ${index === 0 ? 'CASE WHEN changes() = ? THEN ? END' : '?'}, 'LABOUR_PAYMENT', ?, ?, ?)`).bind(crypto.randomUUID(), debit.projectId, debit.account.id, ...(index === 0 ? [accountIds.length] : []), debit.amountPaise, paymentIdByProject.get(debit.projectId), `Labour wage payment to ${labour.name}`, user.id));
  }
  for (const allocation of allocations) {
    const paymentId = paymentIdByProject.get(allocation.projectId)!;
    const source = accountDebits.find((row) => row.projectId === allocation.projectId)?.account ?? null;
    statements.push(db.prepare(`INSERT INTO labour_payments (id, labour_id, project_id, funding_source, source_account_id, amount_paise, wage_settlement_paise, advance_paise, advance_recovered_paise, payment_date, payment_mode, reference, notes, recorded_by, idempotency_key,
      receipt_r2_key,receipt_file_name,receipt_content_type,receipt_size_bytes) VALUES (?, ?, ?, ?, ?, CASE WHEN ${labourSettlementUnchanged} THEN ? END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(paymentId, labour.id, allocation.projectId, fundingSource, source?.id ?? null,
      labour.id, allocation.projectId, earned.get(allocation.projectId) ?? 0,
      labour.id, allocation.projectId, settled.get(allocation.projectId) ?? 0,
      labour.id, allocation.projectId, (advancesByProject.get(allocation.projectId) ?? []).reduce((sum, advance) => sum + Number(advance.remaining), 0),
      allocation.amountPaise, allocation.wageSettlementPaise, allocation.advancePaise, allocation.advanceRecoveredPaise, input.paymentDate, input.paymentMode, paymentReference, input.notes, user.id, `${input.idempotencyKey}:${allocation.projectId}`,
      receipt?.r2Key ?? null, receipt?.fileName ?? null, receipt?.contentType ?? null, receipt?.sizeBytes ?? null));
    if (expenseOnly) statements.push(recordExternalLabourExpense(db, paymentId));
    if (quote && allocation.wageSettlementPaise > 0) statements.push(quote.allocate(paymentId, allocation.projectId,
      allocation.wageSettlementPaise - allocation.advanceRecoveredPaise, allocation.advanceRecoveredPaise));
    let remainingToRecover = allocation.advanceRecoveredPaise - (allocation.workerOffset ?? 0);
    for (const advance of allocation.advances) {
      if (remainingToRecover <= 0) break;
      const recover = Math.min(Number(advance.remaining), remainingToRecover);
      statements.push(db.prepare("UPDATE labour_advances SET recovered_amount_paise=recovered_amount_paise+?, remaining_amount_paise=remaining_amount_paise-?, status=CASE WHEN remaining_amount_paise-?=0 THEN 'RECOVERED' ELSE 'PARTIALLY_RECOVERED' END, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(recover, recover, recover, advance.id));
      statements.push(db.prepare("INSERT INTO labour_advance_recoveries (id, advance_id, payment_id, amount_paise) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), advance.id, paymentId, recover));
      remainingToRecover -= recover;
    }
    for (const [advanceId, recovered] of workerSourcesByProject.get(allocation.projectId) ?? []) {
      statements.push(db.prepare("INSERT INTO labour_worker_advance_allocations (advance_id,payment_id,amount_paise) VALUES (?,?,?)")
        .bind(advanceId, paymentId, recovered));
    }
    if (allocation.advancePaise > 0) statements.push(db.prepare("INSERT INTO labour_advances (id, labour_id, project_id, payment_id, original_amount_paise, recovered_amount_paise, remaining_amount_paise, status, notes, created_by) VALUES (?, ?, ?, ?, ?, 0, ?, 'OPEN', ?, ?)").bind(crypto.randomUUID(), labour.id, allocation.projectId, paymentId, allocation.advancePaise, allocation.advancePaise, `Advance payment to ${labour.name}`, user.id));
    statements.push(db.prepare("INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'LABOUR_PAYMENT_RECORDED', 'LABOUR_PAYMENT', ?, ?)").bind(crypto.randomUUID(), allocation.projectId, user.id, paymentId, `Combined labour payment ${paymentReference} to ${labour.name}`));
  }
  try {
    await db.batch(statements);
  } catch (error: any) {
    if (/LABOUR_FINE_SETTLEMENT_CHANGED/i.test(String(error))) throw new ApiError(409, "LABOUR_FINE_SETTLEMENT_CHANGED", "Review the fine and choose an eligible payment date.");
    throw new ApiError(409, "PAYMENT_CONFLICT", error?.message?.includes("UNIQUE") ? "Payment with this idempotency key was already recorded" : "Combined labour payment could not be settled atomically");
  }
  const settlements = allocations.map(allocation => ({
    projectId: allocation.projectId, paymentId: paymentIdByProject.get(allocation.projectId), amountPaise: allocation.amountPaise,
    wageSettlementPaise: allocation.wageSettlementPaise, advancePaise: allocation.advancePaise,
    advanceRecoveredPaise: allocation.advanceRecoveredPaise,
  }));
  const single = settlementProjectId && !allProjects ? settlements[0] : undefined;
  return context.json({
    payment: { ...single, id: single?.paymentId ?? paymentReference, reference: paymentReference, labourId: labour.id,
      labourName: labour.name, projectId: settlementProjectId ?? "ALL", amountPaise: input.amountPaise,
      paymentDate: input.paymentDate, paymentMode: input.paymentMode,
      sourceAccountId: single ? accountDebits[0]?.account.id ?? null : undefined },
    settlements,
  }, 201);
}

async function assertLabourPaymentAccess(context: Context<AppBindings>, projectId: string, user: AuthUser) {
  const isAll = projectId.toUpperCase() === "ALL";
  if (!isAll) await assertProjectAccess(context, projectId);
  const isAdmin = isAdministrativeRole(user.role);
  const isAuthorized =
    isAdmin ||
    user.role === "ACCOUNTS" ||
    user.role === "CIVIL_ENGINEER" ||
    user.role === "SITE_SUPERVISOR" ||
    user.permissions.includes("payments.create");

  if (!isAuthorized || user.role === "CLIENT") {
    throw new ApiError(403, "PAYMENT_FORBIDDEN", "Unauthorized to record labour payments");
  }

  if (user.role === "SITE_SUPERVISOR" && !isAll) {
    const isAssigned = await checkUserProjectAssignment(context.env.DB, user.id, projectId, "SITE_SUPERVISOR");
    if (!isAssigned) {
      throw new ApiError(403, "PAYMENT_FORBIDDEN", "You can only record payments for projects assigned to you");
    }
  }
}

labourAttendanceRoutes.get("/api/projects/:projectId/labour-payments/quote", async context => {
  const projectId = context.req.param("projectId");
  const user = context.get("user");
  await assertLabourPaymentAccess(context, projectId, user);
  context.header("Cache-Control", "private, no-store");
  const input = z.object({
    labourId: z.string().min(1),
    paymentDate: z.iso.date(),
    amountPaise: z.coerce.number().int().safe().nonnegative().default(0),
  }).safeParse(context.req.query());
  if (!input.success) throw new ApiError(422, "INVALID_WAGE_QUOTE", "Enter a valid payment date and amount.");
  if (input.data.paymentDate > getTodayIso()) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  const payment = {
    ...input.data, paymentKind: "WAGE" as const, paymentMode: "CASH" as const,
    fundingSource: "FINANCIAL_ACCOUNT" as const, reference: "", notes: "", projectAllocations: [], idempotencyKey: "",
  };
  return planOrRecordCombinedLabourPayment(context, payment, user, projectId);
});

// POST /api/projects/:projectId/labour-payments
labourAttendanceRoutes.post("/api/projects/:projectId/labour-payments", async (context) => {
  const projectId = context.req.param("projectId");
  const isAll = projectId.toUpperCase() === "ALL";
  const user = context.get("user") as AuthUser;
  await assertLabourPaymentAccess(context, projectId, user);
  const isAdmin = isAdministrativeRole(user.role);
  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
  if (!expenseOnly) requireOperationalWalletActor(user, walletMode.canonical);
  const commonWallet = !expenseOnly && walletMode.company;
  const custodyOnly = !expenseOnly && walletMode.common && !commonWallet;

  let input: any;
  let receiptFile: File | null = null;
  const contentType = context.req.header("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await context.req.formData();
    input = {
      labourId: String(form.get("labourId") || ""),
      amountPaise: Number(form.get("amountPaise") || 0),
      paymentDate: String(form.get("paymentDate") || ""),
      paymentMode: String(form.get("paymentMode") || "CASH"),
      fundingSource: String(form.get("fundingSource") || "FINANCIAL_ACCOUNT"),
      sourceAccountId: form.get("sourceAccountId") ? String(form.get("sourceAccountId")) : null,
      reference: String(form.get("reference") || ""),
      notes: String(form.get("notes") || ""),
      paymentKind: form.get("paymentKind") || undefined,
      confirmationToken: form.get("confirmationToken") || undefined,
      idempotencyKey: String(form.get("idempotencyKey") || ""),
    };
    const file = form.get("receipt");
    if (file instanceof File && file.size > 0) {
      receiptFile = file;
    }
  } else {
    input = await parseJson(context, labourPaymentSchema);
  }
  const request = labourPaymentSchema.parse(input);
  const parsed = { ...request, fundingSource: expenseOnly ? "EXTERNAL" : request.fundingSource };
  if (parsed.paymentDate > getTodayIso()) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  if (!expenseOnly && walletMode.common && (!walletMode.canonical || walletMode.company)) parsed.fundingSource = "FINANCIAL_ACCOUNT";

  const workerFeature = await hasWorkerAdvances(context.env.DB);
  if (parsed.amountPaise === 0 && (!workerFeature || parsed.paymentKind !== "WAGE" || !parsed.confirmationToken)) {
    throw new ApiError(422, "INVALID_PAYMENT_AMOUNT", "Enter a positive payment or confirm an eligible advance-only settlement.");
  }
  const workerAdvance = workerFeature && (walletMode.canonical && !expenseOnly ? walletMode.company : isAdmin) && (isAll || commonWallet) && parsed.paymentKind === "ADVANCE";
  const scopedEmployeeAdvance = !expenseOnly && isAll && (walletMode.canonical ? !walletMode.company : !isAdmin) && parsed.paymentKind === "ADVANCE"
    && await hasScopedWorkerAdvances(context.env.DB);
  let employeeAdvanceFunding: { employeeId: string; projectIds: string[] } | undefined;
  if (scopedEmployeeAdvance) {
    if (!user.employeeId) throw new ApiError(403, "PAYMENT_FORBIDDEN", "An Employee Wallet is required.");
    const projects = (await getLabourRecordProjects(context.env.DB, user, parsed.labourId))
      .filter(project => project.payable && project.active);
    if (!projects.length) throw new ApiError(403, "PROJECT_ACCESS_REQUIRED", "The labourer must be assigned to one of your payable projects.");
    employeeAdvanceFunding = { employeeId: user.employeeId, projectIds: projects.map(project => project.id) };
  }
  if (expenseOnly && isAll && !isAdmin && parsed.paymentKind === "ADVANCE") {
    throw new ApiError(422,"PROJECT_REQUIRED","Select an assigned project to record an advance.");
  }
  const reviewedSettlement = workerFeature && parsed.paymentKind === "WAGE"
    && (isAll || commonWallet || parsed.amountPaise === 0 || parsed.confirmationToken && custodyOnly);
  if (workerAdvance || employeeAdvanceFunding || reviewedSettlement) {
    let receipt: LabourPaymentReceipt | undefined;
    if (receiptFile) {
      const scope = workerAdvance || employeeAdvanceFunding ? "labour-advances" : `projects/${projectId}/labour-payments`;
      const upload = await prepareR2Upload(context.env.IMAGES, receiptFile, `${scope}/${crypto.randomUUID()}`);
      await context.env.DOCUMENTS.put(upload.r2Key, upload.body, {
        httpMetadata: { contentType: upload.contentType },
        customMetadata: { ownerId: user.id },
      });
      receipt = upload;
    }
    try {
      if (workerAdvance || employeeAdvanceFunding) {
        const funding = expenseOnly ? "EXTERNAL" : employeeAdvanceFunding ?? (commonWallet ? "COMPANY" : "LEGACY_COMPANY");
        return context.json({ payment: await postWorkerAdvance(context.env.DB, request, user.id, funding, receipt) }, 201);
      }
      return await planOrRecordCombinedLabourPayment(context, request, user, undefined, projectId, receipt);
    } catch (error) {
      if (receipt) await context.env.DOCUMENTS.delete(receipt.r2Key).catch(() => {});
      throw error;
    }
  }

  if (isAll) {
    return planOrRecordCombinedLabourPayment(context, request, user);
  }

  // If Admin or Accounts is recording the payment, enforce Company/Admin Wallet funding
  if (!expenseOnly && (isAdmin || user.role === "ACCOUNTS")) {
    parsed.fundingSource = "FINANCIAL_ACCOUNT";
  }

  if (parsed.idempotencyKey) {
    const existing = await context.env.DB.prepare(
      "SELECT 1 FROM idempotency_records WHERE key = ?"
    ).bind(parsed.idempotencyKey).first();
    if (existing) {
      throw new ApiError(409, "PAYMENT_CONFLICT", "Payment with this idempotency key was already recorded or retried");
    }
  }

  // 1. Verify labour exists and assigned to this project
  const labour = await context.env.DB.prepare(`
    SELECT l.id, l.name, l.daily_wage_paise dailyWagePaise, l.overtime_percentage overtimePercentage
    FROM labours l
    JOIN labour_project_assignments lpa ON lpa.labour_id = l.id
    WHERE l.id = ? AND lpa.project_id = ? AND lpa.is_active = 1
  `).bind(parsed.labourId, projectId).first<any>();

  if (!labour) {
    throw new ApiError(404, "LABOUR_NOT_FOUND", "Labourer is not assigned to this project");
  }

  const daily = await hasLabourWageAllocations(context.env.DB);
  const advanceOnly = parsed.paymentKind === "ADVANCE";
  const quote = daily && !advanceOnly
    ? await readLabourWageQuote(context.env.DB, labour.id, [projectId], parsed.paymentDate) : null;
  if (quote?.blocked.has(projectId)) throw unresolvedLabourWages();

  // 2. Calculate current project balances for this labourer
  const earnedRow = await context.env.DB.prepare(`
    SELECT COALESCE(SUM(total_wage_paise), 0) AS totalEarned
    FROM project_labour_attendance
    WHERE project_id = ? AND labour_id = ?
  `).bind(projectId, labour.id).first<any>();
  const totalEarned = Number(earnedRow?.totalEarned ?? 0);

  const settledRow = await context.env.DB.prepare(`
    SELECT COALESCE(SUM(wage_settlement_paise), 0) AS totalSettled, COALESCE(SUM(amount_paise), 0) AS totalCash
    FROM labour_payments
    WHERE project_id = ? AND labour_id = ?
  `).bind(projectId, labour.id).first<any>();
  const totalSettled = Number(settledRow?.totalSettled ?? 0);

  const unsettledWages = quote ? quote.due.get(projectId) ?? 0 : Math.max(0, totalEarned - totalSettled);

  // Outstanding advances
  const openAdvances = await context.env.DB.prepare(`
    SELECT id, remaining_amount_paise, recovered_amount_paise, original_amount_paise,
      (SELECT payment_date FROM labour_payments p WHERE p.id=labour_advances.payment_id) AS paymentDate
    FROM labour_advances
    WHERE project_id = ? AND labour_id = ? AND status != 'RECOVERED'
    ORDER BY created_at ASC
  `).bind(projectId, labour.id).all<any>();
  const openAdvanceList = openAdvances.results ?? [];
  const totalRemainingAdvance = openAdvanceList.reduce((sum: number, a: any) => sum + Number(a.remaining_amount_paise), 0);

  const eligibleAdvances = daily ? openAdvanceList.filter(advance => advance.paymentDate <= parsed.paymentDate) : openAdvanceList;
  const eligibleAdvancePaise = eligibleAdvances.reduce((sum: number, advance: any) => sum + Number(advance.remaining_amount_paise), 0);
  const advanceRecoverable = Math.min(unsettledWages, eligibleAdvancePaise);
  const netPayable = unsettledWages - advanceRecoverable;

  if (!advanceOnly && parsed.amountPaise > netPayable) {
    throw labourWagePaymentExceedsPayable(parsed.amountPaise, netPayable);
  }
  const cashForWages = advanceOnly ? 0 : parsed.amountPaise;
  const advancePaise = advanceOnly ? parsed.amountPaise : 0;
  const advanceRecoveredPaise = advanceOnly ? 0 : advanceRecoverable;
  const wageSettlementPaise = cashForWages + advanceRecoveredPaise;
  if (quote && parsed.confirmationToken) {
    const { token } = await labourWagePaymentConfirmation(quote, user.id, labour.id, parsed.paymentDate, [
      { projectId, amountPaise: cashForWages, advanceRecoveredPaise },
    ]);
    assertLabourWageConfirmation(parsed.confirmationToken, token);
  }

  // 5. Source account validation (if fundingSource === 'FINANCIAL_ACCOUNT')
  let sourceAccount: any = null;
  if (commonWallet) {
    sourceAccount = await requireCompanyWalletFunds(context.env.DB, parsed.amountPaise);
  } else if (custodyOnly && parsed.fundingSource === "FINANCIAL_ACCOUNT") {
    sourceAccount = await context.env.DB.prepare(`
      SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=? AND available_paise>=?
      ORDER BY (project_id IS NULL) DESC, (id=?) DESC, available_paise DESC, id LIMIT 1
    `).bind(user.employeeId ?? "", parsed.amountPaise, parsed.sourceAccountId ?? "").first();
    if (!sourceAccount) throw new ApiError(409, "INSUFFICIENT_FUNDS", "No eligible Employee Wallet account has sufficient available funds.");
  } else if (parsed.fundingSource === "FINANCIAL_ACCOUNT") {
    let accountId = parsed.sourceAccountId;
    if (!accountId) {
      const compAcct = await context.env.DB.prepare(
        "SELECT id FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY' LIMIT 1"
      ).bind(projectId).first<any>();
      if (compAcct) {
        accountId = compAcct.id;
      } else {
        const newAccountId = crypto.randomUUID();
        await context.env.DB.prepare(
          "INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise) VALUES (?, ?, 'COMPANY', NULL, 'Company account', 0, 0)"
        ).bind(newAccountId, projectId).run();
        accountId = newAccountId;
      }
    }
    sourceAccount = await context.env.DB.prepare(
      "SELECT id, project_id, holder_type, holder_employee_id, available_paise, name FROM financial_accounts WHERE id = ? AND project_id = ?"
    ).bind(accountId, projectId).first<any>();

    if (!sourceAccount) {
      throw new ApiError(422, "SOURCE_ACCOUNT_INVALID", "Payment source account not found on this project");
    }

    if (sourceAccount.holder_type === "EMPLOYEE") {
      if (!isAdmin && user.role !== "ACCOUNTS" && sourceAccount.holder_employee_id !== user.employeeId) {
        throw new ApiError(403, "SOURCE_ACCOUNT_FORBIDDEN", "You can only disburse from your own custody account");
      }
    }

    if (Number(sourceAccount.available_paise) < parsed.amountPaise) {
      throw new ApiError(409, "INSUFFICIENT_FUNDS", `Source account has insufficient available balance (${formatCurrencyInr(sourceAccount.available_paise)} available, tried to pay ${formatCurrencyInr(parsed.amountPaise)})`);
    }
  }

  // 6. Handle optional receipt file upload
  const paymentId = crypto.randomUUID();
  let receiptR2Key: string | null = null;
  let receiptFileName: string | null = null;
  let receiptContentType: string | null = null;
  let receiptSizeBytes: number | null = null;

  if (receiptFile) {
    const prepared = await prepareR2Upload(context.env.IMAGES, receiptFile, `projects/${projectId}/labour-payments/${paymentId}`);
    receiptR2Key = prepared.r2Key;
    receiptFileName = prepared.fileName;
    receiptContentType = prepared.contentType;
    receiptSizeBytes = prepared.sizeBytes;

    await context.env.DOCUMENTS.put(receiptR2Key, prepared.body, {
      httpMetadata: { contentType: prepared.contentType },
      customMetadata: { projectId, ownerId: user.id },
    });
  }

  // 7. Prepare atomic D1 batch operations
  const batchStatements: D1PreparedStatement[] = quote ? [quote.assertUnchanged] : [];

  // Idempotency record
  batchStatements.push(
    context.env.DB.prepare(
      "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'LABOUR_PAYMENT', ?, ?)"
    ).bind(parsed.idempotencyKey, user.id, paymentId)
  );

  // If FINANCIAL_ACCOUNT: Debit source account with concurrency check
  if (parsed.fundingSource === "FINANCIAL_ACCOUNT" && sourceAccount) {
    batchStatements.push(
      context.env.DB.prepare(
        "UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND available_paise >= ?"
      ).bind(parsed.amountPaise, sourceAccount.id, parsed.amountPaise)
    );

    // Insert ledger entry (DEBIT)
    batchStatements.push(
      context.env.DB.prepare(`
        INSERT INTO ledger_entries (
          id, project_id, account_id, transaction_type, direction,
          amount_paise, reference_type, reference_id, description, created_by
        ) VALUES (?, ?, ?, 'LABOUR_PAYMENT', 'DEBIT', CASE WHEN changes() = 1 THEN ? END, 'LABOUR_PAYMENT', ?, ?, ?)
      `).bind(
        crypto.randomUUID(),
        projectId,
        sourceAccount.id,
        parsed.amountPaise,
        paymentId,
        wageSettlementPaise > 0 && advancePaise > 0
          ? `Labour wage settlement (${formatCurrencyInr(wageSettlementPaise)}) & advance (${formatCurrencyInr(advancePaise)}) to ${labour.name} (${parsed.paymentMode})`
          : wageSettlementPaise > 0
            ? `Labour wage settlement to ${labour.name} (${parsed.paymentMode})`
            : `Labour advance payment to ${labour.name} (${parsed.paymentMode})`,
        user.id
      )
    );
  }

  // Insert labour_payments record
  batchStatements.push(
    context.env.DB.prepare(`
      INSERT INTO labour_payments (
        id, labour_id, project_id, funding_source, source_account_id,
        amount_paise, wage_settlement_paise, advance_paise, advance_recovered_paise,
        payment_date, payment_mode, reference, notes,
        receipt_r2_key, receipt_file_name, receipt_content_type, receipt_size_bytes,
        recorded_by, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, CASE WHEN ${labourSettlementUnchanged} THEN ? END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      paymentId,
      labour.id,
      projectId,
      parsed.fundingSource,
      sourceAccount?.id ?? null,
      labour.id, projectId, totalEarned, labour.id, projectId, totalSettled,
      labour.id, projectId, totalRemainingAdvance,
      parsed.amountPaise,
      wageSettlementPaise,
      advancePaise,
      advanceRecoveredPaise,
      parsed.paymentDate,
      parsed.paymentMode,
      parsed.reference,
      parsed.notes,
      receiptR2Key,
      receiptFileName,
      receiptContentType,
      receiptSizeBytes,
      user.id,
      parsed.idempotencyKey
    )
  );

  if (expenseOnly) batchStatements.push(recordExternalLabourExpense(context.env.DB, paymentId));
  if (quote && wageSettlementPaise > 0) batchStatements.push(quote.allocate(paymentId, projectId, cashForWages, advanceRecoveredPaise));

  // If advance recovered > 0: update labour_advances and insert labour_advance_recoveries
  if (advanceRecoveredPaise > 0) {
    let remainingToRecover = advanceRecoveredPaise;
    for (const adv of eligibleAdvances) {
      if (remainingToRecover <= 0) break;
      const canRecoverThis = Math.min(Number(adv.remaining_amount_paise), remainingToRecover);
      const newRemaining = Number(adv.remaining_amount_paise) - canRecoverThis;
      const newRecovered = Number(adv.recovered_amount_paise) + canRecoverThis;
      const newStatus = newRemaining === 0 ? "RECOVERED" : "PARTIALLY_RECOVERED";

      batchStatements.push(
        context.env.DB.prepare(`
          UPDATE labour_advances SET
            recovered_amount_paise = ?,
            remaining_amount_paise = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).bind(newRecovered, newRemaining, newStatus, adv.id)
      );

      batchStatements.push(
        context.env.DB.prepare(`
          INSERT INTO labour_advance_recoveries (
            id, advance_id, payment_id, amount_paise
          ) VALUES (?, ?, ?, ?)
        `).bind(crypto.randomUUID(), adv.id, paymentId, canRecoverThis)
      );

      remainingToRecover -= canRecoverThis;
    }
  }

  // If new advance issued > 0: insert into labour_advances
  const advanceId = crypto.randomUUID();
  if (advancePaise > 0) {
    batchStatements.push(
      context.env.DB.prepare(`
        INSERT INTO labour_advances (
          id, labour_id, project_id, payment_id,
          original_amount_paise, recovered_amount_paise, remaining_amount_paise,
          status, notes, created_by
        ) VALUES (?, ?, ?, ?, ?, 0, ?, 'OPEN', ?, ?)
      `).bind(
        advanceId,
        labour.id,
        projectId,
        paymentId,
        advancePaise,
        advancePaise,
        `Advance of ${formatCurrencyInr(advancePaise)} on ${parsed.paymentDate}`,
        user.id
      )
    );
  }

  // If SUPERVISOR_PERSONAL: create reimbursement_claims
  let claimId: string | null = null;
  if (parsed.fundingSource === "SUPERVISOR_PERSONAL") {
    claimId = crypto.randomUUID();
    batchStatements.push(
      context.env.DB.prepare(`
        INSERT INTO reimbursement_claims (
          id, project_id, requester_user_id, category, description,
          amount_paise, amount_reimbursed_paise, reimbursement_status,
          expense_date, status, receipt_r2_key, receipt_file_name,
          receipt_content_type, receipt_size_bytes, labour_payment_id,
          idempotency_key
        ) VALUES (?, ?, ?, 'LABOUR', ?, ?, 0, 'PENDING', ?, 'PENDING', ?, ?, ?, ?, ?, ?)
      `).bind(
        claimId,
        projectId,
        user.id,
        `Labour wage payment to ${labour.name} (${parsed.paymentMode})`,
        parsed.amountPaise,
        parsed.paymentDate,
        receiptR2Key || "labour-payment-voucher",
        receiptFileName || "labour-payment-voucher.txt",
        receiptContentType || "text/plain",
        receiptSizeBytes || 0,
        paymentId,
        parsed.idempotencyKey + "-claim"
      )
    );
  }

  // Activity Log
  batchStatements.push(
    context.env.DB.prepare(`
      INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes)
      VALUES (?, ?, ?, 'LABOUR_PAYMENT_RECORDED', 'LABOUR_PAYMENT', ?, ?)
    `).bind(
      crypto.randomUUID(),
      projectId,
      user.id,
      paymentId,
      `Recorded payment of ${formatCurrencyInr(parsed.amountPaise)} to ${labour.name} (${parsed.fundingSource === "SUPERVISOR_PERSONAL" ? "Supervisor Personal Money" : "Account"})`
    )
  );

  // Execute atomic batch
  try {
    await context.env.DB.batch(batchStatements);
  } catch (err: any) {
    if (receiptR2Key) {
      await context.env.DOCUMENTS.delete(receiptR2Key).catch(() => { });
    }
    if (/LABOUR_FINE_SETTLEMENT_CHANGED/i.test(String(err))) throw new ApiError(409, "LABOUR_FINE_SETTLEMENT_CHANGED", "Review the fine and choose an eligible payment date.");
    throw new ApiError(409, "PAYMENT_CONFLICT", "The payment was already submitted, or wages or available funds changed. Refresh and retry.");
  }

  const fineEnabled = await hasLabourFines(context.env.DB);
  const runningEarned = fineEnabled
    ? (await context.env.DB.prepare(`SELECT COALESCE(SUM(${labourNetWageSql(true, "a")}),0) AS total
        FROM project_labour_attendance a WHERE a.project_id=? AND a.labour_id=?`)
      .bind(projectId, labour.id).first<{ total: number }>())?.total ?? totalEarned
    : totalEarned;

  return context.json({
    payment: {
      id: paymentId,
      labourId: labour.id,
      labourName: labour.name,
      projectId,
      amountPaise: parsed.amountPaise,
      wageSettlementPaise,
      advancePaise,
      advanceRecoveredPaise,
      fundingSource: parsed.fundingSource,
      sourceAccountId: sourceAccount?.id ?? null,
      reimbursementClaimId: claimId,
      paymentDate: parsed.paymentDate,
      paymentMode: parsed.paymentMode,
      reference: parsed.reference,
      notes: parsed.notes,
    },
    newBalance: {
      unsettledWagesPaise: Math.max(0, unsettledWages - wageSettlementPaise),
      outstandingAdvancePaise: totalRemainingAdvance - advanceRecoveredPaise + advancePaise,
      netPayablePaise: Math.max(0, (unsettledWages - wageSettlementPaise) - (totalRemainingAdvance - advanceRecoveredPaise + advancePaise)),
      runningBalancePaise: runningEarned - Number(settledRow?.totalCash ?? 0) - parsed.amountPaise,
    }
  }, 201);
});

// ==========================================
// LABOUR & ATTENDANCE DELETION HANDLERS
// ==========================================

// Delete Labour
labourAttendanceRoutes.delete("/api/labours/:id", requireRole("SUPER_ADMIN"), async (context) => {
  const id = context.req.param("id");
  const labour = await context.env.DB.prepare("SELECT id, full_name, aadhaar_photo_key FROM labours WHERE id = ?").bind(id).first<{ id: string; full_name: string; aadhaar_photo_key?: string }>();
  if (!labour) throw new ApiError(404, "LABOUR_NOT_FOUND", "Labour not found");

  const [attendance, payments, advances] = await Promise.all([
    context.env.DB.prepare("SELECT count(*) as c FROM project_labour_attendance WHERE labour_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM labour_payments WHERE labour_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM labour_advances WHERE labour_id = ?").bind(id).first<{ c: number }>(),
  ]);

  const hasHistory = (attendance?.c ?? 0) > 0 || (payments?.c ?? 0) > 0 || (advances?.c ?? 0) > 0;
  if (hasHistory) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", `Cannot delete labour "${labour.full_name}": Labour has recorded attendance, advances, or wage payments. Deactivate the labour record instead to preserve payroll history.`);
  }

  if (labour.aadhaar_photo_key && context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.delete(labour.aadhaar_photo_key).catch(() => { });
  }

  await context.env.DB.batch([
    context.env.DB.prepare("DELETE FROM labour_project_assignments WHERE labour_id = ?").bind(id),
    context.env.DB.prepare("DELETE FROM labours WHERE id = ?").bind(id),
  ]);

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "LABOUR_DELETED",
    targetType: "LABOUR",
    targetId: id,
    context: { name: labour.full_name },
  });

  return context.json({ success: true, message: `Labour "${labour.full_name}" deleted successfully` });
});

// Delete Attendance Record
labourAttendanceRoutes.delete("/api/projects/:projectId/attendance/:attendanceId", requireRole("SUPER_ADMIN"), async (context) => {
  const { projectId, attendanceId } = context.req.param();
  const att = await context.env.DB.prepare(
    "SELECT id, labour_id, attendance_date, attendance_session, base_wage_paise FROM project_labour_attendance WHERE id = ? AND project_id = ?"
  ).bind(attendanceId, projectId).first<{ id: string; labour_id: string; attendance_date: string; attendance_session: string; base_wage_paise: number }>();

  if (!att) throw new ApiError(404, "ATTENDANCE_NOT_FOUND", "Attendance record not found");

  if (await hasLabourWageAllocations(context.env.DB)) {
    await assertLabourAttendanceUnpaid(context.env.DB, attendanceId, att.labour_id, projectId, att.attendance_date);
  } else {
    const paid = await context.env.DB.prepare(
      "SELECT 1 FROM labour_payments WHERE project_id=? AND labour_id=? AND created_at>=? LIMIT 1"
    ).bind(projectId, att.labour_id, att.attendance_date).first();
    if (paid) throw new ApiError(400, "CANNOT_DELETE_PAID_ATTENDANCE", "Cannot delete attendance with a finalized wage payment.");
  }

  if (att.attendance_session === "HOLIDAY" && att.base_wage_paise > 0) {
    throw new ApiError(409, "PAID_HOLIDAY_CORRECTION_REQUIRED", "Use Audit Correct to change a paid holiday.");
  }

  await writeLabourAttendance(context.env.DB, [
    context.env.DB.prepare("DELETE FROM labour_attendance_history WHERE attendance_id = ?").bind(attendanceId),
    context.env.DB.prepare("DELETE FROM project_labour_attendance WHERE id = ?").bind(attendanceId),
  ]);

  return context.json({ success: true, message: "Attendance record deleted successfully" });
});
