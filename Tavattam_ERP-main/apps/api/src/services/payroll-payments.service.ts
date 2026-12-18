import { companyWalletAccountFilter, companyWalletAccountId, readCompanyWallet } from "./company-wallet.service";
import {
  hasSharedSalaryAdvanceHistory, hasUnreconciledPayrollRecovery, noLaterSalaryAdvanceRecovery, prepareSalaryWalletDisbursement,
  salaryAdvanceMovements, salaryAdvanceReconciliationError, salaryAdvanceRecoveryAvailable,
} from "./salary-wallet.service";
import { formatInr, type PayrollPaymentInput } from "@tavattam/shared";
import { sha256 } from "../lib/crypto";
import { ApiError } from "../lib/http";

type PaymentResult = {
  paidAmountPaise: number;
  balancePaise: number;
  status: "PAID" | "PARTIALLY_PAID";
};

type RecordedPayment = {
  id: string;
  employee_id: string;
  payroll_entry_id: string;
  year: number;
  month: number;
  amount_paise: number;
  payment_date: string;
  payment_method: string;
  reference_number: string;
  notes: string;
  result_json: string;
};

export function refreshPayrollRun(db: D1Database, runId: string | null, approvalAuditId?: string) {
  return db.prepare(`UPDATE payroll_runs AS r SET
    (total_employees, total_gross_paise, total_deductions_paise, total_net_paise, total_paid_paise, status) = (
      SELECT COUNT(*), COALESCE(SUM(earned_gross_paise), 0), COALESCE(SUM(total_deductions_paise), 0),
        COALESCE(SUM(net_payable_paise), 0), COALESCE(SUM(paid_amount_paise), 0),
        CASE WHEN COUNT(*) = SUM(status = 'PAID') THEN 'PAID'
          WHEN SUM(paid_amount_paise) > 0 THEN 'PARTIALLY_PAID'
          WHEN SUM(status IN ('DRAFT', 'CALCULATED')) = 0 AND COUNT(*) > 0 THEN 'APPROVED'
          WHEN SUM(status = 'CALCULATED') > 0 THEN 'CALCULATED' ELSE 'DRAFT' END
      FROM payroll_entries WHERE payroll_run_id = r.id
    ), updated_at = CURRENT_TIMESTAMP
    WHERE r.id = ? ${approvalAuditId ? "AND EXISTS (SELECT 1 FROM payroll_audit_logs WHERE id = ?)" : ""}`)
    .bind(runId, ...(approvalAuditId ? [approvalAuditId] : []));
}

export async function reconcilePayrollPayment(db: D1Database, payrollEntryId: string, idempotencyKey: string) {
  const key = `client:${idempotencyKey}`;
  // This write and the payment insert exclude each other in D1's write order.
  await db.prepare(`INSERT INTO payroll_cancelled_payment_requests (idempotency_key, payroll_entry_id)
    SELECT ?, id FROM payroll_entries WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM payroll_payments WHERE idempotency_key = ?)
    ON CONFLICT (idempotency_key) DO NOTHING`).bind(key, payrollEntryId, key).run();
  const payment = await db.prepare("SELECT id, payroll_entry_id FROM payroll_payments WHERE idempotency_key = ?")
    .bind(key).first<{ id: string; payroll_entry_id: string }>();
  const cancelled = payment ? null : await db.prepare("SELECT payroll_entry_id FROM payroll_cancelled_payment_requests WHERE idempotency_key = ?")
    .bind(key).first<string>("payroll_entry_id");
  if (!payment && !cancelled) throw new ApiError(404, "ENTRY_NOT_FOUND", "Payroll entry not found");
  if ((payment?.payroll_entry_id ?? cancelled) !== payrollEntryId) {
    throw new ApiError(409, "PAYMENT_IDEMPOTENCY_CONFLICT", "This request key belongs to another payroll entry");
  }
  return payment ? { status: "RECORDED", paymentId: payment.id } : { status: "NOT_RECORDED" };
}

export async function recordPayrollPayment(db: D1Database, input: PayrollPaymentInput, actorId: string, commonWallet = false) {
  const { payrollEntryId, amountPaise, paymentDate, paymentMethod, referenceNumber, notes } = input;
  const request = [payrollEntryId, amountPaise, paymentDate, paymentMethod, referenceNumber, notes];
  // Old clients have no request key. Treat a repeated identical legacy payload as a retry.
  const key = input.idempotencyKey ? `client:${input.idempotencyKey}` : `legacy:${await sha256(JSON.stringify(request))}`;
  const attemptId = crypto.randomUUID();
  const paymentAttempt = "SELECT payroll_entry_id FROM payroll_payments WHERE id = ?";
  const sameReference = `SELECT 1 FROM payroll_payments WHERE payroll_entry_id = ?
    AND payment_method = ? AND LOWER(TRIM(reference_number)) = LOWER(?)`;
  if (commonWallet && !await hasSharedSalaryAdvanceHistory(db)) {
    throw new ApiError(503, "SALARY_WALLET_SCHEMA_REQUIRED", "Apply the salary wallet migration before enabling wallet payments.");
  }
  const ownerConflict = `EXISTS (SELECT 1 FROM employee_salary_settlement_periods sp
    WHERE sp.employee_id = pe.employee_id AND sp.salary_year = pe.year AND sp.salary_month = pe.month AND sp.owner <> 'BUSINESS')`;
  const fineWindowClosed = `pe.paid_amount_paise = 0 AND EXISTS (
    SELECT 1 FROM json_each(CASE WHEN json_valid(pe.calculation_snapshot_json) THEN pe.calculation_snapshot_json END,
      '$.attendanceSnapshot.breakdown.approvedAttendanceFines') fine
    WHERE ? NOT BETWEEN json_extract(fine.value, '$.clearedOn') AND json_extract(fine.value, '$.recoverBy')
  )`;
  const movements = salaryAdvanceMovements(true);
  const recovery = "CASE WHEN pe.paid_amount_paise = 0 THEN pe.advance_recovery_paise ELSE 0 END";
  const legacyRecoveryConflict = hasUnreconciledPayrollRecovery("pe.employee_id");
  const walletGuards = `
    AND NOT ${ownerConflict}
    AND EXISTS (SELECT 1 FROM financial_accounts WHERE ${companyWalletAccountFilter} AND available_paise >= ?)
    AND (pe.advance_recovery_paise = 0 OR (
      NOT ${legacyRecoveryConflict}
      AND ((${recovery}) = 0 OR (
        ${noLaterSalaryAdvanceRecovery("pe.employee_id", movements)}
        AND (${recovery}) <= (${salaryAdvanceRecoveryAvailable("pe.employee_id", movements)})
      ))
    ))
  `;
  await db.batch([
    db.prepare(`INSERT INTO payroll_payments (
        id, payroll_entry_id, employee_id, year, month, amount_paise,
        payment_date, payment_method, reference_number, notes, recorded_by, idempotency_key, result_json
        ${commonWallet ? ", source_account_id, advance_recovered_paise" : ""}
      ) SELECT ?, pe.id, pe.employee_id, pe.year, pe.month, ?, ?, ?, ?, ?, ?, ?,
        json_object(
          'paidAmountPaise', pe.paid_amount_paise + ?,
          'balancePaise', pe.balance_paise - ?,
          'status', CASE WHEN pe.balance_paise = ? THEN 'PAID' ELSE 'PARTIALLY_PAID' END
        ) ${commonWallet ? `, ?, ${recovery}` : ""}
      FROM payroll_entries pe
      WHERE pe.id = ? AND pe.status IN ('APPROVED', 'PARTIALLY_PAID')
        AND NOT EXISTS (SELECT 1 FROM payroll_cancelled_payment_requests WHERE idempotency_key = ?)
        AND typeof(pe.paid_amount_paise) = 'integer' AND typeof(pe.net_payable_paise) = 'integer'
        AND typeof(pe.balance_paise) = 'integer'
        AND pe.paid_amount_paise >= 0 AND pe.balance_paise = pe.net_payable_paise - pe.paid_amount_paise
        AND pe.balance_paise >= ?
        AND pe.paid_amount_paise = (SELECT COALESCE(SUM(p.amount_paise), 0) FROM payroll_payments p WHERE p.payroll_entry_id = pe.id)
        AND (? = '' OR NOT EXISTS (${sameReference}))
        AND NOT (${fineWindowClosed})
        ${commonWallet ? walletGuards : ""}
      ON CONFLICT(idempotency_key) DO NOTHING`)
      .bind(attemptId, amountPaise, paymentDate, paymentMethod, referenceNumber, notes, actorId, key,
        amountPaise, amountPaise, amountPaise, ...(commonWallet ? [companyWalletAccountId] : []), payrollEntryId, key, amountPaise,
        referenceNumber, payrollEntryId, paymentMethod, referenceNumber, paymentDate,
        ...(commonWallet ? [companyWalletAccountId, amountPaise, paymentDate, paymentDate] : [])),
    ...(commonWallet ? prepareSalaryWalletDisbursement(db, attemptId, "PAYROLL_PAYMENT") : []),
    db.prepare(`UPDATE payroll_entries SET
      paid_amount_paise = paid_amount_paise + ?,
      balance_paise = balance_paise - ?,
      status = CASE WHEN balance_paise = ? THEN 'PAID' ELSE 'PARTIALLY_PAID' END,
      updated_at = CURRENT_TIMESTAMP
      WHERE id = (${paymentAttempt})`).bind(amountPaise, amountPaise, amountPaise, attemptId),
    db.prepare(`UPDATE payroll_runs AS r SET
        (total_paid_paise, status) = (
          SELECT COALESCE(SUM(pe.paid_amount_paise), 0),
            CASE WHEN COUNT(*) = SUM(pe.status = 'PAID') THEN 'PAID' ELSE 'PARTIALLY_PAID' END
          FROM payroll_entries pe WHERE pe.payroll_run_id = r.id
        ), updated_at = CURRENT_TIMESTAMP
      WHERE r.id = (SELECT payroll_run_id FROM payroll_entries WHERE id = (${paymentAttempt}))`).bind(attemptId),
    db.prepare(`INSERT INTO payroll_audit_logs (id, entity_type, entity_id, action, actor_id, details_json)
      SELECT ?, 'PAYROLL_PAYMENT', p.id, 'PAYMENT_RECORDED', p.recorded_by,
        json_object('payrollEntryId', p.payroll_entry_id, 'amountPaise', p.amount_paise,
          'paymentDate', p.payment_date, 'paymentMethod', p.payment_method, 'referenceNumber', p.reference_number,
          'reason', NULLIF(p.notes, ''), 'notes', p.notes, 'recordedAt', p.created_at, 'result', json(p.result_json)
          ${commonWallet ? ", 'sourceAccountId', p.source_account_id, 'advanceRecoveredPaise', p.advance_recovered_paise" : ""})
      FROM payroll_payments p WHERE p.id = ?`).bind(crypto.randomUUID(), attemptId),
  ]);

  const payment = await db.prepare("SELECT * FROM payroll_payments WHERE idempotency_key = ?")
    .bind(key).first<RecordedPayment>();
  if (payment) {
    const recorded = [payment.payroll_entry_id, payment.amount_paise, payment.payment_date,
      payment.payment_method, payment.reference_number, payment.notes];
    if (JSON.stringify(recorded) !== JSON.stringify(request)) {
      throw new ApiError(409, "PAYMENT_IDEMPOTENCY_CONFLICT", "This payment request key was already used with different details");
    }
    return { paymentId: payment.id, employeeId: payment.employee_id, year: payment.year, month: payment.month,
      replayed: payment.id !== attemptId, ...JSON.parse(payment.result_json) as PaymentResult };
  }

  if (await db.prepare("SELECT 1 FROM payroll_cancelled_payment_requests WHERE idempotency_key = ?").bind(key).first()) {
    throw new ApiError(409, "PAYMENT_REQUEST_CANCELLED", "This payment request was reconciled without a recorded payment");
  }

  const entry = await db.prepare("SELECT status, balance_paise FROM payroll_entries WHERE id = ?")
    .bind(payrollEntryId).first<{ status: string; balance_paise: number }>();
  if (!entry) throw new ApiError(404, "ENTRY_NOT_FOUND", "Payroll entry not found");
  if (entry.status !== "APPROVED" && entry.status !== "PARTIALLY_PAID" && entry.status !== "PAID") {
    throw new ApiError(400, "APPROVAL_REQUIRED", "Approve the salary before recording payments");
  }
  if (referenceNumber && await db.prepare(sameReference).bind(payrollEntryId, paymentMethod, referenceNumber).first()) {
    throw new ApiError(409, "DUPLICATE_PAYMENT_REFERENCE", "A payment with this reference is already recorded for this salary");
  }
  if (entry.status === "PAID" || entry.balance_paise <= 0) {
    throw new ApiError(400, "NO_OUTSTANDING_BALANCE", "This payroll entry has no outstanding balance");
  }
  if (await db.prepare(`SELECT 1 FROM payroll_entries pe WHERE pe.id = ? AND (${fineWindowClosed})`)
    .bind(payrollEntryId, paymentDate).first()) {
    throw new ApiError(409, "ATTENDANCE_FINE_REVIEW_REQUIRED", "This payroll payment date is outside the approved fine recovery window.");
  }
  if (amountPaise > entry.balance_paise) {
    throw new ApiError(400, "OVERPAYMENT_REJECTED",
      `Payment amount ${formatInr(amountPaise)} exceeds the outstanding balance of ${formatInr(entry.balance_paise)}`);
  }
  if (commonWallet) {
    const [wallet, checks] = await Promise.all([
      readCompanyWallet(db),
      db.prepare(`SELECT ${ownerConflict} AS ownerConflict, ${legacyRecoveryConflict} AS legacyRecovery,
          pe.advance_recovery_paise AS configuredRecovery, (${recovery}) AS recovery,
          (${salaryAdvanceRecoveryAvailable("pe.employee_id", movements)}) AS availableAdvance,
          ${noLaterSalaryAdvanceRecovery("pe.employee_id", movements)} AS noLaterRecovery
        FROM payroll_entries pe WHERE pe.id = ?`).bind(paymentDate, paymentDate, payrollEntryId)
        .first<{ ownerConflict: number; legacyRecovery: number; configuredRecovery: number;
          recovery: number; availableAdvance: number; noLaterRecovery: number }>(),
    ]);
    if (checks?.ownerConflict) throw new ApiError(409, "SALARY_PERIOD_RECONCILIATION_REQUIRED", "Reconcile this salary period before recording Business Payroll.");
    if (checks?.configuredRecovery && checks.legacyRecovery) throw salaryAdvanceReconciliationError();
    if (checks?.recovery && (checks.recovery > checks.availableAdvance || !checks.noLaterRecovery)) {
      throw new ApiError(409, "ADVANCE_RECOVERY_NOT_AVAILABLE", "The approved payroll advance recovery exceeds the available advance balance or conflicts with a later recovery.");
    }
    if (!wallet) throw new ApiError(409, "COMPANY_WALLET_UNAVAILABLE", "The Company Wallet account is unavailable.");
    if (wallet.availablePaise < amountPaise) throw new ApiError(409, "INSUFFICIENT_COMPANY_FUNDS", "The Company Wallet has insufficient available funds.");
  }
  throw new ApiError(409, "PAYROLL_BALANCE_MISMATCH", "The payroll balance does not match its payment history");
}
