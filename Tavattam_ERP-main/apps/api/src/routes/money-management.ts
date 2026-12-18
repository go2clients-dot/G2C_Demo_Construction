import { hasCommonEmployeeWallets } from "../services/employee-wallet.service";
import { assertFinancialProject, financialProjectIds } from "../services/payment-safety.service";
import { readCompanyWallet, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { Hono } from "hono";
import { z } from "zod";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { writeSecurityAudit } from "../lib/security-audit";
import { requireRole, requireModule } from "../middleware/auth";
import { createNotification, getEmployeeUserId } from "../lib/notifications";
import {
  disburseEmployeeFundRequest,
  reviewEmployeeFundRequest,
  insertEmployeeFundRequest,
  releaseEmployeeFundRequest,
} from "../services/employee-fund-requests.service";
import { reviewEmployeeFundReturn } from "../services/employee-money-operations.service";
import type { AppBindings, AuthUser } from "../types";
import {
  formatCurrencyInr,
  employeeFundRequestDisburseSchema,
  employeeFundRequestInputSchema,
  employeeFundRequestReviewSchema,
  employeeFundReturnDecisionSchema,
  type MoneyManagementSummary,
  type MoneyManagementProjectItem,
  type MoneyManagementProjectDetail,
  type ProjectPassbookEntry,
  type ProjectPassbookResponse,
  type EmployeeFundUtilizationItem,
  type EmployeePassbookResponse,
  type ProjectFinancialSummary,
} from "@tavattam/shared";

export const moneyManagementRoutes = new Hono<AppBindings>();

moneyManagementRoutes.use("*", requireModule("money_management"));

// Enforce authorized access (Administrators or users explicitly granted Money Management module)
moneyManagementRoutes.use("*", async (context, next) => {
  const user = context.get("user") as AuthUser;
  if (!user || (!isAdministrativeRole(user.role) && !user.modules?.includes("money_management"))) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Administrative permission required for Money Management",
    );
  }
  const projectPath = /\/projects\/([^/]+)/.exec(context.req.path);
  if (projectPath?.[1]) await assertFinancialProject(context.env.DB,user,projectPath[1]);
  await next();
});

/**
 * GET /api/money-management/summary
 * Organization-wide high-level metrics for Money Management cards
 */
moneyManagementRoutes.get("/summary", async (context) => {
  const user = context.get("user");
  const projects = await financialProjectIds(context.env.DB,user);
  const params = projects === null ? [] : [JSON.stringify(projects)];
  const scope = (column: string) => projects === null ? "" : `AND ${column} IN (SELECT value FROM json_each(?))`;
  const admin = isAdministrativeRole(user.role);
  const canonical = await hasCommonEmployeeWallets(context.env.DB);
  const treasury = admin && (!canonical || user.role !== "ADMIN");
  const commonWallet = canonical || usesCommonCompanyWallet(context.env);
  const [contractRes, receivedRes, allocatedRes, accountsRes, projectsCountRes, wallet] =
    await Promise.all([
      // Total contract value across non-cancelled projects
      context.env.DB.prepare(
        `SELECT COALESCE(SUM(agreed_value_paise),0) AS totalContract FROM projects WHERE status<>'CANCELLED' ${scope("id")}`,
      ).bind(...params).first<{ totalContract: number }>(),

      // Total confirmed client payments received
      context.env.DB.prepare(
        `SELECT COALESCE(SUM(amount_paise),0) AS totalReceived FROM client_payment_submissions WHERE status='CONFIRMED' ${scope("project_id")}`,
      ).bind(...params).first<{ totalReceived: number }>(),

      // Total funds allocated to employees (confirmed fund transfers from company accounts to employee accounts)
      context.env.DB.prepare(`
        SELECT COALESCE(SUM(ft.amount_paise), 0) AS totalAllocated
        FROM fund_transfers ft
        JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
        JOIN financial_accounts fa_from ON fa_from.id=ft.from_account_id
        WHERE ft.status='CONFIRMED' AND fa_from.holder_type='COMPANY' AND fa_to.holder_type='EMPLOYEE' ${scope("ft.project_id")}
      `).bind(...params).first<{ totalAllocated: number }>(),

      // Project account balances (Company unallocated funds and Employee custody balances)
      context.env.DB.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN holder_type = 'COMPANY' THEN available_paise ELSE 0 END), 0) AS totalUnallocated,
          COALESCE(SUM(CASE WHEN holder_type = 'EMPLOYEE' THEN available_paise ELSE 0 END), 0) AS totalEmployeeCustody
        FROM financial_accounts WHERE 1=1 ${projects === null ? "" : `AND (project_id IN (SELECT value FROM json_each(?1)) OR
          (holder_type='EMPLOYEE' AND project_id IS NULL
            AND EXISTS (SELECT 1 FROM project_employee_assignments a WHERE a.employee_id=holder_employee_id
              AND a.removed_at IS NULL AND a.project_id IN (SELECT value FROM json_each(?1)))
            AND NOT EXISTS (SELECT 1 FROM ledger_entries le JOIN financial_accounts f ON f.id=le.account_id
              WHERE f.holder_employee_id=financial_accounts.holder_employee_id AND
                (le.project_id IS NULL OR le.project_id NOT IN (SELECT value FROM json_each(?1))))
            AND NOT EXISTS (SELECT 1 FROM fund_transfers ft WHERE ft.status='PENDING_RECEIPT'
              AND (ft.from_account_id=financial_accounts.id OR ft.to_account_id=financial_accounts.id)
              AND (ft.project_id IS NULL OR ft.project_id NOT IN (SELECT value FROM json_each(?1))))))
`}
      `).bind(...params).first<{ totalUnallocated: number; totalEmployeeCustody: number }>(),

      // Project counts
      context.env.DB.prepare(`
        SELECT
          COUNT(*) AS totalProjects,
          COALESCE(SUM(CASE WHEN status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END), 0) AS activeProjects
        FROM projects WHERE 1=1 ${scope("id")}
      `).bind(...params).first<{ totalProjects: number; activeProjects: number }>(),
      treasury ? readCompanyWallet(context.env.DB) : null,
    ]);

  const totalContract = Number(contractRes?.totalContract ?? 0);
  const totalReceived = Number(receivedRes?.totalReceived ?? 0);
  const totalOutstanding = Math.max(0, totalContract - totalReceived);
  const totalAllocated = Number(allocatedRes?.totalAllocated ?? 0);
  const totalUnallocated = Number(accountsRes?.totalUnallocated ?? 0);
  const totalEmployeeCustody = Number(accountsRes?.totalEmployeeCustody ?? 0);

  const summary: MoneyManagementSummary = {
    totalContractValuePaise: totalContract,
    totalReceivedPaise: totalReceived,
    totalOutstandingPaise: totalOutstanding,
    totalAllocatedToEmployeesPaise: totalAllocated,
    totalUnallocatedFundsPaise: treasury ? (commonWallet ? wallet?.availablePaise ?? 0 : totalUnallocated) : 0,
    companyWalletAvailablePaise: wallet?.availablePaise ?? 0,
    companyWalletReservedPaise: wallet?.reservedPaise ?? 0,
    usesCommonCompanyWallet: commonWallet,
    totalEmployeeCustodyBalancePaise: admin ? totalEmployeeCustody : 0,
    totalProjectCount: Number(projectsCountRes?.totalProjects ?? 0),
    activeProjectCount: Number(projectsCountRes?.activeProjects ?? 0),
  };

  return context.json(summary);
});

/**
 * GET /api/money-management/projects
 * Paginated list of projects with contract amounts, received funds, allocated funds, and payment statuses
 */
moneyManagementRoutes.get("/projects", async (context) => {
  const query = (context.req.query("q") ?? "").trim().toLowerCase();
  const statusFilter = (context.req.query("status") ?? "ALL").toUpperCase();
  const page = Math.max(1, Number(context.req.query("page")) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize")) || 15));

  const user = context.get("user");
  const projects = await financialProjectIds(context.env.DB,user);

  // Base query with authoritative financial aggregations per project
  const sql = `
    SELECT
      p.id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      p.status AS projectStatus,
      p.agreed_value_paise AS agreedValuePaise,
      p.created_at AS createdAt,
      COALESCE(c.id, '') AS clientId,
      COALESCE(c.full_name, 'No Client Assigned') AS clientName,
      COALESCE(c.email, '') AS clientEmail,
      COALESCE((
        SELECT SUM(amount_paise)
        FROM client_payment_submissions
        WHERE project_id = p.id AND status = 'CONFIRMED'
      ), 0) AS totalReceivedPaise,
      COALESCE((
        SELECT SUM(amount_paise)
        FROM client_payment_submissions
        WHERE project_id = p.id AND status = 'PENDING_CONFIRMATION'
      ), 0) AS pendingReceivedPaise,
      COALESCE((
        SELECT SUM(ft.amount_paise)
        FROM fund_transfers ft
        JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
        WHERE ft.project_id = p.id AND ft.status = 'CONFIRMED' AND fa_to.holder_type = 'EMPLOYEE'
      ), 0) AS employeeFundsAllocatedPaise,
      COALESCE((
        SELECT SUM(fa.available_paise)
        FROM financial_accounts fa
        WHERE fa.project_id = p.id AND fa.holder_type = 'EMPLOYEE'
      ), 0) AS employeeCustodyBalancePaise,
      COALESCE((
        SELECT SUM(fa.available_paise)
        FROM financial_accounts fa
        WHERE fa.project_id = p.id AND fa.holder_type = 'COMPANY'
      ), 0) AS availableUnallocatedPaise
    FROM projects p
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    ORDER BY p.created_at DESC
  `;

  const rows = await context.env.DB.prepare(`SELECT * FROM (${sql}) WHERE
    (? IS NULL OR projectId IN (SELECT value FROM json_each(?)))`)
    .bind(projects === null ? null : JSON.stringify(projects),JSON.stringify(projects ?? [])).all<any>();
  let allItems: MoneyManagementProjectItem[] = (rows.results ?? []).map((row) => {
    const agreed = Number(row.agreedValuePaise || 0);
    const received = Number(row.totalReceivedPaise || 0);
    const pending = Number(row.pendingReceivedPaise || 0);
    const allocated = Number(row.employeeFundsAllocatedPaise || 0);
    const custody = Number(row.employeeCustodyBalancePaise || 0);
    const unallocated = Number(row.availableUnallocatedPaise || 0);

    const isOverpaid = received > agreed;
    const overpaymentPaise = isOverpaid ? received - agreed : 0;
    const outstandingReceivablePaise = Math.max(0, agreed - received);

    let paymentStatus: "PAID" | "PARTIALLY_PAID" | "UNPAID" | "OVERPAID" = "UNPAID";
    if (isOverpaid) {
      paymentStatus = "OVERPAID";
    } else if (received >= agreed && agreed > 0) {
      paymentStatus = "PAID";
    } else if (received > 0) {
      paymentStatus = "PARTIALLY_PAID";
    } else {
      paymentStatus = "UNPAID";
    }

    return {
      projectId: String(row.projectId),
      projectName: String(row.projectName),
      projectCode: String(row.projectCode),
      projectStatus: String(row.projectStatus),
      clientId: String(row.clientId),
      clientName: String(row.clientName),
      clientEmail: String(row.clientEmail),
      agreedValuePaise: agreed,
      totalReceivedPaise: received,
      pendingReceivedPaise: pending,
      outstandingReceivablePaise,
      isOverpaid,
      overpaymentPaise,
      employeeFundsAllocatedPaise: isAdministrativeRole(user.role) ? allocated : 0,
      employeeCustodyBalancePaise: isAdministrativeRole(user.role) ? custody : 0,
      availableUnallocatedPaise: isAdministrativeRole(user.role) && user.role !== "ADMIN" ? unallocated : 0,
      paymentStatus,
      createdAt: String(row.createdAt),
    };
  });

  // Filter by search query
  if (query) {
    allItems = allItems.filter(
      (item) =>
        item.projectName.toLowerCase().includes(query) ||
        item.projectCode.toLowerCase().includes(query) ||
        item.clientName.toLowerCase().includes(query) ||
        item.clientEmail.toLowerCase().includes(query),
    );
  }

  // Filter by payment status
  if (statusFilter !== "ALL") {
    allItems = allItems.filter((item) => item.paymentStatus === statusFilter);
  }

  const totalItems = allItems.length;
  const totalPages = Math.ceil(totalItems / pageSize) || 1;
  const offset = (page - 1) * pageSize;
  const items = allItems.slice(offset, offset + pageSize);

  return context.json({
    items,
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
    },
  });
});

/**
 * GET /api/money-management/projects/:projectId
 * Deep financial breakdown for a specific project: contract, payments, employee allocations, balances
 */
moneyManagementRoutes.get("/projects/:projectId", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async (context) => {
  const projectId = context.req.param("projectId");

  // 1. Project details & Client
  const projectRow = await context.env.DB.prepare(`
    SELECT
      p.id, p.name, p.project_code AS projectCode, p.status, p.address,
      p.agreed_value_paise AS agreedValuePaise,
      p.client_budget_paise AS clientBudgetPaise,
      p.estimated_cost_paise AS estimatedCostPaise,
      p.expected_start_date AS expectedStartDate,
      p.expected_completion_date AS expectedCompletionDate,
      p.created_at AS createdAt,
      COALESCE(c.id, '') AS clientId,
      COALESCE(c.full_name, 'No Client Assigned') AS clientName,
      COALESCE(c.email, '') AS clientEmail,
      c.contact_number AS clientContact
    FROM projects p
    LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
    LEFT JOIN clients c ON c.id = pc.client_id
    WHERE p.id = ?
  `).bind(projectId).first<any>();

  if (!projectRow) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  // 2. Client Payment Submissions (confirmed and pending)
  const confirmedPayments: any[] = [];
  const pendingPayments: any[] = [];
  let totalReceivedPaise = 0;
  let totalPendingPaise = 0;

  try {
    const paymentsQuery = await context.env.DB.prepare(`
      SELECT
        id, amount_paise AS amountPaise, payment_date AS paymentDate,
        payment_mode AS paymentMode, transaction_reference AS transactionReference,
        notes, status, receipt_r2_key AS receiptR2Key, receipt_file_name AS receiptFileName,
        submitted_by AS submittedBy, decided_at AS decidedAt
      FROM client_payment_submissions
      WHERE project_id = ?
      ORDER BY payment_date DESC, created_at DESC
    `).bind(projectId).all<any>();

    for (const pay of paymentsQuery.results ?? []) {
      const amount = Number(pay.amountPaise || 0);
      if (pay.status === "CONFIRMED") {
        totalReceivedPaise += amount;
        confirmedPayments.push({
          id: String(pay.id),
          amountPaise: amount,
          paymentDate: String(pay.paymentDate || ""),
          paymentMode: String(pay.paymentMode || "TRANSFER"),
          transactionReference: String(pay.transactionReference || ""),
          notes: String(pay.notes || ""),
          receiptR2Key: pay.receiptR2Key || null,
          receiptFileName: pay.receiptFileName || null,
          decidedAt: pay.decidedAt || null,
        });
      } else if (pay.status === "PENDING_CONFIRMATION") {
        totalPendingPaise += amount;
        pendingPayments.push({
          id: String(pay.id),
          amountPaise: amount,
          paymentDate: String(pay.paymentDate || ""),
          paymentMode: String(pay.paymentMode || "TRANSFER"),
          transactionReference: String(pay.transactionReference || ""),
          notes: String(pay.notes || ""),
          receiptR2Key: pay.receiptR2Key || null,
          receiptFileName: pay.receiptFileName || null,
          submittedBy: String(pay.submittedBy || ""),
        });
      }
    }
  } catch (err: any) {
    console.warn("Could not query client_payment_submissions:", err?.message);
  }

  // 2B. Client Payment Requests (targeting CLIENT)
  let paymentRequests: any[] = [];
  let totalPendingRequestsPaise = 0;
  try {
    const reqQuery = await context.env.DB.prepare(`
      SELECT
        pr.id, pr.amount_paise AS amountPaise, pr.fulfilled_amount_paise AS fulfilledAmountPaise,
        pr.purpose, pr.description, pr.status, pr.created_at AS createdAt, pr.due_date AS dueDate,
        COALESCE(u.display_name, 'Company Staff') AS requesterName
      FROM payment_requests pr
      LEFT JOIN users u ON u.id = pr.requester_user_id
      WHERE pr.project_id = ? AND pr.target_role = 'CLIENT'
      ORDER BY pr.created_at DESC
    `).bind(projectId).all<any>();

    paymentRequests = (reqQuery.results ?? []).map((r) => {
      const amount = Number(r.amountPaise || 0);
      const fulfilled = Number(r.fulfilledAmountPaise || 0);
      if (r.status === "PENDING" || r.status === "PARTIALLY_FULFILLED") {
        totalPendingRequestsPaise += Math.max(0, amount - fulfilled);
      }
      return {
        id: String(r.id),
        amountPaise: amount,
        fulfilledAmountPaise: fulfilled,
        purpose: String(r.purpose || ""),
        description: r.description ? String(r.description) : null,
        status: String(r.status || "PENDING"),
        createdAt: String(r.createdAt || ""),
        dueDate: r.dueDate ? String(r.dueDate) : null,
        requesterName: String(r.requesterName || "Company Staff"),
      };
    });
  } catch (err: any) {
    console.warn("Could not query payment_requests:", err?.message);
  }

  const agreed = Number(projectRow.agreedValuePaise || 0);
  const isOverpaid = totalReceivedPaise > agreed;
  const overpaymentPaise = isOverpaid ? totalReceivedPaise - agreed : 0;
  const outstandingPaise = Math.max(0, agreed - totalReceivedPaise);

  // 3. Project Financial Accounts (Company + Employee)
  let accounts: any[] = [];
  let companyAccount: any = undefined;
  let employeeAccounts: any[] = [];
  let totalCustodyBalance = 0;

  try {
    const accountsQuery = await context.env.DB.prepare(`
      SELECT
        fa.id, fa.name, fa.holder_type AS holderType, fa.holder_employee_id AS holderEmployeeId,
        fa.available_paise AS availablePaise, fa.reserved_paise AS reservedPaise,
        e.full_name AS employeeName
      FROM financial_accounts fa
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      WHERE fa.project_id = ?
      ORDER BY fa.holder_type DESC, fa.name ASC
    `).bind(projectId).all<any>();

    accounts = (accountsQuery.results ?? []).map((a) => ({
      id: String(a.id),
      name: String(a.name || "Account"),
      holderType: String(a.holderType || "COMPANY"),
      holderEmployeeId: a.holderEmployeeId ? String(a.holderEmployeeId) : null,
      employeeName: a.employeeName ? String(a.employeeName) : null,
      availablePaise: Number(a.availablePaise || 0),
      reservedPaise: Number(a.reservedPaise || 0),
    }));

    companyAccount = accounts.find((a) => a.holderType === "COMPANY");
    employeeAccounts = accounts.filter((a) => a.holderType === "EMPLOYEE");
    totalCustodyBalance = employeeAccounts.reduce((sum, a) => sum + a.availablePaise, 0);
  } catch (err: any) {
    console.warn("Could not query financial_accounts:", err?.message);
  }

  // 4. Fund Transfers on this project
  let totalAllocatedPaise = 0;
  let pendingTransfersPaise = 0;
  let transfers: any[] = [];

  try {
    const transfersQuery = await context.env.DB.prepare(`
      SELECT
        ft.id, ft.from_account_id AS fromAccountId, ft.to_account_id AS toAccountId,
        COALESCE(fa_from.name, 'Source Account') AS fromAccountName,
        COALESCE(fa_to.name, 'Destination Account') AS toAccountName,
        COALESCE(e.full_name, fa_to.name, 'Recipient') AS recipientName,
        ft.amount_paise AS amountPaise, ft.transfer_date AS transferDate,
        ft.payment_mode AS paymentMode, ft.status, ft.reference,
        ft.transfer_type AS transferType, ft.notes, ft.created_at AS createdAt
      FROM fund_transfers ft
      LEFT JOIN financial_accounts fa_from ON fa_from.id = ft.from_account_id
      LEFT JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
      LEFT JOIN employees e ON e.id = fa_to.holder_employee_id
      WHERE ft.project_id = ?
      ORDER BY ft.transfer_date DESC, ft.created_at DESC
    `).bind(projectId).all<any>();

    transfers = (transfersQuery.results ?? []).map((t) => {
      const amount = Number(t.amountPaise || 0);
      if (t.status === "CONFIRMED" && t.transferType !== "SUPERVISOR_TO_ENGINEER") {
        totalAllocatedPaise += amount;
      }
      if (t.status === "PENDING_RECEIPT") {
        pendingTransfersPaise += amount;
      }
      return {
        id: String(t.id),
        fromAccountId: String(t.fromAccountId || ""),
        toAccountId: String(t.toAccountId || ""),
        fromAccountName: String(t.fromAccountName || "Source Account"),
        toAccountName: String(t.toAccountName || "Destination Account"),
        recipientName: String(t.recipientName || "Recipient"),
        amountPaise: amount,
        transferDate: String(t.transferDate || ""),
        paymentMode: String(t.paymentMode || "TRANSFER"),
        status: String(t.status || "CONFIRMED"),
        reference: String(t.reference || ""),
        transferType: String(t.transferType || "INTERNAL"),
        notes: String(t.notes || ""),
        createdAt: String(t.createdAt || ""),
      };
    });
  } catch (err: any) {
    console.warn("Could not query fund_transfers:", err?.message);
  }

  // 5. Employee Fund Requests for this project (safely handled if table not yet migrated)
  let fundRequests: any[] = [];
  try {
    const fundRequestsQuery = await context.env.DB.prepare(`
      SELECT
        efr.id, efr.project_id AS projectId, efr.requester_employee_id AS requesterEmployeeId,
        efr.requested_amount_paise AS requestedAmountPaise,
        efr.approved_amount_paise AS approvedAmountPaise,
        efr.purpose, efr.status, efr.reviewed_by AS reviewedBy,
        efr.reviewed_at AS reviewedAt, efr.rejection_reason AS rejectionReason,
        efr.fund_transfer_id AS fundTransferId,
        efr.created_at AS createdAt, efr.updated_at AS updatedAt,
        COALESCE(e.full_name, 'Unknown Employee') AS requesterName,
        COALESCE(e.designation, '') AS requesterDesignation,
        u.display_name AS reviewerName
      FROM employee_fund_requests efr
      LEFT JOIN employees e ON e.id = efr.requester_employee_id
      LEFT JOIN users u ON u.id = efr.reviewed_by
      WHERE efr.project_id = ?
      ORDER BY efr.created_at DESC
    `).bind(projectId).all<any>();

    fundRequests = (fundRequestsQuery.results ?? []).map((r) => ({
      id: String(r.id),
      projectId: String(r.projectId),
      requesterEmployeeId: String(r.requesterEmployeeId),
      requesterName: String(r.requesterName || "Unknown Employee"),
      requesterDesignation: String(r.requesterDesignation || ""),
      requestedAmountPaise: Number(r.requestedAmountPaise || 0),
      approvedAmountPaise: r.approvedAmountPaise ? Number(r.approvedAmountPaise) : null,
      purpose: String(r.purpose || ""),
      status: r.status,
      reviewedBy: r.reviewedBy ? String(r.reviewedBy) : null,
      reviewerName: r.reviewerName ? String(r.reviewerName) : null,
      reviewedAt: r.reviewedAt ? String(r.reviewedAt) : null,
      rejectionReason: r.rejectionReason ? String(r.rejectionReason) : null,
      fundTransferId: r.fundTransferId ? String(r.fundTransferId) : null,
      createdAt: String(r.createdAt || ""),
      updatedAt: String(r.updatedAt || ""),
    }));
  } catch (err: any) {
    console.warn("Could not query employee_fund_requests (table may not exist yet):", err?.message);
    fundRequests = [];
  }

  const companyAvailable = companyAccount?.availablePaise ?? 0;
  const companyReserved = companyAccount?.reservedPaise ?? 0;
  const commonWallet = usesCommonCompanyWallet(context.env);
  const wallet = commonWallet && context.get("user").role !== "ADMIN" ? await readCompanyWallet(context.env.DB) : null;

  const detail: MoneyManagementProjectDetail = {
    project: {
      id: String(projectRow.id),
      name: String(projectRow.name || "Untitled Project"),
      projectCode: String(projectRow.projectCode || ""),
      status: String(projectRow.status || "DRAFT"),
      address: String(projectRow.address || ""),
      createdAt: String(projectRow.createdAt || ""),
      expectedStartDate: projectRow.expectedStartDate || null,
      expectedCompletionDate: projectRow.expectedCompletionDate || null,
    },
    client: {
      id: String(projectRow.clientId || ""),
      name: String(projectRow.clientName || "No Client Assigned"),
      email: String(projectRow.clientEmail || ""),
      contactNumber: projectRow.clientContact || null,
    },
    contract: {
      agreedValuePaise: agreed,
      clientBudgetPaise: projectRow.clientBudgetPaise ? Number(projectRow.clientBudgetPaise) : null,
      estimatedCostPaise: projectRow.estimatedCostPaise ? Number(projectRow.estimatedCostPaise) : null,
    },
    clientPayments: {
      totalAgreedPaise: agreed,
      totalReceivedPaise,
      totalPendingPaise,
      outstandingPaise,
      isOverpaid,
      overpaymentPaise,
      confirmedHistory: confirmedPayments,
      pendingSubmissions: pendingPayments,
      paymentRequests,
      totalPendingRequestsPaise,
    },
    employeeAllocations: {
      totalAllocatedPaise,
      totalCustodyBalancePaise: totalCustodyBalance,
      transfers,
      accounts,
      fundRequests,
    },
    availableFunds: {
      confirmedClientReceiptsPaise: totalReceivedPaise,
      companyAccountAvailablePaise: companyAvailable,
      companyAccountReservedPaise: companyReserved,
      pendingTransfersPaise,
      availableForFutureTransfersPaise: commonWallet ? wallet?.availablePaise ?? 0 : Math.max(0, companyAvailable - companyReserved),
      usesCommonCompanyWallet: commonWallet,
    },
  };

  return context.json(detail);
});

/**
 * GET /api/money-management/fund-requests
 * Foundation endpoint: List employee fund requests with status filtering
 */
moneyManagementRoutes.get("/fund-requests", async (context) => {
  const projectId = context.req.query("projectId");
  const status = context.req.query("status");
  const user = context.get("user");
  const projects = await financialProjectIds(context.env.DB,user);

  try {
    let query = `
      SELECT
        efr.id, efr.project_id AS projectId, efr.requester_employee_id AS requesterEmployeeId,
        efr.requested_amount_paise AS requestedAmountPaise,
        efr.approved_amount_paise AS approvedAmountPaise,
        efr.purpose, efr.status, efr.reviewed_by AS reviewedBy,
        efr.reviewed_at AS reviewedAt, efr.rejection_reason AS rejectionReason,
        efr.fund_transfer_id AS fundTransferId, ft.amount_paise AS disbursedAmountPaise,
        efr.created_at AS createdAt, efr.updated_at AS updatedAt,
        p.name AS projectName, p.project_code AS projectCode,
        COALESCE(e.full_name, 'Unknown Employee') AS requesterName,
        COALESCE(e.designation, '') AS requesterDesignation,
        u.display_name AS reviewerName
      FROM employee_fund_requests efr
      LEFT JOIN fund_transfers ft ON ft.id=efr.fund_transfer_id AND ft.status='CONFIRMED'
      LEFT JOIN projects p ON p.id = efr.project_id
      LEFT JOIN employees e ON e.id = efr.requester_employee_id
      LEFT JOIN users u ON u.id = efr.reviewed_by
      WHERE 1=1
    `;
    const params: unknown[] = [];

    if (projects !== null) {
      query += " AND (efr.project_id IS NULL OR efr.project_id IN (SELECT value FROM json_each(?)))";
      params.push(JSON.stringify(projects));
    }
    if (!isAdministrativeRole(user.role)) {
      query += " AND efr.requester_employee_id=?";
      params.push(user.employeeId ?? "");
    }
    if (projectId) {
      query += " AND efr.project_id = ?";
      params.push(projectId);
    }
    if (status && status !== "ALL") {
      query += " AND efr.status = ?";
      params.push(status);
    }

    query += " ORDER BY efr.created_at DESC LIMIT 100";

    const rows = await context.env.DB.prepare(query).bind(...params).all<any>();
    return context.json({ items: rows.results ?? [] });
  } catch (err: any) {
    console.warn("Could not query employee_fund_requests:", err?.message);
    return context.json({ items: [] });
  }
});

/**
 * POST /api/money-management/fund-requests
 * Foundation endpoint: Create an employee fund request (for assigned employees)
 */
moneyManagementRoutes.post("/fund-requests", async (context) => {
  const input = await parseJson(context, employeeFundRequestInputSchema);
  const user = context.get("user") as AuthUser;

  if (input.projectId) await assertFinancialProject(context.env.DB,user,input.projectId);
  else if (!await hasCommonEmployeeWallets(context.env.DB)) throw new ApiError(422,"PROJECT_REQUIRED","Select a project.");

  // Must have an employee ID or use user.employeeId if employee role
  let employeeId = user.employeeId;
  const rawEmployeeId = (await context.req.json().catch(() => ({})))?.employeeId;
  if (isAdministrativeRole(user.role) && rawEmployeeId) {
    employeeId = rawEmployeeId;
  }
  if (!employeeId) {
    throw new ApiError(400, "EMPLOYEE_REQUIRED", "Requester must be linked to an employee record");
  }

  // Verify employee is assigned to this project
  const assignment = input.projectId && await context.env.DB.prepare(
    "SELECT 1 FROM project_employee_assignments WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL LIMIT 1",
  ).bind(input.projectId, employeeId).first();
  if (input.projectId && !assignment && !isAdministrativeRole(user.role)) {
    throw new ApiError(403, "NOT_ASSIGNED_TO_PROJECT", "Employee is not actively assigned to this project");
  }

  const {id,replayed} = await insertEmployeeFundRequest(context.env.DB,user,employeeId,input);
  return context.json({id,status:"PENDING",message:"Fund request submitted",isDuplicate:replayed},replayed ? 200 : 201);
});

/**
 * POST /api/money-management/fund-requests/:requestId/review
 * Foundation endpoint: Admin approve or reject employee fund request
 */
moneyManagementRoutes.post("/fund-requests/:requestId/review", async (context) => {
  const requestId = context.req.param("requestId");
  const user = context.get("user") as AuthUser;
  const input = await parseJson(context, employeeFundRequestReviewSchema);
  const result = await reviewEmployeeFundRequest(context.env.DB, user, requestId, input, usesCommonCompanyWallet(context.env));
  return context.json(result);
});

/**
 * POST /api/money-management/fund-requests/:requestId/disburse
 * Admin disburse approved employee fund request
 */
moneyManagementRoutes.post("/fund-requests/:requestId/disburse", async (context) => {
  const requestId = context.req.param("requestId");
  const user = context.get("user") as AuthUser;
  const input = await parseJson(context, employeeFundRequestDisburseSchema);
  const result = await disburseEmployeeFundRequest(context.env.DB, user, requestId, input);
  return context.json(result);
});

/**
 * POST /api/money-management/fund-returns/:transferId/review
 * Admin confirm or reject an employee fund return
 */
moneyManagementRoutes.post("/fund-requests/:requestId/cancel",async context => {
  const reason = (await context.req.json().catch(() => ({})))?.reason;
  return context.json(await releaseEmployeeFundRequest(context.env.DB,context.get("user"),context.req.param("requestId"),
    typeof reason === "string" && reason.trim() ? reason.trim().slice(0,1000) : "Cancelled by authorized user"));
});

moneyManagementRoutes.post("/fund-returns/:transferId/review", async (context) => {
  const transferId = context.req.param("transferId");
  const user = context.get("user") as AuthUser;
  const input = await parseJson(context, employeeFundReturnDecisionSchema);
  const result = await reviewEmployeeFundReturn(context.env.DB, user, transferId, input);
  return context.json(result);
});

/**
 * GET /api/money-management/projects/:projectId/passbook
 * Unified project bank passbook with chronological running balances
 */
moneyManagementRoutes.get("/projects/:projectId/passbook", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async (context) => {
  const projectId = context.req.param("projectId");
  const sort = (context.req.query("sort") ?? "asc").toLowerCase();
  const page = Math.max(1, Number(context.req.query("page")) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(context.req.query("pageSize")) || 25));
  const typeFilter = (context.req.query("type") ?? "ALL").toUpperCase();
  const startDate = context.req.query("startDate")?.trim() || "";
  const endDate = context.req.query("endDate")?.trim() || "";
  const accountId = context.req.query("accountId")?.trim() || "";
  const search = (context.req.query("search") ?? "").trim().toLowerCase();

  // 1. Verify project exists
  const project = await context.env.DB.prepare(
    "SELECT id, name, project_code AS projectCode, agreed_value_paise AS agreedValuePaise, created_at AS createdAt FROM projects WHERE id = ?"
  ).bind(projectId).first<any>();

  if (!project) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  // 2. Fetch all transaction sources for this project in parallel
  const [
    clientPaymentsRes,
    transfersRes,
    expensesRes,
    labourPaymentsRes,
    vendorPaymentsRes,
    reimbursementsRes,
    reversalsRes,
    accountsRes
  ] = await Promise.all([
    // Confirmed client payments
    context.env.DB.prepare(`
      SELECT
        cp.id, cp.amount_paise AS amountPaise, cp.payment_date AS paymentDate,
        cp.payment_mode AS paymentMode, cp.transaction_reference AS transactionReference,
        cp.notes, cp.status, cp.receipt_r2_key AS receiptR2Key, cp.receipt_file_name AS receiptFileName,
        cp.created_at AS createdAt, cp.receiving_account_id AS receivingAccountId,
        c.full_name AS clientName,
        COALESCE(fa.name, 'Company Project Account') AS receivingAccountName
      FROM client_payment_submissions cp
      LEFT JOIN clients c ON c.id = cp.client_id
      LEFT JOIN financial_accounts fa ON fa.id = cp.receiving_account_id
      WHERE cp.project_id = ? AND cp.status = 'CONFIRMED'
    `).bind(projectId).all<any>(),

    // Confirmed internal fund transfers
    context.env.DB.prepare(`
      SELECT
        ft.id, ft.amount_paise AS amountPaise, ft.transfer_date AS transferDate,
        ft.payment_mode AS paymentMode, ft.reference AS transactionReference,
        ft.notes, ft.status, ft.transfer_type AS transferType,
        ft.created_at AS createdAt,
        ft.from_account_id AS fromAccountId, ft.to_account_id AS toAccountId,
        fa_from.name AS fromAccountName,
        fa_to.name AS toAccountName,
        COALESCE(e_to.full_name, fa_to.name) AS recipientName,
        COALESCE(e_from.full_name, fa_from.name) AS senderName
      FROM fund_transfers ft
      LEFT JOIN financial_accounts fa_from ON fa_from.id = ft.from_account_id
      LEFT JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
      LEFT JOIN employees e_to ON e_to.id = fa_to.holder_employee_id
      LEFT JOIN employees e_from ON e_from.id = fa_from.holder_employee_id
      WHERE ft.project_id = ? AND ft.status = 'CONFIRMED'
    `).bind(projectId).all<any>(),

    // Paid site expenses
    context.env.DB.prepare(`
      SELECT
        e.id, COALESCE(e.amount_paid_paise, e.amount_paise) AS amountPaise,
        e.expense_date AS expenseDate, e.category, e.description,
        e.payee_name AS payeeName, e.reference AS transactionReference,
        e.payment_status AS paymentStatus, e.receipt_r2_key AS receiptR2Key,
        e.receipt_file_name AS receiptFileName, e.created_at AS createdAt,
        e.account_id AS accountId, fa.name AS accountName,
        et.name AS expenseTypeName,
        v.name AS vendorName,
        emp.id AS employeeId, emp.full_name AS employeeName
      FROM expenses e
      LEFT JOIN financial_accounts fa ON fa.id = e.account_id
      LEFT JOIN expense_types et ON et.id = e.expense_type_id
      LEFT JOIN vendors v ON v.id = e.vendor_id
      LEFT JOIN employees emp ON emp.id = fa.holder_employee_id
      WHERE e.project_id = ? AND e.settlement_type = 'SITE_FUNDS' AND e.payment_status = 'PAID'
    `).bind(projectId).all<any>(),

    // Labour wage payouts
    context.env.DB.prepare(`
      SELECT
        lp.id, lp.amount_paise AS amountPaise, lp.payment_date AS paymentDate,
        lp.payment_mode AS paymentMode, lp.reference AS transactionReference,
        lp.notes, lp.receipt_r2_key AS receiptR2Key, lp.receipt_file_name AS receiptFileName,
        lp.created_at AS createdAt,
        lp.source_account_id AS sourceAccountId, fa.name AS sourceAccountName,
        l.name AS labourName,
        emp.id AS employeeId, emp.full_name AS employeeName
      FROM labour_payments lp
      JOIN labours l ON l.id = lp.labour_id
      LEFT JOIN financial_accounts fa ON fa.id = lp.source_account_id
      LEFT JOIN employees emp ON emp.id = fa.holder_employee_id
      WHERE lp.project_id = ? AND lp.funding_source != 'SUPERVISOR_PERSONAL'
    `).bind(projectId).all<any>(),

    // Vendor payments
    context.env.DB.prepare(`
      SELECT
        vp.id, vp.amount_paise AS amountPaise, vp.payment_date AS paymentDate,
        vp.payment_mode AS paymentMode, vp.reference AS transactionReference,
        vp.notes, vp.created_at AS createdAt,
        vp.source_account_id AS sourceAccountId, fa.name AS sourceAccountName,
        v.name AS vendorName,
        emp.id AS employeeId, emp.full_name AS employeeName
      FROM vendor_payments vp
      JOIN vendors v ON v.id = vp.vendor_id
      LEFT JOIN financial_accounts fa ON fa.id = vp.source_account_id
      LEFT JOIN employees emp ON emp.id = fa.holder_employee_id
      WHERE vp.project_id = ? AND vp.funding_source != 'SUPERVISOR_PERSONAL'
    `).bind(projectId).all<any>(),

    // Supervisor reimbursements
    context.env.DB.prepare(`
      SELECT
        rp.id, rp.amount_paise AS amountPaise, rp.payment_date AS paymentDate,
        rp.payment_mode AS paymentMode, rp.reference AS transactionReference,
        rp.notes, rp.receipt_r2_key AS receiptR2Key, rp.receipt_file_name AS receiptFileName,
        rp.created_at AS createdAt,
        rp.paying_account_id AS payingAccountId, fa.name AS payingAccountName,
        e.full_name AS supervisorName
      FROM reimbursement_payments rp
      LEFT JOIN financial_accounts fa ON fa.id = rp.paying_account_id
      LEFT JOIN reimbursement_claims rc ON rc.id = rp.reimbursement_claim_id
      LEFT JOIN employees e ON e.id = rc.supervisor_id
      WHERE rp.project_id = ?
    `).bind(projectId).all<any>(),

    // Expense reversals from ledger
    context.env.DB.prepare(`
      SELECT
        le.id, le.amount_paise AS amountPaise, le.created_at AS createdAt,
        le.description, le.reference_id AS referenceId,
        le.account_id AS accountId, fa.name AS accountName
      FROM ledger_entries le
      LEFT JOIN financial_accounts fa ON fa.id = le.account_id
      WHERE le.project_id = ? AND le.transaction_type = 'EXPENSE_REVERSAL' AND le.direction = 'CREDIT'
    `).bind(projectId).all<any>(),

    // Current accounts
    context.env.DB.prepare(`
      SELECT id, name, holder_type AS holderType, available_paise AS availablePaise, reserved_paise AS reservedPaise
      FROM financial_accounts
      WHERE project_id = ?
    `).bind(projectId).all<any>(),
  ]);

  const entries: ProjectPassbookEntry[] = [];

  // Map Client Payments (Credit)
  for (const cp of clientPaymentsRes.results ?? []) {
    const amt = Number(cp.amountPaise || 0);
    if (accountId && cp.receivingAccountId !== accountId) continue;
    entries.push({
      id: `cp-${cp.id}`,
      timestamp: cp.createdAt || `${cp.paymentDate}T00:00:00Z`,
      date: cp.paymentDate || String(cp.createdAt).split("T")[0] || "",
      transactionReference: cp.transactionReference || `REC-${String(cp.id).slice(0, 8).toUpperCase()}`,
      particulars: `Client Payment Received (${cp.paymentMode || "TRANSFER"})${cp.notes ? ` — ${cp.notes}` : ""}`,
      transactionType: "CLIENT_RECEIPT",
      paidBy: cp.clientName || "Client",
      paidTo: cp.receivingAccountName || "Company Account",
      creditPaise: amt,
      debitPaise: 0,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "CONFIRMED",
      category: "Client Receipt",
      paymentMode: cp.paymentMode || "TRANSFER",
      sourceAccountId: null,
      destinationAccountId: cp.receivingAccountId || null,
      destinationAccountName: cp.receivingAccountName || null,
      receiptR2Key: cp.receiptR2Key || null,
      receiptFileName: cp.receiptFileName || null,
      notes: cp.notes || undefined,
      sourceRecordType: "CLIENT_PAYMENT",
      sourceRecordId: cp.id,
    });
  }

  // Map Internal Fund Transfers
  for (const ft of transfersRes.results ?? []) {
    const amt = Number(ft.amountPaise || 0);
    let isRelevant = true;
    let credit = 0;
    let debit = 0;
    let internalDirection: "OUTGOING" | "INCOMING" | undefined = undefined;

    if (accountId) {
      if (ft.fromAccountId === accountId) {
        debit = amt;
        internalDirection = "OUTGOING";
      } else if (ft.toAccountId === accountId) {
        credit = amt;
        internalDirection = "INCOMING";
      } else {
        isRelevant = false;
      }
    }

    if (!isRelevant) continue;

    entries.push({
      id: `ft-${ft.id}`,
      timestamp: ft.createdAt || `${ft.transferDate}T00:00:00Z`,
      date: ft.transferDate || String(ft.createdAt).split("T")[0] || "",
      transactionReference: ft.transactionReference || `TRF-${String(ft.id).slice(0, 8).toUpperCase()}`,
      particulars: `Internal Fund Transfer: ${ft.fromAccountName} → ${ft.recipientName}${ft.notes ? ` (${ft.notes})` : ""}`,
      transactionType: "FUND_TRANSFER",
      paidBy: ft.senderName || ft.fromAccountName || "Company",
      paidTo: ft.recipientName || ft.toAccountName || "Employee",
      creditPaise: credit,
      debitPaise: debit,
      isInternalTransfer: true,
      internalTransferDirection: internalDirection,
      runningBalancePaise: 0,
      status: "CONFIRMED",
      category: "Internal Transfer",
      paymentMode: ft.paymentMode || "TRANSFER",
      sourceAccountId: ft.fromAccountId,
      sourceAccountName: ft.fromAccountName,
      destinationAccountId: ft.toAccountId,
      destinationAccountName: ft.toAccountName,
      notes: ft.notes || undefined,
      sourceRecordType: "FUND_TRANSFER",
      sourceRecordId: ft.id,
    });
  }

  // Map Site Expenses (Debit)
  for (const exp of expensesRes.results ?? []) {
    const amt = Number(exp.amountPaise || 0);
    if (accountId && exp.accountId !== accountId) continue;
    entries.push({
      id: `exp-${exp.id}`,
      timestamp: exp.createdAt || `${exp.expenseDate}T00:00:00Z`,
      date: exp.expenseDate || String(exp.createdAt).split("T")[0] || "",
      transactionReference: exp.transactionReference || `EXP-${String(exp.id).slice(0, 8).toUpperCase()}`,
      particulars: `${exp.category || "Site Expense"}${exp.expenseTypeName ? ` (${exp.expenseTypeName})` : ""}: ${exp.description || "General expense"}`,
      transactionType: "EXPENSE",
      paidBy: exp.employeeName || exp.accountName || "Site Team",
      paidTo: exp.payeeName || exp.vendorName || "Payee",
      creditPaise: 0,
      debitPaise: amt,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: exp.paymentStatus || "CONFIRMED",
      category: exp.category || "Expense",
      employeeId: exp.employeeId || null,
      employeeName: exp.employeeName || null,
      vendorName: exp.vendorName || null,
      sourceAccountId: exp.accountId || null,
      sourceAccountName: exp.accountName || null,
      receiptR2Key: exp.receiptR2Key || null,
      receiptFileName: exp.receiptFileName || null,
      notes: exp.description || undefined,
      sourceRecordType: "EXPENSE",
      sourceRecordId: exp.id,
    });
  }

  // Map Labour Payments (Debit)
  for (const lp of labourPaymentsRes.results ?? []) {
    const amt = Number(lp.amountPaise || 0);
    if (accountId && lp.sourceAccountId !== accountId) continue;
    entries.push({
      id: `lp-${lp.id}`,
      timestamp: lp.createdAt || `${lp.paymentDate}T00:00:00Z`,
      date: lp.paymentDate || String(lp.createdAt).split("T")[0] || "",
      transactionReference: lp.transactionReference || `LAB-${String(lp.id).slice(0, 8).toUpperCase()}`,
      particulars: `Labour Wage Payout — ${lp.labourName}${lp.notes ? ` (${lp.notes})` : ""}`,
      transactionType: "LABOUR_PAYMENT",
      paidBy: lp.employeeName || lp.sourceAccountName || "Site Supervisor",
      paidTo: lp.labourName || "Labourer",
      creditPaise: 0,
      debitPaise: amt,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "CONFIRMED",
      category: "Labour",
      paymentMode: lp.paymentMode || "CASH",
      employeeId: lp.employeeId || null,
      employeeName: lp.employeeName || null,
      labourName: lp.labourName || null,
      sourceAccountId: lp.sourceAccountId || null,
      sourceAccountName: lp.sourceAccountName || null,
      receiptR2Key: lp.receiptR2Key || null,
      receiptFileName: lp.receiptFileName || null,
      notes: lp.notes || undefined,
      sourceRecordType: "LABOUR_PAYMENT",
      sourceRecordId: lp.id,
    });
  }

  // Map Vendor Payments (Debit)
  for (const vp of vendorPaymentsRes.results ?? []) {
    const amt = Number(vp.amountPaise || 0);
    if (accountId && vp.sourceAccountId !== accountId) continue;
    entries.push({
      id: `vp-${vp.id}`,
      timestamp: vp.createdAt || `${vp.paymentDate}T00:00:00Z`,
      date: vp.paymentDate || String(vp.createdAt).split("T")[0] || "",
      transactionReference: vp.transactionReference || `VND-${String(vp.id).slice(0, 8).toUpperCase()}`,
      particulars: `Vendor Payment — ${vp.vendorName}${vp.notes ? ` (${vp.notes})` : ""}`,
      transactionType: "VENDOR_PAYMENT",
      paidBy: vp.employeeName || vp.sourceAccountName || "Site Engineer",
      paidTo: vp.vendorName || "Vendor",
      creditPaise: 0,
      debitPaise: amt,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "CONFIRMED",
      category: "Vendor",
      paymentMode: vp.paymentMode || "TRANSFER",
      employeeId: vp.employeeId || null,
      employeeName: vp.employeeName || null,
      vendorName: vp.vendorName || null,
      sourceAccountId: vp.sourceAccountId || null,
      sourceAccountName: vp.sourceAccountName || null,
      notes: vp.notes || undefined,
      sourceRecordType: "VENDOR_PAYMENT",
      sourceRecordId: vp.id,
    });
  }

  // Map Reimbursements (Debit)
  for (const rp of reimbursementsRes.results ?? []) {
    const amt = Number(rp.amountPaise || 0);
    if (accountId && rp.payingAccountId !== accountId) continue;
    entries.push({
      id: `rp-${rp.id}`,
      timestamp: rp.createdAt || `${rp.paymentDate}T00:00:00Z`,
      date: rp.paymentDate || String(rp.createdAt).split("T")[0] || "",
      transactionReference: rp.transactionReference || `RMB-${String(rp.id).slice(0, 8).toUpperCase()}`,
      particulars: `Supervisor Reimbursement Payout — ${rp.supervisorName || "Supervisor"}${rp.notes ? ` (${rp.notes})` : ""}`,
      transactionType: "REIMBURSEMENT",
      paidBy: rp.payingAccountName || "Company Account",
      paidTo: rp.supervisorName || "Supervisor",
      creditPaise: 0,
      debitPaise: amt,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "CONFIRMED",
      category: "Reimbursement",
      paymentMode: rp.paymentMode || "TRANSFER",
      sourceAccountId: rp.payingAccountId || null,
      sourceAccountName: rp.payingAccountName || null,
      receiptR2Key: rp.receiptR2Key || null,
      receiptFileName: rp.receiptFileName || null,
      notes: rp.notes || undefined,
      sourceRecordType: "REIMBURSEMENT",
      sourceRecordId: rp.id,
    });
  }

  // Map Reversals (Credit)
  for (const rev of reversalsRes.results ?? []) {
    const amt = Number(rev.amountPaise || 0);
    if (accountId && rev.accountId !== accountId) continue;
    entries.push({
      id: `rev-${rev.id}`,
      timestamp: rev.createdAt,
      date: String(rev.createdAt).split("T")[0] || "",
      transactionReference: `REV-${String(rev.id).slice(0, 8).toUpperCase()}`,
      particulars: `Expense Reversal / Refund — ${rev.description || "Correction"}`,
      transactionType: "EXPENSE_REVERSAL",
      paidBy: "Expense Reversal",
      paidTo: rev.accountName || "Project Account",
      creditPaise: amt,
      debitPaise: 0,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "REVERSED",
      category: "Reversal",
      sourceAccountId: rev.accountId || null,
      sourceAccountName: rev.accountName || null,
      notes: rev.description || undefined,
      sourceRecordType: "EXPENSE",
      sourceRecordId: rev.referenceId || rev.id,
    });
  }

  // Map Project Creation Timeline Entry (informational)
  if (!accountId && project.createdAt) {
    entries.push({
      id: `proj-created-${project.id}`,
      timestamp: project.createdAt,
      date: String(project.createdAt).split("T")[0] || "",
      transactionReference: project.projectCode || "PROJECT",
      particulars: `Project Created: Agreed Contract Value ${project.agreedValuePaise ? `₹${(Number(project.agreedValuePaise) / 100).toLocaleString('en-IN')}` : "₹0"}`,
      transactionType: "PROJECT_CREATED",
      paidBy: "G2C Construction",
      paidTo: project.name || "Project",
      creditPaise: 0,
      debitPaise: 0,
      isInternalTransfer: false,
      runningBalancePaise: 0,
      status: "RECORDED",
      category: "Contract",
      notes: "Contract registered. Receivables are not counted as cash balance.",
      sourceRecordType: "PROJECT",
      sourceRecordId: project.id,
    });
  }

  // Sort chronological ASC
  entries.sort((a, b) => {
    const cmp = a.date.localeCompare(b.date);
    if (cmp !== 0) return cmp;
    return a.timestamp.localeCompare(b.timestamp);
  });

  // Calculate chronological running balance
  let currentBalance = 0;
  let totalCredits = 0;
  let totalDebits = 0;
  let totalTransfers = 0;

  for (const entry of entries) {
    if (entry.isInternalTransfer) {
      totalTransfers += (entry.creditPaise || entry.debitPaise || 0);
    }
    totalCredits += entry.creditPaise;
    totalDebits += entry.debitPaise;

    currentBalance += entry.creditPaise;
    currentBalance -= entry.debitPaise;
    entry.runningBalancePaise = currentBalance;
  }

  // Apply filters
  let filtered = entries;
  if (typeFilter !== "ALL") {
    filtered = filtered.filter((e) => e.transactionType === typeFilter);
  }
  if (startDate) {
    filtered = filtered.filter((e) => e.date >= startDate);
  }
  if (endDate) {
    filtered = filtered.filter((e) => e.date <= endDate);
  }
  if (search) {
    filtered = filtered.filter((e) =>
      e.particulars.toLowerCase().includes(search) ||
      e.transactionReference.toLowerCase().includes(search) ||
      e.paidBy.toLowerCase().includes(search) ||
      e.paidTo.toLowerCase().includes(search) ||
      (e.notes && e.notes.toLowerCase().includes(search))
    );
  }

  // If user requested newest-first
  if (sort === "desc") {
    filtered = [...filtered].reverse();
  }

  const totalItems = filtered.length;
  const totalPages = Math.ceil(totalItems / pageSize) || 1;
  const offset = (page - 1) * pageSize;
  const items = filtered.slice(offset, offset + pageSize);

  let balanceBroughtForwardPaise = 0;
  if (offset > 0 && filtered.length > 0) {
    balanceBroughtForwardPaise = filtered[offset - 1]?.runningBalancePaise ?? 0;
  }

  const response: ProjectPassbookResponse = {
    projectId: project.id,
    projectName: project.name,
    projectCode: project.projectCode,
    openingBalancePaise: 0,
    closingBalancePaise: currentBalance,
    totalCreditsPaise: totalCredits,
    totalDebitsPaise: totalDebits,
    totalInternalTransfersPaise: totalTransfers,
    balanceBroughtForwardPaise,
    items,
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
    },
  };

  return context.json(response);
});

/**
 * GET /api/money-management/projects/:projectId/employees
 * List all employees assigned to this project with their fund custody, spending, and pending requests
 */
moneyManagementRoutes.get("/projects/:projectId/employees", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async (context) => {
  const projectId = context.req.param("projectId");

  const empRows = await context.env.DB.prepare(`
    SELECT DISTINCT
      e.id AS employeeId,
      e.full_name AS employeeName,
      e.employee_code AS employeeCode,
      e.designation,
      u.role,
      e.contact_number AS contactNumber,
      fa.id AS accountId,
      fa.name AS accountName,
      CASE WHEN fa.project_id IS NOT NULL THEN fa.available_paise ELSE 0 END AS currentCustodyBalancePaise,
      CASE WHEN fa.project_id IS NOT NULL THEN fa.reserved_paise ELSE 0 END AS reservedPaise
    FROM employees e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN project_employee_assignments pea ON pea.employee_id = e.id AND pea.project_id = ?1
    LEFT JOIN financial_accounts fa ON fa.id = (
      SELECT id FROM financial_accounts a WHERE a.holder_employee_id=e.id AND a.holder_type='EMPLOYEE'
        AND (a.project_id=?2 OR (a.project_id IS NULL AND pea.removed_at IS NULL AND pea.project_id=?2))
      ORDER BY (a.project_id IS NULL) DESC LIMIT 1)
    WHERE (pea.project_id = ?1 OR fa.project_id = ?2)
    ORDER BY e.full_name ASC
  `).bind(projectId, projectId).all<any>();

  const items: EmployeeFundUtilizationItem[] = [];

  for (const emp of empRows.results ?? []) {
    const accountId = emp.accountId;
    let totalFundsReceivedPaise = 0;
    let totalActualSpendingPaise = 0;
    let pendingRequestsPaise = 0;
    let pendingRequestsCount = 0;
    let lastTransactionDate: string | null = null;

    if (accountId) {
      // Confirmed transfers received into this employee account
      const transferIn = await context.env.DB.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS total, MAX(transfer_date) AS lastDate
        FROM fund_transfers
        WHERE project_id = ? AND to_account_id IN (SELECT id FROM financial_accounts
          WHERE holder_type='EMPLOYEE' AND holder_employee_id=?) AND status = 'CONFIRMED'
      `).bind(projectId, emp.employeeId).first<{ total: number; lastDate: string | null }>();
      totalFundsReceivedPaise = Number(transferIn?.total || 0);
      if (transferIn?.lastDate) lastTransactionDate = transferIn.lastDate;

      // Actual spending made from this custody account:
      // 1. Direct expenses
      const expRow = await context.env.DB.prepare(`
        SELECT COALESCE(SUM(amount_paid_paise), 0) AS total, MAX(expense_date) AS lastDate
        FROM expenses
        WHERE project_id = ? AND account_id IN (SELECT id FROM financial_accounts
          WHERE holder_type='EMPLOYEE' AND holder_employee_id=?) AND payment_status = 'PAID'
      `).bind(projectId, emp.employeeId).first<{ total: number; lastDate: string | null }>();

      // 2. Labour payments
      const labourRow = await context.env.DB.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS total, MAX(payment_date) AS lastDate
        FROM labour_payments
        WHERE project_id = ? AND source_account_id IN (SELECT id FROM financial_accounts
          WHERE holder_type='EMPLOYEE' AND holder_employee_id=?)
      `).bind(projectId, emp.employeeId).first<{ total: number; lastDate: string | null }>();

      // 3. Vendor payments
      const vendorRow = await context.env.DB.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS total, MAX(payment_date) AS lastDate
        FROM vendor_payments
        WHERE project_id = ? AND source_account_id IN (SELECT id FROM financial_accounts
          WHERE holder_type='EMPLOYEE' AND holder_employee_id=?)
      `).bind(projectId, emp.employeeId).first<{ total: number; lastDate: string | null }>();

      totalActualSpendingPaise =
        Number(expRow?.total || 0) +
        Number(labourRow?.total || 0) +
        Number(vendorRow?.total || 0);

      const dates = [lastTransactionDate, expRow?.lastDate, labourRow?.lastDate, vendorRow?.lastDate].filter(Boolean) as string[];
      if (dates.length > 0) {
        dates.sort();
        lastTransactionDate = dates[dates.length - 1] ?? null;
      }
    }

    // Pending fund requests by this employee
    try {
      const reqRow = await context.env.DB.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(requested_amount_paise), 0) AS total
        FROM employee_fund_requests
        WHERE project_id = ? AND requester_employee_id = ? AND status = 'PENDING'
      `).bind(projectId, emp.employeeId).first<{ count: number; total: number }>();
      pendingRequestsCount = Number(reqRow?.count || 0);
      pendingRequestsPaise = Number(reqRow?.total || 0);
    } catch {
      // Table may be empty
    }

    items.push({
      employeeId: String(emp.employeeId),
      employeeName: String(emp.employeeName),
      employeeCode: emp.employeeCode || null,
      designation: emp.designation || null,
      role: String(emp.role || "EMPLOYEE"),
      contactNumber: emp.contactNumber || null,
      accountId: emp.accountId || "",
      accountName: emp.accountName || "No Custody Account",
      totalFundsReceivedPaise,
      totalActualSpendingPaise,
      currentCustodyBalancePaise: Number(emp.currentCustodyBalancePaise || 0),
      reservedPaise: Number(emp.reservedPaise || 0),
      pendingRequestsPaise,
      pendingRequestsCount,
      lastTransactionDate: lastTransactionDate || null,
    });
  }

  return context.json({ items });
});

/**
 * GET /api/money-management/projects/:projectId/employees/:employeeId/passbook
 * Project-specific passbook for an employee's custody account
 */
moneyManagementRoutes.get("/projects/:projectId/employees/:employeeId/passbook", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), async (context) => {
  const projectId = context.req.param("projectId");
  const employeeId = context.req.param("employeeId");

  const employee = await context.env.DB.prepare(
    "SELECT id, full_name AS fullName FROM employees WHERE id = ?"
  ).bind(employeeId).first<{ id: string; fullName: string }>();

  if (!employee) {
    throw new ApiError(404, "EMPLOYEE_NOT_FOUND", "Employee not found");
  }

  const account = await context.env.DB.prepare(
    `SELECT f.id,f.name FROM financial_accounts f WHERE f.holder_type='EMPLOYEE'
      AND f.holder_employee_id=?2 AND (f.project_id=?1 OR (f.project_id IS NULL AND (
        EXISTS (SELECT 1 FROM project_employee_assignments a WHERE a.project_id=?1 AND a.employee_id=?2)
        OR EXISTS (SELECT 1 FROM ledger_entries le WHERE le.project_id=?1 AND le.account_id=f.id))))
      ORDER BY (f.project_id IS NULL) DESC LIMIT 1`
  ).bind(projectId, employeeId).first<any>();

  if (!account) {
    return context.json<EmployeePassbookResponse>({
      projectId,
      employeeId,
      employeeName: employee.fullName,
      accountId: "",
      accountName: "No Custody Account Assigned",
      openingCustodyBalancePaise: 0,
      closingCustodyBalancePaise: 0,
      totalReceivedPaise: 0,
      totalSpentPaise: 0,
      items: [],
    });
  }

  const accountId = account.id;

  // 1. Transfers into this employee account (Credit)
  const transfersIn = await context.env.DB.prepare(`
    SELECT
      ft.id, ft.amount_paise AS amountPaise, ft.transfer_date AS transferDate,
      ft.payment_mode AS paymentMode, ft.reference AS transactionReference,
      ft.notes, ft.created_at AS createdAt,
      fa_from.name AS fromAccountName
    FROM fund_transfers ft
    LEFT JOIN financial_accounts fa_from ON fa_from.id = ft.from_account_id
    WHERE ft.project_id = ? AND ft.to_account_id IN (SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=?) AND ft.status = 'CONFIRMED'
  `).bind(projectId, employeeId).all<any>();

  // 2. Transfers out of this employee account (Debit)
  const transfersOut = await context.env.DB.prepare(`
    SELECT
      ft.id, ft.amount_paise AS amountPaise, ft.transfer_date AS transferDate,
      ft.payment_mode AS paymentMode, ft.reference AS transactionReference,
      ft.notes, ft.created_at AS createdAt,
      fa_to.name AS toAccountName
    FROM fund_transfers ft
    LEFT JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
    WHERE ft.project_id = ? AND ft.from_account_id IN (SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=?) AND ft.status = 'CONFIRMED'
  `).bind(projectId, employeeId).all<any>();

  // 3. Expenses paid from this account (Debit)
  const expenses = await context.env.DB.prepare(`
    SELECT
      e.id, COALESCE(e.amount_paid_paise, e.amount_paise) AS amountPaise,
      e.expense_date AS expenseDate, e.category, e.description,
      e.payee_name AS payeeName, e.reference AS transactionReference,
      e.receipt_r2_key AS receiptR2Key, e.receipt_file_name AS receiptFileName,
      e.created_at AS createdAt, v.name AS vendorName
    FROM expenses e
    LEFT JOIN vendors v ON v.id = e.vendor_id
    WHERE e.project_id = ? AND e.account_id IN (SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=?) AND e.payment_status = 'PAID'
  `).bind(projectId, employeeId).all<any>();

  // 4. Labour wages paid from this account (Debit)
  const labourPayments = await context.env.DB.prepare(`
    SELECT
      lp.id, lp.amount_paise AS amountPaise, lp.payment_date AS paymentDate,
      lp.payment_mode AS paymentMode, lp.reference AS transactionReference,
      lp.notes, lp.receipt_r2_key AS receiptR2Key, lp.receipt_file_name AS receiptFileName,
      lp.created_at AS createdAt, l.name AS labourName
    FROM labour_payments lp
    JOIN labours l ON l.id = lp.labour_id
    WHERE lp.project_id = ? AND lp.source_account_id IN (SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=?)
  `).bind(projectId, employeeId).all<any>();

  // 5. Vendor payments from this account (Debit)
  const vendorPayments = await context.env.DB.prepare(`
    SELECT
      vp.id, vp.amount_paise AS amountPaise, vp.payment_date AS paymentDate,
      vp.payment_mode AS paymentMode, vp.reference AS transactionReference,
      vp.notes, vp.created_at AS createdAt, v.name AS vendorName
    FROM vendor_payments vp
    JOIN vendors v ON v.id = vp.vendor_id
    WHERE vp.project_id = ? AND vp.source_account_id IN (SELECT id FROM financial_accounts
      WHERE holder_type='EMPLOYEE' AND holder_employee_id=?)
  `).bind(projectId, employeeId).all<any>();

  const rawItems: any[] = [];

  for (const t of transfersIn.results ?? []) {
    rawItems.push({
      id: `tin-${t.id}`,
      timestamp: t.createdAt || `${t.transferDate}T00:00:00Z`,
      date: t.transferDate || String(t.createdAt).split("T")[0] || "",
      transactionReference: t.transactionReference || `TRF-${String(t.id).slice(0, 8).toUpperCase()}`,
      purpose: `Received from ${t.fromAccountName || "Company"}${t.notes ? ` (${t.notes})` : ""}`,
      paidToOrReceivedFrom: t.fromAccountName || "Company Account",
      transactionType: "FUND_TRANSFER",
      creditPaise: Number(t.amountPaise || 0),
      debitPaise: 0,
      runningCustodyBalancePaise: 0,
      status: "CONFIRMED",
      paymentMode: t.paymentMode || "TRANSFER",
      notes: t.notes || undefined,
      sourceRecordType: "FUND_TRANSFER",
      sourceRecordId: t.id,
    });
  }

  for (const t of transfersOut.results ?? []) {
    rawItems.push({
      id: `tout-${t.id}`,
      timestamp: t.createdAt || `${t.transferDate}T00:00:00Z`,
      date: t.transferDate || String(t.createdAt).split("T")[0] || "",
      transactionReference: t.transactionReference || `TRF-${String(t.id).slice(0, 8).toUpperCase()}`,
      purpose: `Transferred to ${t.toAccountName || "Recipient"}${t.notes ? ` (${t.notes})` : ""}`,
      paidToOrReceivedFrom: t.toAccountName || "Recipient",
      transactionType: "FUND_TRANSFER",
      creditPaise: 0,
      debitPaise: Number(t.amountPaise || 0),
      runningCustodyBalancePaise: 0,
      status: "CONFIRMED",
      paymentMode: t.paymentMode || "TRANSFER",
      notes: t.notes || undefined,
      sourceRecordType: "FUND_TRANSFER",
      sourceRecordId: t.id,
    });
  }

  for (const e of expenses.results ?? []) {
    rawItems.push({
      id: `exp-${e.id}`,
      timestamp: e.createdAt || `${e.expenseDate}T00:00:00Z`,
      date: e.expenseDate || String(e.createdAt).split("T")[0] || "",
      transactionReference: e.transactionReference || `EXP-${String(e.id).slice(0, 8).toUpperCase()}`,
      purpose: `${e.category || "Site Expense"}: ${e.description || "General expense"}`,
      paidToOrReceivedFrom: e.payeeName || e.vendorName || "Payee",
      transactionType: "EXPENSE",
      creditPaise: 0,
      debitPaise: Number(e.amountPaise || 0),
      runningCustodyBalancePaise: 0,
      status: "PAID",
      receiptR2Key: e.receiptR2Key || null,
      receiptFileName: e.receiptFileName || null,
      notes: e.description || undefined,
      sourceRecordType: "EXPENSE",
      sourceRecordId: e.id,
    });
  }

  for (const lp of labourPayments.results ?? []) {
    rawItems.push({
      id: `lp-${lp.id}`,
      timestamp: lp.createdAt || `${lp.paymentDate}T00:00:00Z`,
      date: lp.paymentDate || String(lp.createdAt).split("T")[0] || "",
      transactionReference: lp.transactionReference || `LAB-${String(lp.id).slice(0, 8).toUpperCase()}`,
      purpose: `Labour Wage Payout — ${lp.labourName}${lp.notes ? ` (${lp.notes})` : ""}`,
      paidToOrReceivedFrom: lp.labourName || "Labourer",
      transactionType: "LABOUR_PAYMENT",
      creditPaise: 0,
      debitPaise: Number(lp.amountPaise || 0),
      runningCustodyBalancePaise: 0,
      status: "PAID",
      paymentMode: lp.paymentMode || "CASH",
      receiptR2Key: lp.receiptR2Key || null,
      receiptFileName: lp.receiptFileName || null,
      notes: lp.notes || undefined,
      sourceRecordType: "LABOUR_PAYMENT",
      sourceRecordId: lp.id,
    });
  }

  for (const vp of vendorPayments.results ?? []) {
    rawItems.push({
      id: `vp-${vp.id}`,
      timestamp: vp.createdAt || `${vp.paymentDate}T00:00:00Z`,
      date: vp.paymentDate || String(vp.createdAt).split("T")[0] || "",
      transactionReference: vp.transactionReference || `VND-${String(vp.id).slice(0, 8).toUpperCase()}`,
      purpose: `Vendor Payment — ${vp.vendorName}${vp.notes ? ` (${vp.notes})` : ""}`,
      paidToOrReceivedFrom: vp.vendorName || "Vendor",
      transactionType: "VENDOR_PAYMENT",
      creditPaise: 0,
      debitPaise: Number(vp.amountPaise || 0),
      runningCustodyBalancePaise: 0,
      status: "PAID",
      paymentMode: vp.paymentMode || "TRANSFER",
      notes: vp.notes || undefined,
      sourceRecordType: "VENDOR_PAYMENT",
      sourceRecordId: vp.id,
    });
  }

  // Sort chronological ASC
  rawItems.sort((a, b) => {
    const cmp = a.date.localeCompare(b.date);
    if (cmp !== 0) return cmp;
    return a.timestamp.localeCompare(b.timestamp);
  });

  let custodyBalance = 0;
  let totalReceived = 0;
  let totalSpent = 0;

  for (const it of rawItems) {
    totalReceived += it.creditPaise;
    totalSpent += it.debitPaise;
    custodyBalance += it.creditPaise;
    custodyBalance -= it.debitPaise;
    it.runningCustodyBalancePaise = custodyBalance;
  }

  return context.json<EmployeePassbookResponse>({
    projectId,
    employeeId,
    employeeName: employee.fullName,
    accountId,
    accountName: account.name,
    openingCustodyBalancePaise: 0,
    closingCustodyBalancePaise: custodyBalance,
    totalReceivedPaise: totalReceived,
    totalSpentPaise: totalSpent,
    items: rawItems,
  });
});

// ==========================================
// FINANCIAL ACCOUNT & FUND REQUEST DELETION HANDLERS
// ==========================================

// Delete Financial Account
moneyManagementRoutes.delete("/accounts/:id", requireRole("SUPER_ADMIN"), async (context) => {
  const id = context.req.param("id");
  const account = await context.env.DB.prepare("SELECT id, name FROM financial_accounts WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!account) throw new ApiError(404, "ACCOUNT_NOT_FOUND", "Financial account not found");

  const [ledgers, transfers, cashTx, vendorPay] = await Promise.all([
    context.env.DB.prepare("SELECT count(*) as c FROM ledger_entries WHERE financial_account_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM fund_transfers WHERE source_account_id = ? OR destination_account_id = ?").bind(id, id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM cash_transactions WHERE financial_account_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM vendor_payments WHERE financial_account_id = ?").bind(id).first<{ c: number }>(),
  ]);

  const hasHistory = (ledgers?.c ?? 0) > 0 || (transfers?.c ?? 0) > 0 || (cashTx?.c ?? 0) > 0 || (vendorPay?.c ?? 0) > 0;
  if (hasHistory) {
    throw new ApiError(400, "CANNOT_DELETE_FINANCIAL_ACCOUNT", `Cannot delete financial account "${account.name}": Account contains posted transactions or ledger entries. Deactivate the account instead.`);
  }

  await context.env.DB.prepare("DELETE FROM financial_accounts WHERE id = ?").bind(id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "FINANCIAL_ACCOUNT_DELETED",
    targetType: "FINANCIAL_ACCOUNT",
    targetId: id,
    context: { name: account.name },
  });

  return context.json({ success: true, message: `Financial account "${account.name}" deleted successfully` });
});

// Delete Fund Request
moneyManagementRoutes.delete("/fund-requests/:id", requireRole("SUPER_ADMIN"), async (context) => {
  const id = context.req.param("id");
  const req = await context.env.DB.prepare("SELECT id, status, purpose FROM employee_fund_requests WHERE id = ?").bind(id).first<{ id: string; status: string; purpose: string }>();
  if (!req) throw new ApiError(404, "FUND_REQUEST_NOT_FOUND", "Fund request not found");

  if (req.status === "APPROVED" || req.status === "DISBURSED") {
    throw new ApiError(400, "CANNOT_DELETE_APPROVED_REQUEST", "Approved or disbursed fund requests cannot be deleted. Financial history must be preserved.");
  }

  await context.env.DB.prepare("DELETE FROM employee_fund_requests WHERE id = ?").bind(id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "FUND_REQUEST_DELETED",
    targetType: "FUND_REQUEST",
    targetId: id,
    context: { purpose: req.purpose },
  });

  return context.json({ success: true, message: "Fund request deleted successfully" });
});
