import type { PlanFeature } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import type { AuthUser } from "../types";
import { createExpenseReport, expenseReportScope } from "./expense-reporting.service";
import { FinancialReportsService, type DateFilter } from "./financial-reports.service";

type ProfitLossOptions = DateFilter & { projectId?: string };

/**
 * Read-only, cash-aware management summary. This deliberately does not call
 * anything "profit": the ERP does not yet have a revenue-recognition policy.
 */
export async function getProfitLossSummary(
  db: D1Database,
  user: Pick<AuthUser, "id" | "role" | "permissions" | "employeeId">,
  options: ProfitLossOptions,
  features: readonly PlanFeature[],
) {
  if (user.role === "CLIENT") throw new ApiError(403, "FINANCIAL_REPORTS_FORBIDDEN", "Clients cannot access internal financial reports.");
  const financial = new FinancialReportsService(db, user);
  const visible = await financial.getVisibleProjectIds();
  const projectId = options.projectId;
  if (projectId && projectId !== "company" && visible !== null && !visible.includes(projectId)) {
    throw new ApiError(403, "PROJECT_FORBIDDEN", "You do not have access to these financial records.");
  }
  const scope = expenseReportScope(user, visible, features);
  const report = await createExpenseReport(db, {
    startDate: options.startDate,
    endDate: options.endDate,
    projectId: projectId === "company" ? "company" : projectId,
  }, scope);
  const [summary, cash] = await Promise.all([
    report.summary(),
    financial.getCompanyCashFlowReport(options),
  ]);
  const projectScopeSql = visible === null ? "" : visible.length ? `AND p.id IN (${visible.map(() => "?").join(",")})` : "AND 1=0";
  const projectScopeParams: unknown[] = visible === null ? [] : visible;
  const eligibleProjects = await db.prepare(`
    SELECT p.id, p.name, COALESCE(p.agreed_value_paise,0) agreedValuePaise
    FROM projects p
    WHERE p.status IN ('APPROVED','ACTIVE') ${projectScopeSql}
    ORDER BY p.name, p.id
  `).bind(...projectScopeParams).all<{ id: string; name: string; agreedValuePaise: number }>();

  const collectionScope = visible === null ? "" : visible.length ? `AND cp.project_id IN (${visible.map(() => "?").join(",")})` : "AND 1=0";
  const collectionParams: unknown[] = [options.startDate, options.endDate, ...visible ?? []];
  const projectClause = projectId === "company" ? "AND cp.project_id IS NULL" : projectId ? "AND cp.project_id = ?" : "";
  if (projectId && projectId !== "company") collectionParams.push(projectId);
  const collections = await db.prepare(`
    SELECT cp.project_id projectId, COALESCE(SUM(cp.amount_paise),0) amountPaise
    FROM client_payment_submissions cp
    WHERE cp.status='CONFIRMED' AND cp.payment_date BETWEEN ? AND ? ${collectionScope} ${projectClause}
    GROUP BY cp.project_id
  `).bind(...collectionParams).all<{ projectId: string | null; amountPaise: number }>();
  const lifetimeCollectionParams: unknown[] = [...(visible === null ? [] : visible)];
  const lifetimeProjectClause = projectId && projectId !== "company" ? "AND cp.project_id = ?" : projectId === "company" ? "AND cp.project_id IS NULL" : "";
  if (projectId && projectId !== "company") lifetimeCollectionParams.push(projectId);
  const lifetimeCollections = await db.prepare(`
    SELECT cp.project_id projectId, COALESCE(SUM(cp.amount_paise),0) amountPaise
    FROM client_payment_submissions cp
    WHERE cp.status='CONFIRMED' ${collectionScope} ${lifetimeProjectClause}
    GROUP BY cp.project_id
  `).bind(...lifetimeCollectionParams).all<{ projectId: string | null; amountPaise: number }>();
  const collectionTotalPaise = collections.results.reduce((total, row) => total + Number(row.amountPaise || 0), 0);
  const fundingTable = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='company_wallet_fundings'").first();
  const ownFunds = projectId && projectId !== "company" || !fundingTable ? 0 : await db.prepare(`
    SELECT COALESCE(SUM(amount_paise),0) amountPaise FROM company_wallet_fundings
    WHERE funding_date BETWEEN ? AND ?
  `).bind(options.startDate, options.endDate).first<{ amountPaise: number }>().then(row => Number(row?.amountPaise || 0));
  const settledPaise = summary.totals.settledPaise;
  const operatingSurplusPaise = collectionTotalPaise - summary.totals.incurredPaise;
  const operatingPercentage = collectionTotalPaise > 0 ? operatingSurplusPaise / collectionTotalPaise * 100 : null;
  const expenseCategories = summary.categories.map(category => ({
    category: category.key,
    incurredPaise: category.incurredPaise,
    settledPaise: category.settledPaise,
    outstandingPaise: category.outstandingPaise,
  }));
  const [allRows, companyReport] = await Promise.all([
    report.exportRows(),
    projectId === "company" ? report : createExpenseReport(db, { startDate: options.startDate, endDate: options.endDate, projectId: "company" }, scope),
  ]);
  const companySummary = projectId === "company" ? summary : await companyReport.summary();
  const companyOverheadPaise = companySummary.totals.incurredPaise;
  const contractTotalPaise = eligibleProjects.results.reduce((total, project) => total + Number(project.agreedValuePaise || 0), 0);
  const projectRows = new Map<string, { incurredPaise: number; settledPaise: number; outstandingPaise: number; materialPaise: number; labourPaise: number; directPaise: number }>();
  for (const row of allRows) {
    if (!row.projectId) continue;
    const current = projectRows.get(row.projectId) ?? { incurredPaise: 0, settledPaise: 0, outstandingPaise: 0, materialPaise: 0, labourPaise: 0, directPaise: 0 };
    current.incurredPaise += row.incurredPaise;
    current.settledPaise += row.settledPaise;
    current.outstandingPaise += row.outstandingPaise;
    if (row.category === "purchase") current.materialPaise += row.incurredPaise;
    else if (row.category === "labour") current.labourPaise += row.incurredPaise;
    else current.directPaise += row.incurredPaise;
    projectRows.set(row.projectId, current);
  }
  const projectPerformance = eligibleProjects.results.map(project => {
    const costs = projectRows.get(project.id) ?? { incurredPaise: 0, settledPaise: 0, outstandingPaise: 0, materialPaise: 0, labourPaise: 0, directPaise: 0 };
    const receivedPaise = collections.results
      .filter(row => row.projectId === project.id)
      .reduce((total, row) => total + Number(row.amountPaise || 0), 0);
    const lifetimeReceivedPaise = lifetimeCollections.results.filter(row => row.projectId === project.id).reduce((total, row) => total + Number(row.amountPaise || 0), 0);
    const allocatedOverheadPaise = contractTotalPaise > 0 ? Math.round(companyOverheadPaise * Number(project.agreedValuePaise || 0) / contractTotalPaise) : 0;
    const totalIncurredCostPaise = costs.incurredPaise + allocatedOverheadPaise;
    const remainingMarginPaise = Number(project.agreedValuePaise || 0) - totalIncurredCostPaise;
    return { projectId: project.id, projectName: project.name, contractValuePaise: Number(project.agreedValuePaise || 0), materialPurchasesPaise: costs.materialPaise, labourWagesPaise: costs.labourPaise, directExpensesPaise: costs.directPaise, allocatedCompanyExpensePaise: allocatedOverheadPaise, totalIncurredCostPaise, remainingMarginPaise, remainingMarginPercentage: Number(project.agreedValuePaise || 0) > 0 ? remainingMarginPaise / Number(project.agreedValuePaise || 0) * 100 : null, collectionsPaise: receivedPaise, lifetimeCollectionsPaise: lifetimeReceivedPaise, outstandingClientCollectionsPaise: Math.max(0, Number(project.agreedValuePaise || 0) - lifetimeReceivedPaise), incurredPaise: costs.incurredPaise, settledPaise: costs.settledPaise, outstandingPaise: costs.outstandingPaise, collectionsOperatingSurplusPaise: receivedPaise - costs.incurredPaise, collectionsOperatingPercentage: receivedPaise > 0 ? (receivedPaise - costs.incurredPaise) / receivedPaise * 100 : null };
  }).filter(project => !projectId || projectId === "company" || project.projectId === projectId);
  const selectedCash = projectId && projectId !== "company" ? await financial.getProjectFinancialDetails(projectId, options) : null;
  const actualCashInflowsPaise = selectedCash?.cashFlow.periodReceivedPaise ?? cash.summary.totalReceivedPaise;
  const actualCashOutflowsPaise = selectedCash?.cashFlow.periodSpentPaise ?? cash.summary.totalSpentPaise;
  const selectedProject = projectPerformance.length === 1 && projectId && projectId !== "company" ? projectPerformance[0] : null;
  const projectTotals = projectPerformance.reduce((total, project) => ({
    contractValuePaise: total.contractValuePaise + project.contractValuePaise,
    materialPurchasesPaise: total.materialPurchasesPaise + project.materialPurchasesPaise,
    labourWagesPaise: total.labourWagesPaise + project.labourWagesPaise,
    directExpensesPaise: total.directExpensesPaise + project.directExpensesPaise,
    allocatedCompanyExpensePaise: total.allocatedCompanyExpensePaise + project.allocatedCompanyExpensePaise,
    totalIncurredCostPaise: total.totalIncurredCostPaise + project.totalIncurredCostPaise,
    remainingMarginPaise: total.remainingMarginPaise + project.remainingMarginPaise,
    outstandingClientCollectionsPaise: total.outstandingClientCollectionsPaise + project.outstandingClientCollectionsPaise,
  }), { contractValuePaise: 0, materialPurchasesPaise: 0, labourWagesPaise: 0, directExpensesPaise: 0, allocatedCompanyExpensePaise: 0, totalIncurredCostPaise: 0, remainingMarginPaise: 0, outstandingClientCollectionsPaise: 0 });
  const advisor = [
    (selectedProject ?? projectTotals).remainingMarginPaise < 0 ? "Review costs: incurred cost exceeds the contract value." : "Recorded costs remain within the contract value.",
    (selectedProject?.outstandingClientCollectionsPaise ?? projectTotals.outstandingClientCollectionsPaise) > 0 ? "Follow up on outstanding client collections before committing further spend." : "Client collections are fully covered for the recorded contract values.",
    summary.totals.outstandingPaise > 0 ? "Prioritize unpaid expense obligations in the next payment cycle." : "No outstanding expense obligations are recorded for this period.",
    actualCashInflowsPaise - actualCashOutflowsPaise < 0 ? "Cash movement is negative; review available funding before new commitments." : "Recorded cash movement is positive for this period.",
  ];
  return {
    period: { startDate: options.startDate, endDate: options.endDate, preset: options.preset ?? "THIS_MONTH" },
    scope: { projectId: projectId ?? null, companyWide: !projectId },
    summary: {
      clientCollectionsPaise: collectionTotalPaise,
      ownFundsPaise: ownFunds,
      directProjectIncurredCostsPaise: summary.projects.filter(row => row.key !== "company").reduce((n, row) => n + row.incurredPaise, 0),
      companyIncurredExpensesPaise: summary.projects.find(row => row.key === "company")?.incurredPaise ?? 0,
      settledExpensesPaise: settledPaise,
      outstandingExpensesPaise: summary.totals.outstandingPaise,
      collectionsOperatingSurplusPaise: operatingSurplusPaise,
      collectionsOperatingPercentage: operatingPercentage,
      actualCashInflowsPaise,
      actualCashOutflowsPaise,
      actualCashSurplusPaise: actualCashInflowsPaise - actualCashOutflowsPaise,
      contractValuePaise: selectedProject?.contractValuePaise ?? projectTotals.contractValuePaise,
      materialPurchasesPaise: selectedProject?.materialPurchasesPaise ?? projectTotals.materialPurchasesPaise,
      labourWagesPaise: selectedProject?.labourWagesPaise ?? projectTotals.labourWagesPaise,
      directExpensesPaise: selectedProject?.directExpensesPaise ?? projectTotals.directExpensesPaise,
      allocatedCompanyExpensePaise: selectedProject?.allocatedCompanyExpensePaise ?? projectTotals.allocatedCompanyExpensePaise,
      totalIncurredCostPaise: selectedProject?.totalIncurredCostPaise ?? projectTotals.totalIncurredCostPaise,
      remainingMarginPaise: selectedProject?.remainingMarginPaise ?? projectTotals.remainingMarginPaise,
      remainingMarginPercentage: (selectedProject?.contractValuePaise ?? projectTotals.contractValuePaise) > 0 ? (selectedProject?.remainingMarginPaise ?? projectTotals.remainingMarginPaise) / (selectedProject?.contractValuePaise ?? projectTotals.contractValuePaise) * 100 : null,
      outstandingClientCollectionsPaise: selectedProject?.outstandingClientCollectionsPaise ?? projectTotals.outstandingClientCollectionsPaise,
    },
    expenseCategories,
    projectPerformance,
    cashFlow: {
      clientCollectionsPaise: selectedCash?.cashFlow.periodReceivedPaise ?? cash.summary.totalReceivedPaise,
      ownFundsPaise: selectedProject ? null : cash.summary.companyFundingPaise,
      ownFundsAttribution: selectedProject ? "UNAVAILABLE" : "COMPANY",
      totalFundingPaise: selectedProject ? null : cash.summary.totalReceivedPaise + cash.summary.companyFundingPaise,
      spendingPaise: actualCashOutflowsPaise,
      remainingFundsPaise: selectedCash ? selectedCash.cashFlow.closingCashPositionPaise : cash.summary.netCashFlowPaise + cash.summary.companyFundingPaise,
      outstandingClientCollectionsPaise: selectedProject?.outstandingClientCollectionsPaise ?? projectTotals.outstandingClientCollectionsPaise,
      unpaidExpensesPaise: summary.totals.outstandingPaise,
      salaryAdvancesPaise: cash.summary.salaryAdvancesPaidPaise,
      movements: cash.movements,
    },
    projectCashFlow: selectedCash?.cashFlow ?? null,
    projects: eligibleProjects.results.map(project => ({ id: project.id, name: project.name })),
    businessAdvisor: advisor,
    limitations: [
      "Collections-based operating surplus is not accounting profit.",
      "Own funds are financing and are excluded from operating income.",
      "Company overhead is reported as company expense; no project allocation is inferred.",
      "Internal wallet transfers are excluded from expenses and operating income.",
    ],
  };
}
