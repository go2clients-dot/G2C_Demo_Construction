import { adminEmployeeWalletVisibility, hasCommonEmployeeWallets, readEmployeeWallet } from "../services/employee-wallet.service";
import { assertFinancialProject, financialProjectIds } from "../services/payment-safety.service";
import { hasWorkerAdvances } from "../services/labour-worker-advances.service";
import { Hono, type Handler } from "hono";
import {
  employeeFundRequestDisburseSchema,
  employeeFundRequestInputSchema,
  employeeFundRequestReviewSchema,
  employeeFundReturnDecisionSchema,
  employeeFundReturnInputSchema,
  employeeMaterialPurchaseSchema,
  formatCurrencyInr,
  otherExpenseInputSchema,
  isOperationalExpenseCategory,
  manualExpenseCategoryMessage,
  type EmployeeAssignedProjectOption,
  type EmployeeBalanceAccountItem,
  type EmployeeFundRequestItem,
  type EmployeeMoneyWorkspaceResponse,
  type EmployeeVendorOption,
} from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { createNotifications, getAdminUserIds } from "../lib/notifications";
import { isAdministrativeRole } from "../lib/permissions";
import { hasModulePermission, requireAnyModule, requireModule } from "../middleware/auth";
import { canFundCompanyWallet, readCompanyWallet, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { getActivePlan } from "../services/plan-validator.service";
import {
  disburseEmployeeFundRequest,
  reviewEmployeeFundRequest,
  insertEmployeeFundRequest,
  releaseEmployeeFundRequest,
} from "../services/employee-fund-requests.service";
import {
  deleteExpenseRecord,
  queryEmployeeFundReturns,
  queryEmployeePurchases,
  queryEmployeeUnifiedTransactions,
  recordEmployeeMaterialPurchase,
  recordOtherExpense,
  requestEmployeeFundReturn,
  reviewEmployeeFundReturn,
  updateExpenseDetails,
} from "../services/employee-money-operations.service";
import type { AppBindings, AuthUser } from "../types";

export const employeeMoneyManagementRoutes = new Hono<AppBindings>();

employeeMoneyManagementRoutes.use("*", async (context, next) => {
  const user = context.get("user") as AuthUser | undefined;
  if (!user || user.role === "CLIENT") {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Employee Money Management is restricted to internal workspace users",
    );
  }
  await next();
});

/**
 * GET /api/employee-money-management/my-balance
 * Lightweight authorized endpoint for the header balance indicator near the notification bell.
 * Strictly returns only the authenticated employee's own custody balance.
 */
employeeMoneyManagementRoutes.get("/my-balance", async (context) => {
  const user = context.get("user") as AuthUser;
  if (!user.employeeId || user.role === "OWNER" || user.role === "SUPER_ADMIN") {
    return context.json({
      employeeId: null,
      totalAvailablePaise: 0,
      totalReservedPaise: 0,
    });
  }

  const row = await context.env.DB.prepare(
    `SELECT
       COALESCE(SUM(available_paise), 0) AS totalAvailablePaise,
       COALESCE(SUM(reserved_paise), 0) AS totalReservedPaise
     FROM financial_accounts
     WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ?`,
  )
    .bind(user.employeeId)
    .first<{ totalAvailablePaise: number; totalReservedPaise: number }>();

  return context.json({
    employeeId: user.employeeId,
    totalAvailablePaise: Number(row?.totalAvailablePaise ?? 0),
    totalReservedPaise: Number(row?.totalReservedPaise ?? 0),
  });
});

employeeMoneyManagementRoutes.use(
  "*",
  requireAnyModule(
    "employee_money_management",
    "company_expenses",
    "purchases",
    "money_management",
  ),
);

/**
 * GET /api/employee-money-management/wallet-passbook
 * Read-only, ledger-backed passbook for the authenticated user's authorized accounts.
 * Owners and authorized technical support can inspect the treasury.
 * Employee wallet holders see their own custody accounts.
 */
employeeMoneyManagementRoutes.get("/wallet-passbook", async (context) => {
  const user = context.get("user") as AuthUser;
  const db = context.env.DB;
  const commonEmployeeWallets = await hasCommonEmployeeWallets(db);
  const canBrowseCompany = isAdministrativeRole(user.role) && user.role !== "ADMIN";
  const employeeId = context.req.query("employeeId")?.trim();
  const legacyScope = canBrowseCompany && !employeeId && context.req.query("scope") === "legacy";
  const companyScope = canBrowseCompany && !employeeId && !legacyScope;
  const canBrowseEmployeeWallets = isAdministrativeRole(user.role) && (user.role === "SUPER_ADMIN" || user.role === "OWNER" || (user.role === "ADMIN"
    && hasModulePermission(user, "money_management") && (await getActivePlan(context)).features.includes("money_management")));
  const adminProjectIds = user.role === "ADMIN" && canBrowseEmployeeWallets
    ? await financialProjectIds(db,user) : null;
  const projectScope = adminProjectIds === null ? "" : " AND fa.project_id IN (SELECT value FROM json_each(?))";
  const projectScopeParams = adminProjectIds === null ? [] : [JSON.stringify(adminProjectIds)];
  const scopedWalletVisibility = commonEmployeeWallets && adminProjectIds !== null;
  // Project-scoped administrators can view a shared wallet only if they can
  // see all its project activity. A projectless posting is company-wide.
  const employeeWalletScope = scopedWalletVisibility ? adminEmployeeWalletVisibility : projectScope;
  const employeeWallets = canBrowseEmployeeWallets
    ? (await db.prepare(`
      SELECT DISTINCT e.id, e.full_name AS name FROM employees e
      JOIN financial_accounts fa ON fa.holder_employee_id = e.id AND fa.holder_type = 'EMPLOYEE'
      WHERE 1 = 1 ${employeeWalletScope} ORDER BY e.full_name COLLATE NOCASE, e.id
    `).bind(...projectScopeParams, ...(scopedWalletVisibility ? [user.employeeId ?? ""] : [])).all<{ id: string; name: string }>()).results
    : [];
  if (employeeId && employeeId !== user.employeeId && !employeeWallets.some(wallet => wallet.id === employeeId)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this employee wallet.");
  }
  const selectedEmployeeId = employeeId || user.employeeId;
  const wallet = companyScope ? await readCompanyWallet(context.env.DB) : null;
  const walletAccess = {
    scope: companyScope ? "COMPANY" : legacyScope ? "LEGACY" : "EMPLOYEE",
    employeeWallets,
    canAddCompanyFunds: companyScope && canFundCompanyWallet(user),
    companyFundingEnabled: Boolean(wallet && context.env.COMPANY_WALLET_FUNDING_ENABLED === "true"),
  };

  let accountSql = `
    SELECT fa.id, fa.project_id AS projectId, fa.name AS accountName,
           fa.available_paise AS availablePaise, fa.reserved_paise AS reservedPaise,
           p.name AS projectName, p.project_code AS projectCode
    FROM financial_accounts fa
    LEFT JOIN projects p ON p.id = fa.project_id
    WHERE `;
  const accountParams: unknown[] = [];

  if (legacyScope) {
    accountSql += `fa.holder_type = 'COMPANY' AND fa.project_id IS NOT NULL ${projectScope}`;
    accountParams.push(...projectScopeParams);
  } else if (selectedEmployeeId) {
    accountSql += "fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = ?";
    accountParams.push(selectedEmployeeId);
    if (selectedEmployeeId !== user.employeeId && !scopedWalletVisibility) {
      accountSql += projectScope;
      accountParams.push(...projectScopeParams);
    }
  } else {
    accountSql += "1 = 0";
  }

  const accounts = companyScope
    ? wallet ? [{ ...wallet, projectId: null, projectName: null, projectCode: null }] : []
    : (await context.env.DB.prepare(accountSql).bind(...accountParams).all<{
      id: string; projectId: string | null; projectName: string | null; projectCode: string | null;
      availablePaise: number; reservedPaise: number;
    }>()).results;
  const accountIds = accounts.map((account) => String(account.id));
  const currentAvailablePaise = accounts.reduce((sum, account) => sum + Number(account.availablePaise ?? 0), 0);
  const reservedPaise = accounts.reduce((sum, account) => sum + Number(account.reservedPaise ?? 0), 0);
  const projects = Array.from(
    new Map(
      accounts
        .filter((account) => account.projectId)
        .map((account) => [String(account.projectId), {
          id: String(account.projectId),
          name: String(account.projectName || account.projectCode || "Project"),
        }]),
    ).values(),
  );

  if (accountIds.length === 0) {
    return context.json({
      items: [],
      ...walletAccess,
      projects,
      transactionTypes: [],
      summary: { currentAvailablePaise, openingBalancePaise: 0, closingBalancePaise: 0, totalReceivedPaise: 0, totalDebitedPaise: 0, reservedPaise, postedBalancePaise:currentAvailablePaise+reservedPaise },
      pagination: { page: 1, pageSize: 25, total: 0, totalPages: 0 },
    });
  }

  const placeholders = accountIds.map(() => "?").join(",");
  const [workerAdvances,paymentTables] = await Promise.all([
    hasWorkerAdvances(db),
    db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN
      ('simple_payment_transactions','employee_payments','payroll_payments')`).all<{name:string}>(),
  ]);
  const hasTable = (name:string) => paymentTables.results.some(table => table.name === name);
  const payments = hasTable("simple_payment_transactions");
  const employeePayments = hasTable("employee_payments");
  const payroll = hasTable("payroll_payments");
  const ledgerRows = await context.env.DB.prepare(
    `SELECT le.id, le.account_id AS accountId, le.project_id AS projectId,
            le.transaction_type AS transactionType, le.direction, le.amount_paise AS amountPaise,
            le.reference_type AS referenceType, le.reference_id AS referenceId,
            le.description, le.created_by AS createdBy, le.created_at AS createdAt,
            fa.name AS accountName, p.name AS projectName, p.project_code AS projectCode,
            client.full_name AS clientName,
            source.holder_type AS transferSource, target.holder_type AS transferTarget,
            ft.reimbursement_claim_id AS reimbursementClaimId,
            COALESCE(u.display_name, le.created_by) AS processedBy
            , COALESCE(vp.payment_date,ft.transfer_date,cp.payment_date,lp.payment_date,rp.payment_date
                ${payments ? ",pt.payment_date" : ""}${employeePayments ? ",ep.payment_date" : ""}${payroll ? ",pp.payment_date" : ""}) AS paymentDate
            , COALESCE(vp.payment_mode,ft.payment_mode,cp.payment_mode,lp.payment_mode,rp.payment_mode
                ${payments ? ",pt.payment_method" : ""}${employeePayments ? ",ep.payment_mode" : ""}${payroll ? ",pp.payment_method" : ""}) AS paymentMethod
            , COALESCE(NULLIF(vp.reference,''),NULLIF(cp.transaction_reference,'')
                ${payments ? ",NULLIF(pt.transaction_reference,'')" : ""},NULLIF(ft.reference,'')) AS paymentReference
            ${payments ? ", pt.id AS linkedPaymentId" : ""}
            ${workerAdvances ? ", lwa.payment_date AS advanceDate, lwa.payment_mode AS advanceMethod, lwa.reference AS advanceReference, lwa.receipt_file_name AS advanceReceipt" : ""}
            ${companyScope ? ", cf.funding_date AS fundingDate, cf.payment_method AS fundingMethod, cf.reference AS fundingReference, cf.document_reference AS documentReference" : ""}
       FROM ledger_entries le
       JOIN financial_accounts fa ON fa.id = le.account_id
       LEFT JOIN projects p ON p.id = le.project_id
       LEFT JOIN users u ON u.id = le.created_by
       LEFT JOIN vendor_payments vp ON le.reference_type = 'VENDOR_PAYMENT' AND vp.id = le.reference_id
       LEFT JOIN fund_transfers ft ON le.reference_type='FUND_TRANSFER' AND ft.id=le.reference_id
       LEFT JOIN financial_accounts source ON source.id=ft.from_account_id
       LEFT JOIN financial_accounts target ON target.id=ft.to_account_id
       LEFT JOIN client_payment_submissions cp ON le.reference_type='CLIENT_PAYMENT' AND cp.id=le.reference_id
       LEFT JOIN clients client ON le.reference_type = 'CLIENT_PAYMENT' AND client.id = cp.client_id
       LEFT JOIN labour_payments lp ON le.reference_type='LABOUR_PAYMENT' AND lp.id=le.reference_id
       LEFT JOIN reimbursement_payments rp ON le.reference_type='REIMBURSEMENT_PAYMENT' AND rp.id=le.reference_id
       ${payments ? "LEFT JOIN simple_payment_transactions pt ON pt.id=CASE WHEN le.reference_type='PAYMENT_MODULE' THEN le.reference_id ELSE ft.reference END" : ""}
       ${employeePayments ? "LEFT JOIN employee_payments ep ON le.reference_type='EMPLOYEE_PAYMENT' AND ep.id=le.reference_id" : ""}
       ${payroll ? "LEFT JOIN payroll_payments pp ON le.reference_type='PAYROLL_PAYMENT' AND pp.id=le.reference_id" : ""}
       ${workerAdvances ? "LEFT JOIN labour_worker_advances lwa ON le.reference_type = 'LABOUR_ADVANCE' AND lwa.id = le.reference_id" : ""}
       ${companyScope ? "LEFT JOIN company_wallet_fundings cf ON le.reference_type = 'COMPANY_FUNDING' AND cf.id = le.reference_id" : ""}
      WHERE le.account_id IN (${placeholders})
      ORDER BY le.created_at ASC, le.id ASC`,
  ).bind(...accountIds).all<any>();

  type PassbookRow = {
    id: string; dateTime: string | null; transactionType: string; direction: "CREDIT" | "DEBIT";
    fundingDate?: string; paymentDate?: string; paidToFrom: string; clientName?: string | null; projectId: string | null; projectName: string | null; purpose: string;
    method: string | null; reference: string | null; status: string; processedBy: string | null;
    movementLabel?: string; linkedPaymentId?: string; sourceRecordId: string | null; receiptFileName: string | null; documentReference?: string; creditPaise: number; debitPaise: number;
    balanceBeforePaise: number | null; balanceAfterPaise: number | null; isPending: boolean;
  };

  const grouped = new Map<string, PassbookRow>();
  for (const row of ledgerRows.results ?? []) {
    if (!companyScope && !legacyScope && commonEmployeeWallets && row.referenceType === "EMPLOYEE_WALLET_MIGRATION") continue;
    const groupKey = `${row.referenceType || "LEDGER"}:${row.referenceId || row.id}:${row.transactionType || "TRANSACTION"}`;
    const amount = Number(row.amountPaise ?? 0);
    const existing = grouped.get(groupKey);
    if (existing) {
      if (row.direction === "CREDIT") existing.creditPaise += amount;
      else existing.debitPaise += amount;
      continue;
    }
    let movementLabel: string | undefined;
    if (row.transferSource && row.transferTarget) {
      if (row.reimbursementClaimId) movementLabel = "Reimbursement";
      else if (row.transferSource === "COMPANY" && row.transferTarget === "EMPLOYEE") movementLabel = "Fund Allocation";
      else if (row.transferSource === "EMPLOYEE" && row.transferTarget === "COMPANY") movementLabel = "Fund Return";
      else if (row.transferSource === "EMPLOYEE" && row.transferTarget === "EMPLOYEE") movementLabel = "Peer Transfer";
    }
    grouped.set(groupKey, {
      id: groupKey,
      dateTime: row.createdAt ? String(row.createdAt) : null,
      ...((row.fundingDate || row.advanceDate) && { fundingDate: String(row.fundingDate || row.advanceDate) }),
      ...(row.paymentDate && { paymentDate: String(row.paymentDate) }),
      transactionType: String(row.transactionType || "OTHER"),
      direction: row.direction === "CREDIT" ? "CREDIT" : "DEBIT",
      paidToFrom: row.clientName ? `Client: ${String(row.clientName)}` : String(row.description || row.accountName || "Wallet"),
      ...(row.clientName && { clientName: String(row.clientName) }),
      ...(movementLabel && { movementLabel }),
      projectId: row.projectId ? String(row.projectId) : null,
      projectName: row.projectName ? String(row.projectName || row.projectCode) : null,
      purpose: String(row.description || row.transactionType || "Wallet transaction"),
      method: row.paymentMethod || row.fundingMethod || row.advanceMethod || null,
      reference: row.fundingReference || row.advanceReference || row.paymentReference || (row.referenceId ? String(row.referenceId) : null),
      ...(row.documentReference && { documentReference: String(row.documentReference) }),
      status: "COMPLETED",
      processedBy: row.processedBy ? String(row.processedBy) : (row.createdBy ? String(row.createdBy) : null),
      sourceRecordId: row.referenceId ? String(row.referenceId) : null,
      ...(row.linkedPaymentId && { linkedPaymentId: String(row.linkedPaymentId) }),
      receiptFileName: row.advanceReceipt || null,
      creditPaise: row.direction === "CREDIT" ? amount : 0,
      debitPaise: row.direction === "DEBIT" ? amount : 0,
      balanceBeforePaise: null,
      balanceAfterPaise: null,
      isPending: false,
    });
  }

  const pendingTransfers = await context.env.DB.prepare(
    `SELECT ft.id, ft.project_id AS projectId, ft.amount_paise AS amountPaise,
            ft.transfer_date AS transferDate, ft.payment_mode AS paymentMode,
            ft.reference, ft.notes, ft.status, ft.from_account_id AS fromAccountId,
            ft.to_account_id AS toAccountId, p.name AS projectName
       FROM fund_transfers ft
       LEFT JOIN projects p ON p.id = ft.project_id
      WHERE ft.status NOT IN ('CONFIRMED', 'REJECTED', 'CANCELLED')
        AND (ft.from_account_id IN (${placeholders}) OR ft.to_account_id IN (${placeholders}))
      ORDER BY ft.transfer_date ASC, ft.id ASC`,
  ).bind(...accountIds, ...accountIds).all<any>();

  for (const row of pendingTransfers.results ?? []) {
    const outgoing = accountIds.includes(String(row.fromAccountId)) && !accountIds.includes(String(row.toAccountId));
    const incoming = accountIds.includes(String(row.toAccountId)) && !accountIds.includes(String(row.fromAccountId));
    if (!outgoing && !incoming) continue;
    const amount = Number(row.amountPaise ?? 0);
    const key = `PENDING_TRANSFER:${row.id}`;
    grouped.set(key, {
      id: key,
      dateTime: row.transferDate ? String(row.transferDate) : null,
      ...(row.transferDate && {paymentDate:String(row.transferDate)}),
      transactionType: "INTERNAL_TRANSFER",
      direction: outgoing ? "DEBIT" : "CREDIT",
      paidToFrom: outgoing ? "Pending transfer" : "Pending receipt",
      projectId: row.projectId ? String(row.projectId) : null,
      projectName: row.projectName ? String(row.projectName) : null,
      purpose: String(row.notes || "Reserved internal transfer"),
      method: row.paymentMode ? String(row.paymentMode) : null,
      reference: row.reference ? String(row.reference) : null,
      status: String(row.status || "PENDING"),
      processedBy: null,
      sourceRecordId: String(row.id),
      receiptFileName: null,
      creditPaise: incoming ? amount : 0,
      debitPaise: outgoing ? amount : 0,
      balanceBeforePaise: null,
      balanceAfterPaise: null,
      isPending: true,
    });
  }

  const allRows = Array.from(grouped.values()).sort((a, b) => {
    const aTime = a.dateTime ? Date.parse(a.dateTime) : 0;
    const bTime = b.dateTime ? Date.parse(b.dateTime) : 0;
    return aTime - bTime || a.id.localeCompare(b.id);
  });
  // Posted balances include held funds; pending rows are displayed without changing the ledger total.
  const postedBalancePaise = currentAvailablePaise+reservedPaise;
  const openingBalancePaise = postedBalancePaise -
    allRows.reduce((net,row) => row.isPending ? net : net+row.creditPaise-row.debitPaise,0);
  let runningBalance = openingBalancePaise;
  for (const row of allRows) {
    if (row.isPending) continue;
    row.balanceBeforePaise = runningBalance;
    runningBalance += row.creditPaise - row.debitPaise;
    row.balanceAfterPaise = runningBalance;
  }

  const knownProjects = new Set(projects.map(project => project.id));
  for (const row of allRows) {
    if (row.projectId && row.projectName && !knownProjects.has(row.projectId)) {
      projects.push({ id: row.projectId, name: row.projectName });
      knownProjects.add(row.projectId);
    }
  }

  const query = context.req.query();
  const search = (query.search || "").trim().toLowerCase();
  const projectId = query.projectId || "ALL";
  const direction = (query.direction || "ALL").toUpperCase();
  const status = (query.status || "ALL").toUpperCase();
  const type = (query.type || "ALL").toUpperCase();
  const from = query.startDate ? Date.parse(`${query.startDate}T00:00:00+05:30`) : null;
  const to = query.endDate ? Date.parse(`${query.endDate}T23:59:59.999+05:30`) : null;
  let periodOpeningPaise = openingBalancePaise;
  let periodClosingPaise = openingBalancePaise;
  let totalReceivedPaise = 0;
  let totalDebitedPaise = 0;
  const filtered = allRows.filter((row) => {
    const rowDate = row.fundingDate || (query.dateBasis === "payment" && row.paymentDate) ? Date.parse(`${row.fundingDate || row.paymentDate}T12:00:00+05:30`)
      : row.dateTime ? Date.parse(row.dateTime.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2Z")) : null;
    if (!row.isPending) {
      const movement = row.creditPaise - row.debitPaise;
      if (from != null && rowDate != null && rowDate < from) periodOpeningPaise += movement;
      if (to == null || (rowDate != null && rowDate <= to)) periodClosingPaise += movement;
    }
    const haystack = `${row.transactionType} ${row.paidToFrom} ${row.projectName || ""} ${row.purpose} ${row.reference || ""} ${row.documentReference || ""}`.toLowerCase();
    const matches = (!query.referenceId || row.sourceRecordId === query.referenceId || row.linkedPaymentId === query.referenceId || row.reference === query.referenceId)
      && (!search || haystack.includes(search))
      && (projectId === "ALL" || (projectId === "COMPANY" ? row.projectId === null : row.projectId === projectId))
      && (direction === "ALL" || (direction === "CREDIT" && row.creditPaise > 0) || (direction === "DEBIT" && row.debitPaise > 0))
      && (status === "ALL" || row.status.toUpperCase() === status)
      && (type === "ALL" || row.transactionType.toUpperCase() === type)
      && (from == null || (rowDate != null && rowDate >= from))
      && (to == null || (rowDate != null && rowDate <= to));
    if (matches && !row.isPending) {
      if (direction !== "DEBIT") totalReceivedPaise += row.creditPaise;
      if (direction !== "CREDIT") totalDebitedPaise += row.debitPaise;
    }
    return matches;
  }).reverse();
  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(100, Math.max(10, Number(query.pageSize || 25)));
  const total = filtered.length;
  const items = filtered.slice((page - 1) * pageSize, page * pageSize);

  const passbookProjects = new Map(projects.map(project => [project.id, project]));
  for (const row of allRows) {
    if (row.projectId && row.projectName) {
      passbookProjects.set(row.projectId, {id: row.projectId, name: row.projectName});
    }
  }
  return context.json({
    items,
    ...walletAccess,
    projects: [...passbookProjects.values()],
    transactionTypes: [...new Set(allRows.map(row => row.transactionType))].sort(),
    summary: {
      currentAvailablePaise,
      openingBalancePaise: periodOpeningPaise,
      closingBalancePaise: periodClosingPaise,
      totalReceivedPaise,
      totalDebitedPaise,
      reservedPaise,
      postedBalancePaise,
    },
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  });
});

async function getRequestColumns(db: D1Database): Promise<Set<string>> {
  try {
    const info = await db
      .prepare("PRAGMA table_info(employee_fund_requests)")
      .all<{ name: string }>();
    return new Set((info.results ?? []).map((col) => col.name));
  } catch {
    return new Set();
  }
}

function mapRequestRow(r: any): EmployeeFundRequestItem {
  return {
    id: String(r.id),
    projectId: String(r.projectId),
    projectName: r.projectName ? String(r.projectName) : undefined,
    projectCode: r.projectCode ? String(r.projectCode) : undefined,
    requesterEmployeeId: String(r.requesterEmployeeId),
    requesterName: String(r.requesterName || "Unknown Employee"),
    requesterDesignation: String(r.requesterDesignation || ""),
    requestedAmountPaise: Number(r.requestedAmountPaise || 0),
    approvedAmountPaise:
      r.approvedAmountPaise != null ? Number(r.approvedAmountPaise) : null,
    purpose: String(r.purpose || ""),
    description: r.description ? String(r.description) : null,
    status: r.status,
    reviewedBy: r.reviewedBy ? String(r.reviewedBy) : null,
    reviewerName: r.reviewerName ? String(r.reviewerName) : null,
    reviewedAt: r.reviewedAt ? String(r.reviewedAt) : null,
    approvalReason: r.approvalReason ? String(r.approvalReason) : null,
    rejectionReason: r.rejectionReason ? String(r.rejectionReason) : null,
    fundTransferId: r.fundTransferId ? String(r.fundTransferId) : null,
    fundTransferReference: r.fundTransferReference
      ? String(r.fundTransferReference)
      : null,
    disbursedAmountPaise:
      r.disbursedAmountPaise != null ? Number(r.disbursedAmountPaise) : null,
    disbursedBy: r.disbursedBy ? String(r.disbursedBy) : null,
    disburserName: r.disburserName ? String(r.disburserName) : null,
    disbursedAt: r.disbursedAt ? String(r.disbursedAt) : null,
    createdAt: String(r.createdAt || ""),
    updatedAt: String(r.updatedAt || ""),
  };
}

async function queryFundRequests(
  db: D1Database,
  options: {
    requesterEmployeeId?: string | null;
    projectId?: string | null;
    projectIds?: string[] | null;
    status?: string | null;
    limit?: number;
  },
): Promise<EmployeeFundRequestItem[]> {
  const cols = await getRequestColumns(db);
  const descSelect = cols.has("description")
    ? "efr.description AS description,"
    : "NULL AS description,";
  const approvalReasonSelect = cols.has("approval_reason")
    ? "efr.approval_reason AS approvalReason,"
    : "NULL AS approvalReason,";
  const disbursedColsSelect =
    cols.has("disbursed_amount_paise") &&
    cols.has("disbursed_by") &&
    cols.has("disbursed_at")
      ? `efr.disbursed_amount_paise AS disbursedAmountPaise,
         efr.disbursed_by AS disbursedBy,
         efr.disbursed_at AS disbursedAt,
         du.display_name AS disburserName,`
      : `ft.amount_paise AS disbursedAmountPaise,
         ft.decided_by AS disbursedBy,
         ft.decided_at AS disbursedAt,
         du.display_name AS disburserName,`;

  const disburserJoin =
    cols.has("disbursed_by")
      ? "LEFT JOIN users du ON du.id = COALESCE(efr.disbursed_by, ft.decided_by)"
      : "LEFT JOIN users du ON du.id = ft.decided_by";

  let sql = `
    SELECT
      efr.id,
      efr.project_id AS projectId,
      efr.requester_employee_id AS requesterEmployeeId,
      efr.requested_amount_paise AS requestedAmountPaise,
      efr.approved_amount_paise AS approvedAmountPaise,
      efr.purpose,
      ${descSelect}
      ${approvalReasonSelect}
      efr.status,
      efr.reviewed_by AS reviewedBy,
      efr.reviewed_at AS reviewedAt,
      efr.rejection_reason AS rejectionReason,
      efr.fund_transfer_id AS fundTransferId,
      ft.reference AS fundTransferReference,
      ${disbursedColsSelect}
      efr.created_at AS createdAt,
      efr.updated_at AS updatedAt,
      p.name AS projectName,
      p.project_code AS projectCode,
      COALESCE(e.full_name, 'Unknown Employee') AS requesterName,
      COALESCE(e.designation, '') AS requesterDesignation,
      u.display_name AS reviewerName
    FROM employee_fund_requests efr
    LEFT JOIN projects p ON p.id = efr.project_id
    LEFT JOIN employees e ON e.id = efr.requester_employee_id
    LEFT JOIN users u ON u.id = efr.reviewed_by
    LEFT JOIN fund_transfers ft ON ft.id = efr.fund_transfer_id
    ${disburserJoin}
    WHERE 1=1
  `;

  const params: unknown[] = [];

  if (options.requesterEmployeeId) {
    sql += " AND efr.requester_employee_id = ?";
    params.push(options.requesterEmployeeId);
  }
  if (options.projectId) {
    sql += " AND efr.project_id = ?";
    params.push(options.projectId);
  }
  if (options.projectIds !== undefined && options.projectIds !== null) {
    sql += " AND (efr.project_id IS NULL OR efr.project_id IN (SELECT value FROM json_each(?)))";
    params.push(JSON.stringify(options.projectIds));
  }
  if (options.status && options.status !== "ALL") {
    sql += " AND efr.status = ?";
    params.push(options.status);
  }

  sql += ` ORDER BY efr.created_at DESC LIMIT ?`;
  params.push(options.limit ?? 100);

  const rows = await db.prepare(sql).bind(...params).all<any>();
  return (rows.results ?? []).map(mapRequestRow);
}

/**
 * GET /api/employee-money-management/workspace
 * Returns assigned projects, employee custody balances, and scoped money requests.
 */
employeeMoneyManagementRoutes.get("/workspace", async (context) => {
  const user = context.get("user") as AuthUser;
  const commonEmployeeWallet = await hasCommonEmployeeWallets(context.env.DB);
  const statusFilter = (context.req.query("status") ?? "ALL").toUpperCase();
  const projectFilter = context.req.query("projectId") || null;
  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  const isAdmin = isAdministrativeRole(user.role) && (expenseOnly || !commonEmployeeWallet || user.role !== "ADMIN");
  const isCommonWallet = !expenseOnly && (commonEmployeeWallet || usesCommonCompanyWallet(context.env));
  const projectScope = isAdmin ? await financialProjectIds(context.env.DB,user) : null;

  let assignedProjects: EmployeeAssignedProjectOption[] = [];
  let accounts: EmployeeBalanceAccountItem[] = [];

  if (isAdmin) {
    const [projRes, accRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT p.id, p.name, p.project_code AS projectCode, p.status
         FROM projects p
         WHERE p.status != 'CANCELLED'
         ORDER BY p.name ASC`,
      ).all<any>(),

      user.employeeId
        ? context.env.DB.prepare(
            `SELECT
               fa.id AS accountId,
               fa.project_id AS projectId,
               p.name AS projectName,
               p.project_code AS projectCode,
               fa.name AS accountName,
               fa.available_paise AS availablePaise,
               fa.reserved_paise AS reservedPaise
             FROM financial_accounts fa
             JOIN projects p ON p.id = fa.project_id
             WHERE (fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = ?) OR fa.holder_type = 'COMPANY'
             ORDER BY p.name ASC`,
          )
            .bind(user.employeeId)
            .all<any>()
        : context.env.DB.prepare(
            `SELECT
               fa.id AS accountId,
               fa.project_id AS projectId,
               p.name AS projectName,
               p.project_code AS projectCode,
               fa.name AS accountName,
               fa.available_paise AS availablePaise,
               fa.reserved_paise AS reservedPaise
             FROM financial_accounts fa
             JOIN projects p ON p.id = fa.project_id
             WHERE fa.holder_type = 'COMPANY'
             ORDER BY p.name ASC`,
          ).all<any>(),
    ]);

    assignedProjects = (projRes.results ?? []).map((p) => ({
      id: String(p.id),
      name: String(p.name),
      projectCode: String(p.projectCode || ""),
      status: String(p.status),
    }));

    accounts = (accRes.results ?? []).map((a) => ({
      accountId: String(a.accountId),
      projectId: String(a.projectId),
      projectName: String(a.projectName),
      projectCode: String(a.projectCode || ""),
      accountName: String(a.accountName || "Account"),
      availablePaise: Number(a.availablePaise || 0),
      reservedPaise: Number(a.reservedPaise || 0),
    }));
  } else if (user.employeeId) {
    const [projRes, accRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT p.id, p.name, p.project_code AS projectCode, p.status
         FROM project_employee_assignments pea
         JOIN projects p ON p.id = pea.project_id
         WHERE pea.employee_id = ? AND pea.removed_at IS NULL AND p.status != 'CANCELLED'
         ORDER BY p.name ASC`,
      )
        .bind(user.employeeId)
        .all<any>(),

      context.env.DB.prepare(
        `SELECT
           fa.id AS accountId,
           fa.project_id AS projectId,
           p.name AS projectName,
           p.project_code AS projectCode,
           fa.name AS accountName,
           fa.available_paise AS availablePaise,
           fa.reserved_paise AS reservedPaise
         FROM financial_accounts fa
         JOIN projects p ON p.id = fa.project_id
         WHERE fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = ?
         ORDER BY p.name ASC`,
      )
        .bind(user.employeeId)
        .all<any>(),
    ]);

    assignedProjects = (projRes.results ?? []).map((p) => ({
      id: String(p.id),
      name: String(p.name),
      projectCode: String(p.projectCode || ""),
      status: String(p.status),
    }));

    accounts = (accRes.results ?? []).map((a) => ({
      accountId: String(a.accountId),
      projectId: String(a.projectId),
      projectName: String(a.projectName),
      projectCode: String(a.projectCode || ""),
      accountName: String(a.accountName || "Employee Custody Account"),
      availablePaise: Number(a.availablePaise || 0),
      reservedPaise: Number(a.reservedPaise || 0),
    }));
  }

  if (commonEmployeeWallet && !isAdmin && user.employeeId) {
    const custody = await readEmployeeWallet(context.env.DB,user.employeeId);
    accounts = custody ? [{
      accountId:custody.id,projectId:"",projectName:"Employee Wallet",projectCode:"",
      accountName:custody.name,availablePaise:custody.available_paise,reservedPaise:custody.reserved_paise,
    }] : [];
  }

  if (isCommonWallet && projectScope !== null) {
    accounts = accounts.filter(account => projectScope.includes(account.projectId));
  }

  let requests: EmployeeFundRequestItem[] = [];
  if (isAdmin || user.employeeId) {
    requests = await queryFundRequests(context.env.DB, {
      requesterEmployeeId: isAdmin ? null : user.employeeId,
      projectId: projectFilter,
      projectIds: projectScope,
      status: statusFilter,
    });
  }

  const vendorRows = await context.env.DB.prepare(
    `SELECT id, name, vendor_type AS vendorType, COALESCE(description, '') AS contactNumber
     FROM vendors
     WHERE is_active = 1
     ORDER BY name ASC`,
  ).all<any>();

  const vendors: EmployeeVendorOption[] = (vendorRows.results ?? []).map((v) => ({
    id: String(v.id),
    name: String(v.name),
    vendorType: String(v.vendorType || ""),
    contactNumber: String(v.contactNumber || ""),
  }));

  const scopeEmployeeId = isAdmin ? null : user.employeeId;
  const [purchaseRows, returnRows, transactionRows] =
    isAdmin || user.employeeId
      ? await Promise.all([
          queryEmployeePurchases(context.env.DB, {
            employeeId: scopeEmployeeId,
            projectId: projectFilter,
            vendorId: context.req.query("vendorId") || null,
            fromDate: context.req.query("fromDate") || null,
            toDate: context.req.query("toDate") || null,
            purchasesOnly: context.req.query("purchasesOnly") === "true",
          }),
          queryEmployeeFundReturns(context.env.DB, {
            employeeId: scopeEmployeeId,
            projectId: projectFilter,
          }),
          queryEmployeeUnifiedTransactions(context.env.DB, {
            employeeId: scopeEmployeeId,
            projectId: projectFilter,
            projectIds: !isAdmin ? assignedProjects.map((project) => project.id) : null,
          }),
        ])
      : [[], [], []];

  const recordAllowed = (row:{projectId?:string|null}) =>
    !(isCommonWallet || expenseOnly) || projectScope === null || !row.projectId || projectScope.includes(row.projectId);
  const purchases = purchaseRows.filter(recordAllowed);
  const returns = returnRows.filter(recordAllowed);
  const transactions = transactionRows.filter(recordAllowed);

  const totalAvailablePaise = accounts.reduce(
    (sum, a) => sum + a.availablePaise,
    0,
  );
  const totalReservedPaise = accounts.reduce(
    (sum, a) => sum + a.reservedPaise,
    0,
  );
  const totalReceivedPaise = transactions
    .filter((t) => t.type === "FUNDS_RECEIVED")
    .reduce((sum, t) => sum + t.amountPaise, 0);
  const totalSpentPaise = transactions
    .filter(
      (t) =>
        (t.type === "MATERIAL_PURCHASE" || t.type === "OTHER_EXPENSE" || t.type === "LABOUR_PAYMENT") &&
        (t.paymentType === "EXPENSE" || !t.paymentType),
    )
    .reduce((sum, t) => sum + t.amountPaise, 0);
  const totalReturnedPaise = transactions
    .filter((t) => t.type === "FUNDS_RETURNED" && t.status === "CONFIRMED")
    .reduce((sum, t) => sum + t.amountPaise, 0);

  const commonWallet = isCommonWallet;
  const wallet = commonWallet && isAdmin && (!commonEmployeeWallet || user.role === "OWNER") ? await readCompanyWallet(context.env.DB) : null;
  if (commonEmployeeWallet && isAdmin) {
    accounts = wallet ? [{ accountId: wallet.id, accountName: "Company Wallet",
      projectId: "", projectName: "Company Wallet", projectCode: "", availablePaise: wallet.availablePaise, reservedPaise: wallet.reservedPaise }] : [];
  }
  const response: EmployeeMoneyWorkspaceResponse = {
    isAdmin,
    usesCommonEmployeeWallet:commonEmployeeWallet,
    usesCommonCompanyWallet: Boolean(wallet),
    companyWalletAvailablePaise: wallet?.availablePaise,
    employeeId: user.employeeId ?? null,
    assignedProjects,
    vendors,
    summary: {
      totalAvailablePaise: wallet?.availablePaise ?? (commonEmployeeWallet && isAdmin ? 0 : totalAvailablePaise),
      totalReceivedPaise,
      totalSpentPaise,
      totalReturnedPaise,
    },
    balances: {
      totalAvailablePaise: wallet?.availablePaise ?? (commonEmployeeWallet && isAdmin ? 0 : totalAvailablePaise),
      totalReservedPaise: wallet?.reservedPaise ?? (commonEmployeeWallet && isAdmin ? 0 : totalReservedPaise),
      accounts,
    },
    requests,
    purchases,
    returns,
    transactions,
  };

  if (expenseOnly) return context.json({
    isAdmin, employeeId: user.employeeId ?? null, assignedProjects: assignedProjects.filter(project =>
      projectScope === null || projectScope.includes(project.id)), vendors, purchases,
    transactions: [], requests: [], returns: [],
  });
  return context.json(response);
});

/**
 * GET /api/employee-money-management/requests
 * Lists money requests scoped to the authenticated employee (or all for admins).
 */
employeeMoneyManagementRoutes.get("/requests", async (context) => {
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const statusFilter = (context.req.query("status") ?? "ALL").toUpperCase();
  const projectFilter = context.req.query("projectId") || null;

  if (!isAdmin && !user.employeeId) {
    return context.json({ items: [] });
  }

  const items = await queryFundRequests(context.env.DB, {
    requesterEmployeeId: isAdmin ? null : user.employeeId,
    projectId: projectFilter,
    status: statusFilter,
    projectIds:isAdmin ? await financialProjectIds(context.env.DB,user) : null,
  });

  return context.json({ items });
});

/**
 * GET /api/employee-money-management/requests/:requestId
 * Fetch a single money request with strict ownership check for non-admins.
 */
employeeMoneyManagementRoutes.get("/requests/:requestId", async (context) => {
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const requestId = context.req.param("requestId");
  const cols = await getRequestColumns(context.env.DB);
  const descSelect = cols.has("description")
    ? "efr.description AS description,"
    : "NULL AS description,";
  const approvalReasonSelect = cols.has("approval_reason")
    ? "efr.approval_reason AS approvalReason,"
    : "NULL AS approvalReason,";
  const disbursedColsSelect =
    cols.has("disbursed_amount_paise") &&
    cols.has("disbursed_by") &&
    cols.has("disbursed_at")
      ? `efr.disbursed_amount_paise AS disbursedAmountPaise,
         efr.disbursed_by AS disbursedBy,
         efr.disbursed_at AS disbursedAt,
         du.display_name AS disburserName,`
      : `ft.amount_paise AS disbursedAmountPaise,
         ft.decided_by AS disbursedBy,
         ft.decided_at AS disbursedAt,
         du.display_name AS disburserName,`;
  const disburserJoin = cols.has("disbursed_by")
    ? "LEFT JOIN users du ON du.id = COALESCE(efr.disbursed_by, ft.decided_by)"
    : "LEFT JOIN users du ON du.id = ft.decided_by";

  const row = await context.env.DB.prepare(
    `SELECT
       efr.id,
       efr.project_id AS projectId,
       efr.requester_employee_id AS requesterEmployeeId,
       efr.requested_amount_paise AS requestedAmountPaise,
       efr.approved_amount_paise AS approvedAmountPaise,
       efr.purpose,
       ${descSelect}
       ${approvalReasonSelect}
       efr.status,
       efr.reviewed_by AS reviewedBy,
       efr.reviewed_at AS reviewedAt,
       efr.rejection_reason AS rejectionReason,
       efr.fund_transfer_id AS fundTransferId,
       ft.reference AS fundTransferReference,
       ${disbursedColsSelect}
       efr.created_at AS createdAt,
       efr.updated_at AS updatedAt,
       p.name AS projectName,
       p.project_code AS projectCode,
       COALESCE(e.full_name, 'Unknown Employee') AS requesterName,
       COALESCE(e.designation, '') AS requesterDesignation,
       u.display_name AS reviewerName
     FROM employee_fund_requests efr
     LEFT JOIN projects p ON p.id = efr.project_id
     LEFT JOIN employees e ON e.id = efr.requester_employee_id
     LEFT JOIN users u ON u.id = efr.reviewed_by
     LEFT JOIN fund_transfers ft ON ft.id = efr.fund_transfer_id
     ${disburserJoin}
     WHERE efr.id = ?
     LIMIT 1`,
  )
    .bind(requestId)
    .first<any>();

  if (!row) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Money request not found");
  }

  if (isAdmin && row.projectId) await assertFinancialProject(context.env.DB,user,row.projectId);
  if (!isAdmin && row.requesterEmployeeId !== user.employeeId) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "You can only access your own money requests",
    );
  }

  return context.json(mapRequestRow(row));
});

/**
 * POST /api/employee-money-management/requests
 * Submit a new money request for an assigned project on behalf of the authenticated employee only.
 */
employeeMoneyManagementRoutes.post("/requests", async (context) => {
  const user = context.get("user") as AuthUser;
  const input = await parseJson(context, employeeFundRequestInputSchema);

  if (!user.employeeId) {
    throw new ApiError(
      400,
      "EMPLOYEE_REQUIRED",
      "Your account must be linked to an employee record to submit a money request",
    );
  }

  let projectName: string | undefined;
  if (input.projectId) {
    const project = await context.env.DB.prepare(
      "SELECT id, name, status FROM projects WHERE id = ?",
    )
      .bind(input.projectId)
      .first<{ id: string; name: string; status: string }>();

    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    }
    projectName = project.name;
    if (project.status === "CANCELLED") {
      throw new ApiError(
        422,
        "PROJECT_CANCELLED",
        "Cannot submit money requests for a cancelled project",
      );
    }

    const assignment = await context.env.DB.prepare(
      `SELECT 1 FROM project_employee_assignments
       WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL
       LIMIT 1`,
    )
      .bind(input.projectId, user.employeeId)
      .first();

    if (!assignment) {
      throw new ApiError(
        403,
        "NOT_ASSIGNED_TO_PROJECT",
        "You are not actively assigned to this project",
      );
    }
  } else if (!await hasCommonEmployeeWallets(context.env.DB)) {
    throw new ApiError(422, "PROJECT_REQUIRED", "Select an assigned project.");
  }

  const {id,replayed} = await insertEmployeeFundRequest(context.env.DB,user,user.employeeId,input);
  if (replayed) return context.json({id,isDuplicate:true});

  const adminUserIds = await getAdminUserIds(context.env.DB);
  const recipients = adminUserIds.filter((adminId) => adminId !== user.id);
  if (recipients.length > 0) {
    const reqRef = id.slice(0, 8).toUpperCase();
    await createNotifications(
      context.env.DB,
      recipients.map((adminId) => ({
        userId: adminId,
        projectId: input.projectId,
        type: "FUND_REQUEST_SUBMITTED",
        title: "New Employee Money Request",
        message: `${user.displayName} requested ${formatCurrencyInr(input.requestedAmountPaise)} for ${projectName || "general operations"} (${input.purpose}) [Ref: ${reqRef}].`,
        targetPath: "/employee-money-management",
        dedupeKey: `fr_sub_${id}`,
      })),
    );
  }

  return context.json(
    {
      id,
      status: "PENDING",
      message: "Money request submitted",
    },
    201,
  );
});

/**
 * POST /api/employee-money-management/requests/:requestId/review
 * Admin-only endpoint to approve (with optional amount modification + required reason) or reject a pending request.
 */
employeeMoneyManagementRoutes.post(
  "/requests/:requestId/review",
  async (context) => {
    const user = context.get("user") as AuthUser;
    const requestId = context.req.param("requestId");
    const input = await parseJson(context, employeeFundRequestReviewSchema);
    const result = await reviewEmployeeFundRequest(
      context.env.DB,
      user,
      requestId,
      input,
      usesCommonCompanyWallet(context.env),
    );
    return context.json(result);
  },
);

/**
 * POST /api/employee-money-management/requests/:requestId/disburse
 * Admin-only endpoint to confirm and execute fund transfer for an APPROVED request.
 */
employeeMoneyManagementRoutes.post(
  "/requests/:requestId/disburse",
  async (context) => {
    const user = context.get("user") as AuthUser;
    const requestId = context.req.param("requestId");
    const input = await parseJson(context, employeeFundRequestDisburseSchema);
    const result = await disburseEmployeeFundRequest(
      context.env.DB,
      user,
      requestId,
      input,
    );
    return context.json(result);
  },
);

employeeMoneyManagementRoutes.post("/requests/:requestId/cancel",async context => {
  const reason = (await context.req.json().catch(() => ({})))?.reason;
  return context.json(await releaseEmployeeFundRequest(context.env.DB,context.get("user"),context.req.param("requestId"),
    typeof reason === "string" && reason.trim() ? reason.trim().slice(0,1000) : "Cancelled by authorized user"));
});

/**
 * POST /api/employee-money-management/purchases
 * Record a vendor material purchase using the employee's project-specific custody balance.
 * Supports multipart/form-data (with optional receipt upload) or JSON.
 */
employeeMoneyManagementRoutes.post("/purchases", async (context) => {
  const planInfo = await getActivePlan(context);
  if (planInfo?.valid && !planInfo.features.includes("purchases")) {
    throw new ApiError(
      403,
      "PLAN_FEATURE_UNAVAILABLE",
      "Purchases are not available under your active subscription plan",
    );
  }
  const user = context.get("user") as AuthUser;
  const contentType = context.req.header("Content-Type") || "";

  let rawBody: unknown;
  let receiptFile: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await context.req.formData();
    const payload = form.get("payload");
    if (typeof payload !== "string") {
      throw new ApiError(400, "INVALID_PAYLOAD", "Missing purchase payload");
    }
    try {
      rawBody = JSON.parse(payload);
    } catch {
      throw new ApiError(400, "INVALID_JSON", "Malformed purchase payload");
    }
    const file = form.get("receipt");
    if (file instanceof File && file.size > 0) {
      receiptFile = file;
    }
  } else {
    rawBody = await context.req.json().catch(() => null);
  }

  const parsed = employeeMaterialPurchaseSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid purchase payload",
    );
  }

  const result = await recordEmployeeMaterialPurchase(
    context.env.DB,
    context.env.DOCUMENTS,
    context.env.IMAGES,
    user,
    parsed.data,
    receiptFile,
    usesCommonCompanyWallet(context.env),
    !(await getActivePlan(context)).features.includes("money_management"),
  );
  return context.json(result, 201);
});

/**
 * POST /api/employee-money-management/other-expenses
 * Record an other expense (transport, food, site expenses, advances given, etc.)
 * Supports multipart/form-data (with optional receipt upload) or JSON.
 */
const manualExpenseInputSchema = otherExpenseInputSchema.omit({
  vendorId: true, items: true, purchasePayment: true, paymentType: true,
}).strict();

const handleOtherExpense: Handler<AppBindings> = async (context) => {
  const manualOnly = context.req.path.endsWith("/manual");
  const user = context.get("user") as AuthUser;
  const contentType = context.req.header("Content-Type") || "";

  let rawBody: unknown;
  let receiptFile: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    const formData = await context.req.raw.formData();
    const payloadField = formData.get("payload");
    if (!payloadField || typeof payloadField !== "string") {
      throw new ApiError(400, "MISSING_PAYLOAD", "Missing JSON 'payload' in multipart form data");
    }
    try {
      rawBody = JSON.parse(payloadField);
    } catch {
      throw new ApiError(400, "INVALID_JSON", "Malformed JSON in 'payload' field");
    }
    const file = formData.get("receipt");
    if (file && typeof file === "object" && "size" in file && (file as File).size > 0) {
      receiptFile = file as File;
    }
  } else {
    rawBody = await context.req.json().catch(() => ({}));
  }

  const parsed = (manualOnly ? manualExpenseInputSchema : otherExpenseInputSchema).safeParse(rawBody);
  if (!parsed.success) {
    throw new ApiError(
      422,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid other expense payload",
    );
  }

  const input = otherExpenseInputSchema.parse(parsed.data);
  const isPurchase = Boolean(input.vendorId || input.items?.length || input.purchasePayment);
  if (!isPurchase && (manualOnly || input.paymentType === "EXPENSE")) {
    if ([input.category, input.expenseTypeName].some(isOperationalExpenseCategory)) {
      throw new ApiError(422, "OPERATIONAL_EXPENSE_CATEGORY", manualExpenseCategoryMessage);
    }
    if (input.expenseTypeId) {
      const type = await context.env.DB.prepare("SELECT name,code FROM expense_types WHERE id=? AND is_active=1")
        .bind(input.expenseTypeId).first<{ name: string; code: string }>();
      if (!type) throw new ApiError(422, "EXPENSE_TYPE_UNAVAILABLE", "Select an active expense category.");
      if (isOperationalExpenseCategory(type.name) || isOperationalExpenseCategory(type.code)) {
        throw new ApiError(422, "OPERATIONAL_EXPENSE_CATEGORY", manualExpenseCategoryMessage);
      }
      if (manualOnly) input.category = type.name;
    }
  }

  const plan = await getActivePlan(context);
  if (!plan.features.includes("purchases") && (input.vendorId || input.items?.length || input.purchasePayment)) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Purchases are unavailable under this plan.");
  }
  const expenseOnly = !plan.features.includes("money_management");
  if (expenseOnly && ((!input.projectId && !input.vendorId) || input.paymentType !== "EXPENSE")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Record a project expense or use the applicable wage or salary payment workflow.");
  }
  if (expenseOnly && !isAdministrativeRole(user.role) &&
      !user.permissions.includes("expenses.create") && !user.permissions.includes("site_expenses.create")) {
    throw new ApiError(403,"FORBIDDEN","You do not have permission to record expenses.");
  }
  const result = await recordOtherExpense(
    context.env.DB,
    context.env.DOCUMENTS,
    context.env.IMAGES,
    user,
    input,
    receiptFile,
    usesCommonCompanyWallet(context.env),
    expenseOnly,
    manualOnly,
  );
  return context.json(result, (result as any).idempotent ? 200 : 201);
};

employeeMoneyManagementRoutes.post("/other-expenses/manual", handleOtherExpense);
employeeMoneyManagementRoutes.post("/other-expenses", handleOtherExpense);

/**
 * PATCH /api/employee-money-management/expenses/:expenseId
 * Edit details of an expense (description, notes, payeeName, category, paymentMethod).
 */
employeeMoneyManagementRoutes.patch("/expenses/:expenseId", async (context) => {
  const user = context.get("user") as AuthUser;
  const expenseId = context.req.param("expenseId");
  const body = await context.req.json().catch(() => ({}));

  const result = await updateExpenseDetails(context.env.DB, user, expenseId, {
    description: typeof body.description === "string" ? body.description : undefined,
    notes: typeof body.notes === "string" ? body.notes : undefined,
    payeeName: typeof body.payeeName === "string" ? body.payeeName : undefined,
    category: typeof body.category === "string" ? body.category : undefined,
    paymentMethod: typeof body.paymentMethod === "string" ? body.paymentMethod : undefined,
  });

  return context.json(result);
});

/**
 * DELETE /api/employee-money-management/expenses/:expenseId
 * Delete or reverse an expense record according to existing authorization rules.
 */
employeeMoneyManagementRoutes.delete("/expenses/:expenseId", async (context) => {
  const user = context.get("user") as AuthUser;
  const expenseId = context.req.param("expenseId");

  const result = await deleteExpenseRecord(context.env.DB, user, expenseId);
  return context.json(result);
});

/**
 * GET /api/employee-money-management/purchases/:expenseId/receipt
 * Securely preview or download a purchase receipt.
 * Restricted to administrators or the owning employee.
 */
employeeMoneyManagementRoutes.get(
  "/purchases/:expenseId/receipt",
  async (context) => {
    const user = context.get("user") as AuthUser;
    const isAdmin = isAdministrativeRole(user.role);
    const expenseId = context.req.param("expenseId");

    const row = await context.env.DB.prepare(
      `SELECT e.receipt_r2_key AS receiptR2Key,
              e.receipt_file_name AS receiptFileName,
              e.created_by AS createdBy,
              fa.holder_employee_id AS holderEmployeeId,
              fa.holder_type AS holderType
       FROM expenses e
       LEFT JOIN financial_accounts fa ON fa.id = e.account_id
       WHERE e.id = ?
       LIMIT 1`,
    )
      .bind(expenseId)
      .first<{
        receiptR2Key: string | null;
        receiptFileName: string | null;
        createdBy: string | null;
        holderEmployeeId: string | null;
        holderType: string | null;
      }>();

    if (!row) {
      throw new ApiError(404, "PURCHASE_NOT_FOUND", "Purchase record not found");
    }

    if (!isAdmin && row.holderEmployeeId !== user.employeeId && row.createdBy !== user.id) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "You are not authorized to access this receipt",
      );
    }

    if (!row.receiptR2Key || !context.env.DOCUMENTS) {
      throw new ApiError(404, "RECEIPT_NOT_FOUND", "Receipt file not found");
    }

    const object = await context.env.DOCUMENTS.get(row.receiptR2Key);
    if (!object) {
      throw new ApiError(404, "RECEIPT_NOT_FOUND", "Receipt file not found");
    }

    const fileName = row.receiptFileName || `purchase-receipt-${expenseId}`;
    const download = context.req.query("download") === "1";
    const disposition = download ? "attachment" : "inline";
    const headers = new Headers();
    headers.set(
      "Content-Type",
      object.httpMetadata?.contentType || "application/octet-stream",
    );
    headers.set("Content-Disposition", `${disposition}; filename="${fileName}"`);

    return new Response(object.body, { status: 200, headers });
  },
);

/**
 * POST /api/employee-money-management/returns
 * Submit a fund return request from employee custody back to company project account.
 */
employeeMoneyManagementRoutes.post("/returns", async (context) => {
  const user = context.get("user") as AuthUser;
  const input = await parseJson(context, employeeFundReturnInputSchema);
  const result = await requestEmployeeFundReturn(context.env.DB, user, input, usesCommonCompanyWallet(context.env));
  return context.json(result, 201);
});

/**
 * POST /api/employee-money-management/returns/:transferId/review
 * Admin-only endpoint to confirm or reject an employee fund return.
 */
employeeMoneyManagementRoutes.post(
  "/returns/:transferId/review",
  async (context) => {
    const user = context.get("user") as AuthUser;
    const transferId = context.req.param("transferId");
    const input = await parseJson(context, employeeFundReturnDecisionSchema);
    const result = await reviewEmployeeFundReturn(
      context.env.DB,
      user,
      transferId,
      input,
    );
    return context.json(result);
  },
);
