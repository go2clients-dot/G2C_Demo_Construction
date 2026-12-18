import { Hono } from "hono";
import { hasWorkspaceModule, calculateDateRange, dateRangePresetSchema } from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { hasModulePermission } from "../middleware/auth";
import { FinancialReportsService } from "../services/financial-reports.service";
import type { AppBindings, AuthUser } from "../types";

type ReceiptSource = "CLIENT_PAYMENT" | "EXPENSE" | "LABOUR_PAYMENT" | "VENDOR_PAYMENT" | "REIMBURSEMENT_PAYMENT" | "REIMBURSEMENT_CLAIM" | "PAYMENT_PROOF";
type ReceiptRow = { sourceType: ReceiptSource; sourceId: string; projectId: string | null; projectName: string; transactionType: string; amountPaise: number; date: string; fileName: string; contentType: string; key: string };

export const galleryReceiptRoutes = new Hono<AppBindings>();

async function tableExists(db: D1Database, name: string) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(name).first());
}

function projectPredicate(alias: string, visible: string[] | null, projectId: string) {
  if (projectId === "company") return { sql: `AND ${alias}.project_id IS NULL`, params: [] as unknown[] };
  if (projectId) return { sql: `AND ${alias}.project_id=?`, params: [projectId] };
  if (visible === null) return { sql: "", params: [] as unknown[] };
  return visible.length ? { sql: `AND ${alias}.project_id IN (${visible.map(() => "?").join(",")})`, params: visible } : { sql: "AND 1=0", params: [] as unknown[] };
}

async function visibleProjects(db: D1Database, user: AuthUser) {
  return new FinancialReportsService(db, user).getVisibleProjectIds();
}

async function readReceipts(db: D1Database, user: AuthUser, query: Record<string, string | undefined>) {
  if (user.role === "CLIENT" || !hasWorkspaceModule(user,"gallery") || !(hasModulePermission(user, "financial_reports") || hasModulePermission(user, "company_expenses") || hasModulePermission(user, "money_management"))) {
    throw new ApiError(403, "RECEIPTS_FORBIDDEN", "Financial receipt access is required.");
  }
  const visible = await visibleProjects(db, user);
  const projectId = query.projectId?.trim() || "";
  if (projectId === "company" && visible !== null) {
    throw new ApiError(403,"PROJECT_FORBIDDEN","You do not have access to company receipts.");
  }
  if (projectId && projectId !== "company" && visible !== null && !visible.includes(projectId)) throw new ApiError(403, "PROJECT_FORBIDDEN", "You do not have access to these receipts.");
  const preset = dateRangePresetSchema.safeParse(query.preset || "THIS_MONTH");
  const filter = calculateDateRange(preset.success ? preset.data : "THIS_MONTH", query.startDate, query.endDate);
  const type = query.type?.trim().toUpperCase() || "";
  const search = query.search?.trim().toLowerCase() || "";
  const schemaRows = await db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all<{ name: string }>();
  const has = (name: string) => schemaRows.results.some(row => row.name === name);
  const queries: D1PreparedStatement[] = [];
  const add = (sourceType: ReceiptSource, table: string, sql: string, params: unknown[]) => {
    if (type && type !== sourceType) return;
    queries.push(db.prepare(sql).bind(...params));
  };
  const dateParams = [filter.startDate, filter.endDate];
  if (has("client_payment_submissions")) {
    const scope = projectPredicate("cp", visible, projectId);
    add("CLIENT_PAYMENT", "client_payment_submissions", `SELECT 'CLIENT_PAYMENT' sourceType, cp.id sourceId, cp.project_id projectId, COALESCE(p.name,'Company') projectName, 'Client Payment' transactionType, cp.amount_paise amountPaise, cp.payment_date date, cp.receipt_r2_key key, COALESCE(cp.receipt_file_name,'payment-proof') fileName, 'application/octet-stream' contentType FROM client_payment_submissions cp LEFT JOIN projects p ON p.id=cp.project_id WHERE cp.status='CONFIRMED' AND cp.receipt_r2_key IS NOT NULL AND cp.payment_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("expenses")) {
    const scope = projectPredicate("e", visible, projectId);
    add("EXPENSE", "expenses", `SELECT 'EXPENSE' sourceType, e.id sourceId, e.project_id projectId, COALESCE(p.name,'Company') projectName, COALESCE(et.name,e.category,'Expense') transactionType, e.amount_paise amountPaise, e.expense_date date, e.receipt_r2_key key, COALESCE(e.receipt_file_name,'expense-receipt') fileName, 'application/octet-stream' contentType FROM expenses e LEFT JOIN projects p ON p.id=e.project_id LEFT JOIN expense_types et ON et.id=e.expense_type_id WHERE e.corrected_by_id IS NULL AND e.receipt_r2_key IS NOT NULL AND e.expense_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("labour_payments")) {
    const scope = projectPredicate("lp", visible, projectId);
    add("LABOUR_PAYMENT", "labour_payments", `SELECT 'LABOUR_PAYMENT' sourceType, lp.id sourceId, lp.project_id projectId, COALESCE(p.name,'Company') projectName, 'Labour Payment' transactionType, lp.amount_paise amountPaise, lp.payment_date date, lp.receipt_r2_key key, COALESCE(lp.receipt_file_name,'labour-payment') fileName, COALESCE(lp.receipt_content_type,'application/octet-stream') contentType FROM labour_payments lp LEFT JOIN projects p ON p.id=lp.project_id WHERE lp.receipt_r2_key IS NOT NULL AND lp.payment_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("vendor_payments")) {
    const scope = projectPredicate("vp", visible, projectId);
    add("VENDOR_PAYMENT", "vendor_payments", `SELECT 'VENDOR_PAYMENT' sourceType, vp.id sourceId, vp.project_id projectId, COALESCE(p.name,'Company') projectName, 'Vendor Settlement' transactionType, vp.amount_paise amountPaise, vp.payment_date date, vp.receipt_r2_key key, COALESCE(vp.receipt_file_name,'vendor-settlement') fileName, COALESCE(vp.receipt_content_type,'application/octet-stream') contentType FROM vendor_payments vp LEFT JOIN projects p ON p.id=vp.project_id WHERE vp.receipt_r2_key IS NOT NULL AND vp.payment_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("reimbursement_payments")) {
    const scope = projectPredicate("rp", visible, projectId);
    add("REIMBURSEMENT_PAYMENT", "reimbursement_payments", `SELECT 'REIMBURSEMENT_PAYMENT' sourceType, rp.id sourceId, rp.project_id projectId, COALESCE(p.name,'Company') projectName, 'Reimbursement' transactionType, rp.amount_paise amountPaise, rp.payment_date date, rp.receipt_r2_key key, COALESCE(rp.receipt_file_name,'reimbursement') fileName, COALESCE(rp.receipt_content_type,'application/octet-stream') contentType FROM reimbursement_payments rp LEFT JOIN projects p ON p.id=rp.project_id WHERE rp.receipt_r2_key IS NOT NULL AND rp.payment_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("reimbursement_claims")) {
    const scope = projectPredicate("rc", visible, projectId);
    add("REIMBURSEMENT_CLAIM", "reimbursement_claims", `SELECT 'REIMBURSEMENT_CLAIM' sourceType, rc.id sourceId, rc.project_id projectId, COALESCE(p.name,'Company') projectName, 'Expense Claim' transactionType, rc.amount_paise amountPaise, rc.expense_date date, rc.receipt_r2_key key, COALESCE(rc.receipt_file_name,'reimbursement-claim') fileName, COALESCE(rc.receipt_content_type,'application/octet-stream') contentType FROM reimbursement_claims rc LEFT JOIN projects p ON p.id=rc.project_id WHERE rc.receipt_r2_key IS NOT NULL AND rc.expense_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  if (has("simple_payment_transactions")) {
    const scope = projectPredicate("tx", visible, projectId);
    add("PAYMENT_PROOF", "simple_payment_transactions", `SELECT 'PAYMENT_PROOF' sourceType, tx.id sourceId, tx.project_id projectId, COALESCE(p.name,'Company') projectName, 'Payment Proof' transactionType, tx.amount_paise amountPaise, tx.payment_date date, tx.proof_r2_key key, COALESCE(tx.proof_file_name,'payment-proof') fileName, 'application/octet-stream' contentType FROM simple_payment_transactions tx LEFT JOIN projects p ON p.id=tx.project_id WHERE tx.proof_r2_key IS NOT NULL AND tx.status IN ('CONFIRMED','AWAITING_VERIFICATION') AND tx.payment_date BETWEEN ? AND ? ${scope.sql}`, [...dateParams, ...scope.params]);
  }
  const rows = (await db.batch<ReceiptRow>(queries)).flatMap(result => result.results ?? []).filter(row => !search || `${row.fileName} ${row.transactionType} ${row.projectName}`.toLowerCase().includes(search));
  const unique = new Map<string, ReceiptRow>();
  for (const row of rows) unique.set(`${row.key}:${row.sourceType}:${row.sourceId}`, row);
  return [...unique.values()].sort((a, b) => b.date.localeCompare(a.date) || b.sourceId.localeCompare(a.sourceId));
}

galleryReceiptRoutes.get("/receipts", async context => {
  const user = context.get("user") as AuthUser;
  const items = await readReceipts(context.env.DB, user, context.req.query());
  return context.json({ items: items.map(({ key: _key, ...item }) => ({ ...item, viewUrl: `/api/gallery/receipts/file?sourceType=${encodeURIComponent(item.sourceType)}&sourceId=${encodeURIComponent(item.sourceId)}`, downloadUrl: `/api/gallery/receipts/file?download=1&sourceType=${encodeURIComponent(item.sourceType)}&sourceId=${encodeURIComponent(item.sourceId)}` })), receiptTypes: [...new Set(items.map(item => item.sourceType))] });
});

galleryReceiptRoutes.get("/receipts/file", async context => {
  const user = context.get("user") as AuthUser;
  const sourceType = context.req.query("sourceType") as ReceiptSource;
  const sourceId = context.req.query("sourceId") || "";
  const item = (await readReceipts(context.env.DB, user, { preset: "CUSTOM", startDate: "0001-01-01", endDate: "9999-12-31", type: sourceType })).find(row => row.sourceType === sourceType && row.sourceId === sourceId);
  if (!item || !context.env.DOCUMENTS) throw new ApiError(404, "RECEIPT_NOT_FOUND", "Receipt not found.");
  const object = await context.env.DOCUMENTS.get(item.key);
  if (!object) throw new ApiError(404, "RECEIPT_NOT_FOUND", "Receipt file not found.");
  const name = encodeURIComponent(item.fileName).replace(/'/g, "%27");
  return new Response(object.body, { headers: { "Content-Type": item.contentType, "Content-Disposition": `${context.req.query("download") ? "attachment" : "inline"}; filename*=UTF-8''${name}`, "Cache-Control": "private, no-store" } });
});
