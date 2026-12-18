import { getKolkataTodayIso, isOperationalExpenseCategory, type PlanFeature } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AuthUser } from "../types";
import { labourNetWageSql } from "./labour-fines.service";
import { finalizedPayrollSql } from "./payroll-reporting.service";
import { vendorPurchaseBillPredicate } from "./vendor-settlement.service";

export const expenseReportCategories = ["salary", "labour", "purchase", "other"] as const;
type ExpenseCategory = (typeof expenseReportCategories)[number];

type Amounts = {
  incurredPaise: number;
  cashPaise: number;
  offsetPaise: number;
  settledPaise: number;
  outstandingPaise: number;
};

export type ExpenseReportRow = Amounts & {
  id: string;
  sourceId: string;
  source: string;
  date: string;
  category: ExpenseCategory;
  typeId: string | null;
  typeName: string | null;
  projectId: string | null;
  projectName: string;
  party: string;
  particulars: string;
  reference: string | null;
  recordedBy: string | null;
  legacy: number;
};

type Settlement = {
  id: string;
  date: string;
  cashPaise: number;
  offsetPaise: number;
  method: string | null;
  reference: string | null;
  recordedBy: string | null;
  receipt: string | null;
};

type ReportFilter = {
  startDate: string;
  endDate: string;
  projectId?: string;
  category?: string;
  typeId?: string;
  status?: string;
  search?: string;
  recordId?: string;
};

type Scope = {
  projects: string[] | null;
  standard: boolean;
  payroll: boolean;
  labour: boolean;
  userId: string;
  employeeId?: string | null;
};

export function expenseReportScope(user: Pick<AuthUser,"id"|"role"> & {employeeId?: string | null; permissions?: readonly string[]},
  projects: string[] | null, features: readonly PlanFeature[]): Scope {
  const admin = isAdministrativeRole(user.role);
  return {
    userId:user.id,employeeId:user.employeeId,projects,
    standard:admin && features.includes("payments"),
    payroll:features.includes("payroll_management") && (user.role === "SUPER_ADMIN" || user.permissions?.includes("payroll.view") === true),
    labour:features.includes("labour_management") && (
      admin || Boolean(user.employeeId) || user.permissions?.includes("payments.create") === true ||
      user.permissions?.includes("labours.manage") === true
    ),
  };
}

const emptyAmounts = (): Amounts => ({
  incurredPaise: 0, cashPaise: 0, offsetPaise: 0, settledPaise: 0, outstandingPaise: 0,
});
function addAmounts(total: Amounts, row: Amounts) {
  total.incurredPaise += row.incurredPaise;
  total.cashPaise += row.cashPaise;
  total.offsetPaise += row.offsetPaise;
  total.settledPaise += row.settledPaise;
  total.outstandingPaise += row.outstandingPaise;
}

export async function expenseReportingAvailable(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM pragma_table_info('expenses') WHERE name='expense_type_id' AND EXISTS (SELECT 1 FROM sqlite_master WHERE name='labour_wage_settlement_allocations')").first());
}

export async function createExpenseReport(db: D1Database, filter: ReportFilter, scope: Scope) {
  if (filter.projectId === "company" && scope.projects !== null ||
      filter.projectId && filter.projectId !== "company" && scope.projects !== null && !scope.projects.includes(filter.projectId)) {
    throw new ApiError(403, "PROJECT_FORBIDDEN", "You do not have access to these financial records.");
  }
  const schema = await db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all<{name: string}>();
  const has = (name: string) => schema.results.some(row => row.name === name);
  const daily = scope.standard && scope.projects === null && has("standard_salary_daily_earnings");
  const payroll = scope.payroll && scope.projects === null && has("payroll_entries");
  const labour = scope.labour && has("project_labour_attendance");
  const reimbursements = has("reimbursement_payments") && has("reimbursement_claims");
  const asOf = [filter.endDate, getKolkataTodayIso()].sort()[0]!;
  const search = filter.search?.trim().slice(0,120).toLowerCase();
  const scopeSql = scope.projects === null ? "" : "AND o.projectId IN (SELECT value FROM json_each(?))";
  const projectsParam = scope.projects === null ? [] : [JSON.stringify(scope.projects)];
  const projectSql = filter.projectId === "company" ? "AND o.projectId IS NULL" : filter.projectId ? "AND o.projectId=?" : "";
  const projectParam = filter.projectId && filter.projectId !== "company" ? [filter.projectId] : [];
  const categorySql = [
    ...(!scope.labour ? ["AND o.category<>'labour'"] : []),
    ...(!scope.standard && !scope.payroll ? ["AND o.category<>'salary'"] : []),
    ...(filter.category ? ["AND o.category=?"] : []),
    ...(filter.typeId ? ["AND o.typeId=?"] : []),
    ...(filter.recordId ? ["AND o.id=?"] : []),
  ].join(" ");
  const categoryParams = [filter.category,filter.typeId,filter.recordId].filter((value): value is string => Boolean(value));

  // A source record contributes one obligation. Installments and offsets are aggregated only after identifying that obligation.
  const obligations = [`
    SELECT 'expense:'||e.id, e.id, 'expense', e.expense_date,
      CASE WHEN ${vendorPurchaseBillPredicate(true, true, has("employee_purchase_items"))} THEN 'purchase'
        ELSE 'other' END,
      et.id, COALESCE(et.name,e.category), e.project_id, COALESCE(v.name,NULLIF(TRIM(e.payee_name),''),'Unspecified'),
      e.description, e.reference, e.created_by, e.amount_paise, e.receipt_file_name, v.id
    FROM expenses e
    LEFT JOIN expense_types et ON et.id=e.expense_type_id
    LEFT JOIN vendors v ON v.id=e.vendor_id
    WHERE e.corrected_by_id IS NULL AND COALESCE(e.payment_type,'EXPENSE') IN ('EXPENSE','OTHER_MOVEMENT')
      AND UPPER(TRIM(e.category)) NOT IN ('EMPLOYEE ADVANCE','SALARY ADVANCE','LABOUR ADVANCE','FUND ALLOCATION','FUND TRANSFER','FUND RETURN')
      AND NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_id=e.id
        AND le.reference_type IN ('EMPLOYEE_PAYMENT','PAYROLL_PAYMENT','LABOUR_PAYMENT','VENDOR_PAYMENT','REIMBURSEMENT_PAYMENT'))
      ${["employee_payments","payroll_payments","labour_payments"].filter(has).map(table =>
        `AND NOT EXISTS (SELECT 1 FROM ${table} copy WHERE copy.id=e.id)`).join(" ")}
  `];
  const settlements = [{source:"expense",sql:`
    SELECT 'expense:'||e.id, 'direct:'||e.id, e.expense_date,
      e.amount_paid_paise - COALESCE((SELECT SUM(vp.amount_paise) FROM vendor_payments vp WHERE vp.expense_id=e.id),0),
      0, e.payment_method, e.reference, e.created_by, NULL
    FROM expenses e
    WHERE e.amount_paid_paise>0 AND (
      e.settlement_type='SITE_FUNDS' OR EXISTS (SELECT 1 FROM ledger_entries le WHERE le.reference_id=e.id
        AND le.direction='DEBIT' AND le.reference_type IN ('EXPENSE','MATERIAL_PURCHASE'))
    ) ${reimbursements ? `AND NOT EXISTS (SELECT 1 FROM reimbursement_claims rc
      WHERE rc.expense_id=e.id OR rc.id=e.reimbursement_claim_id)` : ""}
    UNION ALL
    SELECT 'expense:'||vp.expense_id, vp.id, vp.payment_date, vp.amount_paise, 0,
      vp.payment_mode, vp.reference, vp.recorded_by, vp.receipt_file_name FROM vendor_payments vp
  `}];
  if (reimbursements) settlements.push({source:"expense",sql:`
    SELECT 'expense:'||COALESCE(rc.expense_id,e.id), rp.id, rp.payment_date, rp.amount_paise, 0,
      rp.payment_mode, rp.reference, rp.recorded_by, rp.receipt_file_name
    FROM reimbursement_payments rp JOIN reimbursement_claims rc ON rc.id=rp.reimbursement_claim_id
    LEFT JOIN expenses e ON rc.expense_id IS NULL AND e.reimbursement_claim_id=rc.id AND e.corrected_by_id IS NULL
    WHERE rc.labour_payment_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM vendor_payments vp WHERE vp.expense_id=rc.expense_id
          AND vp.funding_source='SUPERVISOR_PERSONAL' AND rc.idempotency_key=vp.idempotency_key||'-claim'
      )
  `});
  if (labour) {
    obligations.push(`
      SELECT 'labour:'||a.id, a.id, 'labour', a.attendance_date, 'labour', NULL, NULL, a.project_id, l.name,
        l.name||' · '||CASE a.attendance_session WHEN 'FULL_DAY' THEN 'Present' WHEN 'HALF_DAY_MORNING' THEN 'First Half'
          WHEN 'HALF_DAY_AFTERNOON' THEN 'Second Half' ELSE replace(a.attendance_session,'_',' ') END,
        NULL, a.recorded_by, ${labourNetWageSql(has("labour_fine_amounts"),"a")}, NULL, a.labour_id
      FROM project_labour_attendance a JOIN labours l ON l.id=a.labour_id
    `);
    if (has("labour_wage_settlement_allocations")) settlements.push({source:"labour",sql:`
      SELECT 'labour:'||a.attendance_id, p.id, p.payment_date, a.cash_paise, a.advance_offset_paise,
        p.payment_mode, p.reference, p.recorded_by, p.receipt_file_name
      FROM labour_wage_settlement_allocations a JOIN labour_payments p ON p.id=a.payment_id
    `});
  }
  if (daily) {
    obligations.push(`
      SELECT 'salary:'||d.employee_id||':'||d.attendance_date, d.employee_id, 'salary', d.attendance_date, 'salary',
        NULL, NULL, NULL, e.full_name, e.full_name||' · Earned salary', NULL, a.updated_by, d.net_paise, NULL, e.id
      FROM standard_salary_daily_earnings d JOIN employees e ON e.id=d.employee_id
      JOIN standard_employee_attendance a ON a.employee_id=d.employee_id AND a.attendance_date=d.attendance_date
      UNION ALL
      SELECT 'salary-period:'||p.employee_id||':'||printf('%04d-%02d',p.salary_year,p.salary_month),
        p.employee_id, 'salary-period', date(printf('%04d-%02d-01',p.salary_year,p.salary_month),'+1 month','-1 day'),
        'salary', NULL, NULL, NULL, e.full_name, e.full_name||' · Recorded salary period', NULL, NULL, p.legacy_earned_paise, NULL, e.id
      FROM employee_salary_settlement_periods p JOIN employees e ON e.id=p.employee_id
      WHERE p.owner='STANDARD' AND p.legacy_standard=1 AND p.legacy_earned_paise IS NOT NULL
    `);
    settlements.push({source:"salary",sql:`
      SELECT 'salary:'||a.employee_id||':'||a.attendance_date, p.id, p.payment_date, a.cash_paise, a.advance_offset_paise,
        p.payment_mode, p.reference, p.recorded_by, NULL
      FROM standard_salary_daily_allocations a JOIN employee_payments p ON p.id=a.payment_id
      ${has("employee_salary_daily_allocations") && has("employee_salary_date_ownership") ? `
      UNION ALL
      SELECT 'salary:'||a.employee_id||':'||a.attendance_date,p.id,p.payment_date,a.cash_paise,a.advance_offset_paise,
        p.payment_mode,p.reference,p.recorded_by,NULL
      FROM employee_salary_daily_allocations a JOIN employee_payments p ON p.id=a.payment_id
      JOIN employee_salary_date_ownership d USING(employee_id,attendance_date) WHERE d.source='STANDARD'` : ""}
      UNION ALL
      SELECT 'salary-period:'||p.employee_id||':'||printf('%04d-%02d',p.salary_year,p.salary_month),
        p.id, p.payment_date, p.amount_paise, p.advance_recovered_paise, p.payment_mode,p.reference,p.recorded_by,NULL
      FROM employee_payments p
      WHERE p.payment_kind='SALARY' AND p.salary_year IS NOT NULL AND p.salary_month IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM standard_salary_daily_allocations a WHERE a.payment_id=p.id)
        ${has("employee_salary_daily_allocations") ? "AND NOT EXISTS (SELECT 1 FROM employee_salary_daily_allocations a WHERE a.payment_id=p.id)" : ""}
    `});
  }
  if (payroll) {
    obligations.push(`
      SELECT 'payroll:'||pe.id, pe.id, 'payroll', date(printf('%04d-%02d-01',pe.year,pe.month),'+1 month','-1 day'),
        'salary', NULL, NULL, NULL, e.full_name, e.full_name||' · Approved payroll', NULL, pr.approved_by,
        pe.net_payable_paise+pe.advance_recovery_paise, NULL, e.id
      FROM payroll_entries pe JOIN employees e ON e.id=pe.employee_id JOIN payroll_runs pr ON pr.id=pe.payroll_run_id WHERE ${finalizedPayrollSql}
    `);
    settlements.push({source:"payroll",sql:`
      SELECT 'payroll:'||p.payroll_entry_id, p.id, p.payment_date, p.amount_paise, p.advance_recovered_paise,
        p.payment_method,p.reference_number,p.recorded_by,NULL FROM payroll_payments p
    `});
  }

  type Breakdown = Amounts & {key: string; label: string};
  type Obligation = Omit<ExpenseReportRow,keyof Amounts> & {
    incurredPaise: number; actor: string | null; receipt: string | null; partyId: string | null;
  };
  type Movement = Settlement & {obligationId: string; actor: string | null};

  const readObligations = async () => {
    const queries = obligations.map(sql => db.prepare(`
      WITH obligations(id,sourceId,source,date,category,typeId,typeName,projectId,party,particulars,reference,actor,
        incurredPaise,receipt,partyId) AS (${sql})
      SELECT o.*,u.display_name recordedBy,COALESCE(p.name,'Company') projectName,0 legacy
      FROM obligations o LEFT JOIN projects p ON p.id=o.projectId LEFT JOIN users u ON u.id=o.actor
      WHERE o.date BETWEEN ? AND ? AND o.incurredPaise>0 ${scopeSql} ${projectSql} ${categorySql}
    `).bind(filter.startDate,filter.endDate,...projectsParam,...projectParam,...categoryParams));
    const results = await db.batch<Obligation>(queries);
    return results.flatMap(result => result.results).filter(row => !search || [
      row.particulars,row.party,row.typeName,row.projectName,row.reference,
    ].some(value => value?.toLowerCase().includes(search)));
  };

  let snapshot: Promise<{rows: ExpenseReportRow[]; obligations: Map<string,Obligation>; movements: Map<string,Settlement[]>}> | undefined;
  async function load() {
    if (!snapshot) snapshot = (async () => {
      const entries = await readObligations();
      const byId = new Map(entries.map(row => [row.id,row]));
      const byObligation = new Map<string,Settlement[]>();
      const settlementsBySource = new Map<string,string[]>();
      for (const row of entries) {
        const source = row.source === "salary-period" ? "salary" : row.source;
        const ids = settlementsBySource.get(source) ?? [];
        if (!settlementsBySource.has(source)) settlementsBySource.set(source,ids);
        ids.push(row.id);
      }

      const queries = [];
      for (const {source,sql} of settlements) {
        const ids = settlementsBySource.get(source) ?? [];
        // Bound the size of JSON parameters and keep settlement joins scoped to the displayed obligations.
        for (let offset=0; offset<ids.length; offset+=500) {
          queries.push(db.prepare(`
            WITH movements(obligationId,id,date,cashPaise,offsetPaise,method,reference,actor,receipt) AS (${sql})
            SELECT m.*,u.display_name recordedBy
            FROM movements m LEFT JOIN users u ON u.id=m.actor
            WHERE m.date<=? AND (m.cashPaise>0 OR m.offsetPaise>0)
              AND m.obligationId IN (SELECT value FROM json_each(?))
          `).bind(asOf,JSON.stringify(ids.slice(offset,offset+500))));
        }
      }
      const settledAmounts = new Map<string,Amounts>();
      for (let offset=0; offset<queries.length; offset+=50) {
        const results = await db.batch<Movement>(queries.slice(offset,offset+50));
        for (const movement of results.flatMap(result => result.results)) {
          const {obligationId,actor,receipt,...payment} = movement;
          const total = settledAmounts.get(obligationId) ?? emptyAmounts();
          total.cashPaise += payment.cashPaise;
          total.offsetPaise += payment.offsetPaise;
          settledAmounts.set(obligationId,total);
          const details = byObligation.get(obligationId) ?? [];
          details.push({...payment,receipt: scope.projects === null || actor === scope.userId ? receipt : null});
          byObligation.set(obligationId,details);
        }
      }
      const rows = entries.map(({actor: _actor,receipt: _receipt,partyId: _partyId,...row}) => {
        const {cashPaise,offsetPaise} = settledAmounts.get(row.id) ?? emptyAmounts();
        const settledPaise = cashPaise+offsetPaise;
        const typeName = row.category === "other" && isOperationalExpenseCategory(row.typeName) ? null : row.typeName;
        return {...row,typeName,cashPaise,offsetPaise,settledPaise,outstandingPaise: Math.max(0,row.incurredPaise-settledPaise)};
      }).filter(row => !filter.status ||
        (row.outstandingPaise === 0 ? "settled" : row.settledPaise > 0 ? "partial" : "unpaid") === filter.status);
      rows.sort((a,b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
      return {rows,obligations:byId,movements:byObligation};
    })();
    return snapshot;
  }

  const groupBy = (rows: ExpenseReportRow[], getGroup: (row: ExpenseReportRow) => {key:string;label:string}) => {
    const groups = new Map<string,Breakdown>();
    for (const row of rows) {
      const group = getGroup(row);
      const total = groups.get(group.key) ?? {...group,...emptyAmounts()};
      addAmounts(total,row);
      groups.set(group.key,total);
    }
    return [...groups.values()].sort((a,b) => b.incurredPaise-a.incurredPaise || a.label.localeCompare(b.label));
  };
  const byCategory = (row: ExpenseReportRow) => ({key:row.category,label:row.category});

  const report = {
    asOf,
    async paidLabourWages() {
      if (!scope.labour || !has("labour_payments") || filter.projectId === "company") return 0;
      // The card follows the payment date. Advance disbursements and offsets are separate from cash paid for wages.
      const row = await db.prepare(`
        SELECT COALESCE(SUM(MAX(0, MIN(p.amount_paise-p.advance_paise,
          p.wage_settlement_paise-p.advance_recovered_paise))),0) paidPaise
        FROM labour_payments p
        WHERE p.payment_date BETWEEN ? AND ? AND p.wage_settlement_paise>0
          ${scope.projects === null ? "" : "AND p.project_id IN (SELECT value FROM json_each(?))"}
          ${filter.projectId ? "AND p.project_id=?" : ""}
          AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.id=p.id AND e.corrected_by_id IS NOT NULL)
          AND NOT EXISTS (
            SELECT 1 FROM ledger_entries original JOIN ledger_entries reversal ON reversal.reversal_of_id=original.id
            WHERE original.reference_type='LABOUR_PAYMENT' AND original.reference_id=p.id
              AND original.direction='DEBIT' AND reversal.direction='CREDIT'
          )
      `).bind(filter.startDate,asOf,...projectsParam,...projectParam).first<{paidPaise: number}>();
      return row?.paidPaise ?? 0;
    },
    async summary() {
      const {rows} = await load();
      const totals = emptyAmounts();
      for (const row of rows) addAmounts(totals,row);
      const clientPayments = await db.prepare(`
        SELECT COALESCE(SUM(amount_paise), 0) totalReceivedPaise
        FROM client_payment_submissions
        WHERE status = 'CONFIRMED' AND payment_date BETWEEN ? AND ?
          ${scope.projects === null ? "" : "AND project_id IN (SELECT value FROM json_each(?))"}
          ${filter.projectId === "company" ? "AND 1=0" : filter.projectId ? "AND project_id=?" : ""}
      `).bind(filter.startDate,asOf,...projectsParam,...projectParam).first<{totalReceivedPaise: number}>();
      return { totals, categories: groupBy(rows,byCategory),
        projects: groupBy(rows,row => ({key:row.projectId ?? "company",label:row.projectName})),
        clientPayments: {
          totalReceivedPaise: clientPayments?.totalReceivedPaise ?? 0,
          balancePaise: (clientPayments?.totalReceivedPaise ?? 0) - totals.incurredPaise,
        } };
    },
    async options() {
      const projects = scope.projects === null
        ? db.prepare("SELECT id,name,agreed_value_paise agreedValuePaise FROM projects ORDER BY name,id")
        : db.prepare("SELECT id,name,agreed_value_paise agreedValuePaise FROM projects WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name,id").bind(JSON.stringify(scope.projects));
      const [projectRows,typeRows] = await db.batch<{id:string;name:string;code?:string;agreedValuePaise:number}>([
        projects, db.prepare("SELECT id,name,code FROM expense_types ORDER BY name,id"),
      ]);
      return { projects:projectRows!.results, types:typeRows!.results.filter(type => ![type.name,type.code].some(isOperationalExpenseCategory)), company:scope.projects === null,
        categories:expenseReportCategories.filter(category =>
          category === "salary" ? scope.standard || scope.payroll : category !== "labour" || scope.labour) };
    },
    async breakdown(by: "party" | "category") {
      const {rows,obligations} = await load();
      return groupBy(rows,by === "category" ? byCategory : row => row.category === "other"
        ? {key:row.typeId ?? row.typeName ?? "other",label:row.typeName ?? "Unspecified"}
        : {key:obligations.get(row.id)?.partyId ?? row.party,label:row.party});
    },
    async records(page: number,size: number) {
      const {rows} = await load();
      return {rows:rows.slice((page-1)*size,page*size),total:rows.length};
    },
    async exportRows() {
      return (await load()).rows;
    },
    async settlementReceipt(id: string,paymentId: string) {
      const {row,settlements} = await report.detail(id);
      const payment = settlements.find(item => item.id === paymentId && item.receipt);
      if (!payment) return null;
      if (row.source === "labour") {
        return db.prepare("SELECT receipt_r2_key AS key,receipt_file_name AS name FROM labour_payments WHERE id=?")
          .bind(paymentId).first<{key:string|null;name:string|null}>();
      }
      if (row.source !== "expense") return null;
      const bill = await db.prepare("SELECT receipt_r2_key AS key,receipt_file_name AS name FROM vendor_payments WHERE id=? AND expense_id=?")
        .bind(paymentId,row.sourceId).first<{key:string|null;name:string|null}>();
      if (bill) return bill;
      return reimbursements ? db.prepare(`
        SELECT rp.receipt_r2_key AS key,rp.receipt_file_name AS name
        FROM reimbursement_payments rp JOIN reimbursement_claims rc ON rc.id=rp.reimbursement_claim_id
        JOIN expenses e ON e.id=rc.expense_id OR (rc.expense_id IS NULL AND e.reimbursement_claim_id=rc.id)
        WHERE e.id=? AND rp.id=?
      `).bind(row.sourceId,paymentId).first<{key:string|null;name:string|null}>() : null;
    },
    async detail(id: string) {
      const {rows,obligations,movements} = await load();
      const row = rows.find(record => record.id === id);
      const entry = obligations.get(id);
      if (!row || !entry) throw new ApiError(404,"EXPENSE_NOT_FOUND","Expense record not found.");
      const canViewReceipt = entry.receipt && (scope.projects === null || entry.actor === scope.userId || (row.source === "expense" &&
        scope.employeeId && await db.prepare(`SELECT 1 FROM expenses e JOIN financial_accounts a ON a.id=e.account_id
          WHERE e.id=? AND a.holder_employee_id=?`).bind(row.sourceId,scope.employeeId).first()));
      const history = (movements.get(id) ?? []).sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      return {row,receipt:canViewReceipt ? entry.receipt : null,settlements:history};
    },
  };
  return report;
}
