import { ApiError } from "../lib/http";
import { requireCompanyWalletFunds } from "./company-wallet.service";
import type { LabourPaymentInput } from "@tavattam/shared";

export async function hasWorkerAdvances(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='labour_worker_advances'").first());
}

export async function hasScopedWorkerAdvances(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM pragma_table_info('labour_worker_advances') WHERE name='project_scope_json'").first());
}

type WorkerAdvanceBalance = { id: string; remaining: number; projectScope: string | null };

export function workerAdvanceBalancesSql(scoped: boolean, ownAdvancesOnly: boolean) {
  return `SELECT a.id,a.amount_paise-COALESCE((SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE advance_id=a.id),0) AS remaining,
      ${scoped ? "a.project_scope_json" : "NULL"} AS projectScope
    FROM labour_worker_advances a WHERE a.labour_id=? AND a.payment_date<=?
    ${ownAdvancesOnly ? "AND a.recorded_by=? AND a.project_scope_json IS NOT NULL" : ""}
    AND remaining>0 ORDER BY a.payment_date,a.created_at,a.id`;
}

// Match cash to the same scope as its offsets when a statement covers only an employee's projects.
export function ownWorkerAdvanceCashSql() {
  return `a.recorded_by=? AND a.project_scope_json IS NOT NULL
    AND NOT EXISTS (
      SELECT value FROM json_each(a.project_scope_json)
      EXCEPT SELECT value FROM json_each(?)
    )`;
}

export async function readWorkerAdvances(db: D1Database, labourId: string, cutoff: string, scoped: boolean, actorId?: string) {
  const { results } = await db.prepare(workerAdvanceBalancesSql(scoped, Boolean(actorId)))
    .bind(labourId, cutoff, ...(actorId ? [actorId] : [])).all<WorkerAdvanceBalance>();
  return results;
}

export type LabourPaymentReceipt = { r2Key: string; fileName: string; contentType: string; sizeBytes: number };
type AdvanceFunding = { employeeId: string; projectIds: string[] } | "COMPANY" | "LEGACY_COMPANY" | "EXTERNAL";

export async function postWorkerAdvance(
  db: D1Database, input: LabourPaymentInput, actorId: string, funding: AdvanceFunding, receipt?: LabourPaymentReceipt,
) {
  if (input.amountPaise <= 0 || input.projectAllocations.length) throw new ApiError(422, "INVALID_LABOUR_ADVANCE", "Enter a positive worker advance.");
  const labour = await db.prepare("SELECT id,name FROM labours WHERE id=? AND status='ACTIVE'").bind(input.labourId).first<{ id: string; name: string }>();
  if (!labour) throw new ApiError(404, "LABOUR_NOT_FOUND", "Active labourer not found.");
  const employee = typeof funding === "object" ? funding : undefined;
  const external = funding === "EXTERNAL";
  const accounts = external ? [] : funding === "COMPANY"
    ? [await requireCompanyWalletFunds(db, input.amountPaise)]
    : (await db.prepare(`SELECT id,available_paise AS availablePaise FROM financial_accounts
        WHERE available_paise>0 AND
          ${employee ? "holder_type='EMPLOYEE' AND holder_employee_id=?" : "holder_type='COMPANY' AND id<>'company-funds'"}
        ORDER BY available_paise DESC,id`).bind(...(employee ? [employee.employeeId] : [])).all<{ id: string; availablePaise: number }>()).results;
  let remaining = input.amountPaise;
  const debits: Array<{ id: string; amount: number }> = [];
  for (const account of accounts) {
    const amount = Math.min(remaining, account.availablePaise);
    if (!amount) break;
    debits.push({ id: account.id, amount });
    remaining -= amount;
  }
  if (!external && remaining) throw new ApiError(409, "INSUFFICIENT_FUNDS", employee
    ? "Insufficient available Employee Wallet funds." : "Insufficient available company funds.");
  const sourceAccountId = debits[0]?.id ?? null;
  const debitJson = JSON.stringify(debits);
  const id = crypto.randomUUID();
  const reference = input.reference || `LADV-${id.slice(0, 8).toUpperCase()}`;
  try {
    await db.batch([
      db.prepare("INSERT INTO idempotency_records (key,operation,actor_id,request_hash) VALUES (?, 'LABOUR_WORKER_ADVANCE',?,?)")
        .bind(input.idempotencyKey, actorId, id),
      ...(!external ? [db.prepare(`WITH debits AS (
        SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.amount') AS amount FROM json_each(?)
      )
      UPDATE financial_accounts
        SET available_paise=available_paise-(SELECT amount FROM debits WHERE debits.id=financial_accounts.id),
            updated_at=CURRENT_TIMESTAMP
        WHERE id IN (SELECT id FROM debits)
        AND (SELECT COUNT(*) FROM debits JOIN financial_accounts f ON f.id=debits.id AND f.available_paise>=debits.amount)=?`)
        .bind(debitJson, debits.length),
      db.prepare(`INSERT INTO ledger_entries (id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
        SELECT lower(hex(randomblob(16))),NULL,json_extract(value,'$.id'),'LABOUR_ADVANCE','DEBIT',
          CASE WHEN changes()=? THEN json_extract(value,'$.amount') END,'LABOUR_ADVANCE',?,?,?
        FROM json_each(?)`)
        .bind(debits.length, id, `Labour advance to ${labour.name}`, actorId, debitJson)] : []),
      db.prepare(`INSERT INTO labour_worker_advances (id,labour_id,account_id,amount_paise,payment_date,payment_mode,reference,notes,recorded_by,
        receipt_r2_key,receipt_file_name,receipt_content_type,receipt_size_bytes${employee ? ",project_scope_json" : ""})
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?${employee ? ",?" : ""})`)
        .bind(id, labour.id, sourceAccountId, input.amountPaise, input.paymentDate, input.paymentMode, reference, input.notes, actorId,
          receipt?.r2Key ?? null, receipt?.fileName ?? null, receipt?.contentType ?? null, receipt?.sizeBytes ?? null,
          ...(employee ? [JSON.stringify(employee.projectIds)] : [])),
      ...(external ? [db.prepare(`INSERT INTO expenses (id,category,description,amount_paise,amount_paid_paise,payment_status,
          expense_date,payee_name,reference,payment_method,notes,receipt_r2_key,receipt_file_name,created_by)
        VALUES (?,'Labour Advance','Labour advance',?,?,'PAID',?,?,?,?,?,?,?,?)`)
        .bind(id,input.amountPaise,input.amountPaise,input.paymentDate,labour.name,reference,input.paymentMode,input.notes,
          receipt?.r2Key ?? null,receipt?.fileName ?? null,actorId)] : []),
    ]);
  } catch {
    throw new ApiError(409, "PAYMENT_CONFLICT", "The advance was already submitted or available wallet funds changed.");
  }
  return { id, labourId: labour.id, labourName: labour.name, projectId: null, sourceAccountId,
    amountPaise: input.amountPaise, advancePaise: input.amountPaise, wageSettlementPaise: 0,
    paymentDate: input.paymentDate, paymentMode: input.paymentMode, reference };
}
