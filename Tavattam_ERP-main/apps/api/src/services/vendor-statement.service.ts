import { z } from "zod";
import { ApiError } from "../lib/http";
import { vendorBillPaidPaise, vendorPurchaseAccessScope, vendorPurchaseBillPredicate } from "./vendor-settlement.service";
import type { AuthUser } from "../types";

export const vendorStatementQuery = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  projectId: z.string().trim().min(1).max(128).default("ALL"),
}).refine(({ from, to }) => from <= to, { message: "Start date must be on or before end date." });

type StatementQuery = z.infer<typeof vendorStatementQuery>;
type StatementEntry = {
  id: string;
  date: string;
  projectName: string | null;
  kind: "OPENING" | "INVOICE" | "PAYMENT";
  particulars: string;
  notes: string | null;
  invoicePaise: number;
  paidPaise: number;
};

export async function getVendorStatement(db: D1Database, user: AuthUser, vendorId: string, query: StatementQuery) {
  const vendor = await db.prepare("SELECT id, name FROM vendors WHERE id = ?").bind(vendorId).first<{ id: string; name: string }>();
  if (!vendor) throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found.");

  const { sql: scope, params: scopeParams } = vendorPurchaseAccessScope(user, true);
  const scopedBills = `e.vendor_id = ? AND e.corrected_by_id IS NULL AND ${vendorPurchaseBillPredicate()} ${scope}`;
  const projectsResult = await db.prepare(`
    SELECT DISTINCT e.project_id AS id, COALESCE(p.name, 'Company Expense') AS name
    FROM expenses e LEFT JOIN projects p ON p.id = e.project_id
    WHERE ${scopedBills} ORDER BY name COLLATE NOCASE
  `).bind(vendorId, ...scopeParams).all<{ id: string | null; name: string }>();
  const projects = (projectsResult.results ?? []).map(project => ({ id: project.id ?? "COMPANY", name: project.name }));
  const projectId = query.projectId;
  if (projectId !== "ALL" && !projects.some(project => project.id === projectId)) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "This project is unavailable for the vendor statement.");
  }
  const projectFilter = projectId === "ALL" ? "" : projectId === "COMPANY" ? "AND e.project_id IS NULL" : "AND e.project_id = ?";
  const projectParams = projectId === "ALL" || projectId === "COMPANY" ? [] : [projectId];

  const entries = await db.prepare(`
    WITH bills AS (
      SELECT e.id, e.expense_date AS invoiceDate, p.name AS projectName, e.description, e.reference, e.created_at AS createdAt,
        e.amount_paise AS invoicePaise,
        ${vendorBillPaidPaise} AS recordedPaidPaise
      FROM expenses e LEFT JOIN projects p ON p.id = e.project_id
      WHERE ${scopedBills} ${projectFilter}
    ), payments AS (
      SELECT vp.id, vp.expense_id, vp.payment_date, vp.amount_paise, vp.payment_mode, vp.notes, vp.created_at
      FROM vendor_payments vp JOIN bills b ON b.id = vp.expense_id
    ), direct AS (
      SELECT b.*,
        MAX(0, b.recordedPaidPaise - COALESCE((SELECT SUM(amount_paise) FROM payments WHERE expense_id = b.id), 0)) AS paidDirectPaise
      FROM bills b
    ), transactions AS (
      SELECT 'invoice:' || id AS id, invoiceDate AS date, projectName, 'INVOICE' AS kind,
        COALESCE(NULLIF(description, ''), 'Purchase invoice') AS particulars,
        NULLIF(reference, '') AS notes, invoicePaise, 0 AS paidPaise, createdAt, 0 AS ordering
      FROM bills
      UNION ALL
      SELECT 'direct:' || id, invoiceDate, projectName, 'PAYMENT', 'Payment at purchase', NULL,
        0, paidDirectPaise, createdAt, 1
      FROM direct WHERE paidDirectPaise > 0
      UNION ALL
      SELECT 'payment:' || vp.id, vp.payment_date, b.projectName, 'PAYMENT',
        'Vendor payment · ' || REPLACE(vp.payment_mode, '_', ' '), NULLIF(vp.notes, ''),
        0, vp.amount_paise, vp.created_at, 1
      FROM payments vp JOIN bills b ON b.id = vp.expense_id
    )
    SELECT '' AS id, '' AS date, NULL AS projectName, 'OPENING' AS kind, '' AS particulars, NULL AS notes,
      COALESCE(SUM(invoicePaise), 0) AS invoicePaise, COALESCE(SUM(paidPaise), 0) AS paidPaise, '' AS createdAt, -1 AS ordering
    FROM transactions WHERE date < ?
    UNION ALL
    SELECT * FROM transactions WHERE date BETWEEN ? AND ?
    ORDER BY date, createdAt, ordering, id
  `).bind(vendorId, ...scopeParams, ...projectParams, query.from, query.from, query.to).all<StatementEntry>();

  const [opening, ...period] = entries.results ?? [];
  const openingPaise = opening ? opening.invoicePaise - opening.paidPaise : 0;
  let invoicedPaise = 0;
  let paidPaise = 0;
  const rows = period.map(({ id, date, projectName, kind, particulars, notes, invoicePaise, paidPaise: payment }) => {
    invoicedPaise += invoicePaise;
    paidPaise += payment;
    return { id, date, projectName: projectName ?? "Company Expense", kind, particulars, notes, invoicePaise, paidPaise: payment,
      balancePaise: openingPaise + invoicedPaise - paidPaise };
  });
  return { vendor, projects, openingPaise, invoicedPaise, paidPaise, closingPaise: openingPaise + invoicedPaise - paidPaise, rows };
}
