import { hasCommonEmployeeWallets } from "./employee-wallet.service";
import { getKolkataTodayIso, vendorPaymentSchema } from "@tavattam/shared";
import { z } from "zod";
import { sha256 } from "../lib/crypto";
import { ApiError } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AuthUser } from "../types";
import { companyWalletAccountFilter, requireCompanyWallet, requireOperationalWalletActor } from "./company-wallet.service";

export const vendorSettlementDate = z.iso.date().refine(date => date <= getKolkataTodayIso(), "Payment date cannot be in the future.");
export const vendorSettlementSchema = vendorPaymentSchema
  .omit({ expenseId: true, fundingSource: true, sourceAccountId: true, reference: true })
  .extend({ paymentDate: vendorSettlementDate, amountPaise: z.number().int().min(1).max(100_000_000_000) }).strict();

type SettlementInput = z.infer<typeof vendorSettlementSchema>;
const operation = "VENDOR_FIFO_SETTLEMENT";

export function canRecordVendorPayment(user: Pick<AuthUser, "role" | "permissions">) {
  return isAdministrativeRole(user.role) || user.role === "ACCOUNTS" || user.role === "SITE_SUPERVISOR" ||
    (user.role === "CIVIL_ENGINEER" && user.permissions.includes("expenses.create"));
}

export function companyVendorBillOwnerId(user: AuthUser) {
  return isAdministrativeRole(user.role) ? null : user.id;
}

// Some historical fully paid bills predate the recorded paid-amount column.
export const vendorBillPaidPaise = "CASE WHEN e.amount_paid_paise > 0 THEN e.amount_paid_paise WHEN e.payment_status = 'PAID' THEN e.amount_paise ELSE 0 END";

export function vendorPurchaseBillPredicate(hasPaymentType = true, hasExpenseTypeId = true, hasItems = true) {
  return `(e.settlement_type IS NULL OR e.settlement_type IN ('SITE_FUNDS', 'UNPAID_VENDOR'))
  AND NOT EXISTS (SELECT 1 FROM financial_accounts WHERE id = e.account_id AND holder_type NOT IN ('EMPLOYEE', 'COMPANY'))
  AND ${hasPaymentType ? "COALESCE(e.payment_type, 'EXPENSE') = 'EXPENSE' AND " : ""}(
    (e.vendor_id IS NOT NULL AND (UPPER(TRIM(e.category)) IN ('MATERIAL', 'MATERIALS')
    ${hasExpenseTypeId ? "OR EXISTS (SELECT 1 FROM expense_types WHERE id = e.expense_type_id AND UPPER(code) IN ('MATERIAL', 'MATERIALS'))" : ""}))
    ${hasItems ? "OR EXISTS (SELECT 1 FROM employee_purchase_items WHERE expense_id = e.id)" : ""}
  )`;
}

export function vendorPurchaseAccessScope(user: AuthUser, requireCivilEngineerAssignment = false) {
  const owner = companyVendorBillOwnerId(user);
  if (owner === null) return { sql: "", params: [] };
  return {
    sql: `AND (
    (e.project_id IS NULL AND e.created_by = ?)
    OR EXISTS (
      SELECT 1 FROM project_employee_assignments a JOIN employees emp ON emp.id = a.employee_id
      WHERE a.project_id = e.project_id AND a.removed_at IS NULL
        AND (a.employee_id = ? OR emp.user_id = ?)
        ${user.role === "SITE_SUPERVISOR" ? "AND a.role = 'SITE_SUPERVISOR'" : ""}
        ${requireCivilEngineerAssignment && user.role === "CIVIL_ENGINEER" ? "AND a.role = 'CIVIL_ENGINEER'" : ""}
    )
  )`,
    params: [owner, user.employeeId ?? "", user.id],
  };
}

function purchaseScope(vendorId: string, user: AuthUser, paymentDate: string) {
  const access = vendorPurchaseAccessScope(user);
  return {
    sql: `e.vendor_id = ? AND e.corrected_by_id IS NULL AND e.expense_date <= ?
      AND ${vendorPurchaseBillPredicate()} ${access.sql}`,
    params: [vendorId, paymentDate, ...access.params],
  };
}

async function readFundingWallet(db: D1Database, user: AuthUser, companyFunding: boolean, canonical: boolean) {
  if (companyFunding) return requireCompanyWallet(db);
  return db.prepare(`SELECT id, available_paise AS availablePaise FROM financial_accounts
    WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ? AND (? = 0 OR project_id IS NULL)
    ORDER BY (project_id IS NULL) DESC, available_paise DESC, id LIMIT 1`)
    .bind(user.employeeId ?? "", Number(canonical)).first<{ id: string; availablePaise: number }>();
}

export async function getVendorSettlement(db: D1Database, user: AuthUser, vendorId: string, paymentDate: string) {
  const scope = purchaseScope(vendorId, user, paymentDate);
  const canonical = await hasCommonEmployeeWallets(db);
  requireOperationalWalletActor(user, canonical);
  const companyFunding = canonical ? user.role === "OWNER" : isAdministrativeRole(user.role);
  const [summary, wallet] = await Promise.all([
    db.prepare(`SELECT v.name AS vendorName, COALESCE(SUM(e.amount_paise), 0) AS totalInvoicedPaise,
      COALESCE(SUM(${vendorBillPaidPaise}), 0) AS totalPaidPaise,
      COALESCE(SUM(MAX(e.amount_paise - (${vendorBillPaidPaise}), 0)), 0) AS outstandingPaise
      FROM vendors v LEFT JOIN expenses e ON e.vendor_id = v.id AND ${scope.sql}
      WHERE v.id = ? GROUP BY v.id`)
      .bind(...scope.params, vendorId).first<{
        vendorName: string; totalInvoicedPaise: number; totalPaidPaise: number; outstandingPaise: number;
      }>(),
    readFundingWallet(db, user, companyFunding, canonical),
  ]);
  if (!summary) throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found.");
  return { ...summary, wallet, walletLabel: companyFunding ? "Company Wallet" : "Employee Wallet" };
}

export async function settleVendorPurchases(db: D1Database, user: AuthUser, vendorId: string, input: SettlementInput) {
  const { idempotencyKey, paymentDate, paymentMode, amountPaise, notes } = input;
  const requestHash = await sha256(JSON.stringify({ vendorId, paymentDate, paymentMode, amountPaise, notes }));
  const groupPrefix = idempotencyKey + ":";
  const group = groupPrefix + "*";
  const payment = { id: idempotencyKey, paymentDate, paymentMode, amountPaise };
  const response = async (idempotent: boolean) => {
    const { wallet, ...summary } = await getVendorSettlement(db, user, vendorId, paymentDate);
    return { ...summary, payment, availablePaise: wallet?.availablePaise ?? 0, idempotent };
  };
  const isReplay = async () => {
    const existing = await db.prepare("SELECT operation, actor_id, request_hash FROM idempotency_records WHERE key = ?")
      .bind(idempotencyKey).first<{ operation: string; actor_id: string; request_hash: string }>();
    if (!existing) return false;
    if (existing.operation !== operation || existing.actor_id !== user.id || existing.request_hash !== requestHash) {
      throw new ApiError(409, "VENDOR_SETTLEMENT_KEY_CONFLICT", "This payment reference was already used.");
    }
    return true;
  };
  if (await isReplay()) return response(true);

  const { outstandingPaise, wallet, walletLabel } = await getVendorSettlement(db, user, vendorId, paymentDate);
  if (amountPaise > outstandingPaise) {
    // A concurrent retry may have committed after the first idempotency read.
    if (await isReplay()) return response(true);
    throw new ApiError(422, "OVERPAYMENT_NOT_ALLOWED", "Payment exceeds the outstanding purchase balance for this date.");
  }
  if (!wallet || amountPaise > wallet.availablePaise) {
    if (await isReplay()) return response(true);
    throw new ApiError(409, "INSUFFICIENT_FUNDS", `The ${walletLabel} has insufficient available funds.`);
  }

  const scope = purchaseScope(vendorId, user, paymentDate);
  const companyFunding = wallet.id === "company-funds";
  const walletScope = companyFunding ? companyWalletAccountFilter : "id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?";
  const walletParams = companyFunding ? [wallet.id] : [wallet.id, user.employeeId ?? ""];
  try {
    await db.batch([
      db.prepare("INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, ?, ?, ?)")
        .bind(idempotencyKey, operation, user.id, requestHash),
      // Compute FIFO inside the write transaction against the current, authorized outstanding bills.
      db.prepare(`WITH eligible AS (
        SELECT e.id, e.project_id, e.amount_paise - e.amount_paid_paise AS outstanding,
          COALESCE(SUM(e.amount_paise - e.amount_paid_paise) OVER (
            ORDER BY e.expense_date, e.created_at, e.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ), 0) AS prior
        FROM expenses e WHERE ${scope.sql} AND (${vendorBillPaidPaise}) < e.amount_paise
      )
      INSERT INTO vendor_payments (id, expense_id, vendor_id, project_id, source_account_id, funding_source,
        amount_paise, payment_date, payment_mode, reference, notes, recorded_by, idempotency_key)
      SELECT lower(hex(randomblob(16))), id, ?, project_id, ?, 'FINANCIAL_ACCOUNT',
        MIN(outstanding, ? - prior), ?, ?, ?, ?, ?, ? || id
      FROM eligible WHERE prior < ?`)
        .bind(...scope.params, vendorId, wallet.id, amountPaise, paymentDate, paymentMode, idempotencyKey, notes, user.id, groupPrefix, amountPaise),
      db.prepare(`UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
        WHERE ${walletScope} AND available_paise >= ?
        AND (SELECT SUM(amount_paise) FROM vendor_payments WHERE idempotency_key GLOB ?) = ?`)
        .bind(amountPaise, ...walletParams, amountPaise, group, amountPaise),
      // The required action type rolls back all allocations if the guarded debit did not happen.
      db.prepare(`INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, notes)
        VALUES (?, ?, CASE WHEN changes() = 1 THEN 'VENDOR_PAYMENT_RECORDED' END, 'VENDOR', ?, ?)`)
        .bind(crypto.randomUUID(), user.id, vendorId, `FIFO vendor settlement ${idempotencyKey}`),
      db.prepare(`UPDATE expenses SET
        amount_paid_paise = amount_paid_paise + vp.amount_paise,
        payment_status = CASE WHEN amount_paid_paise + vp.amount_paise = expenses.amount_paise THEN 'PAID' ELSE 'PARTIALLY_PAID' END
        FROM (SELECT expense_id, amount_paise FROM vendor_payments WHERE idempotency_key GLOB ?) vp
        WHERE expenses.id = vp.expense_id`)
        .bind(group),
      db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise,
        reference_type, reference_id, description, created_by)
        SELECT lower(hex(randomblob(16))), project_id, source_account_id, 'VENDOR_PAYMENT', 'DEBIT',
          CASE WHEN changes() = (SELECT COUNT(*) FROM vendor_payments WHERE idempotency_key GLOB ?) THEN amount_paise END,
          'VENDOR_PAYMENT', id, 'Vendor payment to ' || (SELECT name FROM vendors WHERE id = ?), ?
        FROM vendor_payments WHERE idempotency_key GLOB ?`).bind(group, vendorId, user.id, group),
    ]);
  } catch {
    if (await isReplay()) return response(true);
    throw new ApiError(409, "VENDOR_SETTLEMENT_CONFLICT", "Outstanding bills or available funds changed. Refresh and try again.");
  }
  return response(false);
}
