import { createExpenseReport, expenseReportingAvailable, expenseReportScope } from "./expense-reporting.service";
import { hasLabourWageAllocations, labourSettledWageSql } from "./labour-wage-settlement.service";
import { hasWorkerAdvances } from "./labour-worker-advances.service";
import { hasLabourFines, labourNetWageSql } from "./labour-fines.service";
import { cashMovementsSql } from "./financial-cash-movements";
import {
  calculateDateRange,
  formatCurrencyInr,
  getCategoryDisplayName,
  type DateRangePreset,
  type PlanFeature,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings } from "../types";

export interface UserContext {
  id: string;
  role: AppBindings["Variables"]["user"]["role"];
  permissions?: readonly string[];
  employeeId?: string | null;
  clientId?: string | null;
}

export interface DateFilter {
  startDate: string;
  endDate: string;
  preset?: DateRangePreset;
}

export class FinancialReportsService {
  constructor(
    private readonly db: AppBindings["Bindings"]["DB"],
    private readonly user: UserContext,
  ) {}

  async getExpensesOverview(filter: DateFilter, projectId: string | undefined, features: readonly PlanFeature[], canReadPayroll = false) {
    const visible = await this.getVisibleProjectIds();
    if (projectId && projectId !== "COMPANY") await this.assertProjectAccess(projectId);
    // Keep the older response shape available to API callers on the current schema.
    if (await expenseReportingAvailable(this.db)) {
      const report = await createExpenseReport(this.db,{
        ...filter,projectId:projectId === "COMPANY" ? "company" : projectId,
      }, expenseReportScope(this.user,visible,features));
      const [summary,options] = await Promise.all([report.summary(),report.options()]);
      const amount = (key: string) => summary.categories.find(group => group.key === key)?.incurredPaise ?? 0;
      return {
        ...summary,
        projects:options.projects,
        amounts:{total:summary.totals.incurredPaise,balance:null,expenses:amount("other"),material:amount("purchase"),
          labour:amount("labour"),employee:amount("salary"),other:amount("other"),pending:summary.totals.outstandingPaise},
      };
    }
    const companyAccess = visible === null;
    const canReadLabour = features.includes("labour_management") && (
      companyAccess ||
      Boolean(this.user.employeeId) ||
      this.user.permissions?.includes("payments.create") === true ||
      this.user.permissions?.includes("labours.manage") === true
    );
    const canReadEmployee = features.includes("payments") && (companyAccess || Boolean(this.user.employeeId));
    const expenseScope = this.buildProjectFilter("e.project_id", visible, projectId);
    const dateArgs = [filter.startDate, filter.endDate];
    const hasPaymentType = await this.hasColumn("expenses", "payment_type");
    // Petty Cash is stored as OTHER_MOVEMENT but is still a posted expense.
    // Advances remain excluded from expense totals until they are settled.
    const expenseOnly = hasPaymentType
      ? "AND COALESCE(e.payment_type, 'EXPENSE') IN ('EXPENSE', 'OTHER_MOVEMENT')"
      : "";
    const category = `CASE
      WHEN UPPER(e.category) IN ('MATERIAL','MATERIALS') OR UPPER(e.category) LIKE 'MATERIAL %'
        OR (e.expense_type = 'MATERIAL' AND e.vendor_id IS NOT NULL) THEN 'material'
      WHEN UPPER(e.category) IN ('LABOUR','LABOR') THEN 'labour'
      WHEN UPPER(e.category) IN ('SALARY','SALARIES','PAYROLL','EMPLOYEE SALARY') THEN 'employee'
      ELSE 'other' END`;
    const ledgerScope = this.buildProjectFilter("ep.project_id", visible, projectId);
    const labourScope = this.buildProjectFilter("lp.project_id", visible, projectId);
    const projectScope = this.buildProjectFilter("p.id", visible);
    const balanceReceiptScope = this.buildProjectFilter("cp.project_id", visible, projectId);
    const balanceExpenseScope = this.buildProjectFilter("e.project_id", visible, projectId);
    const hasEmployeePayments = canReadEmployee && await this.hasColumn("employee_payments", "amount_paise");
    const hasPayroll = canReadEmployee && features.includes("payroll_management") && canReadPayroll && !projectId &&
      await this.hasColumn("payroll_payments", "amount_paise");
    const [rows, pending, projects, labour, employee, payroll, balanceReceipts, balanceExpenses, balanceLabour] = await Promise.all([
      this.db.prepare(`
        WITH eligible AS (
          SELECT e.*, ${category} AS bucket FROM expenses e
          WHERE e.corrected_by_id IS NULL ${expenseOnly} ${expenseScope.clause}
            AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_type IN ('EMPLOYEE_PAYMENT', 'PAYROLL_PAYMENT')
              AND le.reference_id = e.id AND le.direction = 'DEBIT')
        ), paid AS (
          SELECT e.bucket, MAX(0, CASE WHEN e.payment_status = 'PAID' THEN e.amount_paise
            ELSE COALESCE(e.amount_paid_paise, 0) END -
            COALESCE((SELECT SUM(vp.amount_paise) FROM vendor_payments vp WHERE vp.expense_id = e.id), 0)) AS amount
          FROM eligible e
          WHERE e.settlement_type = 'SITE_FUNDS' AND e.expense_date BETWEEN ? AND ?
          UNION ALL
          SELECT e.bucket, vp.amount_paise
          FROM vendor_payments vp JOIN eligible e ON e.id = vp.expense_id
          WHERE vp.funding_source != 'SUPERVISOR_PERSONAL' AND vp.payment_date BETWEEN ? AND ?
          UNION ALL
          SELECT COALESCE(e.bucket, CASE WHEN rc.labour_payment_id IS NOT NULL THEN 'labour' ELSE 'other' END), rp.amount_paise
          FROM reimbursement_payments rp
          JOIN reimbursement_claims rc ON rc.id = rp.reimbursement_claim_id
          LEFT JOIN eligible e ON e.id = rc.expense_id
          WHERE rp.payment_date BETWEEN ? AND ?
            AND (e.id IS NOT NULL OR (rc.expense_id IS NULL ${companyAccess ? "" : "AND 1=0"}))
            ${this.buildProjectFilter("rp.project_id", visible, projectId).clause}
        )
        SELECT bucket, SUM(amount) AS amount FROM paid GROUP BY bucket
      `).bind(...expenseScope.params, ...dateArgs, ...dateArgs, ...dateArgs,
        ...this.buildProjectFilter("rp.project_id", visible, projectId).params).all<{ bucket: string; amount: number }>(),
      this.db.prepare(`
        SELECT COALESCE(SUM(MAX(0, e.amount_paise - COALESCE(e.amount_paid_paise, 0))), 0) AS amount
        FROM expenses e WHERE e.vendor_id IS NOT NULL AND e.corrected_by_id IS NULL
          AND e.payment_status IN ('UNPAID','PARTIALLY_PAID') AND e.expense_date BETWEEN ? AND ?
          ${expenseOnly} ${expenseScope.clause}
      `).bind(...dateArgs, ...expenseScope.params).first<{ amount: number }>(),
      this.db.prepare(`SELECT p.id, p.name, p.agreed_value_paise AS agreedValuePaise FROM projects p WHERE p.status != 'DRAFT' ${projectScope.clause} ORDER BY p.name`)
        .bind(...projectScope.params).all<{ id: string; name: string; agreedValuePaise: number }>(),
      canReadLabour ? this.db.prepare(`
        SELECT COALESCE(SUM(lp.amount_paise), 0) AS amount FROM labour_payments lp
        WHERE lp.funding_source != 'SUPERVISOR_PERSONAL' AND lp.payment_date BETWEEN ? AND ? ${labourScope.clause}
      `).bind(...dateArgs, ...labourScope.params).first<{ amount: number }>() : null,
      hasEmployeePayments ? this.db.prepare(`
        SELECT COALESCE(SUM(ep.amount_paise), 0) AS amount FROM employee_payments ep
        WHERE ep.payment_date BETWEEN ? AND ? ${ledgerScope.clause}
          AND EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_type = 'EMPLOYEE_PAYMENT'
            AND le.reference_id = ep.id AND le.direction = 'DEBIT')
          ${hasPaymentType ? "AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.id = ep.id AND e.payment_type = 'ADVANCE_GIVEN')" : ""}
      `).bind(...dateArgs, ...ledgerScope.params).first<{ amount: number }>() : null,
      hasPayroll ? this.db.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) AS amount FROM payroll_payments WHERE payment_date BETWEEN ? AND ?
      `).bind(...dateArgs).first<{ amount: number }>() : null,
      this.db.prepare(`
        SELECT COALESCE(SUM(cp.amount_paise), 0) AS amount
        FROM client_payment_submissions cp
        JOIN projects p ON p.id = cp.project_id AND p.status != 'DRAFT'
        WHERE cp.status = 'CONFIRMED' ${balanceReceiptScope.clause}
      `).bind(...balanceReceiptScope.params).first<{ amount: number }>(),
      this.db.prepare(`
        SELECT COALESCE(SUM(COALESCE(e.amount_paid_paise, 0)), 0) AS amount
        FROM expenses e
        JOIN projects p ON p.id = e.project_id AND p.status != 'DRAFT'
        WHERE e.project_id IS NOT NULL AND e.corrected_by_id IS NULL ${balanceExpenseScope.clause}
      `).bind(...balanceExpenseScope.params).first<{ amount: number }>(),
      canReadLabour ? this.db.prepare(`
        SELECT COALESCE(SUM(lp.amount_paise), 0) AS amount
        FROM labour_payments lp
        WHERE 1=1 ${this.buildProjectFilter("lp.project_id", visible, projectId).clause}
      `).bind(...this.buildProjectFilter("lp.project_id", visible, projectId).params).first<{ amount: number }>() : null,
    ]);
    const amounts = new Map(rows.results.map((row) => [row.bucket, Number(row.amount)]));
    const material = amounts.get("material") ?? 0;
    const other = amounts.get("other") ?? 0;
    const labourAmount = canReadLabour ? (amounts.get("labour") ?? 0) + (labour?.amount ?? 0) : null;
    const employeeAmount = canReadEmployee ? (amounts.get("employee") ?? 0) + (employee?.amount ?? 0) + (payroll?.amount ?? 0) : null;
    // Labour settlements are stored in labour_payments (not expenses). Include
    // them once in the accounting balance so posted wages reduce project funds
    // without creating duplicate expense rows.
    const projectBalancePaise = Number(balanceReceipts?.amount ?? 0)
      - Number(balanceExpenses?.amount ?? 0)
      - Number(balanceLabour?.amount ?? 0);
    return {
      projects: projects.results,
      amounts: { total: material + other + (labourAmount ?? 0) + (employeeAmount ?? 0),
        material, labour: labourAmount, employee: employeeAmount, other, pending: pending?.amount ?? 0,
        balance: projectBalancePaise },
      balanceBreakdown: {
        receivedPaise: Number(balanceReceipts?.amount ?? 0),
        spentPaise: Number(balanceExpenses?.amount ?? 0) + Number(balanceLabour?.amount ?? 0),
      },
    };
  }

  /**
   * Determine project access scope for current user.
   * Administrators have unrestricted project access.
   * If employee/engineer -> array of assigned project IDs.
   * If client -> array of client project IDs (or forbidden for full financial reports).
   */
  async getVisibleProjectIds(): Promise<string[] | null> {
    if (this.user.role === "CLIENT") {
      const assigned = await this.db.prepare(
        `SELECT DISTINCT pc.project_id
         FROM project_clients pc
         JOIN clients c ON c.id=pc.client_id
         WHERE c.user_id=?`,
      ).bind(this.user.id).all<{ project_id: string }>();
      return assigned.results.map((row) => row.project_id);
    }

    if (isAdministrativeRole(this.user.role)) {
      return null; // Unrestricted access to all projects and company expenses
    }

    if (!this.user.employeeId) {
      return [];
    }

    const assigned = await this.db.prepare(
      "SELECT DISTINCT project_id FROM project_employee_assignments WHERE employee_id = ? AND removed_at IS NULL",
    ).bind(this.user.employeeId).all<{ project_id: string }>();

    return assigned.results.map((r) => r.project_id);
  }

  /**
   * Asserts whether a specific project is accessible to the user.
   */
  async assertProjectAccess(projectId: string): Promise<void> {
    const visibleIds = await this.getVisibleProjectIds();
    if (visibleIds !== null && !visibleIds.includes(projectId)) {
      throw new ApiError(403, "PROJECT_FORBIDDEN", "You do not have access to this project's financials");
    }
  }

  /**
   * Helper to append project filtering to WHERE clauses based on visible projects.
   */
  private buildProjectFilter(column: string, visibleIds: string[] | null, selectedProjectId?: string): { clause: string; params: unknown[] } {
    if (selectedProjectId) {
      return { clause: ` AND ${column} = ?`, params: [selectedProjectId] };
    }
    if (visibleIds === null) {
      return { clause: "", params: [] };
    }
    if (visibleIds.length === 0) {
      return { clause: " AND 1=0", params: [] };
    }
    const placeholders = visibleIds.map(() => "?").join(",");
    return { clause: ` AND ${column} IN (${placeholders})`, params: [...visibleIds] };
  }

  private async hasColumn(table: string, col: string): Promise<boolean> {
    try {
      const info = await this.db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      return Boolean(info.results?.some((r) => r.name === col));
    } catch {
      return false;
    }
  }

  private async cashSql(companyWide: boolean) {
    const salaryAccess = companyWide && isAdministrativeRole(this.user.role);
    const [employee, paymentKind, payroll, funding, module, expenseMethod, workerAdvances] = await Promise.all([
      salaryAccess && this.hasColumn("employee_payments", "amount_paise"),
      salaryAccess && this.hasColumn("employee_payments", "payment_kind"),
      salaryAccess && (this.user.role === "SUPER_ADMIN" || this.user.permissions?.includes("payroll.view"))
        ? this.hasColumn("payroll_payments", "amount_paise") : false,
      companyWide && this.hasColumn("company_wallet_fundings", "amount_paise"),
      this.hasColumn("simple_payment_transactions", "payment_date"),
      this.hasColumn("expenses", "payment_method"),
      salaryAccess && hasWorkerAdvances(this.db),
    ]);
    const sources = cashMovementsSql({ employee, paymentKind, payroll, funding, module, expenseMethod, workerAdvances })
      .split(/^\s*UNION ALL\s*$/m);
    // Keep the existing cash sources and dates while staying within D1's compound SELECT limit.
    const groups: string[] = [];
    for (let i = 0; i < sources.length; i += 3) {
      groups.push(sources.slice(i,i+3).join(" UNION ALL "));
    }
    const columns = "id,projectId,date,type,category,amountPaise,direction,description,reference,counterparty,expenseId,paymentMode,createdAt,actorId";
    return `WITH ${groups.map((sql,index) => `cash${index} AS MATERIALIZED (${sql})`).join(", ")},
      cash(${columns}) AS (${groups.map((_,index) => `SELECT * FROM cash${index}`).join(" UNION ALL ")})`;
  }

  private async cashRows(filter: DateFilter, projectId?: string) {
    const visible = await this.getVisibleProjectIds();
    const scope = this.buildProjectFilter("c.projectId", visible, projectId);
    const sql = await this.cashSql(visible === null && !projectId);
    const { results } = await this.db.prepare(`${sql}
      SELECT c.*, p.project_code AS projectCode, p.name AS projectName, u.display_name AS createdByName FROM cash c
      LEFT JOIN projects p ON p.id = c.projectId LEFT JOIN users u ON u.id = c.actorId
      WHERE c.amountPaise > 0 AND c.date BETWEEN ? AND ? ${scope.clause}
      ORDER BY c.date DESC, c.createdAt DESC, c.id DESC`)
      .bind(filter.startDate, filter.endDate, ...scope.params).all<{
        id: string; date: string; type: string; category: string; amountPaise: number;
        description: string; reference: string; counterparty: string | null; expenseId: string | null;
        paymentMode: string | null; createdAt: string; createdByName: string | null;
        projectId: string | null; projectCode: string | null; projectName: string | null;
        direction: "INFLOW" | "OUTFLOW" | "FUNDING";
      }>();
    return results;
  }

  private async salaryAdvanceTotals(filter: DateFilter) {
    if (!isAdministrativeRole(this.user.role)) return {};
    const shared = await this.hasColumn("employee_salary_advance_movements", "recovered_paise");
    if (!shared && !await this.hasColumn("employee_payments", "advance_recovered_paise")) return {};
    const movements = shared ? "employee_salary_advance_movements" : `(
      SELECT payment_date, CASE WHEN payment_kind = 'ADVANCE' THEN amount_paise ELSE 0 END AS issued_paise,
        advance_recovered_paise AS recovered_paise FROM employee_payments)`;
    return await this.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN payment_date >= ? THEN recovered_paise ELSE 0 END), 0) AS salaryAdvancesRecoveredPaise,
      COALESCE(SUM(issued_paise - recovered_paise), 0) AS salaryAdvancesOutstandingPaise
      FROM ${movements} WHERE payment_date <= ?`)
      .bind(filter.startDate, filter.endDate).first<{ salaryAdvancesRecoveredPaise: number; salaryAdvancesOutstandingPaise: number }>() ?? {};
  }

  private cashTimeline(rows: Awaited<ReturnType<FinancialReportsService["cashRows"]>>) {
    const points = new Map<string, { date: string; inflowPaise: number; outflowPaise: number; companyFundingPaise: number }>();
    for (const row of rows) {
      const point = points.get(row.date) ?? { date: row.date, inflowPaise: 0, outflowPaise: 0, companyFundingPaise: 0 };
      if (row.direction === "INFLOW") point.inflowPaise += row.amountPaise;
      else if (row.direction === "FUNDING") point.companyFundingPaise += row.amountPaise;
      else point.outflowPaise += row.amountPaise;
      points.set(row.date, point);
    }
    return [...points.values()].sort((a, b) => a.date.localeCompare(b.date))
      .map(point => ({ ...point, netCashFlowPaise: point.inflowPaise - point.outflowPaise }));
  }

  /**
   * Main Financial Dashboard Summary (Unified 6 Categories & Backward-Compatible Cards)
   */
  async getDashboardSummary(filter: DateFilter) {
    if (this.user.role === "CLIENT") {
      throw new ApiError(403, "FINANCIAL_REPORTS_FORBIDDEN", "Clients cannot access internal financial reports");
    }
    const visibleIds = await this.getVisibleProjectIds();
    const isCompanyWide = visibleIds === null;
    const cash = await this.cashRows(filter);
    const outflows = cash.filter(row => row.direction === "OUTFLOW");
    const sum = (rows: typeof cash) => rows.reduce((total, row) => total + row.amountPaise, 0);
    const totalReceivedPaise = sum(cash.filter(row => row.direction === "INFLOW"));
    const companyFundingPaise = sum(cash.filter(row => row.direction === "FUNDING"));
    const salaryAdvancesPaidPaise = sum(outflows.filter(row => row.type === "SALARY_ADVANCE"));
    const workerAdvancesPaidPaise = sum(outflows.filter(row => row.type === "LABOUR_ADVANCE"));
    const projectSpentPaise = sum(outflows.filter(row => row.projectId !== null));
    const generalCompanySpentPaise = sum(outflows.filter(row => row.projectId === null && row.type !== "SALARY_ADVANCE" && row.type !== "LABOUR_ADVANCE"));
    const totalSpentPaise = projectSpentPaise + generalCompanySpentPaise;
    const netCashFlowPaise = totalReceivedPaise - totalSpentPaise - salaryAdvancesPaidPaise - workerAdvancesPaidPaise;

    // Active Projects Count
    let activeProjectsWhere = "WHERE status IN ('APPROVED', 'ACTIVE')";
    const activeParams: unknown[] = [];
    if (visibleIds !== null) {
      if (visibleIds.length === 0) {
        activeProjectsWhere += " AND 1=0";
      } else {
        const placeholders = visibleIds.map(() => "?").join(",");
        activeProjectsWhere += ` AND id IN (${placeholders})`;
        activeParams.push(...visibleIds);
      }
    }
    const activeCountRow = await this.db.prepare(
      `SELECT COUNT(*) AS active_count FROM projects ${activeProjectsWhere}`,
    ).bind(...activeParams).first<{ active_count: number }>();
    const activeProjectsCount = Number(activeCountRow?.active_count ?? 0);

    // =========================================================================
    // PHASE 9 UNIFIED CATEGORIES & RECONCILIATION DATA
    // =========================================================================
    const pfExpenses = this.buildProjectFilter("e.project_id", visibleIds);
    const pfTransfers = this.buildProjectFilter("project_id", visibleIds);
    const pfLabour = this.buildProjectFilter("project_id", visibleIds);
    const pfAccounts = this.buildProjectFilter("fa.project_id", visibleIds);
    const pfClaim = this.buildProjectFilter("rc.project_id", visibleIds);

    // 1. Internal Transfers (Confirmed and Pending)
    const transferConfirmedRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total, COUNT(*) AS count FROM fund_transfers WHERE status = 'CONFIRMED' AND transfer_date >= ? AND transfer_date <= ? ${pfTransfers.clause}`,
    ).bind(filter.startDate, filter.endDate, ...pfTransfers.params).first<{ total: number; count: number }>();
    const totalTransferredPaise = Number(transferConfirmedRow?.total ?? 0);
    const confirmedTransfersCount = Number(transferConfirmedRow?.count ?? 0);

    const transferPendingRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total, COUNT(*) AS count FROM fund_transfers WHERE status = 'PENDING_RECEIPT' AND transfer_date >= ? AND transfer_date <= ? ${pfTransfers.clause}`,
    ).bind(filter.startDate, filter.endDate, ...pfTransfers.params).first<{ total: number; count: number }>();
    const pendingTransfersPaise = Number(transferPendingRow?.total ?? 0);
    const pendingTransfersCount = Number(transferPendingRow?.count ?? 0);

    // 2. Expenses Incurred (Categorized by Settlement Type)
    const directExpensesRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paise), 0) AS total FROM expenses e WHERE e.settlement_type = 'SITE_FUNDS' AND e.payment_status = 'PAID' AND e.corrected_by_id IS NULL AND e.expense_date >= ? AND e.expense_date <= ? ${pfExpenses.clause}`,
    ).bind(filter.startDate, filter.endDate, ...pfExpenses.params).first<{ total: number }>();
    const directExpensesPaise = Number(directExpensesRow?.total ?? 0);

    const personalExpensesRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paise), 0) AS total FROM expenses e WHERE e.settlement_type = 'SUPERVISOR_PERSONAL' AND e.corrected_by_id IS NULL AND e.expense_date >= ? AND e.expense_date <= ? ${pfExpenses.clause}`,
    ).bind(filter.startDate, filter.endDate, ...pfExpenses.params).first<{ total: number }>();
    const personalExpensesPaise = Number(personalExpensesRow?.total ?? 0);

    const unpaidVendorRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paise), 0) AS total FROM expenses e WHERE e.settlement_type = 'UNPAID_VENDOR' AND e.corrected_by_id IS NULL AND e.expense_date >= ? AND e.expense_date <= ? ${pfExpenses.clause}`,
    ).bind(filter.startDate, filter.endDate, ...pfExpenses.params).first<{ total: number }>();
    const unpaidVendorBillsPaise = Number(unpaidVendorRow?.total ?? 0);

    const totalExpensesIncurredPaise = directExpensesPaise + personalExpensesPaise + unpaidVendorBillsPaise;

    const labourPaymentsPaidPaise = sum(outflows.filter(row => row.type === "LABOUR_PAYMENT"));
    const vendorPaymentsPaidPaise = sum(outflows.filter(row => row.type === "VENDOR_PAYMENT"));
    const reimbursementPaymentsPaidPaise = sum(outflows.filter(row => row.type === "REIMBURSEMENT"));
    const totalActualCashPaidPaise = totalSpentPaise + salaryAdvancesPaidPaise + workerAdvancesPaidPaise;

    // 4. Labour Wages Earned & Unpaid Liabilities
    const finesEnabled = await hasLabourFines(this.db);
    const settledWage = labourSettledWageSql(await hasLabourWageAllocations(this.db));
    const labourEarnedRow = await this.db.prepare(
      `SELECT COALESCE(SUM(${labourNetWageSql(finesEnabled, "project_labour_attendance")}), 0) AS total FROM project_labour_attendance WHERE 1=1 ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const totalEarnedWagesPaise = Number(labourEarnedRow?.total ?? 0);

    const labourSettledRow = await this.db.prepare(
      `SELECT COALESCE(SUM(${settledWage}), 0) AS total FROM labour_payments WHERE 1=1 ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const totalSettledWagesPaise = Number(labourSettledRow?.total ?? 0);

    const unpaidLabourWagesPaise = Math.max(0, totalEarnedWagesPaise - totalSettledWagesPaise);

    const labourAdvRow = await this.db.prepare(
      `SELECT COALESCE(SUM(remaining_amount_paise), 0) AS total FROM labour_advances WHERE status != 'RECOVERED' ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const workerOutstanding = isCompanyWide && isAdministrativeRole(this.user.role) && await hasWorkerAdvances(this.db)
      ? await this.db.prepare(`SELECT COALESCE((SELECT SUM(amount_paise) FROM labour_worker_advances),0)
        - COALESCE((SELECT SUM(amount_paise) FROM labour_worker_advance_allocations),0) AS total`).first<{ total: number }>()
      : null;
    const totalAdvancesOutstandingPaise = Number(labourAdvRow?.total ?? 0) + (workerOutstanding?.total ?? 0);

    // 5. Vendor Expenses & Outstanding Liabilities
    const vendorIncurredRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paise), 0) AS total FROM expenses e WHERE e.vendor_id IS NOT NULL AND e.corrected_by_id IS NULL ${pfExpenses.clause}`,
    ).bind(...pfExpenses.params).first<{ total: number }>();
    const totalVendorIncurredPaise = Number(vendorIncurredRow?.total ?? 0);

    const vendorSettledRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paid_paise), 0) AS total FROM expenses e WHERE e.vendor_id IS NOT NULL AND e.corrected_by_id IS NULL ${pfExpenses.clause}`,
    ).bind(...pfExpenses.params).first<{ total: number }>();
    const totalVendorPaidPaise = Number(vendorSettledRow?.total ?? 0);

    const vendorLiabRow = await this.db.prepare(
      `SELECT COALESCE(SUM(e.amount_paise - e.amount_paid_paise), 0) AS total FROM expenses e WHERE e.payment_status != 'PAID' AND e.vendor_id IS NOT NULL AND e.corrected_by_id IS NULL ${pfExpenses.clause}`,
    ).bind(...pfExpenses.params).first<{ total: number }>();
    const unpaidVendorLiabilitiesPaise = Number(vendorLiabRow?.total ?? 0);

    // 6. Supervisor Personal Claims & Reimbursements
    const reimbIncurredRow = await this.db.prepare(
      `SELECT COALESCE(SUM(rc.amount_paise), 0) AS total FROM reimbursement_claims rc WHERE rc.status != 'REJECTED' ${pfClaim.clause}`,
    ).bind(...pfClaim.params).first<{ total: number }>();
    const totalPersonalExpensesPaise = Number(reimbIncurredRow?.total ?? 0);

    const reimbSettledRow = await this.db.prepare(
      `SELECT COALESCE(SUM(rc.amount_reimbursed_paise), 0) AS total FROM reimbursement_claims rc WHERE rc.status != 'REJECTED' ${pfClaim.clause}`,
    ).bind(...pfClaim.params).first<{ total: number }>();
    const totalReimbursedPaise = Number(reimbSettledRow?.total ?? 0);

    const reimbLiabRow = await this.db.prepare(
      `SELECT COALESCE(SUM(rc.amount_paise - rc.amount_reimbursed_paise), 0) AS total FROM reimbursement_claims rc WHERE rc.reimbursement_status != 'FULLY_REIMBURSED' AND rc.status != 'REJECTED' ${pfClaim.clause}`,
    ).bind(...pfClaim.params).first<{ total: number }>();
    const outstandingSupervisorReimbursementsPaise = Number(reimbLiabRow?.total ?? 0);

    const totalLiabilitiesPaise = unpaidLabourWagesPaise + unpaidVendorLiabilitiesPaise + outstandingSupervisorReimbursementsPaise;

    // 7. Available Funds & Financial Account Balances
    const accountRows = await this.db.prepare(
      `SELECT
        fa.id,
        fa.name,
        fa.holder_type AS holderType,
        fa.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        COALESCE(e.full_name, 'Company') AS holderName,
        u.role AS holderRole,
        fa.available_paise AS availablePaise,
        fa.reserved_paise AS reservedPaise
      FROM financial_accounts fa
      LEFT JOIN projects p ON p.id = fa.project_id
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      LEFT JOIN users u ON u.id = e.user_id
      WHERE 1=1 ${pfAccounts.clause}
      ORDER BY p.name ASC, fa.name ASC`,
    ).bind(...pfAccounts.params).all<any>();

    const accountsList = (accountRows.results ?? []).map((a: any) => ({
      id: a.id,
      name: a.name,
      holderType: a.holderType,
      projectId: a.projectId,
      projectName: a.projectName,
      projectCode: a.projectCode,
      holderName: a.holderName,
      holderRole: a.holderRole,
      availablePaise: Number(a.availablePaise || 0),
      reservedPaise: Number(a.reservedPaise || 0),
    }));

    const totalAvailableFundsPaise = accountsList.reduce((acc, a) => acc + a.availablePaise, 0);
    const totalReservedFundsPaise = accountsList.reduce((acc, a) => acc + a.reservedPaise, 0);

    return {
      period: {
        preset: filter.preset ?? "THIS_MONTH",
        startDate: filter.startDate,
        endDate: filter.endDate,
      },
      totalReceivedPaise,
      totalSpentPaise,
      netCashFlowPaise,
      activeProjectsCount,
      companyFundingPaise,
      salaryAdvancesPaidPaise,
      projectSpentPaise,
      generalCompanySpentPaise,
      isCompanyWide,

      // Phase 9: Unified 6 Financial Categories
      moneyReceived: {
        totalReceivedPaise,
      },
      internalTransfers: {
        totalTransferredPaise,
        confirmedTransfersCount,
        pendingTransfersPaise,
        pendingTransfersCount,
      },
      expensesIncurred: {
        totalExpensesIncurredPaise,
        directExpensesPaise,
        personalExpensesPaise,
        unpaidVendorBillsPaise,
      },
      actualCashPaid: {
        totalActualCashPaidPaise,
        directExpensesPaidPaise: directExpensesPaise,
        labourPaymentsPaidPaise,
        vendorPaymentsPaidPaise,
        reimbursementPaymentsPaidPaise,
      },
      outstandingLiabilities: {
        totalLiabilitiesPaise,
        unpaidLabourWagesPaise,
        unpaidVendorLiabilitiesPaise,
        outstandingSupervisorReimbursementsPaise,
      },
      moneyAvailable: {
        totalAvailableFundsPaise,
        totalReservedFundsPaise,
        accounts: accountsList,
      },
      labourSummary: {
        totalEarnedWagesPaise,
        totalPaidCashPaise: labourPaymentsPaidPaise,
        totalSettledWagesPaise,
        totalAdvancesOutstandingPaise,
        unpaidWagesPaise: unpaidLabourWagesPaise,
      },
      vendorSummary: {
        totalIncurredPaise: totalVendorIncurredPaise,
        totalPaidPaise: totalVendorPaidPaise,
        outstandingLiabilitiesPaise: unpaidVendorLiabilitiesPaise,
      },
      reimbursementSummary: {
        totalPersonalExpensesPaise,
        totalReimbursedPaise,
        outstandingReimbursementsPaise: outstandingSupervisorReimbursementsPaise,
      },
    };
  }

  /**
   * Client Payment Report: Project-wise breakdown and transaction history
   */
  async getClientPaymentReport(filter: DateFilter, page = 1, pageSize = 20, selectedProjectId?: string) {
    const visibleIds = await this.getVisibleProjectIds();

    // 1. Project breakdown query
    let projectScopeClause = "";
    const projectParams: unknown[] = [filter.startDate, filter.endDate];

    if (visibleIds !== null) {
      if (visibleIds.length === 0) {
        projectScopeClause = "AND 1=0";
      } else {
        projectScopeClause = `AND p.id IN (${visibleIds.map(() => "?").join(",")})`;
        projectParams.push(...visibleIds);
      }
    }

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
      projectScopeClause += " AND p.id = ?";
      projectParams.push(selectedProjectId);
    }

    const projectsQuery = `
      SELECT
        p.id AS projectId,
        p.project_code AS projectCode,
        p.name AS projectName,
        p.agreed_value_paise AS agreedValuePaise,
        COALESCE(c.full_name, 'No Client Assigned') AS clientName,
        COALESCE((
          SELECT SUM(amount_paise)
          FROM client_payment_submissions
          WHERE project_id = p.id AND status = 'CONFIRMED' AND payment_date >= ? AND payment_date <= ?
        ), 0) AS receivedInPeriodPaise,
        COALESCE((
          SELECT SUM(amount_paise)
          FROM client_payment_submissions
          WHERE project_id = p.id AND status = 'CONFIRMED'
        ), 0) AS lifetimeReceivedPaise
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      WHERE 1=1 ${projectScopeClause}
      ORDER BY p.name ASC
    `;

    const projectRows = await this.db.prepare(projectsQuery).bind(...projectParams).all<{
      projectId: string;
      projectCode: string;
      projectName: string;
      agreedValuePaise: number;
      clientName: string;
      receivedInPeriodPaise: number;
      lifetimeReceivedPaise: number;
    }>();

    const breakdown = (projectRows.results ?? []).map((row) => {
      const agreed = Number(row.agreedValuePaise);
      const lifetime = Number(row.lifetimeReceivedPaise);
      const outstanding = Math.max(0, agreed - lifetime);
      return {
        projectId: row.projectId,
        projectCode: row.projectCode,
        projectName: row.projectName,
        clientName: row.clientName,
        agreedValuePaise: agreed,
        receivedInPeriodPaise: Number(row.receivedInPeriodPaise),
        lifetimeReceivedPaise: lifetime,
        outstandingBalancePaise: outstanding,
      };
    });

    const totalReceivedInPeriodPaise = breakdown.reduce((sum, item) => sum + item.receivedInPeriodPaise, 0);
    const totalLifetimeReceivedPaise = breakdown.reduce((sum, item) => sum + item.lifetimeReceivedPaise, 0);
    const totalOutstandingBalancePaise = breakdown.reduce((sum, item) => sum + item.outstandingBalancePaise, 0);

    // 2. Paginated transaction history query
    let txWhere = "WHERE cp.payment_date >= ? AND cp.payment_date <= ?";
    const txParams: unknown[] = [filter.startDate, filter.endDate];

    if (visibleIds !== null) {
      if (visibleIds.length === 0) {
        txWhere += " AND 1=0";
      } else {
        txWhere += ` AND cp.project_id IN (${visibleIds.map(() => "?").join(",")})`;
        txParams.push(...visibleIds);
      }
    }

    if (selectedProjectId) {
      txWhere += " AND cp.project_id = ?";
      txParams.push(selectedProjectId);
    }

    const countRow = await this.db.prepare(
      `SELECT COUNT(*) AS total FROM client_payment_submissions cp ${txWhere}`,
    ).bind(...txParams).first<{ total: number }>();
    const totalTransactions = Number(countRow?.total ?? 0);

    const offset = Math.max(0, (page - 1) * pageSize);
    const txQuery = `
      SELECT
        cp.id,
        cp.payment_date AS paymentDate,
        cp.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        cp.client_id AS clientId,
        c.full_name AS clientName,
        cp.amount_paise AS amountPaise,
        cp.payment_mode AS paymentMode,
        cp.transaction_reference AS transactionReference,
        cp.notes,
        cp.status,
        u.display_name AS submittedByName,
        cp.created_at AS createdAt
      FROM client_payment_submissions cp
      JOIN projects p ON p.id = cp.project_id
      LEFT JOIN clients c ON c.id = cp.client_id
      LEFT JOIN users u ON u.id = cp.submitted_by
      ${txWhere}
      ORDER BY cp.payment_date DESC, cp.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const txRows = await this.db.prepare(txQuery).bind(...txParams, pageSize, offset).all<any>();

    return {
      summary: {
        totalReceivedInPeriodPaise,
        totalLifetimeReceivedPaise,
        totalOutstandingBalancePaise,
      },
      breakdown,
      transactions: {
        items: txRows.results ?? [],
        total: totalTransactions,
        page,
        pageSize,
        totalPages: Math.ceil(totalTransactions / pageSize) || 1,
      },
    };
  }

  /**
   * Expense Report: Section A (Category Breakdown) & Section B (Project-wise Breakdown)
   */
  async getExpenseReport(filter: DateFilter, page = 1, pageSize = 20, selectedCategory?: string, selectedProjectId?: string,
    features?: readonly PlanFeature[]) {
    const visible = await this.getVisibleProjectIds();
    const companyOnly = selectedProjectId === "COMPANY" || selectedProjectId === "null";
    if (selectedProjectId && !companyOnly) await this.assertProjectAccess(selectedProjectId);
    const cash = await this.cashRows(filter);
    const paidExpenses = cash.filter(row => row.direction === "OUTFLOW" && row.type !== "SALARY_ADVANCE" && row.type !== "LABOUR_ADVANCE");
    if (features && await expenseReportingAvailable(this.db)) {
      const scope = expenseReportScope(this.user,visible,features);
      const projectId = companyOnly ? "company" : selectedProjectId;
      const report = await createExpenseReport(this.db,{...filter,projectId},scope);
      const [summary,rows,options] = await Promise.all([report.summary(),report.exportRows(),report.options()]);
      const labels = {salary:"Employee Salary",labour:"Labour Wages",purchase:"Purchases",other:"Other Expenses"} as const;
      const totals = summary.totals;
      const scopeCash = cash.filter(row => !projectId || row.projectId === (companyOnly ? null : projectId));
      const list = selectedCategory ? rows.filter(row => row.category === selectedCategory) : rows;
      const paid = paidExpenses.filter(row => row.category !== "Labour Advances" &&
        (!projectId || row.projectId === (companyOnly ? null : projectId)));
      return {
        summary: {totalSpentPaise:paid.reduce((sum,row) => sum+row.amountPaise,0),
          totalIncurredPaise:totals.incurredPaise,totalSettledPaise:totals.settledPaise,
          totalOutstandingPaise:totals.outstandingPaise,categoryCount:summary.categories.length},
        categoryBreakdown:summary.categories.map(group => ({
          ...group, category:group.key, categoryLabel:labels[group.key as keyof typeof labels],
          amountPaise:group.incurredPaise,transactionCount:rows.filter(row => row.category===group.key).length,
          percentageOfTotal:totals.incurredPaise ? 100*group.incurredPaise/totals.incurredPaise : 0,
        })),
        projectBreakdown:[
          ...options.projects.map(p => ({projectId:p.id,projectName:p.name,projectCode:null,agreedValuePaise:p.agreedValuePaise})),
          ...(options.company ? [{projectId:null,projectName:"General Company Expenses",projectCode:"COMPANY",agreedValuePaise:0}] : []),
        ].filter(p => !projectId || p.projectId === (companyOnly ? null : projectId)).map(p => {
          const received = scopeCash.filter(row => row.direction === "INFLOW" && row.projectId === p.projectId)
            .reduce((sum,row) => sum+row.amountPaise,0);
          const spent = paid.filter(row => row.projectId === p.projectId).reduce((sum,row) => sum+row.amountPaise,0);
          return {...p,receivedInPeriodPaise:received,spentInPeriodPaise:spent,netCashFlowPaise:received-spent};
        }),
        transactions:{items:list.slice((page-1)*pageSize,page*pageSize).map(row => ({
          ...row,expenseDate:row.date,payeeName:row.party,amountPaise:row.incurredPaise,
          description:row.legacy ? `${row.particulars} (legacy project-coded salary)` : row.particulars,
          paymentStatus:row.outstandingPaise===0 ? "PAID" : row.settledPaise>0 ? "PARTIALLY_PAID" : "UNPAID",
          categoryLabel:labels[row.category],createdByName:row.recordedBy,
        })),total:list.length,page,pageSize,totalPages:Math.ceil(list.length/pageSize)||1},
      };
    }
    const categories = new Map<string, { amountPaise: number; transactionCount: number }>();
    const projectTotals = new Map<string | null, { spent: number; received: number }>();
    for (const row of cash) {
      const project = projectTotals.get(row.projectId) ?? { spent: 0, received: 0 };
      if (row.direction === "INFLOW") project.received += row.amountPaise;
      if (row.direction === "OUTFLOW" && row.type !== "SALARY_ADVANCE" && row.type !== "LABOUR_ADVANCE") project.spent += row.amountPaise;
      projectTotals.set(row.projectId, project);
    }
    for (const row of paidExpenses) {
      const categoryName = row.type === "LABOUR_PAYMENT" && row.category === "Labour Wages" ? "LABOUR" : row.category;
      const category = categories.get(categoryName) ?? { amountPaise: 0, transactionCount: 0 };
      category.amountPaise += row.amountPaise;
      category.transactionCount++;
      categories.set(categoryName, category);
    }
    const totalSpentPaise = paidExpenses.reduce((sum, row) => sum + row.amountPaise, 0);
    const categoryBreakdown = [...categories].map(([category, values]) => ({
      category, categoryLabel: getCategoryDisplayName(category), ...values,
      percentageOfTotal: totalSpentPaise ? values.amountPaise / totalSpentPaise * 100 : 0,
    })).sort((a, b) => b.amountPaise - a.amountPaise);
    const scope = this.buildProjectFilter("p.id", visible);
    const projects = await this.db.prepare(`
      SELECT p.id AS projectId, p.project_code AS projectCode, p.name AS projectName, p.agreed_value_paise AS agreedValuePaise
      FROM projects p WHERE 1=1 ${scope.clause} ORDER BY p.name`)
      .bind(...scope.params).all<{ projectId: string | null; projectCode: string; projectName: string; agreedValuePaise: number }>();
    if (visible === null) projects.results.push({
      projectId: null, projectCode: "COMPANY", projectName: "General Company Expenses", agreedValuePaise: 0,
    });
    const projectBreakdown = projects.results.map(project => {
      const amounts = projectTotals.get(project.projectId) ?? { spent: 0, received: 0 };
      return { ...project, receivedInPeriodPaise: amounts.received, spentInPeriodPaise: amounts.spent,
        netCashFlowPaise: amounts.received - amounts.spent };
    });
    const transactions = paidExpenses.filter(row => (!selectedCategory || row.category === selectedCategory)
      && (!selectedProjectId || row.projectId === (companyOnly ? null : selectedProjectId)));
    const offset = Math.max(0, (page - 1) * pageSize);
    return {
      summary: { totalSpentPaise, categoryCount: categoryBreakdown.length },
      categoryBreakdown,
      projectBreakdown,
      transactions: {
        items: transactions.slice(offset, offset + pageSize).map(row => ({
          ...row, expenseDate: row.date, payeeName: row.counterparty, paymentStatus: "PAID",
          categoryLabel: getCategoryDisplayName(row.category),
        })),
        total: transactions.length, page, pageSize, totalPages: Math.ceil(transactions.length / pageSize) || 1,
      },
    };
  }

  /**
   * Company Cash Flow Report
   */
  async getCompanyCashFlowReport(filter: DateFilter) {
    const [cash, salaryAdvances] = await Promise.all([this.cashRows(filter), this.salaryAdvanceTotals(filter)]);
    const totalReceivedPaise = cash.reduce((sum, row) => sum + (row.direction === "INFLOW" ? row.amountPaise : 0), 0);
    const totalSpentPaise = cash.reduce((sum, row) => sum + (row.direction === "OUTFLOW" ? row.amountPaise : 0), 0);
    const companyFundingPaise = cash.reduce((sum, row) => sum + (row.direction === "FUNDING" ? row.amountPaise : 0), 0);
    const salaryAdvancesPaidPaise = cash.reduce((sum, row) => sum + (row.type === "SALARY_ADVANCE" ? row.amountPaise : 0), 0);
    return {
      summary: {
        totalReceivedPaise, totalSpentPaise, companyFundingPaise, salaryAdvancesPaidPaise, ...salaryAdvances,
        netCashFlowPaise: totalReceivedPaise - totalSpentPaise,
        openingBalanceAvailable: false,
        openingBalanceStatus: "NOT_CONFIGURED",
        openingBalanceMessage: "Company bank account opening balances are not recorded in ERP.",
      },
      timeline: this.cashTimeline(cash),
      movements: cash.slice(0, 50),
    };
  }

  /**
   * Project Financial Details (All 4 Tabs for a Specific Project)
   */
  async getProjectFinancialDetails(projectId: string, filter: DateFilter) {
    await this.assertProjectAccess(projectId);

    // 1. Project info
    const project = await this.db.prepare(`
      SELECT
        p.id,
        p.project_code AS projectCode,
        p.name,
        p.status,
        p.agreed_value_paise AS agreedValuePaise,
        COALESCE(c.full_name, 'No Client Assigned') AS clientName
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      WHERE p.id = ?
    `).bind(projectId).first<any>();

    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    const agreedValuePaise = Number(project.agreedValuePaise);

    const cash = await this.cashRows({ startDate: "0001-01-01", endDate: "9999-12-31" }, projectId);
    const inPeriod = cash.filter(row => row.date >= filter.startDate && row.date <= filter.endDate);
    const before = cash.filter(row => row.date < filter.startDate);
    const sum = (rows: typeof cash, direction: "INFLOW" | "OUTFLOW") =>
      rows.reduce((total, row) => total + (row.direction === direction ? row.amountPaise : 0), 0);
    const lifetimeReceivedPaise = sum(cash, "INFLOW");
    const lifetimeSpentPaise = sum(cash, "OUTFLOW");
    const periodReceivedPaise = sum(inPeriod, "INFLOW");
    const periodSpentPaise = sum(inPeriod, "OUTFLOW");
    const openingCashPositionPaise = sum(before, "INFLOW") - sum(before, "OUTFLOW");
    const periodNetCashFlowPaise = periodReceivedPaise - periodSpentPaise;
    const closingCashPositionPaise = openingCashPositionPaise + periodNetCashFlowPaise;
    const remainingContractPaise = Math.max(0, agreedValuePaise - lifetimeReceivedPaise);
    const isNegative = periodNetCashFlowPaise < 0;
    const negativeExplanation = isNegative
      ? `Recorded project spending exceeds client receipts by ${formatCurrencyInr(Math.abs(periodNetCashFlowPaise))}.`
      : null;
    const categories = new Map<string, { amountPaise: number; transactionCount: number }>();
    for (const row of inPeriod.filter(item => item.direction === "OUTFLOW")) {
      const category = categories.get(row.category) ?? { amountPaise: 0, transactionCount: 0 };
      category.amountPaise += row.amountPaise;
      category.transactionCount++;
      categories.set(row.category, category);
    }
    const categoryBreakdown = [...categories].map(([category, values]) => ({
      category, categoryLabel: getCategoryDisplayName(category), ...values,
      percentageOfTotal: periodSpentPaise ? values.amountPaise / periodSpentPaise * 100 : 0,
    })).sort((a, b) => b.amountPaise - a.amountPaise);
    const timeline = this.cashTimeline(inPeriod);

    const classifications = await this.db.prepare(`
      WITH single_department AS (
        SELECT expense_type_id, MIN(department_id) AS department_id
        FROM expense_type_departments GROUP BY expense_type_id HAVING COUNT(DISTINCT department_id) = 1
      )
      SELECT e.id, d.name AS departmentName, d.code AS departmentCode,
        et.name AS expenseTypeName, et.code AS expenseTypeCode, ps.name_snapshot AS stageName
      FROM expenses e
      LEFT JOIN expense_types et ON et.id = e.expense_type_id
      LEFT JOIN single_department sd ON sd.expense_type_id = et.id
      LEFT JOIN departments d ON d.id = sd.department_id
      LEFT JOIN project_stages ps ON ps.id = e.project_stage_id
      WHERE e.project_id = ?`).bind(projectId).all<{
        id: string; departmentName: string | null; departmentCode: string | null;
        expenseTypeName: string | null; expenseTypeCode: string | null; stageName: string | null;
      }>();
    const classificationByExpense = new Map(classifications.results.map(row => [row.id, row]));
    function breakdownBy<T extends Record<string, string>>(
      classify: (row: typeof inPeriod[number], classification: typeof classifications.results[number] | undefined) => T,
    ) {
      const groups = new Map<string, T & { amountPaise: number; transactionCount: number }>();
      for (const row of inPeriod) {
        if (row.direction !== "OUTFLOW") continue;
        const labels = classify(row, row.expenseId ? classificationByExpense.get(row.expenseId) : undefined);
        const key = JSON.stringify(labels);
        const group = groups.get(key) ?? { ...labels, amountPaise: 0, transactionCount: 0 };
        group.amountPaise += row.amountPaise;
        group.transactionCount++;
        groups.set(key, group);
      }
      return [...groups.values()].sort((a, b) => b.amountPaise - a.amountPaise).map(row => ({
        ...row, percentageOfTotal: periodSpentPaise ? row.amountPaise / periodSpentPaise * 100 : 0,
      }));
    }
    const departmentBreakdown = breakdownBy((_, c) => ({
      departmentName: c?.departmentName ?? "General Site", departmentCode: c?.departmentCode ?? "GENERAL",
    }));
    const expenseTypeBreakdown = breakdownBy((row, c) => ({
      expenseTypeName: c?.expenseTypeName ?? row.category, expenseTypeCode: c?.expenseTypeCode ?? row.category,
    }));
    const stageBreakdown = breakdownBy((_, c) => ({ stageName: c?.stageName ?? "General / Direct Site" }));

    // 9. Labour Summary for this project
    const finesEnabled = await hasLabourFines(this.db);
    const settledWage = labourSettledWageSql(await hasLabourWageAllocations(this.db));
    const pLabourEarned = await this.db.prepare(
      `SELECT COALESCE(SUM(${labourNetWageSql(finesEnabled, "project_labour_attendance")}), 0) AS total FROM project_labour_attendance WHERE project_id = ?`,
    ).bind(projectId).first<{ total: number }>();
    const labourEarnedPaise = Number(pLabourEarned?.total ?? 0);

    const pLabourSettled = await this.db.prepare(
      `SELECT COALESCE(SUM(${settledWage}), 0) AS total, COALESCE(SUM(amount_paise), 0) AS paid_cash FROM labour_payments WHERE project_id = ?`,
    ).bind(projectId).first<{ total: number; paid_cash: number }>();
    const labourSettledPaise = Number(pLabourSettled?.total ?? 0);
    const labourPaidCashPaise = Number(pLabourSettled?.paid_cash ?? 0);

    const pLabourAdv = await this.db.prepare(
      "SELECT COALESCE(SUM(remaining_amount_paise), 0) AS total FROM labour_advances WHERE project_id = ? AND status != 'RECOVERED'",
    ).bind(projectId).first<{ total: number }>();
    const labourAdvancesOutstandingPaise = Number(pLabourAdv?.total ?? 0);

    const labourSummary = {
      totalEarnedWagesPaise: labourEarnedPaise,
      totalPaidCashPaise: labourPaidCashPaise,
      totalSettledWagesPaise: labourSettledPaise,
      totalAdvancesOutstandingPaise: labourAdvancesOutstandingPaise,
      unpaidWagesPaise: Math.max(0, labourEarnedPaise - labourSettledPaise),
    };

    // 10. Vendor Summary for this project
    const pVendorIncurred = await this.db.prepare(
      "SELECT COALESCE(SUM(amount_paise), 0) AS total, COALESCE(SUM(amount_paid_paise), 0) AS paid FROM expenses WHERE project_id = ? AND vendor_id IS NOT NULL AND corrected_by_id IS NULL",
    ).bind(projectId).first<{ total: number; paid: number }>();
    const vendorIncurredPaise = Number(pVendorIncurred?.total ?? 0);
    const vendorPaidPaise = Number(pVendorIncurred?.paid ?? 0);

    const vendorSummary = {
      totalIncurredPaise: vendorIncurredPaise,
      totalPaidPaise: vendorPaidPaise,
      outstandingLiabilitiesPaise: Math.max(0, vendorIncurredPaise - vendorPaidPaise),
    };

    // 11. Supervisor Reimbursement Summary for this project
    const pReimb = await this.db.prepare(
      "SELECT COALESCE(SUM(amount_paise), 0) AS total, COALESCE(SUM(amount_reimbursed_paise), 0) AS reimbursed FROM reimbursement_claims WHERE project_id = ? AND status != 'REJECTED'",
    ).bind(projectId).first<{ total: number; reimbursed: number }>();
    const personalExpensesPaise = Number(pReimb?.total ?? 0);
    const reimbursedPaise = Number(pReimb?.reimbursed ?? 0);

    const reimbursementSummary = {
      totalPersonalExpensesPaise: personalExpensesPaise,
      totalReimbursedPaise: reimbursedPaise,
      outstandingReimbursementsPaise: Math.max(0, personalExpensesPaise - reimbursedPaise),
    };

    // 12. Project Financial Accounts
    const pAccounts = await this.db.prepare(`
      SELECT
        fa.id,
        fa.name,
        fa.holder_type AS holderType,
        COALESCE(e.full_name, 'Company/Project') AS holderName,
        u.role AS holderRole,
        fa.available_paise AS availablePaise,
        fa.reserved_paise AS reservedPaise
      FROM financial_accounts fa
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      LEFT JOIN users u ON u.id = e.user_id
      WHERE fa.project_id = ?
      ORDER BY fa.name ASC
    `).bind(projectId).all<any>();

    const accounts = (pAccounts.results ?? []).map((a: any) => ({
      id: a.id,
      name: a.name,
      holderType: a.holderType,
      holderName: a.holderName,
      holderRole: a.holderRole,
      availablePaise: Number(a.availablePaise || 0),
      reservedPaise: Number(a.reservedPaise || 0),
    }));

    const totalAvailableFundsPaise = accounts.reduce((acc, a) => acc + a.availablePaise, 0);
    const totalReservedFundsPaise = accounts.reduce((acc, a) => acc + a.reservedPaise, 0);

    // 13. Project Fund Transfers
    const pTransfers = await this.db.prepare(`
      SELECT
        ft.id,
        ft.transfer_date AS transferDate,
        ft.amount_paise AS amountPaise,
        ft.status,
        ft.transfer_type AS transferType,
        ft.payment_mode AS paymentMode,
        ft.reference,
        ft.notes,
        faFrom.name AS fromAccountName,
        faTo.name AS toAccountName,
        u.display_name AS initiatedByName,
        ft.created_at AS createdAt
      FROM fund_transfers ft
      LEFT JOIN financial_accounts faFrom ON faFrom.id = ft.from_account_id
      LEFT JOIN financial_accounts faTo ON faTo.id = ft.to_account_id
      LEFT JOIN users u ON u.id = ft.initiated_by
      WHERE ft.project_id = ?
      ORDER BY ft.transfer_date DESC, ft.created_at DESC
      LIMIT 50
    `).bind(projectId).all<any>();

    const transfers = (pTransfers.results ?? []).map((t: any) => ({
      id: t.id,
      transferDate: t.transferDate,
      amountPaise: Number(t.amountPaise),
      status: t.status,
      transferType: t.transferType,
      paymentMode: t.paymentMode,
      reference: t.reference,
      notes: t.notes,
      fromAccountName: t.fromAccountName,
      toAccountName: t.toAccountName,
      initiatedByName: t.initiatedByName,
      createdAt: t.createdAt,
    }));

    const unifiedTransactions = cash.slice(0, 150).map(row => ({
      ...row, status: row.direction === "INFLOW" ? "CONFIRMED" : "PAID",
    }));

    return {
      project: {
        id: project.id,
        projectCode: project.projectCode,
        name: project.name,
        status: project.status,
        clientName: project.clientName,
        agreedValuePaise,
      },
      period: {
        startDate: filter.startDate,
        endDate: filter.endDate,
      },
      overview: {
        agreedValuePaise,
        lifetimeReceivedPaise,
        lifetimeSpentPaise,
        remainingContractPaise,
        periodReceivedPaise,
        periodSpentPaise,
        periodNetCashFlowPaise,
      },
      cashFlow: {
        openingCashPositionPaise,
        periodReceivedPaise,
        periodSpentPaise,
        periodNetCashFlowPaise,
        closingCashPositionPaise,
        isNegative,
        negativeExplanation,
      },
      categoryBreakdown,
      departmentBreakdown,
      expenseTypeBreakdown,
      stageBreakdown,
      timeline,
      labourSummary,
      vendorSummary,
      reimbursementSummary,
      funds: {
        totalAvailableFundsPaise,
        totalReservedFundsPaise,
        accounts,
      },
      transfers,
      unifiedTransactions,
    };
  }

  /**
   * Section 4: Labour Financial Report across projects or for a selected project
   */
  async getLabourFinancialReport(filter: DateFilter, page = 1, pageSize = 50, selectedProjectId?: string) {
    const visibleIds = await this.getVisibleProjectIds();
    const pfLabour = this.buildProjectFilter("lpa.project_id", visibleIds, selectedProjectId);
    const pfProj = this.buildProjectFilter("p.id", visibleIds, selectedProjectId);

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }
    // 1. All assigned labourers in scope
    const labourersQuery = `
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
      JOIN labour_project_assignments lpa ON lpa.labour_id = l.id AND lpa.is_active = 1
      JOIN projects p ON p.id = lpa.project_id
      WHERE 1=1 ${pfLabour.clause}
      ORDER BY p.name ASC, l.name ASC
    `;

    const labourRows = await this.db.prepare(labourersQuery).bind(...pfLabour.params).all<any>();
    const allLabourers = labourRows.results ?? [];

    // 2. Attendance Earnings in period and lifetime
    const finesEnabled = await hasLabourFines(this.db);
    const settledWage = labourSettledWageSql(await hasLabourWageAllocations(this.db));
    const earningsQuery = `
      SELECT
        project_id AS projectId,
        labour_id AS labourId,
        COALESCE(SUM(${labourNetWageSql(finesEnabled, "project_labour_attendance")}), 0) AS totalEarnedWagesPaise,
        COALESCE(SUM(base_wage_paise), 0) AS totalBaseWagesPaise,
        COALESCE(SUM(overtime_wage_paise), 0) AS totalOvertimeWagesPaise,
        COUNT(id) AS attendanceDays
      FROM project_labour_attendance
      WHERE 1=1 ${this.buildProjectFilter("project_id", visibleIds, selectedProjectId).clause}
      GROUP BY project_id, labour_id
    `;
    const earningsRes = await this.db.prepare(earningsQuery).bind(...this.buildProjectFilter("project_id", visibleIds, selectedProjectId).params).all<any>();
    const earningsMap = new Map<string, any>();
    for (const row of earningsRes.results ?? []) {
      earningsMap.set(`${row.projectId}:${row.labourId}`, row);
    }

    // 3. Labour Payments and Settlements
    const settlementsQuery = `
      SELECT
        project_id AS projectId,
        labour_id AS labourId,
        COALESCE(SUM(${settledWage}), 0) AS totalSettledWagesPaise,
        COALESCE(SUM(amount_paise), 0) AS totalPaidCashPaise,
        COALESCE(SUM(advance_recovered_paise), 0) AS totalAdvanceDeductionsPaise,
        MAX(payment_date) AS lastPaymentDate
      FROM labour_payments
      WHERE 1=1 ${this.buildProjectFilter("project_id", visibleIds, selectedProjectId).clause}
      GROUP BY project_id, labour_id
    `;
    const settlementsRes = await this.db.prepare(settlementsQuery).bind(...this.buildProjectFilter("project_id", visibleIds, selectedProjectId).params).all<any>();
    const settlementsMap = new Map<string, any>();
    for (const row of settlementsRes.results ?? []) {
      settlementsMap.set(`${row.projectId}:${row.labourId}`, row);
    }

    // 4. Advances Outstanding
    const advancesQuery = `
      SELECT
        project_id AS projectId,
        labour_id AS labourId,
        COALESCE(SUM(original_amount_paise), 0) AS totalAdvancesIssuedPaise,
        COALESCE(SUM(recovered_amount_paise), 0) AS totalAdvancesRecoveredPaise,
        COALESCE(SUM(remaining_amount_paise), 0) AS outstandingAdvancePaise
      FROM labour_advances
      WHERE status != 'RECOVERED' ${this.buildProjectFilter("project_id", visibleIds, selectedProjectId).clause}
      GROUP BY project_id, labour_id
    `;
    const advancesRes = await this.db.prepare(advancesQuery).bind(...this.buildProjectFilter("project_id", visibleIds, selectedProjectId).params).all<any>();
    const advancesMap = new Map<string, any>();
    for (const row of advancesRes.results ?? []) {
      advancesMap.set(`${row.projectId}:${row.labourId}`, row);
    }

    let grandEarnedPaise = 0;
    let grandSettledPaise = 0;
    let grandPaidCashPaise = 0;
    let grandAdvanceOutstandingPaise = 0;
    let grandNetPayablePaise = 0;

    const items = allLabourers.map((l: any) => {
      const key = `${l.projectId}:${l.labourId}`;
      const e = earningsMap.get(key) || { totalEarnedWagesPaise: 0, totalBaseWagesPaise: 0, totalOvertimeWagesPaise: 0, attendanceDays: 0 };
      const s = settlementsMap.get(key) || { totalSettledWagesPaise: 0, totalPaidCashPaise: 0, totalAdvanceDeductionsPaise: 0, lastPaymentDate: null };
      const a = advancesMap.get(key) || { totalAdvancesIssuedPaise: 0, totalAdvancesRecoveredPaise: 0, outstandingAdvancePaise: 0 };

      const totalEarnedWagesPaise = Number(e.totalEarnedWagesPaise || 0);
      const totalSettledWagesPaise = Number(s.totalSettledWagesPaise || 0);
      const totalPaidCashPaise = Number(s.totalPaidCashPaise || 0);
      const totalAdvanceDeductionsPaise = Number(s.totalAdvanceDeductionsPaise || 0);
      const outstandingAdvancePaise = Number(a.outstandingAdvancePaise || 0);

      const unsettledWagesPaise = Math.max(0, totalEarnedWagesPaise - totalSettledWagesPaise);
      const netPayablePaise = Math.max(0, unsettledWagesPaise - outstandingAdvancePaise);

      grandEarnedPaise += totalEarnedWagesPaise;
      grandSettledPaise += totalSettledWagesPaise;
      grandPaidCashPaise += totalPaidCashPaise;
      grandAdvanceOutstandingPaise += outstandingAdvancePaise;
      grandNetPayablePaise += netPayablePaise;

      return {
        labourId: l.labourId,
        labourName: l.labourName,
        labourType: l.labourType,
        phoneNumber: l.phoneNumber,
        dailyWagePaise: Number(l.dailyWagePaise),
        overtimePercentage: Number(l.overtimePercentage),
        status: l.status,
        projectId: l.projectId,
        projectName: l.projectName,
        projectCode: l.projectCode,
        attendanceDays: Number(e.attendanceDays || 0),
        totalEarnedWagesPaise,
        totalBaseWagesPaise: Number(e.totalBaseWagesPaise || 0),
        totalOvertimeWagesPaise: Number(e.totalOvertimeWagesPaise || 0),
        totalSettledWagesPaise,
        totalPaidCashPaise,
        totalAdvanceDeductionsPaise,
        outstandingAdvancePaise,
        unsettledWagesPaise,
        netPayablePaise,
        lastPaymentDate: s.lastPaymentDate,
      };
    });

    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = items.slice(offset, offset + pageSize);

    return {
      summary: {
        totalLabourers: allLabourers.length,
        totalEarnedWagesPaise: grandEarnedPaise,
        totalPaidCashPaise: grandPaidCashPaise,
        totalSettledWagesPaise: grandSettledPaise,
        totalAdvancesOutstandingPaise: grandAdvanceOutstandingPaise,
        totalUnsettledWagesPaise: grandEarnedPaise - grandSettledPaise,
        totalNetPayablePaise: grandNetPayablePaise,
      },
      items: paginatedItems,
      total: items.length,
      page,
      pageSize,
      totalPages: Math.ceil(items.length / pageSize) || 1,
    };
  }

  /**
   * Section 5: Vendor Financial Report across projects or for a selected vendor/project
   */
  async getVendorFinancialReport(filter: DateFilter, page = 1, pageSize = 50, selectedProjectId?: string, selectedVendorId?: string) {
    const visibleIds = await this.getVisibleProjectIds();
    const pfExpenses = this.buildProjectFilter("e.project_id", visibleIds, selectedProjectId);

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }

    let vendorFilterClause = "";
    const vendorParams: unknown[] = [];
    if (selectedVendorId) {
      vendorFilterClause = "AND v.id = ?";
      vendorParams.push(selectedVendorId);
    }

    // 1. Vendor summary breakdown
    const vendorsQuery = `
      SELECT
        v.id AS vendorId,
        v.name AS vendorName,
        v.vendor_type AS vendorType,
        '' AS contactPerson,
        '' AS phone,
        '' AS email,
        v.is_active AS isActive,
        COALESCE(SUM(e.amount_paise), 0) AS totalIncurredPaise,
        COALESCE(SUM(e.amount_paid_paise), 0) AS totalPaidPaise,
        COALESCE(SUM(CASE WHEN e.payment_status != 'PAID' THEN (e.amount_paise - e.amount_paid_paise) ELSE 0 END), 0) AS outstandingLiabilitiesPaise,
        COUNT(e.id) AS totalBillsCount
      FROM vendors v
      LEFT JOIN expenses e ON e.vendor_id = v.id AND e.corrected_by_id IS NULL ${pfExpenses.clause}
      WHERE 1=1 ${vendorFilterClause}
      GROUP BY v.id
      ORDER BY outstandingLiabilitiesPaise DESC, totalIncurredPaise DESC
    `;

    const vendorRows = await this.db.prepare(vendorsQuery).bind(...pfExpenses.params, ...vendorParams).all<any>();
    const allVendors = (vendorRows.results ?? []).map((row: any) => ({
      vendorId: row.vendorId,
      vendorName: row.vendorName,
      vendorType: row.vendorType,
      contactPerson: row.contactPerson,
      phone: row.phone,
      email: row.email,
      isActive: Boolean(row.isActive),
      totalIncurredPaise: Number(row.totalIncurredPaise || 0),
      totalPaidPaise: Number(row.totalPaidPaise || 0),
      outstandingLiabilitiesPaise: Number(row.outstandingLiabilitiesPaise || 0),
      totalBillsCount: Number(row.totalBillsCount || 0),
    }));

    const totalIncurredSum = allVendors.reduce((acc, v) => acc + v.totalIncurredPaise, 0);
    const totalPaidSum = allVendors.reduce((acc, v) => acc + v.totalPaidPaise, 0);
    const totalLiabilitiesSum = allVendors.reduce((acc, v) => acc + v.outstandingLiabilitiesPaise, 0);

    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = allVendors.slice(offset, offset + pageSize);

    return {
      summary: {
        totalVendors: allVendors.length,
        totalIncurredPaise: totalIncurredSum,
        totalPaidPaise: totalPaidSum,
        totalOutstandingLiabilitiesPaise: totalLiabilitiesSum,
      },
      items: paginatedItems,
      total: allVendors.length,
      page,
      pageSize,
      totalPages: Math.ceil(allVendors.length / pageSize) || 1,
    };
  }

  /**
   * Section 6: Supervisor Personal Money & Reimbursements Report
   */
  async getSupervisorReimbursementsReport(filter: DateFilter, page = 1, pageSize = 50, selectedProjectId?: string) {
    const visibleIds = await this.getVisibleProjectIds();
    const pfClaim = this.buildProjectFilter("rc.project_id", visibleIds, selectedProjectId);

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }

    const claimsQuery = `
      SELECT
        rc.id,
        rc.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        rc.requester_user_id AS requesterUserId,
        COALESCE(u.display_name, 'Unknown Supervisor') AS supervisorName,
        rc.category,
        rc.description,
        rc.amount_paise AS amountPaise,
        rc.amount_reimbursed_paise AS amountReimbursedPaise,
        (rc.amount_paise - rc.amount_reimbursed_paise) AS remainingLiabilityPaise,
        rc.expense_date AS expenseDate,
        rc.status,
        rc.reimbursement_status AS reimbursementStatus,
        rc.review_remarks AS reviewRemarks,
        rc.created_at AS createdAt
      FROM reimbursement_claims rc
      LEFT JOIN projects p ON p.id = rc.project_id
      LEFT JOIN users u ON u.id = rc.requester_user_id
      WHERE rc.status != 'REJECTED' ${pfClaim.clause}
      ORDER BY rc.expense_date DESC, rc.created_at DESC
    `;

    const claimRows = await this.db.prepare(claimsQuery).bind(...pfClaim.params).all<any>();
    const allClaims = (claimRows.results ?? []).map((row: any) => ({
      id: row.id,
      projectId: row.projectId,
      projectName: row.projectName,
      projectCode: row.projectCode,
      requesterUserId: row.requesterUserId,
      supervisorName: row.supervisorName,
      category: row.category,
      description: row.description,
      amountPaise: Number(row.amountPaise || 0),
      amountReimbursedPaise: Number(row.amountReimbursedPaise || 0),
      remainingLiabilityPaise: Math.max(0, Number(row.remainingLiabilityPaise || 0)),
      expenseDate: row.expenseDate,
      status: row.status,
      reimbursementStatus: row.reimbursementStatus,
      reviewRemarks: row.reviewRemarks,
      createdAt: row.createdAt,
    }));

    const totalClaimedSum = allClaims.reduce((acc, c) => acc + c.amountPaise, 0);
    const totalReimbursedSum = allClaims.reduce((acc, c) => acc + c.amountReimbursedPaise, 0);
    const totalRemainingSum = allClaims.reduce((acc, c) => acc + c.remainingLiabilityPaise, 0);

    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = allClaims.slice(offset, offset + pageSize);

    return {
      summary: {
        totalClaimsCount: allClaims.length,
        totalClaimedPaise: totalClaimedSum,
        totalReimbursedPaise: totalReimbursedSum,
        totalOutstandingLiabilityPaise: totalRemainingSum,
      },
      items: paginatedItems,
      total: allClaims.length,
      page,
      pageSize,
      totalPages: Math.ceil(allClaims.length / pageSize) || 1,
    };
  }

  /**
   * Section 7: Fund Transfers Report
   */
  async getFundTransfersReport(filter: DateFilter, page = 1, pageSize = 50, selectedProjectId?: string) {
    const visibleIds = await this.getVisibleProjectIds();
    const pfTransfers = this.buildProjectFilter("ft.project_id", visibleIds, selectedProjectId);

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }

    const transfersQuery = `
      SELECT
        ft.id,
        ft.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        ft.from_account_id AS fromAccountId,
        faFrom.name AS fromAccountName,
        ft.to_account_id AS toAccountId,
        faTo.name AS toAccountName,
        ft.amount_paise AS amountPaise,
        ft.transfer_date AS transferDate,
        ft.payment_mode AS paymentMode,
        ft.reference,
        ft.notes,
        ft.transfer_type AS transferType,
        ft.status,
        uInit.display_name AS initiatedByName,
        uDec.display_name AS decidedByName,
        ft.created_at AS createdAt
      FROM fund_transfers ft
      LEFT JOIN projects p ON p.id = ft.project_id
      LEFT JOIN financial_accounts faFrom ON faFrom.id = ft.from_account_id
      LEFT JOIN financial_accounts faTo ON faTo.id = ft.to_account_id
      LEFT JOIN users uInit ON uInit.id = ft.initiated_by
      LEFT JOIN users uDec ON uDec.id = ft.decided_by
      WHERE 1=1 ${pfTransfers.clause}
      ORDER BY ft.transfer_date DESC, ft.created_at DESC
    `;

    const transferRows = await this.db.prepare(transfersQuery).bind(...pfTransfers.params).all<any>();
    const allTransfers = (transferRows.results ?? []).map((t: any) => ({
      id: t.id,
      projectId: t.projectId,
      projectName: t.projectName,
      projectCode: t.projectCode,
      fromAccountId: t.fromAccountId,
      fromAccountName: t.fromAccountName,
      toAccountId: t.toAccountId,
      toAccountName: t.toAccountName,
      amountPaise: Number(t.amountPaise),
      transferDate: t.transferDate,
      paymentMode: t.paymentMode,
      reference: t.reference,
      notes: t.notes,
      transferType: t.transferType,
      status: t.status,
      initiatedByName: t.initiatedByName,
      decidedByName: t.decidedByName,
      createdAt: t.createdAt,
    }));

    const confirmedTransfers = allTransfers.filter((t) => t.status === "CONFIRMED");
    const pendingTransfers = allTransfers.filter((t) => t.status === "PENDING_RECEIPT");

    const totalConfirmedPaise = confirmedTransfers.reduce((acc, t) => acc + t.amountPaise, 0);
    const totalPendingPaise = pendingTransfers.reduce((acc, t) => acc + t.amountPaise, 0);

    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = allTransfers.slice(offset, offset + pageSize);

    return {
      summary: {
        totalTransfersCount: allTransfers.length,
        totalConfirmedPaise,
        confirmedCount: confirmedTransfers.length,
        totalPendingPaise,
        pendingCount: pendingTransfers.length,
      },
      items: paginatedItems,
      total: allTransfers.length,
      page,
      pageSize,
      totalPages: Math.ceil(allTransfers.length / pageSize) || 1,
    };
  }

  /**
   * Section 8: Unified Ledger Reconciliation Report
   */
  async getLedgerReconciliationReport(filter?: DateFilter, selectedProjectId?: string) {
    const visibleIds = await this.getVisibleProjectIds();

    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }

    const pfLedger = this.buildProjectFilter("le.project_id", visibleIds, selectedProjectId);
    const pfAccounts = this.buildProjectFilter("fa.project_id", visibleIds, selectedProjectId);
    const pfPayments = this.buildProjectFilter("project_id", visibleIds, selectedProjectId);
    const pfExpenses = this.buildProjectFilter("project_id", visibleIds, selectedProjectId);
    const pfLabour = this.buildProjectFilter("project_id", visibleIds, selectedProjectId);
    const pfTransfers = this.buildProjectFilter("project_id", visibleIds, selectedProjectId);
    const pfClaim = this.buildProjectFilter("project_id", visibleIds, selectedProjectId);

    const receiptDates = filter ? "AND payment_date BETWEEN ? AND ?" : "";
    const receiptParams = filter ? [filter.startDate, filter.endDate] : [];
    const receiptsRow = await this.db.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS total FROM client_payment_submissions
      WHERE status = 'CONFIRMED' ${pfPayments.clause} ${receiptDates}
    `).bind(...pfPayments.params, ...receiptParams).first<{ total: number }>();
    const totalReceiptsPaise = Number(receiptsRow?.total ?? 0);

    const hasModuleReceipts = Boolean(filter) && await this.hasColumn("simple_payment_transactions", "payment_date");
    const ledgerClientRow = await this.db.prepare(`
      SELECT COALESCE(SUM(le.amount_paise), 0) AS total FROM ledger_entries le
      ${filter ? "LEFT JOIN client_payment_submissions cp ON cp.id = le.reference_id" : ""}
      ${hasModuleReceipts ? "LEFT JOIN simple_payment_transactions tx ON tx.id = le.reference_id AND le.reference_type = 'PAYMENT_MODULE'" : ""}
      WHERE le.transaction_type IN ('CLIENT_PAYMENT', 'CLIENT_COLLECTION') AND le.direction = 'CREDIT'
      ${pfLedger.clause}
      ${filter ? `AND COALESCE(cp.payment_date, ${hasModuleReceipts ? "tx.payment_date," : ""} date(le.created_at)) BETWEEN ? AND ?` : ""}
    `).bind(...pfLedger.params, ...receiptParams).first<{ total: number }>();
    const ledgerClientPaise = Number(ledgerClientRow?.total ?? 0);

    // 2. Internal Transfers Conservation (Debit must equal Credit in ledger)
    const transferDebitRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM ledger_entries le WHERE le.transaction_type = 'INTERNAL_TRANSFER' AND le.direction = 'DEBIT' ${pfLedger.clause}`,
    ).bind(...pfLedger.params).first<{ total: number }>();
    const transferDebitsPaise = Number(transferDebitRow?.total ?? 0);

    const transferCreditRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM ledger_entries le WHERE le.transaction_type = 'INTERNAL_TRANSFER' AND le.direction = 'CREDIT' ${pfLedger.clause}`,
    ).bind(...pfLedger.params).first<{ total: number }>();
    const transferCreditsPaise = Number(transferCreditRow?.total ?? 0);

    // 3. Labour Payments vs Ledger
    const labourPayRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM labour_payments WHERE funding_source <> 'SUPERVISOR_PERSONAL' ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const labourPaymentsPaise = Number(labourPayRow?.total ?? 0);

    const ledgerLabourRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM ledger_entries le WHERE le.transaction_type = 'LABOUR_PAYMENT' AND le.direction = 'DEBIT' ${pfLedger.clause}`,
    ).bind(...pfLedger.params).first<{ total: number }>();
    const ledgerLabourPaise = Number(ledgerLabourRow?.total ?? 0);

    // 4. Vendor Payments vs Ledger
    const vendorPayRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM vendor_payments WHERE funding_source != 'SUPERVISOR_PERSONAL' ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const vendorPaymentsPaise = Number(vendorPayRow?.total ?? 0);

    const ledgerVendorRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM ledger_entries le WHERE le.transaction_type = 'VENDOR_PAYMENT' AND le.direction = 'DEBIT' ${pfLedger.clause}`,
    ).bind(...pfLedger.params).first<{ total: number }>();
    const ledgerVendorPaise = Number(ledgerVendorRow?.total ?? 0);

    // 5. Supervisor Reimbursements vs Ledger
    const reimbPayRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM reimbursement_payments WHERE 1=1 ${this.buildProjectFilter("project_id", visibleIds, selectedProjectId).clause}`,
    ).bind(...this.buildProjectFilter("project_id", visibleIds, selectedProjectId).params).first<{ total: number }>();
    const reimbPaymentsPaise = Number(reimbPayRow?.total ?? 0);

    const ledgerReimbRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM ledger_entries le WHERE le.transaction_type = 'SUPERVISOR_REIMBURSEMENT' AND le.direction = 'DEBIT' ${pfLedger.clause}`,
    ).bind(...pfLedger.params).first<{ total: number }>();
    const ledgerReimbPaise = Number(ledgerReimbRow?.total ?? 0);

    // 6. Direct Site Expenses vs Ledger (Debits minus expense reversal credits)
    const directExpensesRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total FROM expenses WHERE settlement_type = 'SITE_FUNDS' AND payment_status = 'PAID' AND corrected_by_id IS NULL ${pfExpenses.clause}`,
    ).bind(...pfExpenses.params).first<{ total: number }>();
    const directExpensesPaise = Number(directExpensesRow?.total ?? 0);

    // Resolve expense attribution from the referenced expense. The stored ledger
    // project can identify historical custody, while account_id drives balances.
    const directLedgerProject = this.buildProjectFilter(
      "CASE WHEN e.id IS NOT NULL THEN e.project_id ELSE le.project_id END", visibleIds, selectedProjectId);
    const directExpenseJoin = "LEFT JOIN expenses e ON le.reference_type = 'EXPENSE' AND le.reference_id = e.id";
    const ledgerExpenseDebitsRow = await this.db.prepare(
      `SELECT COALESCE(SUM(le.amount_paise), 0) AS total FROM ledger_entries le ${directExpenseJoin} WHERE le.transaction_type IN ('SITE_EXPENSE', 'EXPENSE') AND le.direction = 'DEBIT' ${directLedgerProject.clause}`,
    ).bind(...directLedgerProject.params).first<{ total: number }>();
    const ledgerExpenseDebitsPaise = Number(ledgerExpenseDebitsRow?.total ?? 0);

    const ledgerExpenseReversalsRow = await this.db.prepare(
      `SELECT COALESCE(SUM(le.amount_paise), 0) AS total FROM ledger_entries le ${directExpenseJoin} WHERE le.transaction_type IN ('EXPENSE_REVERSAL', 'SITE_EXPENSE_REVERSAL') AND le.direction = 'CREDIT' ${directLedgerProject.clause}`,
    ).bind(...directLedgerProject.params).first<{ total: number }>();
    const ledgerExpenseReversalsPaise = Number(ledgerExpenseReversalsRow?.total ?? 0);
    const netLedgerDirectExpensesPaise = ledgerExpenseDebitsPaise - ledgerExpenseReversalsPaise;

    // 7. Account Balances vs Net Ledger Movements
    const accountRows = await this.db.prepare(`
      SELECT
        fa.id,
        fa.name,
        fa.holder_type AS holderType,
        COALESCE(e.full_name, 'Company/Project') AS holderName,
        p.name AS projectName,
        p.project_code AS projectCode,
        fa.available_paise AS availablePaise,
        fa.reserved_paise AS reservedPaise,
        COALESCE((SELECT SUM(amount_paise) FROM ledger_entries WHERE account_id = fa.id AND direction = 'CREDIT'), 0) AS totalCreditsPaise,
        COALESCE((SELECT SUM(amount_paise) FROM ledger_entries WHERE account_id = fa.id AND direction = 'DEBIT'), 0) AS totalDebitsPaise
      FROM financial_accounts fa
      LEFT JOIN projects p ON p.id = fa.project_id
      LEFT JOIN employees e ON e.id = fa.holder_employee_id
      WHERE 1=1 ${pfAccounts.clause}
      ORDER BY p.name ASC, fa.name ASC
    `).bind(...pfAccounts.params).all<any>();

    const accountReconciliations = (accountRows.results ?? []).map((a: any) => {
      const available = Number(a.availablePaise || 0);
      const reserved = Number(a.reservedPaise || 0);
      const credits = Number(a.totalCreditsPaise || 0);
      const debits = Number(a.totalDebitsPaise || 0);
      const netLedger = credits - debits;
      const accountTotal = available + reserved;
      const difference = accountTotal - netLedger;

      return {
        id: a.id,
        name: a.name,
        holderType: a.holderType,
        holderName: a.holderName,
        projectName: a.projectName,
        projectCode: a.projectCode,
        availablePaise: available,
        reservedPaise: reserved,
        totalBalancePaise: accountTotal,
        totalCreditsPaise: credits,
        totalDebitsPaise: debits,
        netLedgerPaise: netLedger,
        differencePaise: difference,
        isReconciled: difference === 0,
      };
    });

    const totalAvailableFundsPaise = accountReconciliations.reduce((acc, a) => acc + a.availablePaise, 0);
    const totalReservedFundsPaise = accountReconciliations.reduce((acc, a) => acc + a.reservedPaise, 0);
    const totalAccountBalancesPaise = totalAvailableFundsPaise + totalReservedFundsPaise;

    // 8. Labour wages mathematical equation: Earned = Settled + Unpaid
    const finesEnabled = await hasLabourFines(this.db);
    const settledWage = labourSettledWageSql(await hasLabourWageAllocations(this.db));
    const lEarnedRow = await this.db.prepare(
      `SELECT COALESCE(SUM(${labourNetWageSql(finesEnabled, "project_labour_attendance")}), 0) AS total FROM project_labour_attendance WHERE 1=1 ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const labourEarnedPaise = Number(lEarnedRow?.total ?? 0);

    const lSettledRow = await this.db.prepare(
      `SELECT COALESCE(SUM(${settledWage}), 0) AS total FROM labour_payments WHERE 1=1 ${pfLabour.clause}`,
    ).bind(...pfLabour.params).first<{ total: number }>();
    const labourSettledPaise = Number(lSettledRow?.total ?? 0);
    const unpaidLabourWagesPaise = Math.max(0, labourEarnedPaise - labourSettledPaise);

    // 9. Vendor mathematical equation: Incurred = Paid + Outstanding
    const vIncurredRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total, COALESCE(SUM(amount_paid_paise), 0) AS paid FROM expenses WHERE vendor_id IS NOT NULL AND corrected_by_id IS NULL ${pfExpenses.clause}`,
    ).bind(...pfExpenses.params).first<{ total: number; paid: number }>();
    const vendorIncurredPaise = Number(vIncurredRow?.total ?? 0);
    const vendorPaidPaise = Number(vIncurredRow?.paid ?? 0);
    const vendorLiabilitiesPaise = Math.max(0, vendorIncurredPaise - vendorPaidPaise);

    // 10. Reimbursement mathematical equation: Claimed = Reimbursed + Outstanding
    const rClaimRow = await this.db.prepare(
      `SELECT COALESCE(SUM(amount_paise), 0) AS total, COALESCE(SUM(amount_reimbursed_paise), 0) AS reimbursed FROM reimbursement_claims WHERE status != 'REJECTED' ${pfClaim.clause}`,
    ).bind(...pfClaim.params).first<{ total: number; reimbursed: number }>();
    const reimbClaimedPaise = Number(rClaimRow?.total ?? 0);
    const reimbReimbursedPaise = Number(rClaimRow?.reimbursed ?? 0);
    const reimbOutstandingPaise = Math.max(0, reimbClaimedPaise - reimbReimbursedPaise);

    // Build the systematic check array
    const checks = [
      {
        checkKey: "RECEIPTS_LEDGER",
        name: "Client Receipts vs Ledger Credits",
        expectedPaise: totalReceiptsPaise,
        actualPaise: ledgerClientPaise,
        differencePaise: Math.abs(totalReceiptsPaise - ledgerClientPaise),
        status: totalReceiptsPaise === ledgerClientPaise ? "PASS" : "FAIL",
        notes: "Every confirmed client payment must correspond to an equal CREDIT in the general ledger.",
      },
      {
        checkKey: "TRANSFERS_CONSERVATION",
        name: "Internal Transfers Conservation",
        expectedPaise: transferDebitsPaise,
        actualPaise: transferCreditsPaise,
        differencePaise: Math.abs(transferDebitsPaise - transferCreditsPaise),
        status: transferDebitsPaise === transferCreditsPaise ? "PASS" : "FAIL",
        notes: "Internal transfers between accounts must conserve money (total outgoing debits equal total incoming credits).",
      },
      {
        checkKey: "LABOUR_DISBURSEMENTS",
        name: "Labour Payments vs Ledger Debits",
        expectedPaise: labourPaymentsPaise,
        actualPaise: ledgerLabourPaise,
        differencePaise: Math.abs(labourPaymentsPaise - ledgerLabourPaise),
        status: labourPaymentsPaise === ledgerLabourPaise ? "PASS" : "FAIL",
        notes: "Every cash labour wage payment must correspond to an equal DEBIT from the source account in the ledger.",
      },
      {
        checkKey: "VENDOR_DISBURSEMENTS",
        name: "Vendor Payments vs Ledger Debits",
        expectedPaise: vendorPaymentsPaise,
        actualPaise: ledgerVendorPaise,
        differencePaise: Math.abs(vendorPaymentsPaise - ledgerVendorPaise),
        status: vendorPaymentsPaise === ledgerVendorPaise ? "PASS" : "FAIL",
        notes: "Every vendor payment disbursed from company/project accounts must correspond to an equal DEBIT in the ledger.",
      },
      {
        checkKey: "REIMBURSEMENT_DISBURSEMENTS",
        name: "Supervisor Reimbursements vs Ledger Debits",
        expectedPaise: reimbPaymentsPaise,
        actualPaise: ledgerReimbPaise,
        differencePaise: Math.abs(reimbPaymentsPaise - ledgerReimbPaise),
        status: reimbPaymentsPaise === ledgerReimbPaise ? "PASS" : "FAIL",
        notes: "Every supervisor reimbursement cash payout must correspond to an equal DEBIT in the ledger.",
      },
      {
        checkKey: "DIRECT_EXPENSES_DISBURSEMENTS",
        name: "Site Fund Expenses vs Net Ledger Debits",
        expectedPaise: directExpensesPaise,
        actualPaise: netLedgerDirectExpensesPaise,
        differencePaise: Math.abs(directExpensesPaise - netLedgerDirectExpensesPaise),
        status: directExpensesPaise === netLedgerDirectExpensesPaise ? "PASS" : "FAIL",
        notes: "All direct site expenses paid from accounts must equal net ledger expense debits (less reversals).",
      },
      {
        checkKey: "LABOUR_EQUATION",
        name: "Labour Wage Accrual Conservation",
        expectedPaise: labourEarnedPaise,
        actualPaise: labourSettledPaise + unpaidLabourWagesPaise,
        differencePaise: Math.abs(labourEarnedPaise - (labourSettledPaise + unpaidLabourWagesPaise)),
        status: labourEarnedPaise === (labourSettledPaise + unpaidLabourWagesPaise) ? "PASS" : "FAIL",
        notes: "Total attendance wages earned must equal total wages settled plus total unpaid accrued wages.",
      },
      {
        checkKey: "VENDOR_EQUATION",
        name: "Vendor Liabilities Conservation",
        expectedPaise: vendorIncurredPaise,
        actualPaise: vendorPaidPaise + vendorLiabilitiesPaise,
        differencePaise: Math.abs(vendorIncurredPaise - (vendorPaidPaise + vendorLiabilitiesPaise)),
        status: vendorIncurredPaise === (vendorPaidPaise + vendorLiabilitiesPaise) ? "PASS" : "FAIL",
        notes: "Total vendor bills incurred must equal total vendor payments disbursed plus outstanding payables.",
      },
      {
        checkKey: "REIMBURSEMENT_EQUATION",
        name: "Supervisor Reimbursement Conservation",
        expectedPaise: reimbClaimedPaise,
        actualPaise: reimbReimbursedPaise + reimbOutstandingPaise,
        differencePaise: Math.abs(reimbClaimedPaise - (reimbReimbursedPaise + reimbOutstandingPaise)),
        status: reimbClaimedPaise === (reimbReimbursedPaise + reimbOutstandingPaise) ? "PASS" : "FAIL",
        notes: "Total personal money claims must equal total reimbursements paid plus remaining reimbursement liability.",
      },
    ];

    const allPassed = checks.every((c) => c.status === "PASS");

    return {
      isReconciled: allPassed,
      summary: {
        totalReceivedPaise: totalReceiptsPaise,
        totalActualCashPaidPaise: directExpensesPaise + labourPaymentsPaise + vendorPaymentsPaise + reimbPaymentsPaise,
        totalAvailableFundsPaise,
        totalReservedFundsPaise,
        totalAccountBalancesPaise,
        totalLiabilitiesPaise: unpaidLabourWagesPaise + vendorLiabilitiesPaise + reimbOutstandingPaise,
        checksPassedCount: checks.filter((c) => c.status === "PASS").length,
        checksTotalCount: checks.length,
      },
      checks,
      accountReconciliations,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Project Expense Report - List of authorized projects with total expenses
   */
  async getProjectExpenseReportProjects(features?: readonly PlanFeature[]) {
    const visibleIds = await this.getVisibleProjectIds();
    let whereClause = "";
    const params: unknown[] = [];

    if (visibleIds !== null) {
      if (visibleIds.length === 0) {
        return [];
      }
      whereClause = `WHERE p.id IN (${visibleIds.map(() => "?").join(",")})`;
      params.push(...visibleIds);
    }

    const projectsRes = await this.db.prepare(`
      SELECT
        p.id,
        p.project_code AS projectCode,
        p.name,
        p.status,
        p.agreed_value_paise AS agreedValuePaise,
        p.expected_start_date AS startDate,
        p.expected_completion_date AS endDate,
        COALESCE(c.full_name, 'No Client Assigned') AS clientName
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      ${whereClause}
      ORDER BY p.name ASC
    `).bind(...params).all<any>();

    const projectList = projectsRes.results ?? [];
    if (projectList.length === 0) {
      return [];
    }

    if (await expenseReportingAvailable(this.db)) {
      const unified = await createExpenseReport(this.db,calculateDateRange("ALL_TIME"),
        expenseReportScope(this.user,projectList.map(project => project.id),features ?? ["labour_management","payments"]));
      const rows = await unified.exportRows();
      const totals = new Map<string,{incurred:number;cash:number;labourEarned:number;labourSettled:number;labourOutstanding:number}>();
      for (const row of rows) {
        const id = row.projectId!;
        const total = totals.get(id) ?? {incurred:0,cash:0,labourEarned:0,labourSettled:0,labourOutstanding:0};
        total.incurred += row.incurredPaise;
        total.cash += row.cashPaise;
        if (row.category === "labour") {
          total.labourEarned += row.incurredPaise;
          total.labourSettled += row.settledPaise;
          total.labourOutstanding += row.outstandingPaise;
        }
        totals.set(id,total);
      }
      return projectList.map(project => {
        const total = totals.get(project.id);
        return {...project,totalExpensesPaise:total?.cash ?? 0,totalPaidExpensesPaise:total?.cash ?? 0,
          totalIncurredExpensesPaise:total?.incurred ?? 0,labourIncurredPaise:total?.labourEarned ?? 0,
          labourSettledPaise:total?.labourSettled ?? 0,labourOutstandingPaise:total?.labourOutstanding ?? 0};
      });
    }

    // Query recorded expenses per project
    const expenseTotals = await this.db.prepare(`
      SELECT
        project_id,
        COALESCE(SUM(amount_paise), 0) AS total_incurred,
        COALESCE(SUM(amount_paid_paise), 0) AS total_paid
      FROM expenses
      WHERE project_id IS NOT NULL AND corrected_by_id IS NULL
      GROUP BY project_id
    `).all<{ project_id: string; total_incurred: number; total_paid: number }>();

    const finesEnabled = await hasLabourFines(this.db);
    const settledWage = labourSettledWageSql(await hasLabourWageAllocations(this.db));
    const labourWageTotals = await this.db.prepare(`
      SELECT
        project_id,
        COALESCE(SUM(${labourNetWageSql(finesEnabled, "project_labour_attendance")}), 0) AS total_earned
      FROM project_labour_attendance
      GROUP BY project_id
    `).all<{ project_id: string; total_earned: number }>();

    const labourPaymentTotals = await this.db.prepare(`
      SELECT
        project_id,
        COALESCE(SUM(amount_paise), 0) AS total_paid,
        COALESCE(SUM(${settledWage}), 0) AS total_settled
      FROM labour_payments
      GROUP BY project_id
    `).all<{ project_id: string; total_paid: number; total_settled: number }>();

    const expenseMap = new Map<string, { incurred: number; paid: number }>();
    for (const row of expenseTotals.results ?? []) {
      expenseMap.set(row.project_id, {
        incurred: Number(row.total_incurred),
        paid: Number(row.total_paid),
      });
    }

    const labourWageMap = new Map<string, number>();
    for (const row of labourWageTotals.results ?? []) {
      labourWageMap.set(row.project_id, Number(row.total_earned));
    }

    const labourPaidMap = new Map<string, { paid: number; settled: number }>();
    for (const row of labourPaymentTotals.results ?? []) {
      labourPaidMap.set(row.project_id, {
        paid: Number(row.total_paid),
        settled: Number(row.total_settled),
      });
    }

    return projectList.map((p) => {
      const exp = expenseMap.get(p.id) ?? { incurred: 0, paid: 0 };
      const labourEarned = labourWageMap.get(p.id) ?? 0;
      const labourPaid = labourPaidMap.get(p.id)?.paid ?? 0;
      const labourSettled = labourPaidMap.get(p.id)?.settled ?? 0;

      const totalPaidExpensesPaise = exp.paid + labourPaid;
      const totalIncurredExpensesPaise = exp.incurred + labourEarned;

      return {
        id: p.id,
        projectCode: p.projectCode,
        name: p.name,
        status: p.status,
        clientName: p.clientName,
        agreedValuePaise: Number(p.agreedValuePaise ?? 0),
        startDate: p.startDate,
        endDate: p.endDate,
        totalExpensesPaise: totalPaidExpensesPaise,
        totalIncurredExpensesPaise,
        totalPaidExpensesPaise,
        labourIncurredPaise: labourEarned,
        labourSettledPaise: labourSettled,
        labourOutstandingPaise: Math.max(0, labourEarned - labourSettled),
      };
    });
  }

  /**
   * Project Expense Report - Specific Project Comprehensive Breakdown
   */
  async getProjectExpenseReport(projectId: string, filter: DateFilter, canReadPayroll = false, features?: readonly PlanFeature[]) {
    await this.assertProjectAccess(projectId);

    // 1. Fetch project info
    const project = await this.db.prepare(`
      SELECT
        p.id,
        p.project_code AS projectCode,
        p.name,
        p.status,
        p.agreed_value_paise AS agreedValuePaise,
        p.expected_start_date AS startDate,
        p.expected_completion_date AS endDate,
        COALESCE(c.full_name, 'No Client Assigned') AS clientName
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      WHERE p.id = ?
    `).bind(projectId).first<any>();

    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    }

    const isAllTime = !filter?.startDate || filter.startDate === "1970-01-01" || filter?.preset === "ALL_TIME";

    const unified = await expenseReportingAvailable(this.db)
      ? await createExpenseReport(this.db,{...filter, projectId},
        expenseReportScope(this.user,[projectId],features ?? ["labour_management","payments"]))
      : null;
    const unifiedRows = unified ? await unified.exportRows() : undefined;
    const unifiedExpenses = unifiedRows && new Map(unifiedRows.filter(row => row.source === "expense").map(row => [row.sourceId,row]));
    const unifiedLabour = unifiedRows?.filter(row => row.category === "labour");
    const legacySalaryRows = unifiedRows?.filter(row => row.legacy) ?? [];
    const legacySalaryPaise = legacySalaryRows.reduce((sum,row) => sum+row.incurredPaise,0);
    const projectExpenseSql = unifiedRows
      ? "WHERE e.project_id = ? AND e.corrected_by_id IS NULL AND e.expense_date BETWEEN ? AND ?"
      : "";

    // 2. Category 1: Employee Salary (Company-wide unallocated)
    const assignedEmployees = await this.db.prepare(`
      SELECT
        e.id,
        e.employee_code AS employeeCode,
        e.full_name AS fullName,
        e.designation,
        COALESCE(d.name, 'General') AS departmentName,
        pea.role AS projectRole,
        pea.assigned_at AS assignedAt
      FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      LEFT JOIN departments d ON d.id = e.department_id
      WHERE pea.project_id = ? AND pea.removed_at IS NULL
      ORDER BY e.full_name ASC
    `).bind(projectId).all<any>();

    const employeeList = assignedEmployees.results ?? [];
    const assignedEmployeeIds = employeeList.map((e) => e.id);

    let payrollEntries: any[] = [];
    let payrollTotalPaid = 0;
    let payrollOutstanding = 0;

    if (canReadPayroll && assignedEmployeeIds.length > 0) {
      const empPlaceholders = assignedEmployeeIds.map(() => "?").join(",");
      let payrollWhere = `WHERE pe.employee_id IN (${empPlaceholders}) AND pe.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')`;
      const payrollParams: unknown[] = [...assignedEmployeeIds];

      if (!isAllTime) {
        const startYear = parseInt(filter.startDate.slice(0, 4), 10);
        const startMonth = parseInt(filter.startDate.slice(5, 7), 10);
        const endYear = parseInt(filter.endDate.slice(0, 4), 10);
        const endMonth = parseInt(filter.endDate.slice(5, 7), 10);

        payrollWhere += ` AND ((pe.year > ? OR (pe.year = ? AND pe.month >= ?)) AND (pe.year < ? OR (pe.year = ? AND pe.month <= ?)))`;
        payrollParams.push(startYear, startYear, startMonth, endYear, endYear, endMonth);
      }

      try {
        const payrollRows = await this.db.prepare(`
          SELECT
            pe.id,
            pe.employee_id AS employeeId,
            e.full_name AS employeeName,
            e.employee_code AS employeeCode,
            COALESCE(d.name, 'General') AS departmentName,
            e.designation,
            pe.year,
            pe.month,
            pe.status,
            pe.monthly_gross_paise AS monthlyGrossPaise,
            pe.earned_gross_paise AS earnedGrossPaise,
            pe.total_deductions_paise AS totalDeductionsPaise,
            pe.net_payable_paise AS netPayablePaise,
            (SELECT COALESCE(SUM(pp.amount_paise), 0) FROM payroll_payments pp WHERE pp.payroll_entry_id = pe.id) AS paidAmountPaise,
            MAX(0, pe.net_payable_paise - (SELECT COALESCE(SUM(pp.amount_paise), 0)
              FROM payroll_payments pp WHERE pp.payroll_entry_id = pe.id)) AS balancePaise,
            (
              SELECT pp.payment_date
              FROM payroll_payments pp
              WHERE pp.payroll_entry_id = pe.id
              ORDER BY pp.payment_date DESC
              LIMIT 1
            ) AS paymentDate,
            (
              SELECT pp.payment_method
              FROM payroll_payments pp
              WHERE pp.payroll_entry_id = pe.id
              ORDER BY pp.payment_date DESC
              LIMIT 1
            ) AS paymentMethod,
            (
              SELECT pp.reference_number
              FROM payroll_payments pp
              WHERE pp.payroll_entry_id = pe.id
              ORDER BY pp.payment_date DESC
              LIMIT 1
            ) AS referenceNumber,
            (
              SELECT u.display_name
              FROM payroll_payments pp
              JOIN users u ON u.id = pp.recorded_by
              WHERE pp.payroll_entry_id = pe.id
              ORDER BY pp.payment_date DESC
              LIMIT 1
            ) AS recordedByName,
            (
              SELECT u.display_name
              FROM payroll_runs pr
              JOIN users u ON u.id = pr.approved_by
              WHERE pr.id = pe.payroll_run_id
            ) AS approvedByName
          FROM payroll_entries pe
          JOIN employees e ON e.id = pe.employee_id
          LEFT JOIN departments d ON d.id = e.department_id
          ${payrollWhere}
          ORDER BY pe.year DESC, pe.month DESC, e.full_name ASC
        `).bind(...payrollParams).all<any>();

        payrollEntries = (payrollRows.results ?? []).map((p) => {
          const paid = Number(p.paidAmountPaise ?? 0);
          const bal = Number(p.balancePaise ?? 0);
          payrollTotalPaid += paid;
          payrollOutstanding += bal;
          return {
            id: p.id,
            employeeId: p.employeeId,
            employeeName: p.employeeName,
            employeeCode: p.employeeCode,
            departmentName: p.departmentName,
            designation: p.designation,
            year: Number(p.year),
            month: Number(p.month),
            status: p.status,
            monthlyGrossPaise: Number(p.monthlyGrossPaise ?? 0),
            earnedGrossPaise: Number(p.earnedGrossPaise ?? 0),
            projectAllocatedPaise: 0,
            isUnallocated: true,
            totalDeductionsPaise: Number(p.totalDeductionsPaise ?? 0),
            netPayablePaise: Number(p.netPayablePaise ?? 0),
            paidAmountPaise: paid,
            balancePaise: bal,
            paymentDate: p.paymentDate || null,
            paymentMethod: p.paymentMethod || null,
            referenceNumber: p.referenceNumber || null,
            recordedByName: p.recordedByName || null,
            approvedByName: p.approvedByName || null,
          };
        });
      } catch (_err) {
        // Table not present or query failed
        payrollEntries = [];
      }
    }

    const salaryCategory = {
      totalAllocatedPaise: legacySalaryPaise,
      isUnallocated: legacySalaryRows.length === 0,
      unallocatedExplanation: "Current payroll is classified as a company expense. Legacy salary records retain their original project classification.",
      legacyTransactions:legacySalaryRows,
      employeeCount: employeeList.length,
      totalPaidPaise: payrollTotalPaid,
      outstandingPaise: payrollOutstanding,
      entries: payrollEntries,
      assignedStaff: employeeList.map((e) => ({
        id: e.id,
        code: e.employeeCode,
        name: e.fullName,
        designation: e.designation,
        department: e.departmentName,
        projectRole: e.projectRole,
        assignedAt: e.assignedAt,
        baseSalaryPaise: payrollEntries.find((entry) => entry.employeeId === e.id)?.monthlyGrossPaise ?? 0,
      })),
    };

    // 3. Category 2: Labour Wages
    let attWhere = "WHERE pla.project_id = ?";
    const attParams: unknown[] = [projectId];
    if (!isAllTime) {
      attWhere += " AND pla.attendance_date >= ? AND pla.attendance_date <= ?";
      attParams.push(filter.startDate, filter.endDate);
    }

    const finesEnabled = await hasLabourFines(this.db);
    const attendanceRows = await this.db.prepare(`
      SELECT
        pla.id,
        pla.labour_id AS labourId,
        l.name AS labourName,
        l.phone_number AS labourPhone,
        l.labour_type AS labourType,
        pla.attendance_date AS attendanceDate,
        pla.attendance_session AS attendanceSession,
        pla.daily_wage_paise_snapshot AS dailyWagePaise,
        pla.overtime_hours AS overtimeHours,
        pla.overtime_wage_paise AS overtimeWagePaise,
        ${labourNetWageSql(finesEnabled, "pla")} AS totalWagePaise,
        pla.notes,
        u.display_name AS recordedByName,
        pla.created_at AS createdAt
      FROM project_labour_attendance pla
      JOIN labours l ON l.id = pla.labour_id
      LEFT JOIN users u ON u.id = pla.recorded_by
      ${attWhere}
      ORDER BY pla.attendance_date DESC, pla.created_at DESC
    `).bind(...attParams).all<any>();

    let lpWhere = "WHERE lp.project_id = ?";
    const lpParams: unknown[] = [projectId];
    if (!isAllTime) {
      lpWhere += " AND lp.payment_date >= ? AND lp.payment_date <= ?";
      lpParams.push(filter.startDate, filter.endDate);
    }

    const paymentRows = await this.db.prepare(`
      SELECT
        lp.id,
        lp.labour_id AS labourId,
        l.name AS labourName,
        l.phone_number AS labourPhone,
        l.labour_type AS labourType,
        lp.amount_paise AS amountPaise,
        lp.wage_settlement_paise AS wageSettlementPaise,
        lp.advance_paise AS advancePaise,
        lp.advance_recovered_paise AS advanceRecoveredPaise,
        lp.payment_date AS paymentDate,
        lp.payment_mode AS paymentMode,
        lp.reference,
        lp.notes,
        lp.receipt_r2_key AS receiptR2Key,
        lp.receipt_file_name AS receiptFileName,
        u.display_name AS recordedByName,
        lp.created_at AS createdAt
      FROM labour_payments lp
      JOIN labours l ON l.id = lp.labour_id
      LEFT JOIN users u ON u.id = lp.recorded_by
      ${lpWhere}
      ORDER BY lp.payment_date DESC, lp.created_at DESC
    `).bind(...lpParams).all<any>();

    const attendanceRecords = (attendanceRows.results ?? []).map((r) => ({
      id: r.id,
      labourId: r.labourId,
      labourName: r.labourName,
      labourPhone: r.labourPhone || "",
      labourType: r.labourType || "TEMPORARY",
      attendanceDate: r.attendanceDate,
      attendanceSession: r.attendanceSession,
      dailyWagePaise: Number(r.dailyWagePaise ?? 0),
      overtimeHours: Number(r.overtimeHours ?? 0),
      overtimeWagePaise: Number(r.overtimeWagePaise ?? 0),
      totalWagePaise: Number(r.totalWagePaise ?? 0),
      notes: r.notes || "",
      recordedByName: r.recordedByName || null,
      createdAt: r.createdAt,
    }));

    const labourPaymentRecords = (paymentRows.results ?? []).map((r) => ({
      id: r.id,
      labourId: r.labourId,
      labourName: r.labourName,
      labourPhone: r.labourPhone || "",
      labourType: r.labourType || "TEMPORARY",
      amountPaise: Number(r.amountPaise ?? 0),
      wageSettlementPaise: Number(r.wageSettlementPaise ?? 0),
      advancePaise: Number(r.advancePaise ?? 0),
      advanceRecoveredPaise: Number(r.advanceRecoveredPaise ?? 0),
      paymentDate: r.paymentDate,
      paymentMode: r.paymentMode,
      reference: r.reference || "",
      notes: r.notes || "",
      receiptR2Key: r.receiptR2Key || null,
      receiptFileName: r.receiptFileName || null,
      recordedByName: r.recordedByName || null,
      createdAt: r.createdAt,
    }));

    const labourIdSet = new Set<string>();
    let totalEarnedWagesPaise = 0;
    for (const att of attendanceRecords) {
      labourIdSet.add(att.labourId);
      totalEarnedWagesPaise += att.totalWagePaise;
    }

    let totalSettledWagesPaise = 0;
    let totalPaidCashPaise = 0;
    for (const p of labourPaymentRecords) {
      labourIdSet.add(p.labourId);
      totalSettledWagesPaise += p.wageSettlementPaise;
      totalPaidCashPaise += p.amountPaise;
    }

    const unpaidWagesPaise = Math.max(0, totalEarnedWagesPaise - totalSettledWagesPaise);
    const labourTotal = (field: "incurredPaise" | "settledPaise" | "cashPaise" | "outstandingPaise", fallback: number) =>
      unifiedLabour?.reduce((sum,row) => sum+row[field],0) ?? fallback;

    const labourCategory = {
      totalEarnedWagesPaise: labourTotal("incurredPaise",totalEarnedWagesPaise),
      totalSettledWagesPaise: labourTotal("settledPaise",totalSettledWagesPaise),
      totalPaidCashPaise: labourTotal("cashPaise",totalPaidCashPaise),
      unpaidWagesPaise: labourTotal("outstandingPaise",unpaidWagesPaise),
      labourerCount: labourIdSet.size,
      holidayCount: attendanceRecords.filter(record => record.attendanceSession === "HOLIDAY").length,
      attendanceRecords,
      payments: labourPaymentRecords,
    };

    // 4. Category 3: Materials
    let matWhere = "WHERE e.project_id = ? AND (e.category IN ('MATERIAL', 'MATERIALS') OR et.code = 'MATERIAL') AND e.corrected_by_id IS NULL";
    const matParams: unknown[] = [projectId];
    if (unifiedRows) {
      matWhere = projectExpenseSql;
      matParams.push(filter.startDate,filter.endDate);
    } else if (!isAllTime) {
      matWhere += " AND e.expense_date >= ? AND e.expense_date <= ?";
      matParams.push(filter.startDate, filter.endDate);
    }

    const materialRows = await this.db.prepare(`
      SELECT
        e.id,
        e.expense_date AS expenseDate,
        e.description,
        e.category,
        COALESCE(et.name, 'Construction Materials') AS expenseTypeName,
        e.amount_paise AS amountPaise,
        e.amount_paid_paise AS amountPaidPaise,
        e.payment_status AS paymentStatus,
        e.settlement_type AS settlementType,
        COALESCE(v.name, e.payee_name, 'Unknown Vendor') AS vendorName,
        e.reference,
        e.receipt_r2_key AS receiptR2Key,
        e.receipt_file_name AS receiptFileName,
        u.display_name AS recordedByName,
        appr_u.display_name AS approvedByName,
        e.created_at AS createdAt
      FROM expenses e
      LEFT JOIN expense_types et ON et.id = e.expense_type_id
      LEFT JOIN vendors v ON v.id = e.vendor_id
      LEFT JOIN users u ON u.id = e.created_by
      LEFT JOIN reimbursement_claims rc ON rc.id = e.reimbursement_claim_id
      LEFT JOIN users appr_u ON appr_u.id = rc.reviewed_by
      ${matWhere}
      ORDER BY e.expense_date DESC, e.created_at DESC
    `).bind(...matParams).all<any>();

    let totalMaterialExpensesPaise = 0;
    let totalMaterialPaidPaise = 0;
    let totalMaterialOutstandingPaise = 0;

    const materialTransactions = (materialRows.results ?? [])
      .filter(row => !unifiedExpenses || unifiedExpenses.get(row.id)?.category === "purchase").map((m) => {
      const row = unifiedExpenses?.get(m.id);
      const amount = row?.incurredPaise ?? Number(m.amountPaise ?? 0);
      const paid = row?.settledPaise ?? Number(m.amountPaidPaise ?? 0);
      const balance = row?.outstandingPaise ?? Math.max(0, amount - paid);

      totalMaterialExpensesPaise += amount;
      totalMaterialPaidPaise += paid;
      totalMaterialOutstandingPaise += balance;

      return {
        id: m.id,
        expenseDate: m.expenseDate,
        description: m.description,
        category: m.category,
        expenseTypeName: m.expenseTypeName,
        amountPaise: amount,
        amountPaidPaise: paid,
        balancePaise: balance,
        paymentStatus: row ? balance === 0 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "UNPAID" : m.paymentStatus,
        settlementType: m.settlementType,
        vendorName: m.vendorName,
        reference: m.reference || "",
        receiptR2Key: m.receiptR2Key || null,
        receiptFileName: m.receiptFileName || null,
        recordedByName: m.recordedByName || null,
        approvedByName: m.approvedByName || null,
        createdAt: m.createdAt,
      };
    });

    const materialsCategory = {
      totalMaterialExpensesPaise,
      purchaseCount: materialTransactions.length,
      totalAmountPaidPaise: totalMaterialPaidPaise,
      outstandingAmountPaise: totalMaterialOutstandingPaise,
      transactions: materialTransactions,
    };

    // 5. Category 4: Other Expenses
    let otherWhere = "WHERE e.project_id = ? AND e.category NOT IN ('MATERIAL', 'MATERIALS', 'LABOUR') AND (et.code IS NULL OR et.code != 'MATERIAL') AND e.corrected_by_id IS NULL";
    const otherParams: unknown[] = [projectId];
    if (unifiedRows) {
      otherWhere = projectExpenseSql;
      otherParams.push(filter.startDate,filter.endDate);
    } else if (!isAllTime) {
      otherWhere += " AND e.expense_date >= ? AND e.expense_date <= ?";
      otherParams.push(filter.startDate, filter.endDate);
    }

    const otherRows = await this.db.prepare(`
      SELECT
        e.id,
        e.expense_date AS expenseDate,
        e.description,
        e.category,
        COALESCE(et.name, e.category) AS expenseTypeName,
        e.amount_paise AS amountPaise,
        e.amount_paid_paise AS amountPaidPaise,
        e.payment_status AS paymentStatus,
        e.settlement_type AS settlementType,
        COALESCE(v.name, e.payee_name, 'Unknown Payee') AS vendorName,
        e.reference,
        e.receipt_r2_key AS receiptR2Key,
        e.receipt_file_name AS receiptFileName,
        u.display_name AS recordedByName,
        appr_u.display_name AS approvedByName,
        e.created_at AS createdAt
      FROM expenses e
      LEFT JOIN expense_types et ON et.id = e.expense_type_id
      LEFT JOIN vendors v ON v.id = e.vendor_id
      LEFT JOIN users u ON u.id = e.created_by
      LEFT JOIN reimbursement_claims rc ON rc.id = e.reimbursement_claim_id
      LEFT JOIN users appr_u ON appr_u.id = rc.reviewed_by
      ${otherWhere}
      ORDER BY e.expense_date DESC, e.created_at DESC
    `).bind(...otherParams).all<any>();

    let totalOtherExpensesPaise = 0;
    let totalOtherPaidPaise = 0;
    let totalOtherOutstandingPaise = 0;
    const subcategoryMap = new Map<string, { category: string; label: string; amountPaise: number; paidPaise: number; transactionCount: number }>();

    const otherTransactions = (otherRows.results ?? []).filter(record => {
      if (!unifiedExpenses) return true;
      const row = unifiedExpenses.get(record.id);
      return row?.category === "other";
    }).map((o) => {
      const row = unifiedExpenses?.get(o.id);
      const amount = row?.incurredPaise ?? Number(o.amountPaise ?? 0);
      const paid = row?.settledPaise ?? Number(o.amountPaidPaise ?? 0);
      const balance = row?.outstandingPaise ?? Math.max(0, amount - paid);

      totalOtherExpensesPaise += amount;
      totalOtherPaidPaise += paid;
      totalOtherOutstandingPaise += balance;

      const catKey = row?.typeId ?? (o.category || "OTHER");
      const existingSub = subcategoryMap.get(catKey) ?? {
        category: catKey,
        label: row?.typeName ?? getCategoryDisplayName(catKey),
        amountPaise: 0,
        paidPaise: 0,
        transactionCount: 0,
      };
      existingSub.amountPaise += amount;
      existingSub.paidPaise += paid;
      existingSub.transactionCount += 1;
      subcategoryMap.set(catKey, existingSub);

      return {
        id: o.id,
        expenseDate: o.expenseDate,
        description: o.description,
        category: o.category,
        categoryLabel: getCategoryDisplayName(o.category),
        expenseTypeName: o.expenseTypeName,
        amountPaise: amount,
        amountPaidPaise: paid,
        balancePaise: balance,
        paymentStatus: row ? balance === 0 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "UNPAID" : o.paymentStatus,
        settlementType: o.settlementType,
        vendorName: o.vendorName,
        reference: o.reference || "",
        receiptR2Key: o.receiptR2Key || null,
        receiptFileName: o.receiptFileName || null,
        recordedByName: o.recordedByName || null,
        approvedByName: o.approvedByName || null,
        createdAt: o.createdAt,
      };
    });

    const subcategories = [...subcategoryMap.values()].sort((a, b) => b.amountPaise - a.amountPaise);

    const otherCategory = {
      totalOtherExpensesPaise,
      transactionCount: otherTransactions.length,
      totalAmountPaidPaise: totalOtherPaidPaise,
      outstandingAmountPaise: totalOtherOutstandingPaise,
      subcategories,
      transactions: otherTransactions,
    };

    // 6. Top Summary Strip
    const totalProjectExpensesPaise = unifiedRows?.reduce((sum,row) => sum+row.incurredPaise,0) ??
      totalMaterialExpensesPaise + totalOtherExpensesPaise + labourCategory.totalEarnedWagesPaise;
    const totalPaidExpensesPaise = unifiedRows?.reduce((sum,row) => sum+row.cashPaise,0) ??
      totalMaterialPaidPaise + totalOtherPaidPaise + totalPaidCashPaise;

    return {
      project: {
        id: project.id,
        projectCode: project.projectCode,
        name: project.name,
        status: project.status,
        agreedValuePaise: Number(project.agreedValuePaise ?? 0),
        startDate: project.startDate,
        endDate: project.endDate,
        clientName: project.clientName,
      },
      summary: {
        totalProjectExpensesPaise,
        totalPaidExpensesPaise,
        salaryExpensesPaise: legacySalaryPaise,
        totalSettledExpensesPaise:unifiedRows?.reduce((sum,row) => sum+row.settledPaise,0),
        totalOutstandingExpensesPaise:unifiedRows?.reduce((sum,row) => sum+row.outstandingPaise,0),
        labourWageExpensesPaise: labourCategory.totalEarnedWagesPaise,
        materialExpensesPaise: totalMaterialExpensesPaise,
        otherExpensesPaise: totalOtherExpensesPaise,
      },
      categories: {
        salary: salaryCategory,
        labour: labourCategory,
        materials: materialsCategory,
        other: otherCategory,
      },
      filter,
    };
  }

  /**
   * 1. Project Approval Report
   * Aggregates real approval records from stage_completion_submissions, approval_requests, and projects table.
   * Accurately notes missing/unconfigured dependencies instead of fabricating data.
   */
  async getProjectApprovalReport(
    filter: DateFilter,
    page = 1,
    pageSize = 50,
    selectedProjectId?: string,
    selectedStatus?: string,
    allowedFeatures?: readonly PlanFeature[],
  ) {
    const visibleIds = await this.getVisibleProjectIds();
    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }
    const permissionSchema = await this.db.prepare("SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name IN ('client_portal_permissions','project_client_permission_overrides')").first<{ count: number }>();
    const permissionTableCount = Number(permissionSchema?.count ?? 0);
    if (permissionTableCount === 1) throw new ApiError(503, "CLIENT_PERMISSION_SCHEMA_INCOMPLETE", "Client permission storage is incomplete");
    const stageApprovalSql = permissionTableCount === 2
      ? `COALESCE((SELECT o.enabled FROM project_client_permission_overrides o WHERE o.project_id=scs.project_id AND o.client_id=(SELECT client_id FROM project_clients WHERE project_id=scs.project_id AND is_primary=1 LIMIT 1) AND o.permission_key='stage_approval'),
            (SELECT d.enabled FROM client_portal_permissions d WHERE d.client_id=(SELECT client_id FROM project_clients WHERE project_id=scs.project_id AND is_primary=1 LIMIT 1) AND d.permission_key='stage_approval'),1)`
      : "1";
    const projectApprovalSql = permissionTableCount === 2
      ? `COALESCE((SELECT o.enabled FROM project_client_permission_overrides o WHERE o.project_id=p.id AND o.client_id=pc.client_id AND o.permission_key='project_approval'),
            (SELECT d.enabled FROM client_portal_permissions d WHERE d.client_id=pc.client_id AND d.permission_key='project_approval'),1)`
      : "1";

    const items: Array<{
      id: string;
      approvalType: "STAGE_COMPLETION" | "APPROVAL_REQUEST" | "PROJECT_CLIENT_APPROVAL";
      approvalTypeLabel: string;
      projectId: string;
      projectCode: string;
      projectName: string;
      stageName: string;
      subStageName: string | null;
      status: "PENDING" | "APPROVED" | "REDO_REQUIRED" | "RETURNED" | "REJECTED" | "CANCELLED";
      projectStageId?: string;
      submittedById?: string;
      assignedApproverId?: string | null;
      documentVersionId?: string | null;
      actualCompletionDate?: string | null;
      submittedBy: string;
      submittedAt: string;
      reviewerName: string | null;
      reviewedAt: string | null;
      remarks: string | null;
      reviewRemarks: string | null;
      redoResolved?: boolean;
      workflowStatus?: string | null;
      adminApproved?: boolean;
      clientApprovalRequired?: boolean;
      stageApprovalRequired?: boolean;
      agreedValuePaise?: number;
      approvedBy?: string | null;
      approvalMethod?: "CLIENT" | "ADMIN" | "ADMIN_ON_BEHALF_OF_CLIENT" | null;
    }> = [];

    const canIncludeStageCompletions = !allowedFeatures || allowedFeatures.includes("site_reviews");
    const canIncludeApprovalRequests = !allowedFeatures || allowedFeatures.includes("projects");
    const canIncludeProjectApprovals = !allowedFeatures || allowedFeatures.includes("projects");

    // 1. Stage Completion Submissions (Admin/Civil Engineer stage review workflow)
    if (canIncludeStageCompletions) {
      const pfStage = this.buildProjectFilter("scs.project_id", visibleIds, selectedProjectId);
      const stageRows = await this.db.prepare(`
        SELECT
          scs.id,
          scs.project_id AS projectId,
          scs.project_stage_id AS projectStageId,
          p.project_code AS projectCode,
          p.name AS projectName,
          ps.name_snapshot AS stageName,
          pss.name_snapshot AS subStageName,
          scs.status,
          scs.submitted_at AS submittedAt,
          scs.actual_completion_date AS actualCompletionDate,
          scs.submitted_by AS submittedById,
          scs.remarks,
          COALESCE(u_sub.display_name, 'Supervisor') AS submittedBy,
          u_rev.display_name AS reviewerName,
          scs.reviewed_at AS reviewedAt,
          COALESCE(scs.review_remarks, scs.return_reason) AS reviewRemarks
          ,CASE WHEN scs.status IN ('REDO_REQUIRED','RETURNED') AND EXISTS (
            SELECT 1 FROM stage_completion_submissions newer
            WHERE newer.project_stage_id = scs.project_stage_id
              AND COALESCE(newer.project_sub_stage_id, '') = COALESCE(scs.project_sub_stage_id, '')
              AND (newer.submitted_at > scs.submitted_at OR (newer.submitted_at = scs.submitted_at AND newer.id > scs.id))
          ) THEN 1 ELSE 0 END AS redoResolved
          ,${stageApprovalSql} AS stageApprovalRequired
        FROM stage_completion_submissions scs
        JOIN projects p ON p.id = scs.project_id
        JOIN project_stages ps ON ps.id = scs.project_stage_id
        LEFT JOIN project_sub_stages pss ON pss.id = scs.project_sub_stage_id
        LEFT JOIN users u_sub ON u_sub.id = scs.submitted_by
        LEFT JOIN users u_rev ON u_rev.id = scs.reviewed_by
        WHERE date(scs.submitted_at) >= ? AND date(scs.submitted_at) <= ?
        ${pfStage.clause}
      `).bind(filter.startDate, filter.endDate, ...pfStage.params).all<any>();

      for (const row of stageRows.results ?? []) {
        const normalizedStatus: "PENDING" | "APPROVED" | "REDO_REQUIRED" | "CANCELLED" =
          ["AWAITING_APPROVAL", "AWAITING_CLIENT_APPROVAL", "PENDING_REDO_REVIEW"].includes(row.status)
            ? "PENDING"
            : row.status === "APPROVED" ? "APPROVED" : row.status === "CANCELLED" ? "CANCELLED" : "REDO_REQUIRED";
        items.push({
          id: `stage-${row.id}`,
          approvalType: "STAGE_COMPLETION",
          approvalTypeLabel: "Stage Milestone",
          projectId: row.projectId,
          projectStageId: row.projectStageId,
          projectCode: row.projectCode,
          projectName: row.projectName,
          stageName: row.stageName,
          subStageName: row.subStageName || null,
          status: normalizedStatus,
          submittedBy: row.submittedBy,
          submittedById: row.submittedById,
          submittedAt: row.submittedAt,
          actualCompletionDate: row.actualCompletionDate || null,
          reviewerName: row.reviewerName || null,
          reviewedAt: row.reviewedAt || null,
          remarks: row.remarks || null,
          reviewRemarks: row.reviewRemarks || null,
          redoResolved: Boolean(row.redoResolved),
          workflowStatus: row.status,
          adminApproved: row.status === "AWAITING_CLIENT_APPROVAL",
          stageApprovalRequired: Boolean(row.stageApprovalRequired),
        });
      }
    }

    // 2. Approval Requests (Document / Drawing / Budget approvals)
    if (canIncludeApprovalRequests) {
      const pfApproval = this.buildProjectFilter("ar.project_id", visibleIds, selectedProjectId);
      const approvalRows = await this.db.prepare(`
        SELECT
          ar.id,
          ar.project_id AS projectId,
          p.project_code AS projectCode,
          p.name AS projectName,
          COALESCE(ar.type, 'Document Approval') AS stageName,
          ar.status,
          ar.requested_by AS submittedById,
          ar.assigned_approver_id AS assignedApproverId,
          ar.document_version_id AS documentVersionId,
          ar.created_at AS submittedAt,
          ar.notes AS remarks,
          COALESCE(u_req.display_name, 'Staff') AS submittedBy,
          COALESCE(u_dec.display_name, u_app.display_name) AS reviewerName,
          ar.decided_at AS reviewedAt,
          ar.decision_notes AS reviewRemarks
        FROM approval_requests ar
        JOIN projects p ON p.id = ar.project_id
        LEFT JOIN users u_req ON u_req.id = ar.requested_by
        LEFT JOIN users u_dec ON u_dec.id = ar.decided_by
        LEFT JOIN users u_app ON u_app.id = ar.assigned_approver_id
        WHERE date(ar.created_at) >= ? AND date(ar.created_at) <= ?
        ${pfApproval.clause}
      `).bind(filter.startDate, filter.endDate, ...pfApproval.params).all<any>();

      for (const row of approvalRows.results ?? []) {
        const normalizedStatus: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" =
          row.status === "PENDING"
            ? "PENDING"
            : row.status === "APPROVED"
              ? "APPROVED"
              : row.status === "CANCELLED"
                ? "CANCELLED"
                : "REJECTED";
        items.push({
          id: `request-${row.id}`,
          approvalType: "APPROVAL_REQUEST",
          approvalTypeLabel: "Document/Item Approval",
          projectId: row.projectId,
          projectCode: row.projectCode,
          projectName: row.projectName,
          stageName: row.stageName,
          subStageName: null,
          status: normalizedStatus,
          submittedBy: row.submittedBy,
          submittedById: row.submittedById,
          assignedApproverId: row.assignedApproverId || null,
          documentVersionId: row.documentVersionId || null,
          submittedAt: row.submittedAt,
          reviewerName: row.reviewerName || null,
          reviewedAt: row.reviewedAt || null,
          remarks: row.remarks || null,
          reviewRemarks: row.reviewRemarks || null,
        });
      }
    }

    // 3. Project-Level Client Approvals (Contract & Initial Activation)
    if (canIncludeProjectApprovals) {
      const pfProj = this.buildProjectFilter("p.id", visibleIds, selectedProjectId);
      const projectRows = await this.db.prepare(`
        SELECT
          p.id AS projectId,
          p.project_code AS projectCode,
          p.name AS projectName,
          p.status,
          p.created_by AS submittedById,
          p.created_at AS submittedAt,
          p.approved_at AS reviewedAt,
          p.agreed_value_paise AS agreedValuePaise,
          COALESCE(c.full_name, 'Client') AS reviewerName,
          (SELECT approver.display_name FROM activity_logs approval_log
           LEFT JOIN users approver ON approver.id=approval_log.actor_id
           WHERE approval_log.project_id=p.id AND approval_log.action_type='PROJECT_APPROVED'
           ORDER BY approval_log.created_at DESC LIMIT 1) AS approvedBy,
          (SELECT json_extract(approval_log.after_json, '$.approvalSource') FROM activity_logs approval_log
           WHERE approval_log.project_id=p.id AND approval_log.action_type='PROJECT_APPROVED'
           ORDER BY approval_log.created_at DESC LIMIT 1) AS approvalMethod
          ,EXISTS(SELECT 1 FROM activity_logs a WHERE a.project_id=p.id AND a.target_id=p.id AND a.action_type='PROJECT_ADMIN_APPROVED') AS adminApproved
          ,${projectApprovalSql} AS clientApprovalRequired
        FROM projects p
        LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
        LEFT JOIN clients c ON c.id = pc.client_id
        WHERE (p.status = 'AWAITING_CLIENT_APPROVAL' OR p.approved_at IS NOT NULL)
          AND (
            (date(p.created_at) >= ? AND date(p.created_at) <= ?)
            OR (p.approved_at IS NOT NULL AND date(p.approved_at) >= ? AND date(p.approved_at) <= ?)
          )
        ${pfProj.clause}
      `).bind(filter.startDate, filter.endDate, filter.startDate, filter.endDate, ...pfProj.params).all<any>();

      for (const row of projectRows.results ?? []) {
        const isApproved = Boolean(row.reviewedAt) || row.status === "ACTIVE" || row.status === "IN_PROGRESS" || row.status === "COMPLETED";
        items.push({
          id: `proj-${row.projectId}`,
          approvalType: "PROJECT_CLIENT_APPROVAL",
          approvalTypeLabel: "Client Project Agreement",
          projectId: row.projectId,
          projectCode: row.projectCode,
          projectName: row.projectName,
          stageName: "Project Agreement & Activation",
          subStageName: null,
          status: isApproved ? "APPROVED" : "PENDING",
          submittedBy: "Administration",
          submittedById: row.submittedById,
          submittedAt: row.submittedAt,
          reviewerName: row.reviewerName,
          reviewedAt: row.reviewedAt || null,
          remarks: `Contract Value: ₹${(Number(row.agreedValuePaise || 0) / 100).toLocaleString("en-IN")}`,
          reviewRemarks: isApproved ? "Client approved project agreement" : "Awaiting client digital approval",
          adminApproved: Boolean(row.adminApproved),
          clientApprovalRequired: Boolean(row.clientApprovalRequired),
          agreedValuePaise: Number(row.agreedValuePaise || 0),
          approvedBy: row.approvedBy || null,
          approvalMethod: row.approvalMethod || null,
        });
      }
    }

    // Filter by status if requested
    let filteredItems = items;
    if (selectedStatus && selectedStatus !== "ALL") {
      filteredItems = items.filter((i) => i.status === selectedStatus);
    }

    // Sort by submittedAt DESC
    filteredItems.sort((a, b) => (b.submittedAt > a.submittedAt ? 1 : -1));

    const totalRecords = filteredItems.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = filteredItems.slice(offset, offset + pageSize);

    const summary = {
      totalApprovals: items.length,
      approvedCount: items.filter((i) => i.status === "APPROVED").length,
      pendingCount: items.filter((i) => i.status === "PENDING").length,
      returnedCount: items.filter((i) => i.status === "RETURNED" || i.status === "REJECTED").length,
    };

    const missingDependencies = [
      {
        scope: "Stage-Level Client Approvals",
        status: "NOT_CONFIGURED",
        details: "Granular client approval per construction stage is not currently modeled in the database schema. Stage completion milestones are submitted by Site Supervisors and formally reviewed and approved by Civil Engineers and Admins via stage_completion_submissions. Client approvals are recorded at Project Contract level (projects.approved_at), Document level (approval_requests), and Gallery Image level (project_image_client_approvals).",
      },
    ];

    return {
      summary,
      items: paginatedItems,
      pagination: {
        page,
        pageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / pageSize) || 1,
      },
      missingDependencies,
      filter,
    };
  }

  /**
   * 2. Transaction Report
   * Income, outgoing payments, transfers, and complete transaction history.
   */
  async getTransactionsReport(
    filter: DateFilter,
    page = 1,
    pageSize = 50,
    selectedProjectId?: string,
    selectedType?: string,
  ) {
    const visibleIds = await this.getVisibleProjectIds();
    if (selectedProjectId) {
      await this.assertProjectAccess(selectedProjectId);
    }

    const pfTransfer = this.buildProjectFilter("ft.project_id", visibleIds, selectedProjectId);
    const cash = await this.cashRows(filter, selectedProjectId);
    const transactions = cash.map(row => ({
      ...row, direction: row.direction as typeof row.direction | "TRANSFER",
      transactionType: row.type, category: getCategoryDisplayName(row.category),
      flowType: (row.direction === "INFLOW" ? "INCOME" : row.direction === "FUNDING" ? "FUNDING" : "OUTGOING") as "INCOME" | "OUTGOING" | "FUNDING" | "TRANSFER",
      inflowPaise: row.direction === "INFLOW" ? row.amountPaise : 0,
      outflowPaise: row.direction === "OUTFLOW" ? row.amountPaise : 0,
      status: row.direction === "OUTFLOW" ? "PAID" : "CONFIRMED",
    }));

    // 6. Confirmed Internal Fund Transfers (Transfer)
    const transferRows = await this.db.prepare(`
      SELECT
        ft.id,
        ft.transfer_date AS date,
        ft.amount_paise AS amountPaise,
        COALESCE(ft.reference, ft.id) AS reference,
        COALESCE(ft.notes, 'Internal fund transfer') AS description,
        ft.status,
        p.id AS projectId,
        p.project_code AS projectCode,
        p.name AS projectName
      FROM fund_transfers ft
      LEFT JOIN projects p ON p.id = ft.project_id
      WHERE ft.status = 'CONFIRMED'
        AND date(ft.transfer_date) >= ? AND date(ft.transfer_date) <= ?
      ${pfTransfer.clause}
    `).bind(filter.startDate, filter.endDate, ...pfTransfer.params).all<any>();

    for (const row of transferRows.results ?? []) {
      const amt = Number(row.amountPaise || 0);
      transactions.push({
        id: `trn-${row.id}`,
        type: "FUND_TRANSFER", direction: "TRANSFER", counterparty: null, expenseId: null, paymentMode: null, createdAt: row.date, createdByName: null,
        flowType: "TRANSFER",
        transactionType: "FUND_TRANSFER",
        category: "Internal Transfer",
        date: row.date,
        amountPaise: amt,
        inflowPaise: 0,
        outflowPaise: 0,
        reference: row.reference,
        description: row.description,
        status: "CONFIRMED",
        projectId: row.projectId || null,
        projectCode: row.projectCode || null,
        projectName: row.projectName || "Account Transfer",
      });
    }

    // Filter by type if specified
    let filteredTransactions = transactions;
    if (selectedType && selectedType !== "ALL") {
      filteredTransactions = transactions.filter(
        (t) => t.flowType === selectedType || t.transactionType === selectedType
      );
    }

    // Sort by date DESC, then id DESC
    filteredTransactions.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : (b.id > a.id ? 1 : -1)));

    const totalIncomePaise = transactions.filter((t) => t.flowType === "INCOME").reduce((s, t) => s + t.amountPaise, 0);
    const totalOutgoingPaise = transactions.filter((t) => t.flowType === "OUTGOING").reduce((s, t) => s + t.amountPaise, 0);
    const totalTransfersPaise = transactions.filter((t) => t.flowType === "TRANSFER").reduce((s, t) => s + t.amountPaise, 0);
    const netCashFlowPaise = totalIncomePaise - totalOutgoingPaise;

    const summary = {
      totalIncomePaise,
      totalOutgoingPaise,
      totalTransfersPaise,
      companyFundingPaise: cash.filter(row => row.direction === "FUNDING").reduce((sum, row) => sum + row.amountPaise, 0),
      salaryAdvancesPaidPaise: cash.filter(row => row.type === "SALARY_ADVANCE").reduce((sum, row) => sum + row.amountPaise, 0),
      labourAdvancesPaidPaise: cash.filter(row => row.type === "LABOUR_ADVANCE" || row.category === "Labour Advances").reduce((sum, row) => sum + row.amountPaise, 0),
      netCashFlowPaise,
      transactionCount: transactions.length,
    };

    const totalRecords = filteredTransactions.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = filteredTransactions.slice(offset, offset + pageSize);

    return {
      summary,
      items: paginatedItems,
      pagination: {
        page,
        pageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / pageSize) || 1,
      },
      filter,
    };
  }

  /**
   * 5. Employee Report
   * Attendance, payroll, and employee-wise summaries.
   */
  async getEmployeeSummaryReport(
    filter: DateFilter,
    page = 1,
    pageSize = 50,
    selectedDepartmentId?: string,
    selectedEmployeeId?: string,
    canReadPayroll = false,
  ) {
    let whereClause = "WHERE 1=1";
    const params: unknown[] = [];

    if (selectedDepartmentId) {
      whereClause += " AND e.department_id = ?";
      params.push(selectedDepartmentId);
    }
    if (selectedEmployeeId) {
      whereClause += " AND e.id = ?";
      params.push(selectedEmployeeId);
    }

    const empRows = await this.db.prepare(`
      SELECT
        e.id,
        e.employee_code AS employeeCode,
        e.full_name AS fullName,
        e.designation,
        e.contact_number AS contactNumber,
        e.employment_status AS employmentStatus,
        CASE WHEN e.employment_status = 'ACTIVE' THEN 1 ELSE 0 END AS isActive,
        d.id AS departmentId,
        COALESCE(d.name, 'General') AS departmentName
      FROM employees e
      LEFT JOIN departments d ON d.id = e.department_id
      ${whereClause}
      ORDER BY e.full_name ASC
    `).bind(...params).all<any>();

    const employeesList = empRows.results ?? [];

    // Query attendance records for period
    const attendanceStats = await this.db.prepare(`
      SELECT
        employee_id,
        COUNT(CASE WHEN status IN ('PRESENT', 'HALF_DAY') THEN 1 END) AS present_days,
        COUNT(CASE WHEN status = 'HALF_DAY' THEN 1 END) AS half_days,
        COUNT(CASE WHEN status IN ('ABSENT', 'LEAVE', 'UNEXCUSED') THEN 1 END) AS absent_days,
        COALESCE(SUM(overtime_minutes), 0) AS total_overtime_minutes
      FROM employee_attendance_records
      WHERE date(attendance_date) >= ? AND date(attendance_date) <= ?
      GROUP BY employee_id
    `).bind(filter.startDate, filter.endDate).all<any>();

    const attMap = new Map<string, { presentDays: number; absentDays: number; totalHours: number }>();
    for (const r of attendanceStats.results ?? []) {
      const present = Number(r.present_days || 0);
      const half = Number(r.half_days || 0);
      const effectivePresent = present - (half * 0.5);
      const totalHours = Math.round(((effectivePresent * 8) + (Number(r.total_overtime_minutes || 0) / 60)) * 10) / 10;
      attMap.set(r.employee_id, {
        presentDays: effectivePresent,
        absentDays: Number(r.absent_days || 0),
        totalHours,
      });
    }

    // Query payroll entries (most recent or within period)
    const payrollRows = canReadPayroll ? await this.db.prepare(`
      SELECT
        pe.employee_id,
        pe.monthly_gross_paise AS grossSalaryPaise,
        pe.net_payable_paise AS netSalaryPaise,
        (SELECT COALESCE(SUM(p.amount_paise), 0) FROM payroll_payments p WHERE p.payroll_entry_id = pe.id) AS paidAmountPaise,
        pe.status AS payrollStatus
      FROM payroll_entries pe
      JOIN (
        SELECT employee_id, MAX(year * 100 + month) AS max_period
        FROM payroll_entries
        WHERE status IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')
          AND printf('%04d-%02d', year, month) BETWEEN ? AND ?
        GROUP BY employee_id
      ) latest ON latest.employee_id = pe.employee_id AND (pe.year * 100 + pe.month) = latest.max_period
    `).bind(filter.startDate.slice(0, 7), filter.endDate.slice(0, 7)).all<any>() : null;

    const payrollMap = new Map<string, { grossSalaryPaise: number; netSalaryPaise: number; paidAmountPaise: number; payrollStatus: string }>();
    for (const r of payrollRows?.results ?? []) {
      payrollMap.set(r.employee_id, {
        grossSalaryPaise: Number(r.grossSalaryPaise || 0),
        netSalaryPaise: Number(r.netSalaryPaise || 0),
        paidAmountPaise: Number(r.paidAmountPaise || 0),
        payrollStatus: r.payrollStatus,
      });
    }

    const items = employeesList.map((emp) => {
      const att = attMap.get(emp.id) || { presentDays: 0, absentDays: 0, totalHours: 0 };
      const pr = payrollMap.get(emp.id);
      return {
        id: emp.id,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        departmentId: emp.departmentId,
        departmentName: emp.departmentName,
        designation: emp.designation,
        contactNumber: emp.contactNumber,
        isActive: Boolean(emp.isActive),
        presentDays: att.presentDays,
        absentDays: att.absentDays,
        totalWorkingHours: att.totalHours,
        salaryPaise: pr?.grossSalaryPaise ?? null,
        grossSalaryPaise: pr?.grossSalaryPaise ?? null,
        netSalaryPaise: pr?.netSalaryPaise ?? null,
        paidSalaryPaise: pr ? pr.paidAmountPaise : 0,
        payrollStatus: pr ? pr.payrollStatus : "NOT_PROCESSED",
      };
    });

    const totalEmployees = items.length;
    const activeEmployees = items.filter((i) => i.isActive).length;
    const totalPresentDays = items.reduce((s, i) => s + i.presentDays, 0);
    const totalAbsentDays = items.reduce((s, i) => s + i.absentDays, 0);
    const totalAttendanceDays = totalPresentDays + totalAbsentDays;
    const averageAttendanceRate = totalAttendanceDays > 0 ? Math.round((totalPresentDays / totalAttendanceDays) * 1000) / 10 : 0;
    const totalPayrollDisbursedPaise = items.reduce((s, i) => s + (i.paidSalaryPaise || 0), 0);

    const summary = {
      totalEmployees,
      activeEmployees,
      totalPresentDays,
      totalAbsentDays,
      averageAttendanceRate,
      totalPayrollDisbursedPaise,
    };

    const totalRecords = items.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = items.slice(offset, offset + pageSize);

    return {
      summary,
      items: paginatedItems,
      pagination: {
        page,
        pageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / pageSize) || 1,
      },
      filter,
    };
  }

  /**
   * 6. Project Report
   * Project progress, stages, completion, and cost information.
   */
  async getProjectProgressReport(
    filter: DateFilter,
    page = 1,
    pageSize = 50,
    selectedStatus?: string,
  ) {
    const visibleIds = await this.getVisibleProjectIds();
    let whereClause = "WHERE 1=1";
    const params: unknown[] = [];

    if (visibleIds !== null) {
      if (visibleIds.length === 0) {
        return {
          summary: { totalProjects: 0, activeProjects: 0, completedProjects: 0, totalAgreedValuePaise: 0, totalExpensesIncurredPaise: 0 },
          items: [],
          pagination: { page, pageSize, totalRecords: 0, totalPages: 1 },
          filter,
        };
      }
      whereClause += ` AND p.id IN (${visibleIds.map(() => "?").join(",")})`;
      params.push(...visibleIds);
    }

    if (selectedStatus && selectedStatus !== "ALL") {
      whereClause += " AND p.status = ?";
      params.push(selectedStatus);
    }

    const projRows = await this.db.prepare(`
      SELECT
        p.id,
        p.project_code AS projectCode,
        p.name,
        p.status,
        p.agreed_value_paise AS agreedValuePaise,
        p.estimated_cost_paise AS estimatedCostPaise,
        p.expected_start_date AS startDate,
        p.expected_completion_date AS endDate,
        p.construction_completed_at AS constructionCompletedAt,
        p.completed_at AS completedAt,
        p.created_at AS createdAt,
        COALESCE(c.full_name, 'No Client Assigned') AS clientName
      FROM projects p
      LEFT JOIN project_clients pc ON pc.project_id = p.id AND pc.is_primary = 1
      LEFT JOIN clients c ON c.id = pc.client_id
      ${whereClause}
      ORDER BY p.name ASC
    `).bind(...params).all<any>();

    const projectList = projRows.results ?? [];

    // Stages count per project
    const stageCounts = await this.db.prepare(`
      SELECT
        project_id,
        COUNT(*) AS total_stages,
        COUNT(CASE WHEN status = 'COMPLETED' THEN 1 END) AS completed_stages,
        COUNT(CASE WHEN status = 'ACTIVE' THEN 1 END) AS active_stages
      FROM project_stages
      GROUP BY project_id
    `).all<any>();

    const stageMap = new Map<string, { totalStages: number; completedStages: number; activeStages: number }>();
    for (const r of stageCounts.results ?? []) {
      stageMap.set(r.project_id, {
        totalStages: Number(r.total_stages || 0),
        completedStages: Number(r.completed_stages || 0),
        activeStages: Number(r.active_stages || 0),
      });
    }

    // Incurred expenses per project
    const expenseTotals = await this.db.prepare(`
      SELECT
        project_id,
        COALESCE(SUM(amount_paise), 0) AS total_incurred
      FROM expenses
      WHERE project_id IS NOT NULL AND corrected_by_id IS NULL
      GROUP BY project_id
    `).all<any>();

    const expMap = new Map<string, number>();
    for (const r of expenseTotals.results ?? []) {
      expMap.set(r.project_id, Number(r.total_incurred || 0));
    }

    // Client payments per project
    const clientPayments = await this.db.prepare(`
      SELECT
        project_id,
        COALESCE(SUM(amount_paise), 0) AS total_received
      FROM client_payment_submissions
      WHERE status = 'CONFIRMED'
      GROUP BY project_id
    `).all<any>();

    const payMap = new Map<string, number>();
    for (const r of clientPayments.results ?? []) {
      payMap.set(r.project_id, Number(r.total_received || 0));
    }

    const items = projectList.map((p) => {
      const st = stageMap.get(p.id) || { totalStages: 0, completedStages: 0, activeStages: 0 };
      const expIncurred = expMap.get(p.id) || 0;
      const payReceived = payMap.get(p.id) || 0;
      const progressPercent = st.totalStages > 0
        ? Math.round((st.completedStages / st.totalStages) * 100)
        : (p.status === "COMPLETED" ? 100 : 0);

      return {
        id: p.id,
        projectCode: p.projectCode,
        name: p.name,
        clientName: p.clientName,
        status: p.status,
        totalStages: st.totalStages,
        completedStages: st.completedStages,
        activeStages: st.activeStages,
        progressPercent,
        agreedValuePaise: Number(p.agreedValuePaise || 0),
        estimatedCostPaise: p.estimatedCostPaise != null ? Number(p.estimatedCostPaise) : null,
        expensesIncurredPaise: expIncurred,
        paymentsReceivedPaise: payReceived,
        startDate: p.startDate || null,
        endDate: p.endDate || null,
        constructionCompletedAt: p.constructionCompletedAt || null,
        completedAt: p.completedAt || null,
        createdAt: p.createdAt,
      };
    });

    const totalProjects = items.length;
    const activeProjects = items.filter((p) => p.status === "ACTIVE" || p.status === "IN_PROGRESS").length;
    const completedProjects = items.filter((p) => p.status === "COMPLETED").length;
    const totalAgreedValuePaise = items.reduce((s, p) => s + p.agreedValuePaise, 0);
    const totalExpensesIncurredPaise = items.reduce((s, p) => s + p.expensesIncurredPaise, 0);

    const summary = {
      totalProjects,
      activeProjects,
      completedProjects,
      totalAgreedValuePaise,
      totalExpensesIncurredPaise,
    };

    const totalRecords = items.length;
    const offset = Math.max(0, (page - 1) * pageSize);
    const paginatedItems = items.slice(offset, offset + pageSize);

    return {
      summary,
      items: paginatedItems,
      pagination: {
        page,
        pageSize,
        totalRecords,
        totalPages: Math.ceil(totalRecords / pageSize) || 1,
      },
      filter,
    };
  }
}


