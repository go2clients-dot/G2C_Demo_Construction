import { assertIndependentEmploymentAction } from "../lib/employment-authorization";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { getKolkataTodayIso } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { requirePermission, requireRole } from "../middleware/auth";
import { readBusinessSalaryStatement } from "../services/business-salary-statement.service";
import { sha256 } from "../lib/crypto";
import { issueBusinessPayslip, readBusinessPayslipStatus, readBusinessPayrollDetails, readBusinessPayrollEmployees } from "../services/business-payroll.service";
import { readCompanyWallet, requireCompanyWalletFunds, usesCompanyWalletForSpending } from "../services/company-wallet.service";
import { hasUnifiedSalarySettlement } from "../services/employee-salary-date.service";
import { getActivePlan } from "../services/plan-validator.service";
import { quoteUnifiedSalary, settleUnifiedSalary } from "../services/unified-salary-settlement.service";
import type { AppBindings } from "../types";

export const unifiedSalaryRoutes = new Hono<AppBindings>();

unifiedSalaryRoutes.use("*", async (context, next) => {
  if (!(await getActivePlan(context)).valid) throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Salary records are unavailable.");
  if (!await hasUnifiedSalarySettlement(context.env.DB)) {
    throw new ApiError(503, "UNIFIED_SALARY_MIGRATION_REQUIRED", "Dated salary settlement is unavailable.");
  }
  context.header("Cache-Control", "private, no-store");
  await next();
});

const disbursementAccess = [requireRole("ADMIN", "SUPER_ADMIN", "OWNER"),requirePermission("payroll.payments.record")] as const;

unifiedSalaryRoutes.get("/:employeeId/quote", ...disbursementAccess, async (context) => {
  const date = z.iso.date().safeParse(context.req.query("date") ?? getKolkataTodayIso());
  if (!date.success) throw new ApiError(422, "INVALID_PAYMENT_DATE", "Select a valid payment date.");
  return context.json(await quoteUnifiedSalary(context.env.DB,context.req.param("employeeId"),date.data));
});

const bulkSalaryInput = z.strictObject({
  batchKey:z.uuid(),
  date:z.iso.date(),
  paymentMode:z.enum(["CASH","BANK_TRANSFER","UPI","CHEQUE"]),
  notes:z.string().trim().max(500).default(""),
  payments:z.array(z.strictObject({employeeId:z.string().min(1).max(128),amountPaise:z.number().int().positive().max(100_000_000_00)})).min(1).max(20),
}).refine(input=>new Set(input.payments.map(payment=>payment.employeeId)).size===input.payments.length,
  {path:["payments"],message:"Select each employee once."});

unifiedSalaryRoutes.post("/bulk/payments",...disbursementAccess,async context => {
  await assertBusinessPayroll(context);
  const db=context.env.DB;
  const user=context.get("user");
  if (!usesCompanyWalletForSpending(context.env,user)) {
    throw new ApiError(409,"SALARY_WALLET_INACTIVE","Company Wallet salary payments are unavailable.");
  }
  const input=await parseJson(context,bulkSalaryInput);
  assertIndependentEmploymentAction(user, ...input.payments.map(({ employeeId }) => employeeId));
  if (input.date>getKolkataTodayIso()) throw new ApiError(422,"FUTURE_PAYMENT_DATE","Payment date cannot be in the future.");
  const payments=[...input.payments].sort((a,b)=>a.employeeId.localeCompare(b.employeeId));
  const key="bulk-salary:"+input.batchKey;
  const hash=await sha256(JSON.stringify([input.date,input.paymentMode,input.notes,payments]));
  const operation="BULK_SALARY_SETTLEMENT";
  const claim=()=>db.prepare("SELECT operation,actor_id,request_hash FROM idempotency_records WHERE key=?")
    .bind(key).first<{operation:string;actor_id:string;request_hash:string}>();
  let previous=await claim();
  if (!previous) {
    try {
      await requireCompanyWalletFunds(db,payments.reduce((sum,payment)=>sum+payment.amountPaise,0));
    } catch (error) {
      // A concurrent attempt may already have claimed this batch and debited the wallet.
      previous=await claim();
      if (!previous) throw error;
    }
    if (!previous) {
      await db.prepare(`INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?,?,?,?)
        ON CONFLICT DO NOTHING`).bind(key,operation,user.id,hash).run();
      previous=await claim();
    }
  }
  if (previous?.operation!==operation || previous.actor_id!==user.id || previous.request_hash!==hash) {
    throw new ApiError(409,"DUPLICATE_EMPLOYEE_PAYMENT","This bulk payment is already saved or its key belongs to another request. Retry the original batch.");
  }
  const results=[];
  for (const payment of payments) {
    try {
      const childKey=await sha256(JSON.stringify([key,payment.employeeId]));
      const receipt=await settleUnifiedSalary(db,user.id,{...payment,date:input.date,paymentMode:input.paymentMode,
        reference:"Bulk salary " + input.batchKey + "/" + childKey.slice(0,12),notes:input.notes,advanceOffsetPaise:0,recoveryReference:"",idempotencyKey:childKey});
      results.push({employeeId:payment.employeeId,status:"RECORDED",paymentId:receipt.id,replayed:receipt.replayed});
    } catch (error) {
      if (!(error instanceof ApiError)) console.error("Could not settle a bulk salary item",error);
      results.push({employeeId:payment.employeeId,status:error instanceof ApiError ? "FAILED" : "UNCONFIRMED",
        message:error instanceof ApiError ? error.message : "Payment outcome is unconfirmed. Retry this batch to check the receipt."});
    }
  }
  return context.json({results});
});

unifiedSalaryRoutes.post("/:employeeId/payments", ...disbursementAccess, async (context) => {
  assertIndependentEmploymentAction(context.get("user"), context.req.param("employeeId"));
  if (!usesCompanyWalletForSpending(context.env, context.get("user"))) {
    throw new ApiError(409, "SALARY_WALLET_INACTIVE", "Company Wallet salary payments are unavailable.");
  }
  const paymentSchema = z.strictObject({
    date: z.iso.date(),
    amountPaise: z.number().int().positive().max(100_000_000_00),
    paymentMode: z.enum(["CASH","BANK_TRANSFER","UPI","CHEQUE"]),
    reference: z.string().trim().max(160).default(""),
    notes: z.string().trim().max(1000).default(""),
    advanceOffsetPaise: z.number().int().nonnegative().max(100_000_000_00).default(0),
    recoveryReference: z.string().trim().max(160).default(""),
    idempotencyKey: z.string().trim().min(8).max(128),
  }).refine(input => !input.advanceOffsetPaise || Boolean(input.recoveryReference),
    { path:["recoveryReference"], message:"Enter an advance recovery reference." });
  const input = await parseJson(context,paymentSchema);
  const result = await settleUnifiedSalary(context.env.DB,context.get("user").id,
    { ...input,employeeId:context.req.param("employeeId") });
  return context.json(result,result.replayed ? 200 : 201);
});

unifiedSalaryRoutes.get("/:employeeId/statement", requireRole("ADMIN", "SUPER_ADMIN", "OWNER"), requirePermission("payroll.view"), async (context) => {
  const period = z.iso.date().safeParse((context.req.query("month") ?? getKolkataTodayIso().slice(0,7)) + "-01");
  if (!period.success) throw new ApiError(422, "INVALID_PAYROLL_FILTER", "Choose a valid salary month.");
  const employee = await context.env.DB.prepare("SELECT 1 FROM employees WHERE id=?").bind(context.req.param("employeeId")).first();
  if (!employee) throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found.");
  return context.json(await readBusinessSalaryStatement(context.env.DB,context.req.param("employeeId"),period.data,true,false));
});

unifiedSalaryRoutes.post("/:employeeId/payments/reconcile", ...disbursementAccess, async (context) => {
  assertIndependentEmploymentAction(context.get("user"), context.req.param("employeeId"));
  const { idempotencyKey, kind } = await parseJson(context,z.object({
    idempotencyKey:z.string().trim().min(8).max(128), kind:z.enum(["SALARY","ADVANCE"]).default("SALARY"),
  }));
  const db = context.env.DB;
  const user = context.get("user");
  const employeeId = context.req.param("employeeId");
  const cancelOperation = kind === "ADVANCE" ? "SALARY_ADVANCE_CANCELLED" : "UNIFIED_SALARY_CANCELLED";
  const cancelHash = await sha256(JSON.stringify([employeeId, idempotencyKey]));
  const [,result] = await db.batch([
    db.prepare(`INSERT INTO idempotency_records (key,operation,actor_id,request_hash)
      SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM employees WHERE id=?)
      ON CONFLICT(key) DO NOTHING`).bind(idempotencyKey,cancelOperation,user.id,cancelHash,employeeId),
    db.prepare(`SELECT i.operation,i.request_hash AS hash,p.id,p.employee_id AS employeeId,p.payment_kind AS kind
      FROM idempotency_records i LEFT JOIN employee_payments p ON p.idempotency_key=i.key WHERE i.key=? AND i.actor_id=?`)
      .bind(idempotencyKey,user.id),
  ]);
  const record = result?.results[0] as { operation: string; hash: string; kind: string | null; employeeId: string | null; id: string | null } | undefined;
  const recordedOperation = kind === "ADVANCE" ? "EMPLOYEE_PAYMENT" : "UNIFIED_SALARY_SETTLEMENT";
  if (record?.operation === recordedOperation && record.kind === kind && record.employeeId === employeeId && record.id) {
    return context.json({ status:"RECORDED",paymentId:record.id });
  }
  if (record?.operation === cancelOperation && (record.hash === cancelHash || record.hash === employeeId)) {
    return context.json({ status:"NOT_RECORDED" });
  }
  throw new ApiError(409,"DUPLICATE_EMPLOYEE_PAYMENT","This payment key belongs to a different request.");
});

function payrollPeriod(month: string | undefined) {
  const parsed = z.iso.date().safeParse((month ?? getKolkataTodayIso().slice(0,7))+"-01");
  if (!parsed.success || parsed.data > getKolkataTodayIso()) {
    throw new ApiError(422,"INVALID_PAYROLL_FILTER","Choose a current or past salary month.");
  }
  return parsed.data.slice(0,7);
}

async function assertBusinessPayroll(context: Context<AppBindings>) {
  if (!(await getActivePlan(context)).features.includes("payroll_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","This payroll workspace is unavailable.");
  }
}

unifiedSalaryRoutes.get("/dashboard",requirePermission("payroll.view"),async context => {
  await assertBusinessPayroll(context);
  const db=context.env.DB;
  const period=payrollPeriod(context.req.query("month"));
  const user=context.get("user");
  const canPay=user.permissions.includes("payroll.payments.record") && usesCompanyWalletForSpending(context.env,user);
  const [employees,wallet]=await Promise.all([readBusinessPayrollEmployees(db,period),canPay ? readCompanyWallet(db) : null]);
  return context.json({employees,canPay,companyWalletAvailablePaise:wallet?.availablePaise ?? null,
    canIssuePayslips:user.permissions.includes("payroll.approve") && ["ADMIN", "SUPER_ADMIN", "OWNER"].includes(user.role)});
});

unifiedSalaryRoutes.get("/:employeeId/summary",requirePermission("payroll.view"),async context => {
  await assertBusinessPayroll(context);
  const employeeId=context.req.param("employeeId");
  const db=context.env.DB;
  const employee=await db.prepare("SELECT 1 FROM employees WHERE id=?").bind(employeeId).first();
  if (!employee) throw new ApiError(404,"EMPLOYEE_NOT_FOUND","Employee not found.");
  return context.json(await readBusinessPayrollDetails(db,employeeId,payrollPeriod(context.req.query("month"))));
});

unifiedSalaryRoutes.get("/:employeeId/payslips",requirePermission("payroll.view"),async context => {
  await assertBusinessPayroll(context);
  return context.json(await readBusinessPayslipStatus(
    context.env.DB, context.req.param("employeeId"), payrollPeriod(context.req.query("month")),
  ));
});

unifiedSalaryRoutes.post("/:employeeId/payslips",requireRole("ADMIN", "SUPER_ADMIN", "OWNER"),requirePermission("payroll.approve"),async context => {
  assertIndependentEmploymentAction(context.get("user"), context.req.param("employeeId"));
  await assertBusinessPayroll(context);
  const { month }=await parseJson(context,z.object({month:z.string()}));
  return context.json({payslip:await issueBusinessPayslip(context.env.DB,context.req.param("employeeId"),payrollPeriod(month),context.get("user").id)});
});

