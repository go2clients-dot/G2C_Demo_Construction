import { sha256 } from "../lib/crypto";
import { ApiError } from "../lib/http";
import type { AuthUser } from "../types";

export function requestCapacitySql(statuses = "'PAID','AWAITING_VERIFICATION'") {
  return `(? IS NULL OR EXISTS (
    SELECT 1 FROM simple_payment_requests r
    WHERE r.id=? AND r.status NOT IN ('CANCELLED','REJECTED','PAID')
      AND r.amount_paise >= ? + COALESCE((SELECT SUM(t.amount_paise) FROM simple_payment_transactions t
        WHERE t.payment_request_id=r.id AND t.status IN (${statuses})),0)
  ))`;
}

export function updatePaymentRequest(db: D1Database, id: string, guard = "1", params: string[] = []) {
  const total = "(SELECT COALESCE(SUM(t.amount_paise),0) FROM simple_payment_transactions t WHERE t.payment_request_id=r.id";
  const paid = `${total} AND t.status='PAID')`;
  const committed = `${total} AND t.status IN ('PAID','AWAITING_VERIFICATION'))`;
  return db.prepare(`UPDATE simple_payment_requests AS r SET paid_amount_paise=${paid},
    status=CASE WHEN ${paid}>=r.amount_paise THEN 'PAID'
      WHEN ${committed}>=r.amount_paise THEN 'AWAITING_VERIFICATION'
      WHEN ${committed}>0 THEN 'PARTIALLY_PAID' ELSE 'PENDING' END,
    updated_at=CURRENT_TIMESTAMP WHERE r.id=? AND r.status<>'CANCELLED' AND ${guard}`).bind(id,...params);
}

export type LinkedPayment = {
  id: string;
  payment_request_id: string | null;
  payer_user_id: string;
  recipient_user_id: string;
  status: string;
  amount_paise: number;
};

export async function linkedPaymentForTransfer(db: D1Database, transferId: string) {
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='simple_payment_transactions'").first()) return null;
  return db.prepare(`SELECT t.* FROM fund_transfers f JOIN simple_payment_transactions t
    ON t.id=f.reference AND t.payer_user_id=f.initiated_by AND t.payment_type='INTERNAL_TRANSFER'
    WHERE f.id=?`).bind(transferId).first<LinkedPayment>();
}

export async function hasLinkedPaymentTransfers(db: D1Database, payment: LinkedPayment) {
  return Boolean(await db.prepare("SELECT 1 FROM fund_transfers WHERE reference=? AND initiated_by=? LIMIT 1")
    .bind(payment.id,payment.payer_user_id).first());
}

export async function decideLinkedPayment(db: D1Database, payment: LinkedPayment, user: AuthUser,
  decision: "CONFIRMED" | "REJECTED" | "CANCELLED", reason: string) {
  const confirm = decision === "CONFIRMED";
  if (user.id !== (decision === "CANCELLED" ? payment.payer_user_id : payment.recipient_user_id)) {
    throw new ApiError(403,"TRANSFER_DECISION_FORBIDDEN",decision === "CANCELLED"
      ? "Only the sender can cancel this pending transfer." : "Only the intended recipient can decide this transfer.");
  }
  const group = "reference=? AND initiated_by=?";
  const totals = `SELECT f.from_account_id accountId,SUM(f.amount_paise) amount
    FROM fund_transfers f WHERE f.${group.replace("initiated_by","f.initiated_by")} GROUP BY f.from_account_id`;
  const marker = crypto.randomUUID();
  const guarded = "EXISTS (SELECT 1 FROM idempotency_records WHERE key=?)";
  const status = confirm ? "PAID" : decision;
  const linked = [payment.id,payment.payer_user_id];
  const statements = [
    db.prepare(`UPDATE simple_payment_transactions SET status=?,verified_by=?,verified_at=CURRENT_TIMESTAMP,
      updated_at=CURRENT_TIMESTAMP,rejection_reason=?
      WHERE id=? AND status='AWAITING_VERIFICATION'
        AND (SELECT COALESCE(SUM(amount_paise),0) FROM fund_transfers WHERE ${group})=amount_paise
        AND NOT EXISTS (SELECT 1 FROM fund_transfers WHERE ${group} AND status<>'PENDING_RECEIPT')
        AND NOT EXISTS (SELECT 1 FROM (${totals}) due LEFT JOIN financial_accounts a ON a.id=due.accountId
          WHERE a.id IS NULL OR a.reserved_paise<due.amount)
        ${confirm ? `AND ${requestCapacitySql("'PAID'")}` : ""}`)
      .bind(status,user.id,confirm ? null : reason,payment.id,...linked,...linked,...linked,
        ...(confirm ? [payment.payment_request_id,payment.payment_request_id,payment.amount_paise] : [])),
    db.prepare(`INSERT INTO idempotency_records(key,operation,actor_id,request_hash)
      SELECT ?,'DECIDE_LINKED_TRANSFER',?,? WHERE changes()=1`).bind(marker,user.id,payment.id),
    db.prepare(`WITH due AS (${totals})
      UPDATE financial_accounts SET reserved_paise=reserved_paise-(SELECT amount FROM due WHERE accountId=financial_accounts.id),
        available_paise=available_paise+${confirm ? "0" : "(SELECT amount FROM due WHERE accountId=financial_accounts.id)"},
        updated_at=CURRENT_TIMESTAMP WHERE id IN (SELECT accountId FROM due) AND ${guarded}`).bind(...linked,marker),
    ...(confirm ? [
      db.prepare(`WITH incoming AS (SELECT to_account_id accountId,SUM(amount_paise) amount
        FROM fund_transfers WHERE ${group} GROUP BY to_account_id)
        UPDATE financial_accounts SET available_paise=available_paise+(SELECT amount FROM incoming WHERE accountId=financial_accounts.id),
          updated_at=CURRENT_TIMESTAMP WHERE id IN (SELECT accountId FROM incoming) AND ${guarded}`).bind(...linked,marker),
      ...(["DEBIT","CREDIT"] as const).map(direction => db.prepare(`INSERT INTO ledger_entries
        (id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
        SELECT lower(hex(randomblob(16))),project_id,${direction === "DEBIT" ? "from_account_id" : "to_account_id"},
          'INTERNAL_TRANSFER',?,amount_paise,'FUND_TRANSFER',id,?,? FROM fund_transfers
        WHERE ${group} AND ${guarded}`).bind(direction,reason,user.id,...linked,marker)),
    ] : []),
    db.prepare(`UPDATE fund_transfers SET status=?,decided_by=?,decided_at=CURRENT_TIMESTAMP,decision_reason=?
      WHERE ${group} AND ${guarded}`).bind(decision,user.id,reason,...linked,marker),
    ...(payment.payment_request_id ? [updatePaymentRequest(db,payment.payment_request_id,guarded,[marker])] : []),
    db.prepare("SELECT key FROM idempotency_records WHERE key=?").bind(marker),
  ];
  let committed: boolean;
  try {
    const result = await db.batch(statements);
    committed = result.at(-1)?.results[0] !== undefined;
  } catch {
    committed = Boolean(await db.prepare("SELECT key FROM idempotency_records WHERE key=?").bind(marker).first().catch(() => null));
    if (!committed) {
      throw new ApiError(503, "TRANSFER_STATUS_UNCERTAIN", "The decision could not be confirmed. Refresh the transfer status before retrying.");
    }
  }
  if (!committed) {
    throw new ApiError(409,"TRANSFER_DECISION_CONFLICT","The transfer is already decided, the reservation changed, or the request has insufficient remaining balance.");
  }
}

export async function paymentRetry(db: D1Database, operation: string, key: string | undefined, actor: string, input: unknown) {
  if (!key) return null;
  const hash = await sha256(JSON.stringify([key,input]));
  return {
    async replay() {
      const row = await db.prepare("SELECT operation,actor_id,request_hash,response_json FROM idempotency_records WHERE key=?")
        .bind(key).first<{operation:string;actor_id:string;request_hash:string;response_json:string|null}>();
      if (!row) return null;
      if (row.operation !== operation || row.actor_id !== actor || row.request_hash !== hash) {
        throw new ApiError(409,"PAYMENT_RETRY_CONFLICT","This retry key was already used for a different request.");
      }
      return row.response_json ? JSON.parse(row.response_json) as {id:string} : null;
    },
    statement(id: string) {
      return db.prepare(`INSERT INTO idempotency_records(key,operation,actor_id,request_hash,response_json)
        SELECT ?,?,?,?,? WHERE changes()=1`).bind(key,operation,actor,hash,JSON.stringify({id}));
    },
  };
}

// A reference or exact receipt file can identify a receipt. Matching only amount and date
// would reject genuine separate collections, particularly cash receipts.
export function receiptEvidence(reference: string | null | undefined, proof: string | null | undefined) {
  const ref = reference?.trim().toLowerCase() || null;
  return {ref,proof:proof || null};
}

export function receiptDuplicateQuery(clientId: string, projectId: string, reference: string | null | undefined,
  proof: string | null | undefined, excludeId: string, method: string) {
  const evidence = receiptEvidence(reference,proof);
  return {
    clientId,projectId,
    sql: `SELECT id,client_id clientId,project_id projectId,amount_paise amount,payment_date date,payment_mode method
      FROM client_payment_submissions WHERE status='CONFIRMED' AND id<>?
        AND ((? IS NOT NULL AND lower(trim(transaction_reference))=? AND (
          (client_id=? AND project_id=?) OR (payment_mode IN ('BANK_TRANSFER','UPI') AND ? IN ('BANK_TRANSFER','UPI'))
        )) OR (? IS NOT NULL AND receipt_r2_key=?))`,
    params:[excludeId,evidence.ref,evidence.ref,clientId,projectId,method,evidence.proof,evidence.proof],
  };
}

export async function originalReceipt(db: D1Database, duplicate: ReturnType<typeof receiptDuplicateQuery>,
  receipt: {amount: number;date: string;method: string}) {
  const existing = await db.prepare(duplicate.sql+" ORDER BY id LIMIT 1").bind(...duplicate.params)
    .first<{id:string;clientId:string;projectId:string;amount:number;date:string;method:string}>();
  if (!existing) return null;
  if (existing.clientId !== duplicate.clientId || existing.projectId !== duplicate.projectId || existing.amount !== receipt.amount || existing.date !== receipt.date || existing.method !== receipt.method) {
    throw new ApiError(409,"RECEIPT_REFERENCE_CONFLICT","This receipt reference is already recorded with different payment details.");
  }
  return existing.id;
}

export function projectRequestCapacitySql(kind: "transfer" | "receipt", includePending = false) {
  const relation = kind === "transfer" ? "fund_transfers" : "client_payment_submissions";
  const pending = kind === "transfer" ? "PENDING_RECEIPT" : "PENDING_CONFIRMATION";
  return `(? IS NULL OR EXISTS (SELECT 1 FROM payment_requests r
    WHERE r.id=? AND r.project_id=? AND r.status IN ('PENDING','PARTIALLY_FULFILLED')
      AND r.target_role ${kind === "transfer" ? "<>" : "="} 'CLIENT'
      AND r.amount_paise >= r.fulfilled_amount_paise + ?
        ${includePending ? `+ COALESCE((SELECT SUM(amount_paise) FROM ${relation} WHERE payment_request_id=r.id AND status='${pending}'),0)` : ""}
  ))`;
}

export async function financialProjectIds(db: D1Database, user: AuthUser): Promise<string[] | null> {
  if (user.role === "SUPER_ADMIN" || user.role === "OWNER") return null;
  const result = await db.prepare(`SELECT id FROM projects p WHERE
    EXISTS (SELECT 1 FROM project_employee_assignments a
      WHERE a.project_id=p.id AND a.employee_id=? AND a.removed_at IS NULL)
    OR (?='ADMIN' AND p.created_by=?) OR (?='CLIENT' AND EXISTS (
      SELECT 1 FROM project_clients pc WHERE pc.project_id=p.id AND pc.client_id=?
    ))`).bind(user.employeeId ?? "",user.role,user.id,user.role,user.clientId ?? "").all<{id:string}>();
  return result.results.map(row => row.id);
}

export async function assertFinancialProject(db: D1Database, user: AuthUser, projectId: string) {
  const scope = await financialProjectIds(db,user);
  if (scope !== null && !scope.includes(projectId)) {
    throw new ApiError(404,"PROJECT_NOT_FOUND","Project not found");
  }
}
