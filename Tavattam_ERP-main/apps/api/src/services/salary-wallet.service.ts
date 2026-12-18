import { getKolkataTodayIso } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { companyWalletAccountId } from "./company-wallet.service";

export async function hasSharedSalaryAdvanceHistory(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'view' AND name = 'employee_salary_advance_movements'").first());
}

export function salaryAdvanceMovements(shared: boolean) {
  return shared ? "employee_salary_advance_movements" : `(
    SELECT employee_id, payment_date, CASE WHEN payment_kind = 'ADVANCE' THEN amount_paise ELSE 0 END AS issued_paise,
      advance_recovered_paise AS recovered_paise
    FROM employee_payments WHERE payment_kind = 'ADVANCE' OR advance_recovered_paise > 0
  )`;
}

// A recovery must fit the balance on the payment date and the current balance.
export function salaryAdvanceRecoveryAvailable(employee: string, movements: string) {
  return `SELECT MIN(
    COALESCE(SUM(CASE WHEN payment_date <= ? THEN issued_paise - recovered_paise ELSE 0 END), 0),
    COALESCE(SUM(issued_paise - recovered_paise), 0))
    FROM ${movements} WHERE employee_id = ${employee}`;
}

export function noLaterSalaryAdvanceRecovery(employee: string, movements: string) {
  return `NOT EXISTS (SELECT 1 FROM ${movements} WHERE employee_id = ${employee}
    AND recovered_paise > 0 AND payment_date > ?)`;
}

// Legacy payroll recorded a configured deduction without identifying its advance.
// A possibly overlapping recovery needs reconciliation before the advance is recovered again.
export function hasUnreconciledPayrollRecovery(employee: string) {
  return `EXISTS (
    SELECT 1 FROM payroll_payments pp JOIN payroll_entries pe ON pe.id = pp.payroll_entry_id
    WHERE pp.employee_id = ${employee} AND pp.source_account_id IS NULL
      AND pe.advance_recovery_paise > 0
      AND EXISTS (SELECT 1 FROM employee_payments ep WHERE ep.employee_id = pp.employee_id
        AND ep.payment_kind = 'ADVANCE' AND ep.payment_date <= pp.payment_date)
  )`;
}

export const salaryAdvanceReconciliationError = () => new ApiError(409, "SALARY_ADVANCE_RECONCILIATION_REQUIRED",
  "Reconcile earlier payroll advance deductions with this employee’s advance history before recording another recovery.");

// These statements follow a guarded insert of the payment in the same D1 batch.
export function prepareSalaryWalletDisbursement(db: D1Database, paymentId: string, workflow: "EMPLOYEE_PAYMENT" | "PAYROLL_PAYMENT") {
  const payroll = workflow === "PAYROLL_PAYMENT";
  const source = payroll ? "payroll_payments" : "employee_payments";
  const reference = payroll ? "p.reference_number" : "p.reference";
  const method = payroll ? "p.payment_method" : "p.payment_mode";
  const category = payroll ? "'Employee Salary'" : "CASE p.payment_kind WHEN 'ADVANCE' THEN 'Employee Advance' ELSE 'Employee Salary' END";
  const paymentType = payroll ? "'EXPENSE'" : "CASE p.payment_kind WHEN 'ADVANCE' THEN 'ADVANCE_GIVEN' ELSE 'EXPENSE' END";
  return [
    db.prepare(`UPDATE financial_accounts SET available_paise = available_paise - (
        SELECT amount_paise FROM ${source} WHERE id = ?), updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND available_paise >= (SELECT amount_paise FROM ${source} WHERE id = ? AND source_account_id = ?)`)
      .bind(paymentId, companyWalletAccountId, paymentId, companyWalletAccountId),
    db.prepare(`INSERT INTO expenses (id, project_id, account_id, category, description, amount_paise,
      amount_paid_paise, payment_status, expense_date, payee_name, reference, payment_method, notes, created_by, payment_type)
      SELECT p.id, NULL, p.source_account_id, ${category}, ${category},
        CASE WHEN changes() = 1 THEN p.amount_paise END, p.amount_paise, 'PAID', p.payment_date,
        e.full_name, ${reference}, ${method}, p.notes, p.recorded_by, ${paymentType}
      FROM ${source} p JOIN employees e ON e.id = p.employee_id WHERE p.id = ?`).bind(paymentId),
    db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise,
        reference_type, reference_id, description, created_by)
      SELECT ?, NULL, p.source_account_id, ?, 'DEBIT', p.amount_paise, ?, p.id,
        ${category} || ' payment to ' || e.full_name, p.recorded_by
      FROM ${source} p JOIN employees e ON e.id = p.employee_id WHERE p.id = ?`)
      .bind(crypto.randomUUID(), workflow, workflow, paymentId),
  ];
}

export type SalaryAdvanceInput = {
  employeeId: string; amountPaise: number; paymentDate: string; paymentMode: string;
  reference: string; notes: string; idempotencyKey: string;
};

export async function recordSalaryWalletAdvance(db: D1Database, input: SalaryAdvanceInput, actorId: string) {
  const today = getKolkataTodayIso();
  if (input.paymentDate > today) throw new ApiError(422, "FUTURE_PAYMENT_DATE", "Payment date cannot be in the future.");
  const id = crypto.randomUUID();
  const [insert] = await db.batch([
    db.prepare(`INSERT INTO employee_payments (id, employee_id, project_id, source_account_id, amount_paise,
        payment_date, payment_mode, reference, notes, recorded_by, idempotency_key, payment_kind)
      SELECT ?, e.id, NULL, fa.id, ?, ?, ?, ?, ?, ?, ?, 'ADVANCE'
      FROM employees e LEFT JOIN users u ON u.id = e.user_id CROSS JOIN financial_accounts fa
      WHERE e.id = ? AND e.employment_status = 'ACTIVE' AND ? >= e.joining_date
        AND (e.user_id IS NULL OR (u.is_active = 1 AND u.role NOT IN ('OWNER','SUPER_ADMIN','CLIENT')))
        AND (e.salary_paise > 0 OR EXISTS (SELECT 1 FROM employee_payroll_config pc WHERE pc.employee_id = e.id AND pc.monthly_gross_paise > 0 AND pc.effective_date <= ? AND pc.payroll_status = 'ACTIVE'))
        AND fa.id = ? AND fa.project_id IS NULL AND fa.holder_type = 'COMPANY' AND fa.holder_employee_id IS NULL
        AND fa.available_paise >= ?
        AND NOT EXISTS (SELECT 1 FROM idempotency_records WHERE key = ?)
        AND NOT EXISTS (SELECT 1 FROM employee_payments WHERE idempotency_key = ?)`)
      .bind(id, input.amountPaise, input.paymentDate, input.paymentMode, input.reference, input.notes, actorId,
        input.idempotencyKey, input.employeeId, input.paymentDate, input.paymentDate, companyWalletAccountId, input.amountPaise,
        input.idempotencyKey, input.idempotencyKey),
    db.prepare(`INSERT INTO idempotency_records (key, operation, actor_id, request_hash)
      SELECT idempotency_key, 'EMPLOYEE_PAYMENT', recorded_by, id FROM employee_payments WHERE id = ?`).bind(id),
    ...prepareSalaryWalletDisbursement(db, id, "EMPLOYEE_PAYMENT"),
  ]);
  if (insert?.meta.changes) return { id, replayed: false };

  const previous = await db.prepare(`SELECT id, employee_id AS employeeId, amount_paise AS amountPaise,
      payment_date AS paymentDate, payment_mode AS paymentMode, reference, notes
    FROM employee_payments WHERE idempotency_key = ? AND payment_kind = 'ADVANCE' AND recorded_by = ?`)
    .bind(input.idempotencyKey, actorId).first<Omit<SalaryAdvanceInput, "idempotencyKey"> & { id: string }>();
  if (previous && previous.employeeId === input.employeeId && previous.amountPaise === input.amountPaise &&
      previous.paymentDate === input.paymentDate && previous.paymentMode === input.paymentMode &&
      previous.reference === input.reference && previous.notes === input.notes) return { id: previous.id, replayed: true };
  if (previous || await db.prepare("SELECT 1 FROM idempotency_records WHERE key = ?").bind(input.idempotencyKey).first()) {
    throw new ApiError(409, "DUPLICATE_EMPLOYEE_PAYMENT", "This payment key was already used.");
  }
  const funds = await db.prepare("SELECT available_paise FROM financial_accounts WHERE id = ?").bind(companyWalletAccountId).first<number>("available_paise");
  if (funds == null || funds < input.amountPaise) throw new ApiError(409, "INSUFFICIENT_COMPANY_FUNDS", "The Company Wallet has insufficient available funds.");
  throw new ApiError(409, "EMPLOYEE_PAYMENT_UNAVAILABLE", "This employee is not eligible for an advance on the selected date.");
}
