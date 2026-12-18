import { hasCommonEmployeeWallets, requireEmployeeWallet } from "./employee-wallet.service";
import { assertFinancialProject, paymentRetry } from "./payment-safety.service";
import { requireCompanyWallet } from "./company-wallet.service";
import {
  formatCurrencyInr,
  formatDateIso,
  getKolkataDateParts,
  type EmployeeFundRequestDisburseInput,
  type EmployeeFundRequestReviewInput,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { createNotification, getEmployeeUserId } from "../lib/notifications";
import { isAdministrativeRole } from "../lib/permissions";
import type { AuthUser } from "../types";

async function getRequestColumns(db: D1Database): Promise<Set<string>> {
  try {
    const info = await db
      .prepare("PRAGMA table_info(employee_fund_requests)")
      .all<{ name: string }>();
    return new Set((info.results ?? []).map((c) => c.name));
  } catch {
    return new Set();
  }
}

async function ensureEmployeeCustodyAccount(
  db: D1Database,
  projectId: string | null,
  employeeId: string,
): Promise<{ id: string }> {
  if (await hasCommonEmployeeWallets(db)) return requireEmployeeWallet(db,employeeId);
  if (!projectId) throw new ApiError(422,"PROJECT_REQUIRED","Select an assigned project.");
  const existing = await db
    .prepare(
      "SELECT id FROM financial_accounts WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ? LIMIT 1",
    )
    .bind(projectId, employeeId)
    .first<{ id: string }>();

  if (existing) return existing;

  const empRow = await db
    .prepare("SELECT full_name FROM employees WHERE id = ?")
    .bind(employeeId)
    .first<{ full_name: string }>();
  const newAccountId = crypto.randomUUID();
  const accountName = `${empRow?.full_name || "Employee"} Custody Account`;
  await db
    .prepare(
      `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
       VALUES (?, ?, 'EMPLOYEE', ?, ?, 0, 0)`,
    )
    .bind(newAccountId, projectId, employeeId, accountName)
    .run();
  return { id: newAccountId };
}

interface AtomicAllocationParams {
  db: D1Database;
  user: AuthUser;
  requestId: string;
  projectId: string | null;
  companyAccountId: string;
  employeeAccountId: string;
  amountPaise: number;
  fromStatus: "PENDING" | "APPROVED";
  debitColumn: "available_paise" | "reserved_paise";
  transferDate: string;
  paymentMode: string;
  reference: string;
  notes: string;
  transferIdemKey: string;
  recordRetry?: (id:string) => D1PreparedStatement;
  approvalReason?: string | null;
}

async function executeAtomicFundAllocation(params: AtomicAllocationParams) {
  const {
    db,
    user,
    requestId,
    projectId,
    companyAccountId,
    employeeAccountId,
    amountPaise,
    fromStatus,
    debitColumn,
    transferDate,
    paymentMode,
    reference,
    notes,
    transferIdemKey,
    recordRetry,
    approvalReason,
  } = params;

  const transferId = crypto.randomUUID();
  const columns = await getRequestColumns(db);
  const hasPhase2Cols =
    columns.has("disbursed_amount_paise") &&
    columns.has("disbursed_by") &&
    columns.has("disbursed_at");

  let updateReqStmt: D1PreparedStatement;
  if (fromStatus === "PENDING") {
    if (hasPhase2Cols && columns.has("approval_reason")) {
      updateReqStmt = db
        .prepare(
          `UPDATE employee_fund_requests
           SET status = 'DISBURSED',
               approved_amount_paise = ?,
               approval_reason = ?,
               reviewed_by = ?,
               reviewed_at = CURRENT_TIMESTAMP,
               fund_transfer_id = ?,
               disbursed_amount_paise = ?,
               disbursed_by = ?,
               disbursed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'PENDING' AND fund_transfer_id IS NULL
             AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
        )
        .bind(
          amountPaise,
          approvalReason ?? null,
          user.id,
          transferId,
          amountPaise,
          user.id,
          requestId,
          transferId,
        );
    } else if (hasPhase2Cols) {
      updateReqStmt = db
        .prepare(
          `UPDATE employee_fund_requests
           SET status = 'DISBURSED',
               approved_amount_paise = ?,
               reviewed_by = ?,
               reviewed_at = CURRENT_TIMESTAMP,
               fund_transfer_id = ?,
               disbursed_amount_paise = ?,
               disbursed_by = ?,
               disbursed_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'PENDING' AND fund_transfer_id IS NULL
             AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
        )
        .bind(
          amountPaise,
          user.id,
          transferId,
          amountPaise,
          user.id,
          requestId,
          transferId,
        );
    } else {
      updateReqStmt = db
        .prepare(
          `UPDATE employee_fund_requests
           SET status = 'DISBURSED',
               approved_amount_paise = ?,
               reviewed_by = ?,
               reviewed_at = CURRENT_TIMESTAMP,
               fund_transfer_id = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'PENDING' AND fund_transfer_id IS NULL
             AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
        )
        .bind(amountPaise, user.id, transferId, requestId, transferId);
    }
  } else {
    updateReqStmt = hasPhase2Cols
      ? db
          .prepare(
            `UPDATE employee_fund_requests
             SET status = 'DISBURSED', fund_transfer_id = ?, disbursed_amount_paise = ?, disbursed_by = ?, disbursed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'APPROVED' AND fund_transfer_id IS NULL
               AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
          )
          .bind(transferId, amountPaise, user.id, requestId, transferId)
      : db
          .prepare(
            `UPDATE employee_fund_requests
             SET status = 'DISBURSED', fund_transfer_id = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'APPROVED' AND fund_transfer_id IS NULL
               AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
          )
          .bind(transferId, requestId, transferId);
  }

  const statements: D1PreparedStatement[] = [];
  statements.push(
    db
      .prepare(
        `INSERT INTO fund_transfers (
           id, project_id, from_account_id, to_account_id, amount_paise,
           transfer_date, payment_mode, reference, notes, status, transfer_type,
           initiated_by, decided_by, decided_at, decision_reason, idempotency_key
         )
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', 'COMPANY_TO_ENGINEER', ?, ?, CURRENT_TIMESTAMP, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM employee_fund_requests
           WHERE id = ? AND status = ? AND fund_transfer_id IS NULL
         ) AND EXISTS (SELECT 1 FROM financial_accounts WHERE id = ? AND ${debitColumn} >= ?)`,
      )
      .bind(
        transferId,
        projectId,
        companyAccountId,
        employeeAccountId,
        amountPaise,
        transferDate,
        paymentMode,
        reference,
        notes,
        user.id,
        user.id,
        notes,
        transferIdemKey,
        requestId,
        fromStatus,
        companyAccountId,
        amountPaise,
      ),
    updateReqStmt,
    ...(recordRetry ? [recordRetry(transferId)] : []),
    db
      .prepare(
        `UPDATE financial_accounts
         SET ${debitColumn} = ${debitColumn} - ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND ${debitColumn} >= ?
           AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(amountPaise, companyAccountId, amountPaise, transferId),
    db
      .prepare(
        `UPDATE financial_accounts
         SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(amountPaise, employeeAccountId, transferId),
    db
      .prepare(
        `INSERT INTO ledger_entries (
           id, project_id, account_id, transaction_type, direction,
           amount_paise, reference_type, reference_id, description, created_by
         )
         SELECT ?, ?, ?, 'INTERNAL_TRANSFER', 'DEBIT', ?, 'FUND_TRANSFER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        projectId,
        companyAccountId,
        amountPaise,
        transferId,
        `Fund request allocation (${reference})`,
        user.id,
        transferId,
      ),
    db
      .prepare(
        `INSERT INTO ledger_entries (
           id, project_id, account_id, transaction_type, direction,
           amount_paise, reference_type, reference_id, description, created_by
         )
         SELECT ?, ?, ?, 'INTERNAL_TRANSFER', 'CREDIT', ?, 'FUND_TRANSFER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        projectId,
        employeeAccountId,
        amountPaise,
        transferId,
        `Fund request allocation (${reference})`,
        user.id,
        transferId,
      ),
    db
      .prepare(
        `INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes)
         SELECT ?, ?, ?, 'FUND_REQUEST_DISBURSED', 'EMPLOYEE_FUND_REQUEST', ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        projectId,
        user.id,
        requestId,
        `Allocated ${formatCurrencyInr(amountPaise)} (Transfer ${reference})`,
        transferId,
      ),
  );

  try {
    await db.batch(statements);
  } catch (err: any) {
    throw new ApiError(
      409,
      "ALLOCATION_CONFLICT",
      err?.message || "Fund allocation conflict or duplicate attempt",
    );
  }

  const verified = await db
    .prepare(
      "SELECT status, fund_transfer_id FROM employee_fund_requests WHERE id = ?",
    )
    .bind(requestId)
    .first<{ status: string; fund_transfer_id: string | null }>();

  if (
    !verified ||
    verified.status !== "DISBURSED" ||
    verified.fund_transfer_id !== transferId
  ) {
    throw new ApiError(
      409,
      "ALLOCATION_CONFLICT",
      "Fund allocation could not be completed atomically",
    );
  }

  return transferId;
}

/**
 * Shared service to review (approve or reject) an employee fund request.
 * Approving reserves funds in the project's company account without crediting
 * any employee custody balance until an explicit confirmed disbursement occurs.
 */
export async function reviewEmployeeFundRequest(
  db: D1Database,
  user: AuthUser,
  requestId: string,
  input: EmployeeFundRequestReviewInput,
  commonWallet = false,
) {
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Only administrators can review employee fund requests",
    );
  }

  const request = await db
    .prepare(
      `SELECT id, project_id, requester_employee_id, requested_amount_paise, approved_amount_paise,
              purpose, status, fund_transfer_id
       FROM employee_fund_requests
       WHERE id = ?`,
    )
    .bind(requestId)
    .first<any>();

  if (!request) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Fund request not found");
  }

  if (request.project_id) await assertFinancialProject(db,user,request.project_id);
  if (request.status !== "PENDING") {
    throw new ApiError(
      409,
      "ALREADY_DECIDED",
      `Fund request is already in ${request.status} status`,
    );
  }

  if (input.decision === "REJECT") {
    await db
      .prepare(
        `UPDATE employee_fund_requests
         SET status = 'REJECTED', rejection_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'`,
      )
      .bind(input.reason || "Rejected by administrator", user.id, requestId)
      .run();

    const reqUserId = await getEmployeeUserId(db, request.requester_employee_id);
    if (reqUserId && reqUserId !== user.id) {
      await createNotification(db, {
        userId: reqUserId,
        projectId: request.project_id,
        type: "FUND_REQUEST_REJECTED",
        title: "Fund Request Rejected",
        message: `Your fund request for "${request.purpose || "Site Expense"}" (${formatCurrencyInr(Number(request.requested_amount_paise))}) was rejected.${input.reason ? ` Reason: ${input.reason}` : ""}`,
        targetPath: "/employee-money-management",
        dedupeKey: `fr_rej_${requestId}`,
      });
    }

    return { id: requestId, status: "REJECTED" as const };
  }

  if (await hasCommonEmployeeWallets(db) && user.role !== "OWNER") {
    throw new ApiError(403, "COMPANY_WALLET_FORBIDDEN", "Only the Owner can allocate Company Wallet funds.");
  }

  const requestedAmount = Number(request.requested_amount_paise);
  const approvedAmount = input.approvedAmountPaise ?? requestedAmount;
  if (approvedAmount <= 0 || approvedAmount > requestedAmount) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "Approved amount must be positive and cannot exceed the requested amount",
    );
  }

  const trimmedReason = input.reason.trim();
  if (approvedAmount !== requestedAmount && !trimmedReason) {
    throw new ApiError(
      422,
      "REASON_REQUIRED",
      "A reason is required when the approved amount differs from the requested amount",
    );
  }

  const usesCompanyWallet = commonWallet || await hasCommonEmployeeWallets(db);
  const companyAccount = usesCompanyWallet ? await requireCompanyWallet(db) : await db.prepare(
    "SELECT id, available_paise AS availablePaise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY' LIMIT 1",
  ).bind(request.project_id).first<{ id: string; availablePaise: number }>();

  if (!companyAccount) throw new ApiError(422, "NO_COMPANY_ACCOUNT", "No company project financial account found to fund this request");
  if (companyAccount.availablePaise < approvedAmount) {
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "Company funds are insufficient to approve this request");
  }

  const columns = await getRequestColumns(db);
  const approvalReason = columns.has("approval_reason");
  const recordsReservationAccount = columns.has("reserved_account_id");
  const result = await db.batch([
    db.prepare(`UPDATE financial_accounts
      SET available_paise = available_paise - ?, reserved_paise = reserved_paise + ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND available_paise >= ? AND EXISTS (SELECT 1 FROM employee_fund_requests WHERE id = ? AND status = 'PENDING')`)
      .bind(approvedAmount, approvedAmount, companyAccount.id, approvedAmount, requestId),
    db.prepare(`UPDATE employee_fund_requests SET status = 'APPROVED', approved_amount_paise = ?,
      ${approvalReason ? "approval_reason = ?," : ""} ${recordsReservationAccount ? "reserved_account_id = ?," : ""}
      reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND status = 'PENDING' AND changes() = 1`)
      .bind(approvedAmount, ...(approvalReason ? [trimmedReason || null] : []), ...(recordsReservationAccount ? [companyAccount.id] : []),
        user.id, requestId),
  ]);
  if (!result[1]?.meta.changes) {
    throw new ApiError(409, "FUND_REQUEST_APPROVAL_CONFLICT", "The request was already reviewed or company funds are insufficient.");
  }

  const reqUserId = await getEmployeeUserId(db, request.requester_employee_id);
  if (reqUserId && reqUserId !== user.id) {
    const amountSummary =
      approvedAmount !== requestedAmount
        ? `Requested: ${formatCurrencyInr(requestedAmount)}, Approved: ${formatCurrencyInr(approvedAmount)}${trimmedReason ? ` (${trimmedReason})` : ""}`
        : `Requested & Approved: ${formatCurrencyInr(approvedAmount)}`;

    await createNotification(db, {
      userId: reqUserId,
      projectId: request.project_id,
      type: "FUND_REQUEST_APPROVED",
      title: "Fund Request Approved",
      message: `Your fund request for "${request.purpose || "Site Expense"}" was approved (${amountSummary}). Awaiting disbursement.`,
      targetPath: "/employee-money-management",
      dedupeKey: `fr_app_${requestId}`,
    });
  }

  return {
    id: requestId,
    status: "APPROVED" as const,
    requestedAmountPaise: requestedAmount,
    approvedAmountPaise: approvedAmount,
    approvalReason: trimmedReason || null,
    reservedAccountId: String(companyAccount.id),
  };
}

/**
 * Shared service to complete allocation for a legacy APPROVED employee fund request.
 * Transfers reserved company funds to the employee's custody account atomically and idempotently.
 */
export async function disburseEmployeeFundRequest(
  db: D1Database,
  user: AuthUser,
  requestId: string,
  input: EmployeeFundRequestDisburseInput,
) {
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Only administrators can disburse employee fund requests",
    );
  }

  const request = await db
    .prepare(
      "SELECT * FROM employee_fund_requests WHERE id = ?",
    )
    .bind(requestId)
    .first<any>();

  if (!request) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Fund request not found");
  }

  if (request.project_id) await assertFinancialProject(db,user,request.project_id);

  const retry = await paymentRetry(db,"DISBURSE_FUND_REQUEST",input.idempotencyKey,user.id,{requestId,...input});
  const replayResult = (transferId:string) => ({id:requestId,status:"DISBURSED" as const,fundTransferId:transferId,
    disbursedAmountPaise:Number(request.approved_amount_paise ?? request.requested_amount_paise),idempotent:true});
  const saved = await retry?.replay();
  if (saved) return replayResult(saved.id);

  if (request.status === "DISBURSED" || request.fund_transfer_id) {
    throw new ApiError(
      409,
      "ALREADY_DISBURSED",
      "This fund request has already been allocated",
    );
  }

  if (request.status !== "APPROVED") {
    throw new ApiError(
      409,
      "INVALID_STATUS",
      `Only APPROVED fund requests can complete legacy allocation (current status: ${request.status})`,
    );
  }

  const disbursedAmount = Number(
    request.approved_amount_paise ?? request.requested_amount_paise,
  );
  if (disbursedAmount <= 0) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "Allocated amount must be positive",
    );
  }

  if (await hasCommonEmployeeWallets(db) && user.role !== "OWNER") {
    throw new ApiError(403, "COMPANY_WALLET_FORBIDDEN", "Only the Owner can allocate Company Wallet funds.");
  }

  const companyAccount = request.reserved_account_id
    ? await db.prepare("SELECT id, reserved_paise FROM financial_accounts WHERE id = ? AND holder_type = 'COMPANY'")
      .bind(request.reserved_account_id).first<{ id: string; reserved_paise: number }>()
    : await db.prepare("SELECT id, reserved_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY' LIMIT 1")
      .bind(request.project_id).first<{ id: string; reserved_paise: number }>();

  if (!companyAccount) {
    throw new ApiError(
      422,
      "NO_COMPANY_ACCOUNT",
      "No company project financial account found for allocation",
    );
  }

  if (Number(companyAccount.reserved_paise) < disbursedAmount) {
    throw new ApiError(
      409,
      "INSUFFICIENT_RESERVED_FUNDS",
      "Reserved company funds are insufficient for this allocation",
    );
  }

  const employeeAccount = await ensureEmployeeCustodyAccount(
    db,
    request.project_id,
    request.requester_employee_id,
  );

  const { year, month, day } = getKolkataDateParts();
  const transferDate = input.transferDate || formatDateIso(year, month, day);
  const transferIdemKey = input.idempotencyKey || `efr_disb_${requestId}`;
  const reference =
    input.reference?.trim() || `EFR-${requestId.slice(0, 8).toUpperCase()}`;
  const notes =
    input.notes?.trim() || `Allocation for fund request: ${request.purpose}`;

  let transferId: string;
  try {
    transferId = await executeAtomicFundAllocation({
    db,
    user,
    requestId,
    projectId: request.project_id,
    companyAccountId: companyAccount.id,
    employeeAccountId: employeeAccount.id,
    amountPaise: disbursedAmount,
    fromStatus: "APPROVED",
    debitColumn: "reserved_paise",
    transferDate,
    paymentMode: input.paymentMode || "BANK_TRANSFER",
    reference,
    notes,
    transferIdemKey,
    recordRetry: retry?.statement,
  });

  } catch (error) {
    const prior = await retry?.replay();
    if (prior) return replayResult(prior.id);
    throw error;
  }

  const reqUserId = await getEmployeeUserId(db, request.requester_employee_id);
  if (reqUserId && reqUserId !== user.id) {
    await createNotification(db, {
      userId: reqUserId,
      projectId: request.project_id,
      type: "FUND_REQUEST_DISBURSED",
      title: "Funds Allocated",
      message: `${formatCurrencyInr(disbursedAmount)} has been allocated to your custody account for "${request.purpose || "Site Expense"}" (Ref: ${reference}).`,
      targetPath: "/employee-money-management",
      dedupeKey: `fr_disb_${requestId}`,
    });
  }

  return {
    id: requestId,
    status: "DISBURSED" as const,
    fundTransferId: transferId,
    fundTransferReference: reference,
    disbursedAmountPaise: disbursedAmount,
    employeeAccountId: employeeAccount.id,
  };
}

export async function releaseEmployeeFundRequest(db: D1Database,user: AuthUser,requestId: string,reason: string) {
  const request = await db.prepare("SELECT * FROM employee_fund_requests WHERE id=?").bind(requestId).first<any>();
  if (!request || (!isAdministrativeRole(user.role) && request.requester_employee_id !== user.employeeId)) {
    throw new ApiError(404,"REQUEST_NOT_FOUND","Fund request not found.");
  }
  if (request.project_id && isAdministrativeRole(user.role)) await assertFinancialProject(db,user,request.project_id);
  if (request.status === "PENDING") {
    const result = await db.prepare(`UPDATE employee_fund_requests SET status='CANCELLED',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,
      rejection_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='PENDING'`).bind(user.id,reason,requestId).run();
    if (result.meta.changes) return {id:requestId,status:"CANCELLED" as const};
  } else if (request.status === "APPROVED" && isAdministrativeRole(user.role)) {
    const amount = Number(request.approved_amount_paise ?? request.requested_amount_paise);
    let accountId = request.reserved_account_id as string | null;
    if (!accountId) {
      const legacy = await db.prepare(`SELECT id FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY'
        AND reserved_paise>=? ORDER BY id LIMIT 2`).bind(request.project_id,amount).all<{id:string}>();
      if (legacy.results.length !== 1) {
        throw new ApiError(409,"RESERVATION_ACCOUNT_UNRESOLVED","The historical reservation account could not be identified safely.");
      }
      accountId = legacy.results[0]!.id;
    }
    const [decision] = await db.batch([
      db.prepare(`UPDATE employee_fund_requests SET status='CANCELLED',reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP,
        rejection_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='APPROVED' AND fund_transfer_id IS NULL
        AND EXISTS (SELECT 1 FROM financial_accounts WHERE id=? AND holder_type='COMPANY' AND reserved_paise>=?)`)
        .bind(user.id,reason,requestId,accountId,amount),
      db.prepare(`UPDATE financial_accounts SET reserved_paise=reserved_paise-?,available_paise=available_paise+?,
        updated_at=CURRENT_TIMESTAMP WHERE id=? AND changes()=1`).bind(amount,amount,accountId),
    ]);
    if (decision?.meta.changes) return {id:requestId,status:"CANCELLED" as const};
  }
  throw new ApiError(409,"REQUEST_CANNOT_BE_CANCELLED","The request is already decided or its reservation cannot be safely released.");
}

export async function insertEmployeeFundRequest(db: D1Database,user: AuthUser,employeeId: string,input: {
  projectId?:string|null;requestedAmountPaise:number;purpose:string;description?:string;idempotencyKey?:string;
}) {
  const retry = await paymentRetry(db,"CREATE_EMPLOYEE_FUND_REQUEST",input.idempotencyKey,user.id,{employeeId,...input});
  const previous = await retry?.replay();
  if (previous) return {id:previous.id,replayed:true};
  const id = crypto.randomUUID();
  const description = (await getRequestColumns(db)).has("description");
  try {
    await db.batch([
      db.prepare(`INSERT INTO employee_fund_requests(id,project_id,requester_employee_id,requested_amount_paise,purpose,status${description ? ",description" : ""})
        VALUES (?,?,?,?,?,'PENDING'${description ? ",?" : ""})`).bind(id,input.projectId ?? null,employeeId,input.requestedAmountPaise,input.purpose,
        ...(description ? [input.description?.trim() || null] : [])),
      ...(retry ? [retry.statement(id)] : []),
    ]);
  } catch (error) {
    const previous = await retry?.replay();
    if (previous) return {id:previous.id,replayed:true};
    throw error;
  }
  return {id,replayed:false};
}
