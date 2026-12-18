import { readClientFinancialRecords, readMoneyActivity, readMoneyOverview, readProjectPaymentRequests } from "../services/money-management-reporting.service";
import { hasModulePermission } from "../middleware/auth";
import { getActivePlan } from "../services/plan-validator.service";
import { hasCommonEmployeeWallets, requireEmployeeWallet } from "../services/employee-wallet.service";
import { assertFinancialProject, financialProjectIds, decideLinkedPayment, hasLinkedPaymentTransfers, originalReceipt, paymentRetry, receiptDuplicateQuery, requestCapacitySql, updatePaymentRequest } from "../services/payment-safety.service";
import { companyWalletAccountId, prepareCompanyWalletCollection, recordCompanyWalletFunding, requireCompanyWallet, usesCommonCompanyWallet } from "../services/company-wallet.service";
import { writeSecurityAudit } from "../lib/security-audit";
import { Hono } from "hono";
import { z } from "zod";
import {
  canUsePaymentsModule,
  getKolkataTodayIso,
  formatCurrencyInr,
  createSimplePaymentRequestSchema,
  recordAdminPaymentSchema,
  recordSimplePaymentTransactionSchema,
  rejectSimplePaymentTransactionSchema,
  type SimplePaymentContextResponse,
  type SimplePaymentRequestItem,
  type SimplePaymentTransactionItem,
  type UserRole,
} from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { isAdministrativeRole } from "../lib/permissions";
import { assertProjectAccess } from "../middleware/auth";
import { createNotification } from "../lib/notifications";
import type { AppBindings, AuthUser } from "../types";
import { getClientPortalCapabilities, requireClientPortalPermission, resolveClientPortalPermissions } from "../services/client-portal-permissions.service";

export const paymentRoutes = new Hono<AppBindings>();

paymentRoutes.use("*", async (context, next) => {
  const plan = await getActivePlan(context);
  const receiptActivity = context.req.method === "GET" && context.req.path.endsWith("/money-activity")
    && context.req.query("scope") === "receipts";
  if (!plan.features.includes("money_management") &&
      !receiptActivity && ["/wallet-overview", "/money-activity"].some(path => context.req.path.endsWith(path))) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Wallet operations require Business.");
  }
  if (!canUsePaymentsModule(context.get("user"))) {
    throw new ApiError(403, "FORBIDDEN", "Money Management access has not been granted");
  }
  await next();
});

const companyFundSchema = z.strictObject({
  source: z.string().trim().min(1, "Enter a source.").max(160),
  amountPaise: z.number().int().min(1, "Enter a valid positive amount.").max(100_000_000_000),
  idempotencyKey: z.uuid(),
});

paymentRoutes.post("/company-fund", async (context) => {
  const user = context.get("user");
  const plan = await getActivePlan(context);
  if (!plan.features.includes("money_management")) {
    throw new ApiError(403, "PLAN_FEATURE_UNAVAILABLE", "Wallet operations require Business.");
  }
  if (user.role !== "OWNER" && user.role !== "ADMIN") {
    throw new ApiError(403, "COMPANY_WALLET_FUNDING_FORBIDDEN", "Only Owner and Admin users can add company funds.");
  }
  if (!hasModulePermission(user, "money_management")) {
    throw new ApiError(403, "FORBIDDEN", "Money Management access has not been granted");
  }
  const input = await parseJson(context, companyFundSchema);
  const reference = `CMF-${input.idempotencyKey.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const result = await recordCompanyWalletFunding(
    context.env.DB,
    {
      amountPaise: input.amountPaise,
      fundingDate: getKolkataTodayIso(),
      sourceType: "OWN_FUNDS",
      sourceName: input.source,
      reference,
      idempotencyKey: input.idempotencyKey,
    },
    user.id,
  );
  if (!result.replayed) {
    await writeSecurityAudit(context, {
      actorId: user.id,
      action: "COMPANY_WALLET_FUNDING_ADDED",
      targetType: "FINANCIAL_ACCOUNT",
      targetId: companyWalletAccountId,
      context: {
        fundingId: result.id,
        reference,
        source: input.source,
        amountPaise: input.amountPaise,
      },
    });
  }
  return context.json({ ok: true, id: result.id, reference, replayed: result.replayed }, result.replayed ? 200 : 201);
});

paymentRoutes.get("/wallet-overview", async context => {
  const user = context.get("user");
  const admin = isAdministrativeRole(user.role);
  const entitled = admin && (user.role === "SUPER_ADMIN" || (hasModulePermission(user,"money_management")
    && (await getActivePlan(context)).features.includes("money_management")));
  if (user.role === "CLIENT" || (admin && user.role !== "ADMIN" && !entitled)) {
    return context.json({company:null,wallets:[],completeScope:false});
  }
  const includeClients = context.req.query("includeClients") === "1" && entitled
    && (await getActivePlan(context)).features.includes("payments");
  const [overview, clientRecords] = await Promise.all([
    readMoneyOverview(context.env.DB,user,entitled),
    includeClients ? readClientFinancialRecords(context.env.DB,user) : undefined,
  ]);
  return context.json({ ...overview, clientRecords });
});

paymentRoutes.get("/project-requests", async context => {
  return context.json({items: await readProjectPaymentRequests(context.env.DB,context.get("user"))});
});

paymentRoutes.get("/money-activity", async context => {
  return context.json(await readMoneyActivity(context.env.DB,context.get("user"),context.req.query("scope") === "receipts"));
});

export async function ensurePaymentModuleTables(db: any) {
  try {
    await db.batch([
      db.prepare(`
        CREATE TABLE IF NOT EXISTS simple_payment_requests (
          id TEXT PRIMARY KEY NOT NULL,
          request_number TEXT NOT NULL UNIQUE,
          requester_user_id TEXT NOT NULL REFERENCES users(id),
          requester_role TEXT NOT NULL,
          recipient_user_id TEXT NOT NULL REFERENCES users(id),
          recipient_role TEXT NOT NULL,
          project_id TEXT REFERENCES projects(id),
          amount_paise INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'INR',
          purpose TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'PENDING',
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
      db.prepare(`
        CREATE TABLE IF NOT EXISTS simple_payment_transactions (
          id TEXT PRIMARY KEY NOT NULL,
          payment_reference TEXT NOT NULL UNIQUE,
          payment_request_id TEXT REFERENCES simple_payment_requests(id),
          payer_user_id TEXT NOT NULL REFERENCES users(id),
          payer_role TEXT NOT NULL,
          recipient_user_id TEXT NOT NULL REFERENCES users(id),
          recipient_role TEXT NOT NULL,
          payment_type TEXT DEFAULT 'MONEY_RECEIVED' NOT NULL,
          project_id TEXT REFERENCES projects(id),
          amount_paise INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'INR',
          payment_method TEXT NOT NULL,
          payment_date TEXT NOT NULL,
          transaction_reference TEXT NOT NULL DEFAULT '',
          proof_r2_key TEXT,
          proof_file_name TEXT,
          notes TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'AWAITING_VERIFICATION',
          verified_by TEXT REFERENCES users(id),
          verified_at TEXT,
          rejection_reason TEXT,
          idempotency_key TEXT UNIQUE,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `),
    ]);

    // Ensure payment_type column exists if table was created previously without it
    try {
      await db.prepare("ALTER TABLE simple_payment_transactions ADD COLUMN payment_type TEXT DEFAULT 'MONEY_RECEIVED' NOT NULL").run();
    } catch {
      // column already exists
    }

    // Ensure paid_amount_paise column exists on simple_payment_requests
    try {
      await db.prepare("ALTER TABLE simple_payment_requests ADD COLUMN paid_amount_paise INTEGER DEFAULT 0 NOT NULL").run();
    } catch {
      // column already exists
    }
  } catch (err) {
    console.error("[Payments] ensurePaymentModuleTables notice:", err);
  }
}

function generateSequenceCode(prefix: string): string {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const randomSuffix = Math.floor(1000 + Math.random() * 9000).toString();
  return `${prefix}-${dateStr}-${randomSuffix}`;
}

// -------------------------------------------------------------
// GET /api/payments/context
// Returns user role, eligible recipients, and accessible projects with live available balances
// -------------------------------------------------------------
paymentRoutes.get("/context", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const canonical = (await getActivePlan(context)).features.includes("money_management") && await hasCommonEmployeeWallets(context.env.DB);
  const isAdmin = canonical ? user.role === "OWNER" : isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";

  let eligibleRecipientsForRequest: SimplePaymentContextResponse["eligibleRecipientsForRequest"] = [];
  let eligibleRecipientsForPayment: SimplePaymentContextResponse["eligibleRecipientsForPayment"] = [];
  let accessibleProjects: SimplePaymentContextResponse["projects"] = [];
  let projectClients: SimplePaymentContextResponse["projectClients"] = [];
  let projectEmployees: SimplePaymentContextResponse["projectEmployees"] = [];

  if (isAdmin) {
    // Administrators may request money from active clients or internal users.
    const internalRequestRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.is_active = 1 AND u.id <> ?
      ORDER BY u.display_name ASC
    `).bind(user.id).all<any>();

    eligibleRecipientsForRequest = (internalRequestRows.results ?? []).filter(r => user.role === "SUPER_ADMIN" || r.role !== "SUPER_ADMIN").map((r) => ({
      userId: r.userId,
      displayName: `${r.displayName} (${r.role === "CLIENT" ? "Client" : r.role === "SUPER_ADMIN" ? "Super Admin" : r.role === "ADMIN" ? "Admin" : r.role})`,
      role: r.role,
    }));

    // Admin can make payment to employees
    const employeeRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.role NOT IN ('CLIENT', 'SUPER_ADMIN') AND u.is_active = 1 AND u.id <> ?
      ORDER BY u.display_name ASC
    `).bind(user.id).all<any>();

    eligibleRecipientsForPayment = (employeeRows.results ?? []).filter(r => canonical ? !["SUPER_ADMIN", "OWNER"].includes(r.role) : user.role === "SUPER_ADMIN" || r.role !== "SUPER_ADMIN").map((r) => ({
      userId: r.userId,
      displayName: `${r.displayName} (${r.role})`,
      role: r.role,
    }));

    // All active projects with live company available balance
    const projectRows = await context.env.DB.prepare(`
      SELECT 
        p.id, 
        p.name, 
        p.project_code AS projectCode,
        COALESCE((
          SELECT fa.available_paise 
          FROM financial_accounts fa 
          WHERE fa.project_id = p.id AND fa.holder_type = 'COMPANY'
          LIMIT 1
        ), 0) AS availableBalancePaise
      FROM projects p
      ORDER BY p.name ASC
    `).all<any>();

    accessibleProjects = projectRows.results ?? [];
    if (canonical || usesCommonCompanyWallet(context.env)) {
      const wallet = await requireCompanyWallet(context.env.DB);
      accessibleProjects = accessibleProjects.map((project) => ({ ...project, availableBalancePaise: wallet.availablePaise }));
    }
    const adminProjectScope = user.role === "ADMIN" && user.employeeId
      ? `AND (EXISTS (
           SELECT 1 FROM project_employee_assignments admin_pea
           WHERE admin_pea.project_id = pc.project_id
             AND admin_pea.employee_id = ?
             AND admin_pea.removed_at IS NULL
         ) OR pc.project_id IN (SELECT id FROM projects WHERE created_by = ?))`
      : "";
    const pClientBindings = user.role === "ADMIN" && user.employeeId ? [user.employeeId, user.id] : [];
    const pClients = await context.env.DB.prepare(`
      SELECT 
        pc.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        u.id AS userId,
        c.id AS clientId,
        u.display_name AS displayName,
        u.email
      FROM project_clients pc
      JOIN projects p ON p.id = pc.project_id
      JOIN clients c ON c.id = pc.client_id
      JOIN users u ON u.id = c.user_id
      WHERE u.is_active = 1 ${adminProjectScope}
      ORDER BY u.display_name ASC
    `).bind(...pClientBindings).all<any>();
    projectClients = pClients.results ?? [];

    // All employee assignments for project dropdown filtering
    const pEmployees = await context.env.DB.prepare(`
      SELECT 
        pea.project_id AS projectId,
        u.id AS userId,
        e.id AS employeeId,
        u.display_name AS displayName,
        e.designation
      FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      JOIN users u ON u.id = e.user_id
      WHERE u.is_active = 1 AND u.role <> 'SUPER_ADMIN' AND pea.removed_at IS NULL
      ORDER BY u.display_name ASC
    `).all<any>();
    projectEmployees = pEmployees.results ?? [];
  } else if (isClient) {
    // Clients cannot request payment
    eligibleRecipientsForRequest = [];

    // Clients make payments to Company/Admins
    const adminRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.role IN ('OWNER', 'ADMIN') AND u.is_active = 1
      ORDER BY u.display_name ASC
    `).all<any>();

    eligibleRecipientsForPayment = (adminRows.results ?? []).map((r) => ({
      userId: r.userId,
      displayName: `G2C Construction (${r.displayName})`,
      role: r.role,
    }));

    // Projects client is assigned to
    const projectRows = await context.env.DB.prepare(`
      SELECT DISTINCT 
        p.id, 
        p.name, 
        p.project_code AS projectCode,
        COALESCE((
          SELECT fa.available_paise 
          FROM financial_accounts fa 
          WHERE fa.project_id = p.id AND fa.holder_type = 'COMPANY'
          LIMIT 1
        ), 0) AS availableBalancePaise
      FROM projects p
      JOIN project_clients pc ON pc.project_id = p.id
      JOIN clients c ON c.id = pc.client_id
      WHERE c.user_id = ?
      ORDER BY p.name ASC
    `).bind(user.id).all<any>();

    accessibleProjects = (await Promise.all((projectRows.results ?? []).map(async (project) => {
      if (!user.clientId) return null;
      const permission = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId, projectId: project.id });
      if (!permission.project_details.enabled ||
          (!permission.view_payment_requests.enabled && !permission.payment_history.enabled && !permission.financial_summary.enabled && !permission.make_payments_submit_proof.enabled)) return null;
      const safe = { ...project };
      if (!permission.financial_summary.enabled) delete safe.availableBalancePaise;
      return safe;
    }))).filter(Boolean) as typeof accessibleProjects;
  } else if (!canonical || user.role !== "SUPER_ADMIN") {
    // Employee
    // Internal payment requests are company-level and do not require project assignment.
    const internalRequestRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.role NOT IN ('CLIENT', 'SUPER_ADMIN') AND u.is_active = 1 AND u.id <> ?
      ORDER BY u.display_name ASC
    `).bind(user.id).all<any>();

    eligibleRecipientsForRequest = (internalRequestRows.results ?? []).map((r) => ({
      userId: r.userId,
      displayName: `${r.displayName} (${r.role === "SUPER_ADMIN" ? "Super Admin" : r.role === "ADMIN" ? "Admin" : r.role})`,
      role: r.role,
    }));

    const adminRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.role IN ('OWNER', 'ADMIN') AND u.is_active = 1
      ORDER BY u.display_name ASC
    `).all<any>();

    // Super Admin and Admin recipients for payment
    const adminRecipients = (adminRows.results ?? [])
      .filter((r) => r.userId !== user.id && (!canonical || r.role === "OWNER"))
      .map((r) => ({
        userId: r.userId,
        displayName: `${r.displayName} (${r.role === "SUPER_ADMIN" ? "Super Admin" : "Admin"})`,
        role: r.role,
      }));

    // Internal wallet transfers are company-level. Do not limit recipients by
    // project, department, or shared assignment; the authenticated tenant is
    // the company boundary for this endpoint.
    const internalRecipientRows = await context.env.DB.prepare(`
      SELECT u.id AS userId, u.display_name AS displayName, u.role
      FROM users u
      WHERE u.role NOT IN ('CLIENT', 'SUPER_ADMIN') AND u.is_active = 1 AND u.id <> ?
      ORDER BY u.display_name ASC
    `).bind(user.id).all<any>();

    const peerRecipients = (internalRecipientRows.results ?? []).filter(r => !canonical || r.role !== "SUPER_ADMIN").map((r) => ({
      userId: r.userId,
      displayName: `${r.displayName} (${r.role === "SUPER_ADMIN" ? "Super Admin" : r.role === "ADMIN" ? "Admin" : r.role})`,
      role: r.role,
    }));

    eligibleRecipientsForPayment = Array.from(
      new Map([...adminRecipients, ...peerRecipients].map((recipient) => [recipient.userId, recipient])).values(),
    );

    // Projects assigned to employee with employee vault available balance
    const projectRows = await context.env.DB.prepare(`
      SELECT DISTINCT 
        p.id, 
        p.name, 
        p.project_code AS projectCode,
        COALESCE((
          SELECT fa.available_paise 
          FROM financial_accounts fa 
          WHERE (fa.project_id = p.id OR fa.project_id IS NULL) AND fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = e.id
          ORDER BY (fa.project_id IS NULL) DESC LIMIT 1
        ), 0) AS availableBalancePaise
      FROM projects p
      JOIN project_employee_assignments pea ON pea.project_id = p.id
      JOIN employees e ON e.id = pea.employee_id
      WHERE e.user_id = ? AND pea.removed_at IS NULL
      ORDER BY p.name ASC
    `).bind(user.id).all<any>();

    accessibleProjects = projectRows.results ?? [];

    // All employee assignments for project dropdown filtering
    const pEmployees = await context.env.DB.prepare(`
      SELECT 
        pea.project_id AS projectId,
        u.id AS userId,
        e.id AS employeeId,
        u.display_name AS displayName,
        e.designation
      FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      JOIN users u ON u.id = e.user_id
      WHERE u.is_active = 1 AND u.role <> 'SUPER_ADMIN'
        AND pea.removed_at IS NULL 
        AND u.id != ?
        AND pea.project_id IN (
          SELECT pea2.project_id 
          FROM project_employee_assignments pea2
          JOIN employees e2 ON e2.id = pea2.employee_id
          WHERE e2.user_id = ? AND pea2.removed_at IS NULL
        )
      ORDER BY u.display_name ASC
    `).bind(user.id, user.id).all<any>();
    projectEmployees = pEmployees.results ?? [];
  }

  const response: SimplePaymentContextResponse = {
    role: user.role,
    userId: user.id,
    displayName: user.displayName,
    eligibleRecipientsForRequest: isClient
      ? []
      : Array.from(
          new Map(eligibleRecipientsForRequest.filter(recipient => recipient.role !== "SUPER_ADMIN").map((recipient) => [recipient.userId, recipient])).values(),
        ),
    eligibleRecipientsForPayment: eligibleRecipientsForPayment.filter(recipient => recipient.role !== "SUPER_ADMIN"),
    projects: accessibleProjects,
    projectClients,
    projectEmployees,
  };

  if (!(await getActivePlan(context)).features.includes("money_management")) {
    response.eligibleRecipientsForRequest = response.eligibleRecipientsForRequest
      .filter(recipient => projectClients.some(client => client.userId === recipient.userId));
    if (!isClient) response.eligibleRecipientsForPayment = [];
    response.projects = response.projects.map(project => ({ ...project, availableBalancePaise: 0 }));
    response.projectEmployees = [];
  }
  return context.json(response);
});

// -------------------------------------------------------------
// GET /api/payments/requests
// Lists payment requests scoped by user role
// -------------------------------------------------------------
paymentRoutes.get("/requests", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";
  const adminProjects = isAdmin ? await financialProjectIds(context.env.DB,user) : null;

  let query = `
    SELECT 
      r.id,
      r.request_number AS requestNumber,
      r.requester_user_id AS requesterUserId,
      u1.display_name AS requesterName,
      r.requester_role AS requesterRole,
      r.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      r.recipient_role AS recipientRole,
      r.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      r.amount_paise AS amountPaise,
      COALESCE(
        (SELECT SUM(amount_paise) FROM simple_payment_transactions WHERE payment_request_id = r.id AND status = 'PAID'),
        0
      ) AS paidAmountPaise,
      COALESCE(
        (SELECT SUM(amount_paise) FROM simple_payment_transactions WHERE payment_request_id = r.id AND status = 'AWAITING_VERIFICATION'),
        0
      ) AS awaitingVerificationPaise,
      r.currency,
      r.purpose,
      r.notes,
      r.status,
      r.created_at AS createdAt,
      r.updated_at AS updatedAt
    FROM simple_payment_requests r
    JOIN users u1 ON u1.id = r.requester_user_id
    JOIN users u2 ON u2.id = r.recipient_user_id
    LEFT JOIN projects p ON p.id = r.project_id
  `;

  const params: unknown[] = [];

  if (isAdmin) {
    // Admins see all payment requests or those involving admin/clients/employees
    if (adminProjects !== null) {
      query += " WHERE r.project_id IN (SELECT value FROM json_each(?)) OR r.requester_user_id=? OR r.recipient_user_id=?";
      params.push(JSON.stringify(adminProjects),user.id,user.id);
    }
    query += ` ORDER BY r.created_at DESC LIMIT 200`;
  } else if (isClient) {
    // Clients only see payment requests addressed to them
    query += ` WHERE r.recipient_user_id = ? ORDER BY r.created_at DESC LIMIT 200`;
    params.push(user.id);
  } else {
    // Employees see requests they initiated or received
    query += ` WHERE r.requester_user_id = ? OR r.recipient_user_id = ? ORDER BY r.created_at DESC LIMIT 200`;
    params.push(user.id, user.id);
  }

  const result = await context.env.DB.prepare(query).bind(...params).all<any>();
  let permittedRows = result.results ?? [];
  if (isClient && user.clientId) {
    permittedRows = (await Promise.all(permittedRows.map(async (row) => {
      if (!row.projectId) return null;
      const permission = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId!, projectId: row.projectId });
      return permission.view_payment_requests.enabled ? row : null;
    }))).filter(Boolean) as any[];
  }
  const items: SimplePaymentRequestItem[] = permittedRows.map((r) => {
    const amountPaise = Number(r.amountPaise || 0);
    const paidAmountPaise = Number(r.paidAmountPaise || 0);
    const awaitingVerificationPaise = Number(r.awaitingVerificationPaise || 0);
    const pendingBalancePaise = Math.max(0, amountPaise - paidAmountPaise);
    const availableToPayPaise = Math.max(0, pendingBalancePaise - awaitingVerificationPaise);
    return {
      ...r,
      amountPaise,
      paidAmountPaise,
      awaitingVerificationPaise,
      pendingBalancePaise,
      availableToPayPaise,
    };
  });
  let incomingPayments: SimplePaymentTransactionItem[] = [];
  let outgoingPendingPayments: SimplePaymentTransactionItem[] = [];
  if (!isClient) {
    const outgoing = await context.env.DB.prepare(`
      SELECT
        t.id,
        t.payment_reference AS paymentReference,
        NULL AS paymentRequestId,
        t.payer_user_id AS payerUserId,
        u1.display_name AS payerName,
        t.payer_role AS payerRole,
        t.recipient_user_id AS recipientUserId,
        u2.display_name AS recipientName,
        t.recipient_role AS recipientRole,
        COALESCE(t.payment_type, 'MONEY_PAID') AS paymentType,
        t.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        t.amount_paise AS amountPaise,
        t.currency,
        t.payment_method AS paymentMethod,
        t.payment_date AS paymentDate,
        t.transaction_reference AS transactionReference,
        t.proof_r2_key AS proofR2Key,
        t.proof_file_name AS proofFileName,
        t.notes,
        t.status,
        t.verified_by AS verifiedBy,
        uv.display_name AS verifiedByName,
        t.verified_at AS verifiedAt,
        t.rejection_reason AS rejectionReason,
        t.idempotency_key AS idempotencyKey,
        t.created_at AS createdAt,
        t.updated_at AS updatedAt
      FROM simple_payment_transactions t
      JOIN users u1 ON u1.id = t.payer_user_id
      JOIN users u2 ON u2.id = t.recipient_user_id
      LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN users uv ON uv.id = t.verified_by
      WHERE ${isAdmin ? (adminProjects === null ? "t.payer_role IN ('ADMIN','OWNER','SUPER_ADMIN')"
        : "t.payer_role IN ('ADMIN','OWNER','SUPER_ADMIN') AND (t.payer_user_id=? OR t.project_id IN (SELECT value FROM json_each(?)))")
        : "t.payer_user_id=?"}
        AND t.payment_type IN ('INTERNAL_TRANSFER', 'MONEY_PAID')
        AND t.status = 'AWAITING_VERIFICATION'
      ORDER BY t.created_at DESC
      LIMIT 200
    `).bind(...(isAdmin ? (adminProjects === null ? [] : [user.id,JSON.stringify(adminProjects)]) : [user.id])).all<SimplePaymentTransactionItem>();
    outgoingPendingPayments = outgoing.results ?? [];
  }
  if (!isClient) {
    const incoming = await context.env.DB.prepare(`
      SELECT
        t.id,
        t.payment_reference AS paymentReference,
        NULL AS paymentRequestId,
        t.payer_user_id AS payerUserId,
        u1.display_name AS payerName,
        t.payer_role AS payerRole,
        t.recipient_user_id AS recipientUserId,
        u2.display_name AS recipientName,
        t.recipient_role AS recipientRole,
        COALESCE(t.payment_type, 'MONEY_PAID') AS paymentType,
        t.project_id AS projectId,
        p.name AS projectName,
        p.project_code AS projectCode,
        t.amount_paise AS amountPaise,
        t.currency,
        t.payment_method AS paymentMethod,
        t.payment_date AS paymentDate,
        t.transaction_reference AS transactionReference,
        t.proof_r2_key AS proofR2Key,
        t.proof_file_name AS proofFileName,
        t.notes,
        t.status,
        t.verified_by AS verifiedBy,
        uv.display_name AS verifiedByName,
        t.verified_at AS verifiedAt,
        t.rejection_reason AS rejectionReason,
        t.idempotency_key AS idempotencyKey,
        t.created_at AS createdAt,
        t.updated_at AS updatedAt
      FROM simple_payment_transactions t
      JOIN users u1 ON u1.id = t.payer_user_id
      JOIN users u2 ON u2.id = t.recipient_user_id
      LEFT JOIN projects p ON p.id = t.project_id
      LEFT JOIN users uv ON uv.id = t.verified_by
      WHERE t.recipient_user_id = ?
        AND t.payment_type IN ('INTERNAL_TRANSFER', 'MONEY_PAID')
        AND t.status = 'AWAITING_VERIFICATION'
      ORDER BY t.created_at DESC
      LIMIT 200
    `).bind(user.id).all<SimplePaymentTransactionItem>();
    incomingPayments = incoming.results ?? [];
  }
  return context.json({ items, incomingPayments, outgoingPendingPayments, pendingIncomingCount: incomingPayments.length });
});

// Admin-only detailed request view. The list endpoint remains scoped for existing workflows.
paymentRoutes.get("/requests/:id", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(403, "PAYMENT_REQUEST_DETAILS_FORBIDDEN", "Only administrators can view full payment request details");
  }
  const request = await context.env.DB.prepare(`
    SELECT r.id, r.request_number requestNumber, r.requester_user_id requesterUserId,
      requester.display_name requesterName, r.requester_role requesterRole,
      r.recipient_user_id recipientUserId, recipient.display_name recipientName,
      r.recipient_role recipientRole, r.project_id projectId, p.name projectName,
      p.project_code projectCode, r.amount_paise amountPaise, r.currency,
      r.purpose, r.notes, r.status, r.created_at createdAt, r.updated_at updatedAt
    FROM simple_payment_requests r
    JOIN users requester ON requester.id=r.requester_user_id
    JOIN users recipient ON recipient.id=r.recipient_user_id
    LEFT JOIN projects p ON p.id=r.project_id
    WHERE r.id=?
  `).bind(context.req.param("id")).first<SimplePaymentRequestItem>();
  if (!request) throw new ApiError(404, "REQUEST_NOT_FOUND", "Payment request not found");
  if (request.projectId && request.requesterUserId !== user.id && request.recipientUserId !== user.id) {
    await assertFinancialProject(context.env.DB,user,request.projectId);
  } else if (!request.projectId && user.role !== "SUPER_ADMIN" && request.requesterUserId !== user.id && request.recipientUserId !== user.id) {
    throw new ApiError(404,"REQUEST_NOT_FOUND","Payment request not found");
  }
  return context.json({ request: { ...request, amountPaise: Number(request.amountPaise || 0) } });
});

// -------------------------------------------------------------
// POST /api/payments/requests
// Create a new payment request
// -------------------------------------------------------------
paymentRoutes.post("/requests", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";

  if (isClient) {
    throw new ApiError(403, "PAYMENT_REQUEST_FORBIDDEN", "Clients cannot request payments");
  }

  const body = await parseJson(context, createSimplePaymentRequestSchema);

  // Validate recipient
  const recipient = await context.env.DB.prepare(
    "SELECT id, role, display_name, is_active FROM users WHERE id = ?"
  ).bind(body.recipientUserId).first<{ id: string; role: string; display_name: string; is_active: number }>();

  if (!recipient || !recipient.is_active) {
    throw new ApiError(404, "RECIPIENT_NOT_FOUND", "Selected recipient was not found or is inactive");
  }

  if (recipient.role === "SUPER_ADMIN" || (user.role === "SUPER_ADMIN" && recipient.role !== "CLIENT")) {
    throw new ApiError(403, "OPERATIONAL_WALLET_FORBIDDEN", "Select an operational wallet holder for this payment request.");
  }

  if (recipient.role !== "CLIENT" && !(await getActivePlan(context)).features.includes("money_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Internal payment requests require Business.");
  }
  let finalProjectId: string | null = body.projectId || null;

  if (recipient.id === user.id) {
    throw new ApiError(400, "INVALID_RECIPIENT", "You cannot request payment from yourself");
  }
  if (recipient.role === "CLIENT") {
    if (!isAdmin) {
      throw new ApiError(400, "INVALID_RECIPIENT", "Employees can only request money from employees or administrators");
    }
    if (!finalProjectId) {
      throw new ApiError(400, "PROJECT_REQUIRED", "A project is required when requesting payment from a client");
    }
    const adminProjectScope = user.role === "ADMIN" && user.employeeId
      ? `AND (EXISTS (
           SELECT 1 FROM project_employee_assignments admin_pea
           WHERE admin_pea.project_id = p.id
             AND admin_pea.employee_id = ?
             AND admin_pea.removed_at IS NULL
         ) OR p.created_by = ?)`
      : "";
    const projectBindings: unknown[] = [finalProjectId, recipient.id];
    if (user.role === "ADMIN" && user.employeeId) projectBindings.push(user.employeeId, user.id);
    const clientProject = await context.env.DB.prepare(`
      SELECT p.id
      FROM projects p
      JOIN project_clients pc ON pc.project_id = p.id
      JOIN clients c ON c.id = pc.client_id
      WHERE p.id = ? AND c.user_id = ? ${adminProjectScope}
    `).bind(...projectBindings).first();
    if (!clientProject) {
      throw new ApiError(403, "PROJECT_SCOPE_FORBIDDEN", "The selected project is not associated with this client or outside your authorized scope");
    }
  }
  if (finalProjectId) {
    const project = await context.env.DB.prepare("SELECT id FROM projects WHERE id = ?").bind(finalProjectId).first();
    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Selected project was not found");
    }
  }

  const retry = await paymentRetry(context.env.DB,"CREATE_SIMPLE_PAYMENT_REQUEST",body.idempotencyKey,user.id,body);
  let replay = await retry?.replay();
  const requestId = replay?.id ?? `pay_req_${crypto.randomUUID().replace(/-/g, "")}`;
  const requestNumber = generateSequenceCode("PR");
  const now = new Date().toISOString();

  const insert = context.env.DB.prepare(`
    INSERT INTO simple_payment_requests (
      id,
      request_number,
      requester_user_id,
      requester_role,
      recipient_user_id,
      recipient_role,
      project_id,
      amount_paise,
      currency,
      purpose,
      notes,
      status,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, 'PENDING', ?, ?)
  `).bind(
    requestId,
    requestNumber,
    user.id,
    user.role,
    recipient.id,
    recipient.role,
    finalProjectId,
    body.amountPaise,
    body.purpose,
    body.notes || "",
    now,
    now
  );
  let resultId = requestId;
  if (!replay) {
    try {
      await context.env.DB.batch([insert,...(retry ? [retry.statement(requestId)] : [])]);
    } catch (error) {
      replay = await retry?.replay();
      if (!replay) throw error;
      resultId = replay.id;
    }
  }

  const created = await context.env.DB.prepare(`
    SELECT 
      r.id,
      r.request_number AS requestNumber,
      r.requester_user_id AS requesterUserId,
      u1.display_name AS requesterName,
      r.requester_role AS requesterRole,
      r.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      r.recipient_role AS recipientRole,
      r.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      r.amount_paise AS amountPaise,
      r.currency,
      r.purpose,
      r.notes,
      r.status,
      r.created_at AS createdAt,
      r.updated_at AS updatedAt
    FROM simple_payment_requests r
    JOIN users u1 ON u1.id = r.requester_user_id
    JOIN users u2 ON u2.id = r.recipient_user_id
    LEFT JOIN projects p ON p.id = r.project_id
    WHERE r.id = ?
  `).bind(resultId).first<SimplePaymentRequestItem>();

  if (replay) return context.json({request:created,isDuplicate:true});
  await createNotification(context.env.DB, {
    userId: recipient.id,
    projectId: finalProjectId,
    type: "PAYMENT_REQUEST_CREATED",
    title: "New payment request",
    message: `${user.displayName} requested ${formatCurrencyInr(body.amountPaise)}${finalProjectId ? " for your project" : ""}. Review it from Payment Requests.`,
    targetPath: "/payments?tab=requests",
    dedupeKey: `payment-request:${requestId}`,
  });

  return context.json({ request: created }, 201);
});

// -------------------------------------------------------------
// POST /api/payments/requests/:id/cancel
// Cancel a pending payment request
// -------------------------------------------------------------
paymentRoutes.post("/requests/:id/cancel", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const requestId = context.req.param("id");

  const request = await context.env.DB.prepare(
    "SELECT id, requester_user_id, project_id, status, recipient_user_id FROM simple_payment_requests WHERE id = ?"
  ).bind(requestId).first<{ id: string; requester_user_id: string; project_id: string | null; status: string;recipient_user_id:string }>();

  if (!request) {
    throw new ApiError(404, "REQUEST_NOT_FOUND", "Payment request not found");
  }

  if (user.role === "CLIENT") {
    if (!request.project_id) throw new ApiError(403, "PROJECT_REQUIRED", "This request is not available in your project scope");
    await assertProjectAccess(context, request.project_id);
  } else if (user.role === "ADMIN") {
    // Admins are authorized for requests within their company scope. Project
    // requests remain subject to the existing project-access boundary.
    if (request.project_id) {
      await assertFinancialProject(context.env.DB,user,request.project_id);
    }
  } else if (user.role !== "SUPER_ADMIN" && request.requester_user_id !== user.id) {
    throw new ApiError(403, "FORBIDDEN", "Employees can only cancel their own payment requests");
  }

  if (request.status !== "PENDING") {
    throw new ApiError(400, "CANNOT_CANCEL", `Cannot cancel a request with status ${request.status}`);
  }

  if (user.role !== "ADMIN" && user.role !== "SUPER_ADMIN" && user.role !== "OWNER" && request.requester_user_id !== user.id) {
    throw new ApiError(403, "FORBIDDEN", "Only the requester can cancel this request");
  }

  const now = new Date().toISOString();
  const cancelled = await context.env.DB.prepare(
    "UPDATE simple_payment_requests SET status = 'CANCELLED', updated_at = ? WHERE id = ? AND status = 'PENDING'"
  ).bind(now, requestId).run();
  if (!cancelled.meta.changes) {
    throw new ApiError(409, "CANNOT_CANCEL", "This payment request was already resolved or cancelled");
  }

  return context.json({ success: true, message: "Payment request cancelled" });
});

// -------------------------------------------------------------
// GET /api/payments/history
// Lists payment transactions scoped by user role
// -------------------------------------------------------------
paymentRoutes.get("/history", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";

  let query = `
    SELECT 
      t.id,
      t.payment_reference AS paymentReference,
      t.payment_request_id AS paymentRequestId,
      r.request_number AS requestNumber,
      t.payer_user_id AS payerUserId,
      u1.display_name AS payerName,
      t.payer_role AS payerRole,
      t.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      t.recipient_role AS recipientRole,
      COALESCE(t.payment_type, CASE WHEN t.payer_role = 'CLIENT' THEN 'MONEY_RECEIVED' ELSE 'MONEY_PAID' END) AS paymentType,
      t.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      t.amount_paise AS amountPaise,
      t.currency,
      t.payment_method AS paymentMethod,
      t.payment_date AS paymentDate,
      t.transaction_reference AS transactionReference,
      t.proof_r2_key AS proofR2Key,
      t.proof_file_name AS proofFileName,
      t.notes,
      t.status,
      t.verified_by AS verifiedBy,
      uv.display_name AS verifiedByName,
      t.verified_at AS verifiedAt,
      t.rejection_reason AS rejectionReason,
      t.idempotency_key AS idempotencyKey,
      t.created_at AS createdAt,
      t.updated_at AS updatedAt
    FROM simple_payment_transactions t
    JOIN users u1 ON u1.id = t.payer_user_id
    JOIN users u2 ON u2.id = t.recipient_user_id
    LEFT JOIN simple_payment_requests r ON r.id = t.payment_request_id
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN users uv ON uv.id = t.verified_by
  `;

  const params: unknown[] = [];
  const visibility: string[] = [];

  if (isAdmin) {
    // Admins see all transactions in the system
    const projects = await financialProjectIds(context.env.DB,user);
    if (projects !== null) {
      visibility.push("(t.project_id IN (SELECT value FROM json_each(?)) OR t.payer_user_id=? OR t.recipient_user_id=?)");
      params.push(JSON.stringify(projects),user.id,user.id);
    }
  } else if (isClient) {
    visibility.push(`(t.payer_user_id=? OR t.recipient_user_id=?) AND t.project_id IN (
      SELECT pc.project_id FROM project_clients pc
      JOIN clients c ON c.id=pc.client_id
      WHERE c.user_id=?
    )`);
    params.push(user.id,user.id,user.id);
  } else {
    visibility.push("(t.recipient_user_id=? OR t.payer_user_id=?)");
    params.push(user.id, user.id);
  }

  const db = context.env.DB;
  const scopedQuery = (conditions: string[], limit = "") => db.prepare(`${query}
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
    ORDER BY t.payment_date DESC, t.created_at DESC ${limit}`).bind(...params);
  // Keep pending claims independently of the 200-row history limit. Other clients of this endpoint retain their existing response.
  const results = context.req.query("scope") === "money-management"
    ? await db.batch<SimplePaymentTransactionItem>([
        scopedQuery([...visibility, "t.status IN ('AWAITING_VERIFICATION','DISPUTED')"]),
        scopedQuery([...visibility, "t.status NOT IN ('AWAITING_VERIFICATION','DISPUTED')"], "LIMIT 200"),
      ])
    : [await scopedQuery(visibility, "LIMIT 200").all<SimplePaymentTransactionItem>()];
  let items = results.flatMap(result => result.results ?? []);
  if (isClient && user.clientId) {
    items = (await Promise.all(items.map(async (item) => {
      if (!item.projectId) return null;
      const permission = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId!, projectId: item.projectId });
      return permission.payment_history.enabled ? item : null;
    }))).filter(Boolean) as SimplePaymentTransactionItem[];
  }
  return context.json({ items });
});

// -------------------------------------------------------------
// POST /api/payments/transactions
// Record a new payment (either against a request or direct)
// -------------------------------------------------------------
paymentRoutes.post("/transactions", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const isAdmin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";

  if (!isClient && !(await getActivePlan(context)).features.includes("money_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Internal disbursements require Business.");
  }

  const body = await parseJson(context, recordSimplePaymentTransactionSchema);

  if (isAdmin && !body.paymentRequestId && !body.notes.trim()) {
    throw new ApiError(400, "PURPOSE_REQUIRED", "Payment purpose is required");
  }

  if (!z.iso.date().safeParse(body.paymentDate).success || body.paymentDate > getKolkataTodayIso()) {
    throw new ApiError(422,"INVALID_PAYMENT_DATE","Enter a valid payment date through today.");
  }
  const retry = await paymentRetry(context.env.DB,"CREATE_SIMPLE_PAYMENT",body.idempotencyKey,user.id,body);
  const readReplay = async () => {
    const saved = await retry?.replay();
    if (saved) return context.json({message:"Payment submission already received",transactionId:saved.id,isDuplicate:true});
    if (!body.idempotencyKey) return null;
    const old = await context.env.DB.prepare("SELECT * FROM simple_payment_transactions WHERE idempotency_key=?")
      .bind(body.idempotencyKey).first<any>();
    if (!old) return null;
    if (old.payer_user_id !== user.id || old.recipient_user_id !== body.recipientUserId ||
      old.amount_paise !== body.amountPaise || old.payment_method !== body.paymentMethod || old.payment_date !== body.paymentDate ||
      (body.projectId && old.project_id !== body.projectId) || old.payment_request_id !== (body.paymentRequestId || null) ||
      (old.notes || "") !== body.notes || (body.transactionReference && old.transaction_reference !== body.transactionReference) ||
      old.proof_r2_key !== (body.proofR2Key || null) || old.proof_file_name !== (body.proofFileName || null)) {
      throw new ApiError(409,"PAYMENT_RETRY_CONFLICT","This retry key was already used for a different payment.");
    }
    return context.json({message:"Payment submission already received",transactionId:old.id,isDuplicate:true});
  };

  const replay = await readReplay();
  if (replay) return replay;
  const write = async (statements: D1PreparedStatement[]) => {
    try {
      return {result:await context.env.DB.batch(statements),replay:null};
    } catch (error) {
      const duplicate = await readReplay();
      if (duplicate) return {result:null,replay:duplicate};
      throw error;
    }
  };

  const transferRecord = (transactionId: string) => context.env.DB.prepare(`
    SELECT
      t.id,
      t.payment_reference AS paymentReference,
      t.payment_request_id AS paymentRequestId,
      t.payer_user_id AS payerUserId,
      u1.display_name AS payerName,
      t.payer_role AS payerRole,
      t.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      t.recipient_role AS recipientRole,
      t.payment_type AS paymentType,
      t.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      t.amount_paise AS amountPaise,
      t.currency,
      t.payment_method AS paymentMethod,
      t.payment_date AS paymentDate,
      t.transaction_reference AS transactionReference,
      t.proof_r2_key AS proofR2Key,
      t.proof_file_name AS proofFileName,
      t.notes,
      t.status,
      t.verified_by AS verifiedBy,
      t.verified_at AS verifiedAt,
      t.rejection_reason AS rejectionReason,
      t.idempotency_key AS idempotencyKey,
      t.created_at AS createdAt,
      t.updated_at AS updatedAt
    FROM simple_payment_transactions t
    JOIN users u1 ON u1.id = t.payer_user_id
    JOIN users u2 ON u2.id = t.recipient_user_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE t.id = ?
    `).bind(transactionId);

  // The funding and transaction rows are written in the same batch. The saved
  // transaction, rather than the account UPDATE's metadata, confirms success.
  async function submitTransfer(statements: D1PreparedStatement[], transactionId: string, sourceIds: string[], walletLabel: string) {
    let transaction: SimplePaymentTransactionItem | undefined | null;
    try {
      const result = await context.env.DB.batch([...statements, transferRecord(transactionId)]);
      const lookup = result.at(-1);
      if (!lookup?.success) throw new Error("Transfer outcome is unavailable");
      transaction = lookup.results[0] as SimplePaymentTransactionItem | undefined;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      try {
        transaction = await transferRecord(transactionId).first<SimplePaymentTransactionItem>();
        if (!transaction) {
          const saved = await readReplay();
          if (saved) return { replay: saved };
        }
      } catch (lookupError) {
        if (lookupError instanceof ApiError) throw lookupError;
      }
      if (!transaction) {
        throw new ApiError(503, "TRANSFER_STATUS_UNCERTAIN", "The transfer could not be confirmed. Retry this same submission to check its status.");
      }
    }
    if (transaction) return { transaction };
    const saved = await readReplay();
    if (saved) return { replay: saved };

    const balance = await context.env.DB.prepare(`SELECT COALESCE(SUM(available_paise),0) AS available FROM financial_accounts
      WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(sourceIds)).first<number>("available");
    if (Number(balance) < body.amountPaise) {
      throw new ApiError(400, "INSUFFICIENT_BALANCE", `The ${walletLabel} has insufficient available funds.`);
    }
    throw new ApiError(409, "TRANSFER_CONFLICT", "The funding or linked payment request changed. Review the balance and request before sending again.");
  }

  // Validate recipient user
  const recipient = await context.env.DB.prepare(
    "SELECT id, role, display_name, is_active FROM users WHERE id = ?"
  ).bind(body.recipientUserId).first<{ id: string; role: string; display_name: string; is_active: number }>();

  if (!recipient || !recipient.is_active) {
    throw new ApiError(404, "RECIPIENT_NOT_FOUND", "Recipient user not found or is inactive");
  }

  const canonical = await hasCommonEmployeeWallets(context.env.DB);
  if ((!isClient && user.role === "SUPER_ADMIN") || ((!isClient || canonical) && recipient.role === "SUPER_ADMIN")) {
    throw new ApiError(403, "OPERATIONAL_WALLET_FORBIDDEN", "Super Admin does not send or receive operational payments.");
  }

  let linkedRequestId: string | null = null;
  let receiptNotes = body.notes;
  let unallocatedReceipt = false;
  let finalProjectId: string | null = body.projectId || null;
  let paymentType: "MONEY_RECEIVED" | "MONEY_PAID" = "MONEY_RECEIVED";


  // Case A: Paying against an existing request
  if (body.paymentRequestId) {
    const request = await context.env.DB.prepare(
      "SELECT * FROM simple_payment_requests WHERE id = ?"
    ).bind(body.paymentRequestId).first<any>();

    if (!request) {
      throw new ApiError(404, "REQUEST_NOT_FOUND", "Payment request not found");
    }

    const canRecordUnallocated = isClient && Boolean(body.reconciliationReason);
    const requestOpen = request.status === "PENDING" || request.status === "PARTIALLY_PAID";
    if (!requestOpen && !canRecordUnallocated) {
      throw new ApiError(400, "REQUEST_NOT_PENDING", `Payment request is not pending (current status: ${request.status})`);
    }

    // Only the designated recipient is authorized to pay a request.
    if (request.recipient_user_id !== user.id) {
      throw new ApiError(403, "UNAUTHORIZED_PAYER", "You are not the designated recipient for this payment request");
    }
    if (body.recipientUserId !== request.requester_user_id) {
      throw new ApiError(400, "INVALID_RECIPIENT", "Payment must be sent to the requester");
    }

    // Calculate currently paid and committed amounts
    const paidSumRow = await context.env.DB.prepare(`
      SELECT 
        COALESCE(SUM(CASE WHEN status = 'PAID' THEN amount_paise ELSE 0 END), 0) AS paidPaise,
        COALESCE(SUM(CASE WHEN status IN ('PAID', 'AWAITING_VERIFICATION') THEN amount_paise ELSE 0 END), 0) AS committedPaise
      FROM simple_payment_transactions
      WHERE payment_request_id = ?
    `).bind(request.id).first<{ paidPaise: number; committedPaise: number }>();

    const paidPaise = Number(paidSumRow?.paidPaise || 0);
    const committedPaise = Number(paidSumRow?.committedPaise || 0);
    const remainingBalancePaise = Math.max(0, request.amount_paise - paidPaise);
    const availableToPayPaise = Math.max(0, request.amount_paise - committedPaise);

    // Prevent recording payments exceeding the outstanding amount, accounting for pending submissions to avoid duplicate overpayment
    const exceedsRequest = !requestOpen || body.amountPaise > availableToPayPaise;
    if (exceedsRequest && !canRecordUnallocated) {
      const pendingPaise = committedPaise - paidPaise;
      throw new ApiError(
        400,
        "OVERPAYMENT_NOT_ALLOWED",
        `Payment amount of ₹${(body.amountPaise / 100).toFixed(2)} exceeds remaining available balance of ₹${(availableToPayPaise / 100).toFixed(2)}${pendingPaise > 0 ? ` (₹${(pendingPaise / 100).toFixed(2)} is pending verification)` : ""}`
      );
    }

    unallocatedReceipt = exceedsRequest && canRecordUnallocated;
    if (unallocatedReceipt) {
      receiptNotes = `Unallocated receipt for request ${request.id}. ${body.reconciliationReason}
${body.notes}`.trim();
    } else {
      linkedRequestId = request.id;
    }
    finalProjectId = request.project_id || finalProjectId;
    paymentType = user.role === "CLIENT" ? "MONEY_RECEIVED" : "MONEY_PAID";

    if (isClient) {
      if (!finalProjectId) {
        throw new ApiError(400, "PROJECT_REQUIRED", "Project is required for client payments");
      }
      await requireClientPortalPermission(context, "view_payment_requests", finalProjectId);
      await requireClientPortalPermission(context, "make_payments_submit_proof", finalProjectId);
    }
  }

  if (recipient.id === user.id) throw new ApiError(400, "CANNOT_TRANSFER_TO_SELF", "You cannot transfer money to yourself.");
  const ownerFunding = user.role === "OWNER" || (!canonical && isAdmin && user.role !== "ADMIN");

  const capacityParams = [linkedRequestId,linkedRequestId,body.amountPaise] as const;
  if (!body.paymentRequestId || !isClient || unallocatedReceipt) {
    // Case B: Direct payment, including admin settlement of an internal request.
    if (isClient) {
      if (!finalProjectId) {
        throw new ApiError(400, "PROJECT_REQUIRED", "Project is required for client payments");
      }
      await requireClientPortalPermission(context, "make_payments_submit_proof", finalProjectId);
      // Client direct payment to company
      if (!isAdministrativeRole(recipient.role as UserRole)) {
        throw new ApiError(400, "INVALID_RECIPIENT", "Clients can only make payments to company administrators");
      }
      // Check client project access
      const assignment = await context.env.DB.prepare(`
        SELECT 1 FROM project_clients pc
        JOIN clients c ON c.id = pc.client_id
        WHERE c.user_id = ? AND pc.project_id = ?
      `).bind(user.id, finalProjectId).first();

      if (!assignment) {
        throw new ApiError(400, "CLIENT_NOT_ASSIGNED", "You are not assigned to this project");
      }
      paymentType = "MONEY_RECEIVED";
    } else if (ownerFunding) {
      // Reserve from company funds and wait for the employee to accept the allocation.
      if (recipient.role === "CLIENT" || (canonical && (recipient.role === "OWNER" || recipient.role === "SUPER_ADMIN"))) {
        throw new ApiError(400, "INVALID_RECIPIENT", "Administrators can only record outgoing payments to internal users");
      }
      const commonWallet = canonical || usesCommonCompanyWallet(context.env);
      const scopeParams: unknown[] = [];
      const adminScopeSql = user.role === "ADMIN" && user.employeeId
        ? `AND EXISTS (
             SELECT 1 FROM project_employee_assignments admin_pea
             WHERE admin_pea.project_id = fa.project_id
               AND admin_pea.employee_id = ?
               AND admin_pea.removed_at IS NULL
           )`
        : "";
      if (user.role === "ADMIN" && user.employeeId) scopeParams.push(user.employeeId);
      const requestedProjectSql = body.projectId ? "AND fa.project_id = ?" : "";
      if (body.projectId) scopeParams.push(body.projectId);

      const legacyCandidates = commonWallet ? null : await context.env.DB.prepare(`
        SELECT fa.id accountId, fa.project_id projectId, fa.available_paise availablePaise
        FROM financial_accounts fa
        WHERE fa.holder_type = 'COMPANY'
          ${adminScopeSql}
          ${requestedProjectSql}
        ORDER BY fa.available_paise DESC, fa.project_id, fa.id
      `).bind(...scopeParams).all<{ accountId: string; projectId: string; availablePaise: number }>();

      const recipientEmployee = await context.env.DB.prepare(`
        SELECT e.id employeeId, e.full_name employeeName
        FROM employees e
        JOIN users recipient_user ON recipient_user.id = e.user_id AND recipient_user.is_active = 1
        WHERE e.user_id = ?
      `).bind(recipient.id).first<{ employeeId: string; employeeName: string }>();

      if (!recipientEmployee) {
        throw new ApiError(400, "INVALID_RECIPIENT", "Recipient is not an active employee of this company");
      }
      const allocationProjectId = canonical ? finalProjectId : body.projectId;
      if (allocationProjectId) {
        if (canonical) await assertFinancialProject(context.env.DB,user,allocationProjectId);
        const projectAssignment = await context.env.DB.prepare(`
          SELECT 1
          FROM project_employee_assignments pea
          WHERE pea.project_id = ? AND pea.employee_id = ? AND pea.removed_at IS NULL
        `).bind(allocationProjectId, recipientEmployee.employeeId).first();
        if (!projectAssignment) {
          throw new ApiError(400, "RECIPIENT_NOT_ASSIGNED", "Recipient is not assigned to the selected project");
        }
      }
      const wallet = commonWallet ? await requireCompanyWallet(context.env.DB) : null;
      const sourceAccounts = wallet ? [{
        accountId: wallet.id, projectId: null, availablePaise: wallet.availablePaise,
      }] : legacyCandidates?.results ?? [];
      const totalAvailablePaise = sourceAccounts.reduce((sum, account) => sum + Number(account.availablePaise ?? 0), 0);
      if (sourceAccounts.length === 0 || totalAvailablePaise < body.amountPaise) {
        throw new ApiError(400, "INSUFFICIENT_BALANCE", `Payment exceeds the available Company Wallet balance of ${formatCurrencyInr(totalAvailablePaise)}`);
      }

      let destinationProjectId = (commonWallet ? finalProjectId : body.projectId) || sourceAccounts.find((account) => account.availablePaise > 0)?.projectId;
      if (commonWallet && !canonical) {
        const project = await context.env.DB.prepare(`
          SELECT a.project_id AS id FROM project_employee_assignments a
          WHERE a.employee_id = ? AND a.removed_at IS NULL AND (? IS NULL OR a.project_id = ?)
            AND (? IS NULL OR EXISTS (SELECT 1 FROM project_employee_assignments approver
              WHERE approver.employee_id = ? AND approver.project_id = a.project_id AND approver.removed_at IS NULL))
          ORDER BY a.project_id LIMIT 1
        `).bind(recipientEmployee.employeeId, destinationProjectId ?? null, destinationProjectId ?? null,
          user.role === "ADMIN" ? user.employeeId : null, user.role === "ADMIN" ? user.employeeId : null).first<string>("id");
        if (!project) throw new ApiError(403, "ALLOCATION_PROJECT_UNAVAILABLE", "The employee needs an eligible project assignment for the custody account.");
        destinationProjectId = project;
      }
      if (!destinationProjectId && !canonical) throw new ApiError(422, "PROJECT_REQUIRED", "A custody project is required for the allocation.");
      const recipientEmployeeId = recipientEmployee.employeeId;
      finalProjectId = destinationProjectId ?? null;

      const destinationAccount = canonical ? await requireEmployeeWallet(context.env.DB,recipientEmployeeId) : await context.env.DB.prepare(`
        SELECT id FROM financial_accounts
        WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?
      `).bind(destinationProjectId ?? null, recipientEmployeeId).first<{ id: string }>();
      const destinationAccountCreated = !destinationAccount;
      const destinationAccountId = destinationAccount?.id ?? `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      let remainingPaise = body.amountPaise;
      const allocations = sourceAccounts.flatMap((account) => {
        const allocation = Math.min(remainingPaise, Math.max(0, Number(account.availablePaise ?? 0)));
        remainingPaise -= allocation;
        return allocation > 0 ? [{ ...account, allocation }] : [];
      });
      const sourceIds = allocations.map((account) => account.accountId);
      const vaultAccountIds = sourceAccounts.map((account) => account.accountId);
      const allocationCase = allocations.map(() => "WHEN ? THEN ?").join(" ");
      const debitParams = allocations.flatMap((account) => [account.accountId, account.allocation]);
      const transferDate = body.paymentDate || new Date().toISOString().slice(0, 10);
      const reference = body.transactionReference || generateSequenceCode("PAY");
      const notes = body.notes || "";
      const transactionId = `pay_tx_${crypto.randomUUID().replace(/-/g, "")}`;
      const paymentReference = generateSequenceCode("PAY");
      const now = new Date().toISOString();
      const firstTransferId = crypto.randomUUID();
      const fundTransferIdempKey = body.idempotencyKey ? `payment-module:${body.idempotencyKey}` : `payment-module:${transactionId}`;

      const statements = [
        ...(destinationAccountCreated ? [context.env.DB.prepare(`
          INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
          VALUES (?, ?, 'EMPLOYEE', ?, ?, 0, 0)
        `).bind(destinationAccountId, destinationProjectId, recipientEmployeeId, `${recipientEmployee.employeeName} Custody Account`)] : []),
        context.env.DB.prepare(`
          UPDATE financial_accounts
          SET available_paise = available_paise - CASE id ${allocationCase} ELSE 0 END,
              reserved_paise = reserved_paise + CASE id ${allocationCase} ELSE 0 END,
              updated_at = CURRENT_TIMESTAMP
          WHERE id IN (${sourceIds.map(() => "?").join(",")})
            AND (SELECT COALESCE(SUM(available_paise), 0) FROM financial_accounts WHERE id IN (${vaultAccountIds.map(() => "?").join(",")})) >= ?
            AND (SELECT COUNT(*) FROM financial_accounts WHERE id IN (${sourceIds.map(() => "?").join(",")}) AND available_paise >= CASE id ${allocationCase} ELSE 0 END) = ?
            AND ${requestCapacitySql()}
        `).bind(...debitParams, ...debitParams, ...sourceIds, ...vaultAccountIds, body.amountPaise, ...sourceIds, ...debitParams, allocations.length,...capacityParams),
        ...allocations.map((account, index) => context.env.DB.prepare(`
          INSERT INTO fund_transfers (
            id, project_id, from_account_id, to_account_id, amount_paise, transfer_date,
            payment_mode, reference, notes, status, transfer_type, initiated_by, decided_by, decided_at, idempotency_key
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_RECEIPT', 'COMPANY_TO_ENGINEER', ?, NULL, NULL, ?
          WHERE ${index === 0 ? `changes() = ${allocations.length}` : "EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'PENDING_RECEIPT')"}
        `).bind(
          index === 0 ? firstTransferId : crypto.randomUUID(),
          account.projectId ?? destinationProjectId ?? null,
          account.accountId,
          destinationAccountId,
          account.allocation,
          transferDate,
          body.paymentMethod,
          transactionId,
          notes,
          user.id,
          index === 0 ? fundTransferIdempKey : `${fundTransferIdempKey}:${index}`,
          ...(index === 0 ? [] : [firstTransferId]),
        )),
        context.env.DB.prepare(`
          INSERT INTO simple_payment_transactions (
            id, payment_reference, payment_request_id, payer_user_id, payer_role,
            recipient_user_id, recipient_role, payment_type, project_id, amount_paise,
            currency, payment_method, payment_date, transaction_reference, proof_r2_key,
            proof_file_name, notes, status, verified_by, verified_at, idempotency_key, created_at, updated_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, 'INTERNAL_TRANSFER', ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'AWAITING_VERIFICATION', NULL, NULL, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ?)
        `).bind(
          transactionId, paymentReference, linkedRequestId, user.id, user.role, recipient.id, recipient.role,
          destinationProjectId ?? null, body.amountPaise, body.paymentMethod, transferDate, reference,
          body.proofR2Key || null, body.proofFileName || null, notes,
          body.idempotencyKey || null, now, now, firstTransferId,
        ),
        ...(retry ? [retry.statement(transactionId)] : []),
        ...(linkedRequestId ? [updatePaymentRequest(context.env.DB,linkedRequestId,
          "EXISTS (SELECT 1 FROM simple_payment_transactions WHERE id=?)",[transactionId])] : []),
      ];
      const { transaction: createdTx, replay } = await submitTransfer(statements, transactionId, vaultAccountIds, "Company Wallet");
      if (replay) return replay;
      await createNotification(context.env.DB, {
        userId: recipient.id,
        projectId: destinationProjectId ?? null,
        type: "PAYMENT_ACCEPTANCE_REQUIRED",
        title: "Incoming payment awaiting acceptance",
        message: `${user.displayName} sent ${formatCurrencyInr(body.amountPaise)} to your Employee Vault. Accept or reject it from Payment Requests.`,
        targetPath: "/payments?tab=requests",
        dedupeKey: `payment-acceptance:${transactionId}`,
      });
      return context.json({ message: "Payment is pending employee acceptance", transaction: createdTx }, 201);
    } else {
      // Employee money transfer (Employee -> internal user)
      if (recipient.role === "CLIENT") {
        throw new ApiError(400, "INVALID_RECIPIENT", "Employees cannot transfer money to clients");
      }
      const assignedProjectRequired = Boolean(finalProjectId);
      if (!finalProjectId && !canonical) {
        const candidates = await context.env.DB.prepare(`
          SELECT fa.project_id AS projectId
          FROM financial_accounts fa
          JOIN employees sender_e ON sender_e.id = fa.holder_employee_id AND sender_e.user_id = ?
          WHERE fa.holder_type = 'EMPLOYEE' AND fa.available_paise >= ?
          ORDER BY fa.project_id
        `).bind(user.id, body.amountPaise).all<{ projectId: string }>();
        const projectIds = [...new Set((candidates.results ?? []).map((row) => row.projectId))];
        if (projectIds.length === 0) {
          throw new ApiError(400, "INSUFFICIENT_BALANCE", "No eligible employee vault has sufficient balance for this transfer");
        }
        if (projectIds.length > 1) {
          throw new ApiError(409, "AMBIGUOUS_VAULT", "Multiple eligible project vaults can fund this transfer; the project-scoped ledger cannot choose one safely");
        }
        finalProjectId = projectIds[0]!;
      }

      const transferProjectId = finalProjectId;

      // Project-specific transfers retain assignment validation. Company-level
      // internal wallet transfers use the sender's existing vault only.
      const senderEmployee = await context.env.DB.prepare(`
        SELECT e.id, e.full_name
        FROM employees e
        ${assignedProjectRequired ? "JOIN project_employee_assignments pea ON pea.employee_id = e.id" : ""}
        WHERE e.user_id = ? ${assignedProjectRequired ? "AND pea.project_id = ? AND pea.removed_at IS NULL" : ""}
      `).bind(...(assignedProjectRequired ? [user.id, transferProjectId] : [user.id])).first<{ id: string; full_name: string }>();

      if (!senderEmployee) {
        throw new ApiError(403, "NOT_ASSIGNED_TO_PROJECT", "You are not assigned to this project");
      }

      // Recipient eligibility is company-level; no project assignment is required.
      const isRecipientAdmin = canonical ? recipient.role === "OWNER" : isAdministrativeRole(recipient.role as UserRole);
      let recipientEmployee: { id: string; full_name: string } | null = null;
      let transferType: "ENGINEER_TO_COMPANY" | "ENGINEER_TO_ENGINEER";

      if (isRecipientAdmin) {
        transferType = "ENGINEER_TO_COMPANY";
      } else {
        transferType = "ENGINEER_TO_ENGINEER";
        recipientEmployee = await context.env.DB.prepare(`
          SELECT e.id, e.full_name
          FROM employees e
          JOIN users u ON u.id = e.user_id
          ${assignedProjectRequired ? "JOIN project_employee_assignments pea ON pea.employee_id = e.id" : ""}
          WHERE e.user_id = ? AND u.is_active = 1 ${assignedProjectRequired ? "AND pea.project_id = ? AND pea.removed_at IS NULL" : ""}
        `).bind(...(assignedProjectRequired ? [recipient.id, transferProjectId] : [recipient.id])).first<{ id: string; full_name: string }>();

        if (!recipientEmployee) {
          throw new ApiError(400, "INVALID_RECIPIENT", "The recipient does not have an active employee wallet");
        }
      }

      // Check sender's available balance in vault account for this project
      const senderAccount = canonical ? await requireEmployeeWallet(context.env.DB,senderEmployee.id) : await context.env.DB.prepare(`
        SELECT id, available_paise
        FROM financial_accounts
        WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?
      `).bind(transferProjectId, senderEmployee.id).first<{ id: string; available_paise: number }>();

      const availableBalance = senderAccount?.available_paise ?? 0;
      if (!senderAccount || availableBalance < body.amountPaise) {
        throw new ApiError(
          400,
          "INSUFFICIENT_BALANCE",
          `Transfer amount of ₹${(body.amountPaise / 100).toFixed(2)} exceeds your available vault balance of ₹${(availableBalance / 100).toFixed(2)}`
        );
      }

      // Ensure destination financial account exists
      let destAccountId: string;
      if (isRecipientAdmin && (canonical || usesCommonCompanyWallet(context.env))) {
        destAccountId = (await requireCompanyWallet(context.env.DB)).id;
      } else if (isRecipientAdmin) {
        let compAcc = await context.env.DB.prepare(`
          SELECT id FROM financial_accounts
          WHERE project_id = ? AND holder_type = 'COMPANY'
        `).bind(transferProjectId).first<{ id: string }>();

        if (!compAcc) {
          const newAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
          await context.env.DB.prepare(`
            INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
            VALUES (?, ?, 'COMPANY', NULL, 'Company account', 0, 0)
          `).bind(newAccId, transferProjectId).run();
          destAccountId = newAccId;
        } else {
          destAccountId = compAcc.id;
        }
      } else if (canonical) {
        destAccountId = (await requireEmployeeWallet(context.env.DB,recipientEmployee!.id)).id;
      } else {
        const empAcc = await context.env.DB.prepare(`
          SELECT id FROM financial_accounts
          WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?
        `).bind(transferProjectId, recipientEmployee!.id).first<{ id: string }>();

        if (!empAcc) {
          const newAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
          await context.env.DB.prepare(`
            INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
            VALUES (?, ?, 'EMPLOYEE', ?, ?, 0, 0)
          `).bind(newAccId, transferProjectId, recipientEmployee!.id, `${recipientEmployee!.full_name} Custody Account`).run();
          destAccountId = newAccId;
        } else {
          destAccountId = empAcc.id;
        }
      }

      const transactionId = `pay_tx_${crypto.randomUUID().replace(/-/g, "")}`;
      const transferId = crypto.randomUUID();
      const paymentReference = generateSequenceCode("PAY");
      const now = new Date().toISOString();
      const transferDate = body.paymentDate || now.slice(0, 10);
      const reference = body.transactionReference || paymentReference;
      const notes = body.notes || "";
      const fundTransferIdempKey = body.idempotencyKey ? `payment-module:${body.idempotencyKey}` : `payment-module:${transactionId}`;

      const transactionProjectId = assignedProjectRequired ? transferProjectId : null;

      // Atomic reservation batch. The destination is credited only when the
      // recipient accepts through the existing verification workflow.
      const { transaction: createdTx, replay } = await submitTransfer([
        context.env.DB.prepare(`
          UPDATE financial_accounts
          SET available_paise = available_paise - ?, reserved_paise = reserved_paise + ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND available_paise >= ? AND ${requestCapacitySql()}
        `).bind(body.amountPaise, body.amountPaise, senderAccount.id, body.amountPaise,...capacityParams),
        context.env.DB.prepare(`
          INSERT INTO fund_transfers (
            id, project_id, from_account_id, to_account_id, amount_paise, transfer_date,
            payment_mode, reference, notes, status, transfer_type, initiated_by, decided_by, decided_at, idempotency_key
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_RECEIPT', ?, ?, NULL, NULL, ?
            WHERE changes() = 1
        `).bind(
          transferId,
          finalProjectId,
          senderAccount.id,
          destAccountId,
          body.amountPaise,
          transferDate,
          body.paymentMethod,
          transactionId,
          notes,
          transferType,
          user.id,
          fundTransferIdempKey
        ),
        context.env.DB.prepare(`
          INSERT INTO simple_payment_transactions (
            id,
            payment_reference,
            payment_request_id,
            payer_user_id,
            payer_role,
            recipient_user_id,
            recipient_role,
            payment_type,
            project_id,
            amount_paise,
            currency,
            payment_method,
            payment_date,
            transaction_reference,
            proof_r2_key,
            proof_file_name,
            notes,
            status,
            verified_by,
            verified_at,
            idempotency_key,
            created_at,
            updated_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, 'INTERNAL_TRANSFER', ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'AWAITING_VERIFICATION', NULL, NULL, ?, ?, ?
            WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'PENDING_RECEIPT')
        `).bind(
          transactionId,
          paymentReference,
          linkedRequestId,
          user.id,
          user.role,
          recipient.id,
          recipient.role,
          transactionProjectId,
          body.amountPaise,
          body.paymentMethod,
          transferDate,
          reference,
          body.proofR2Key || null,
          body.proofFileName || null,
          notes,
          body.idempotencyKey || null,
          now,
          now,
          transferId
        ),
        ...(retry ? [retry.statement(transactionId)] : []),
        ...(linkedRequestId ? [updatePaymentRequest(context.env.DB,linkedRequestId,
          "EXISTS (SELECT 1 FROM simple_payment_transactions WHERE id=?)",[transactionId])] : []),
      ], transactionId, [senderAccount.id], "Employee Wallet");
      if (replay) return replay;

      await createNotification(context.env.DB, {
        userId: recipient.id,
        projectId: transactionProjectId,
        type: "PAYMENT_ACCEPTANCE_REQUIRED",
        title: "Incoming payment awaiting acceptance",
        message: `${user.displayName} sent ${formatCurrencyInr(body.amountPaise)} to your Employee Vault. Accept or reject it from Payment Requests.`,
        targetPath: "/payments?tab=requests",
        dedupeKey: `payment-acceptance:${transactionId}`,
      });
      return context.json({
        message: "Payment is pending recipient acceptance",
        transaction: createdTx,
      }, 201);
    }
  }

  const transactionId = `pay_tx_${crypto.randomUUID().replace(/-/g, "")}`;
  const paymentReference = generateSequenceCode("PAY");
  const now = new Date().toISOString();

  // Insert transaction
  const insert = context.env.DB.prepare(`
    INSERT INTO simple_payment_transactions (
      id,
      payment_reference,
      payment_request_id,
      payer_user_id,
      payer_role,
      recipient_user_id,
      recipient_role,
      payment_type,
      project_id,
      amount_paise,
      currency,
      payment_method,
      payment_date,
      transaction_reference,
      proof_r2_key,
      proof_file_name,
      notes,
      status,
      idempotency_key,
      created_at,
      updated_at
    ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'AWAITING_VERIFICATION', ?, ?, ?
    WHERE ${requestCapacitySql()}
  `).bind(
    transactionId,
    paymentReference,
    linkedRequestId,
    user.id,
    user.role,
    recipient.id,
    recipient.role,
    paymentType,
    finalProjectId,
    body.amountPaise,
    body.paymentMethod,
    body.paymentDate || now.slice(0, 10),
    body.transactionReference || "",
    body.proofR2Key || null,
    body.proofFileName || null,
    receiptNotes,
    body.idempotencyKey || null,
    now,
    now,
    ...capacityParams
  );

  const {result,replay:concurrentReplay} = await write([
    insert,...(retry ? [retry.statement(transactionId)] : []),
    ...(linkedRequestId ? [updatePaymentRequest(context.env.DB,linkedRequestId,
      "EXISTS (SELECT 1 FROM simple_payment_transactions WHERE id=?)",[transactionId])] : []),
  ]);
  if (concurrentReplay) return concurrentReplay;
  if (!result?.[0]?.meta.changes) {
    throw new ApiError(409,"REQUEST_CAPACITY_CHANGED","The remaining payable amount changed. Refresh the request and try again.");
  }

  const created = await context.env.DB.prepare(`
    SELECT 
      t.id,
      t.payment_reference AS paymentReference,
      t.payment_request_id AS paymentRequestId,
      r.request_number AS requestNumber,
      t.payer_user_id AS payerUserId,
      u1.display_name AS payerName,
      t.payer_role AS payerRole,
      t.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      t.recipient_role AS recipientRole,
      t.payment_type AS paymentType,
      t.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      t.amount_paise AS amountPaise,
      t.currency,
      t.payment_method AS paymentMethod,
      t.payment_date AS paymentDate,
      t.transaction_reference AS transactionReference,
      t.proof_r2_key AS proofR2Key,
      t.proof_file_name AS proofFileName,
      t.notes,
      t.status,
      t.verified_by AS verifiedBy,
      t.verified_at AS verifiedAt,
      t.rejection_reason AS rejectionReason,
      t.idempotency_key AS idempotencyKey,
      t.created_at AS createdAt,
      t.updated_at AS updatedAt
    FROM simple_payment_transactions t
    JOIN users u1 ON u1.id = t.payer_user_id
    JOIN users u2 ON u2.id = t.recipient_user_id
    LEFT JOIN simple_payment_requests r ON r.id = t.payment_request_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE t.id = ?
  `).bind(transactionId).first<SimplePaymentTransactionItem>();

  return context.json({
    message: "Payment recorded successfully and is awaiting verification",
    transaction: created,
  }, 201);
});

// -------------------------------------------------------------
// POST /api/payments/record
// Admin or Employee records outgoing payment (Money Paid to employee)
// -------------------------------------------------------------
paymentRoutes.post("/record", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  if (user.role === "CLIENT") {
    throw new ApiError(403, "RECORD_PAYMENT_FORBIDDEN", "Clients cannot record payments");
  }

  const body = await parseJson(context, recordAdminPaymentSchema);

  if (body.paymentType !== "MONEY_RECEIVED" && !(await getActivePlan(context)).features.includes("money_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Internal disbursements require Business.");
  }
  const retry = await paymentRetry(context.env.DB,"RECORD_SIMPLE_PAYMENT",body.idempotencyKey,user.id,body);
  const replay = await retry?.replay();
  if (replay) return context.json({transactionId:replay.id,isDuplicate:true});
  if (body.idempotencyKey && await context.env.DB.prepare(
    "SELECT 1 FROM simple_payment_transactions WHERE idempotency_key=?",
  ).bind(body.idempotencyKey).first()) {
    throw new ApiError(409,"PAYMENT_RETRY_CONFLICT","This historical payment key is already recorded.");
  }

  if (body.paymentType !== "MONEY_RECEIVED" && await hasCommonEmployeeWallets(context.env.DB)) {
    throw new ApiError(409, "CUSTODY_TRANSFER_REQUIRED", "Use the wallet transfer action to reserve funds from the sender’s wallet.");
  }

  // Validate project
  const project = await context.env.DB.prepare(
    "SELECT id, name FROM projects WHERE id = ?"
  ).bind(body.projectId).first<{ id: string; name: string }>();

  if (!project) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  if (user.role === "ADMIN") await assertFinancialProject(context.env.DB,user,body.projectId);

  // If user is not admin, ensure they are assigned to this project
  if (!isAdministrativeRole(user.role)) {
    const userAssignment = await context.env.DB.prepare(`
      SELECT 1 FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      WHERE e.user_id = ? AND pea.project_id = ? AND pea.removed_at IS NULL
    `).bind(user.id, body.projectId).first();

    if (!userAssignment) {
      throw new ApiError(403, "FORBIDDEN", "You are not assigned to this project");
    }
  }

  // Validate partner user
  const partner = await context.env.DB.prepare(
    "SELECT id, role, display_name, is_active FROM users WHERE id = ?"
  ).bind(body.partnerUserId).first<{ id: string; role: string; display_name: string; is_active: number }>();

  if (!partner || !partner.is_active) {
    throw new ApiError(404, "PARTNER_NOT_FOUND", "Selected client or employee user was not found or is inactive");
  }

  let payerUserId: string;
  let payerRole: string;
  let recipientUserId: string;
  let recipientRole: string;

  if (body.paymentType === "MONEY_RECEIVED") {
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "FORBIDDEN", "Only administrators can record incoming client payments");
    }
    // Client paying to Company
    if (partner.role !== "CLIENT") {
      throw new ApiError(400, "INVALID_PARTNER", "Received From user must be a Client");
    }
    // Check client is assigned to project
    const assignment = await context.env.DB.prepare(`
      SELECT 1 FROM project_clients pc
      JOIN clients c ON c.id = pc.client_id
      WHERE c.user_id = ? AND pc.project_id = ?
    `).bind(partner.id, body.projectId).first();

    if (!assignment) {
      throw new ApiError(400, "CLIENT_NOT_ASSIGNED", "The selected client is not assigned to this project");
    }

    payerUserId = partner.id;
    payerRole = partner.role;
    recipientUserId = user.id;
    recipientRole = user.role;
  } else {
    // Money Paid: Company paying to Employee
    if (partner.role === "CLIENT") {
      throw new ApiError(400, "INVALID_PARTNER", "Paid To user must be an assigned employee");
    }
    // Check employee is assigned to project
    const assignment = await context.env.DB.prepare(`
      SELECT 1 FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      WHERE e.user_id = ? AND pea.project_id = ? AND pea.removed_at IS NULL
    `).bind(partner.id, body.projectId).first();

    if (!assignment) {
      throw new ApiError(400, "EMPLOYEE_NOT_ASSIGNED", "The selected employee is not assigned to this project");
    }

    payerUserId = user.id;
    payerRole = user.role;
    recipientUserId = partner.id;
    recipientRole = partner.role;
  }

  const transactionId = `pay_tx_${crypto.randomUUID().replace(/-/g, "")}`;
  const paymentReference = generateSequenceCode("PAY");
  const now = new Date().toISOString();

  const insert = context.env.DB.prepare(`
    INSERT INTO simple_payment_transactions (
      id,
      payment_reference,
      payment_request_id,
      payer_user_id,
      payer_role,
      recipient_user_id,
      recipient_role,
      payment_type,
      project_id,
      amount_paise,
      currency,
      payment_method,
      payment_date,
      transaction_reference,
      proof_r2_key,
      proof_file_name,
      notes,
      status,
      idempotency_key,
      created_at,
      updated_at
    ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, 'AWAITING_VERIFICATION', ?, ?, ?)
  `).bind(
    transactionId,
    paymentReference,
    payerUserId,
    payerRole,
    recipientUserId,
    recipientRole,
    body.paymentType,
    body.projectId,
    body.amountPaise,
    body.paymentMethod,
    body.paymentDate,
    body.transactionReference || "",
    body.proofR2Key || null,
    body.proofFileName || null,
    body.notes || "",
    body.idempotencyKey || null,
    now,
    now
  );

  try {
    await context.env.DB.batch([insert,...(retry ? [retry.statement(transactionId)] : [])]);
  } catch (error) {
    const replay = await retry?.replay();
    if (replay) return context.json({transactionId:replay.id,isDuplicate:true});
    throw error;
  }

  const created = await context.env.DB.prepare(`
    SELECT 
      t.id,
      t.payment_reference AS paymentReference,
      t.payment_request_id AS paymentRequestId,
      t.payer_user_id AS payerUserId,
      u1.display_name AS payerName,
      t.payer_role AS payerRole,
      t.recipient_user_id AS recipientUserId,
      u2.display_name AS recipientName,
      t.recipient_role AS recipientRole,
      t.payment_type AS paymentType,
      t.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      t.amount_paise AS amountPaise,
      t.currency,
      t.payment_method AS paymentMethod,
      t.payment_date AS paymentDate,
      t.transaction_reference AS transactionReference,
      t.proof_r2_key AS proofR2Key,
      t.proof_file_name AS proofFileName,
      t.notes,
      t.status,
      t.created_at AS createdAt,
      t.updated_at AS updatedAt
    FROM simple_payment_transactions t
    JOIN users u1 ON u1.id = t.payer_user_id
    JOIN users u2 ON u2.id = t.recipient_user_id
    LEFT JOIN projects p ON p.id = t.project_id
    WHERE t.id = ?
  `).bind(transactionId).first<SimplePaymentTransactionItem>();

  return context.json({
    message: "Payment recorded successfully and is awaiting verification",
    transaction: created,
  }, 201);
});

// -------------------------------------------------------------
// POST /api/payments/transactions/:id/verify
// Verify payment receipt and post to Money Management balances
// -------------------------------------------------------------
paymentRoutes.post("/transactions/:id/verify", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const transactionId = context.req.param("id");

  const tx = await context.env.DB.prepare(
    "SELECT * FROM simple_payment_transactions WHERE id = ?"
  ).bind(transactionId).first<any>();

  if (!tx) {
    throw new ApiError(404, "TRANSACTION_NOT_FOUND", "Payment transaction not found");
  }

  if (user.role === "CLIENT") {
    if (!tx.project_id) throw new ApiError(403, "PROJECT_REQUIRED", "This payment is not available in your project scope");
    await assertProjectAccess(context, tx.project_id);
  } else if (!isAdministrativeRole(user.role)) {
    if (tx.project_id && tx.payment_type !== "INTERNAL_TRANSFER") {
      await assertProjectAccess(context, tx.project_id);
    }
  }

  // Senders cannot verify their own payment claim
  if (tx.payer_user_id === user.id) {
    throw new ApiError(403, "SELF_VERIFICATION_FORBIDDEN", "Payment sender cannot verify their own payment claim");
  }

  const isMoneyReceived = tx.payment_type === "MONEY_RECEIVED" || tx.payer_role === "CLIENT";

  const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
  if (expenseOnly && !isMoneyReceived) throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Wallet transfers require Business.");

  if (isMoneyReceived) {
    // Client -> Admin payment: Verified by Admin
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "VERIFICATION_FORBIDDEN", "Only authorized administrators can verify client payments");
    }
    if (tx.project_id) await assertFinancialProject(context.env.DB,user,tx.project_id);
  } else {
    // Admin -> Employee payment: Verified by the recipient Employee
    if (user.id !== tx.recipient_user_id && !isAdministrativeRole(user.role)) {
      throw new ApiError(403, "CONFIRMATION_FORBIDDEN", "Only the recipient employee can confirm receipt of this payment");
    }
  }

  const options = z.object({
    idempotencyKey:z.string().trim().min(1).max(120).optional(),
    reconcileExcess:z.boolean().optional(),
    reason:z.string().trim().max(1000).optional(),
  }).safeParse(await context.req.json().catch(() => ({})));
  if (!options.success) throw new ApiError(422,"INVALID_PAYMENT_DECISION","Enter a valid payment decision.");
  const retry = await paymentRetry(context.env.DB,"VERIFY_CLIENT_RECEIPT",options.data.idempotencyKey,user.id,
    {transactionId,...options.data});
  if (isMoneyReceived) {
    const prior = await retry?.replay();
    if (prior) return context.json({success:true,receiptId:prior.id,isDuplicate:true});
  }
  if (tx.status !== "AWAITING_VERIFICATION") {
    throw new ApiError(400,"ALREADY_DECIDED",`Payment transaction is already ${tx.status}`);
  }

  const now = new Date().toISOString();
  const amountPaise = Number(tx.amount_paise);
  const projectId = tx.project_id;

  if (tx.payment_type === "INTERNAL_TRANSFER" && await hasLinkedPaymentTransfers(context.env.DB,tx)) {
    await decideLinkedPayment(context.env.DB,tx,user,"CONFIRMED","Accepted by recipient");
    await createNotification(context.env.DB,{
      userId:tx.payer_user_id,projectId:tx.project_id,type:"PAYMENT_ACCEPTED",
      title:"Payment accepted",message:"The recipient accepted the wallet transfer.",
      targetPath:"/payments?tab=history",dedupeKey:`payment-decision:${tx.id}`,
    });
    return context.json({success:true,message:"Payment accepted."});
  }

  const canonical = await hasCommonEmployeeWallets(context.env.DB);
  const commonWallet = canonical || usesCommonCompanyWallet(context.env);
  if (isMoneyReceived) {
    if (!projectId) throw new ApiError(422,"PROJECT_REQUIRED","A project is required to verify client receipts.");
    const db = context.env.DB;
    const client = await db.prepare("SELECT id FROM clients WHERE user_id=?").bind(tx.payer_user_id).first<{id:string}>();
    if (!client) throw new ApiError(422,"CLIENT_NOT_FOUND","The receipt payer does not have a client record.");
    const receiptId = crypto.randomUUID();
    const duplicate = receiptDuplicateQuery(client.id,projectId,tx.transaction_reference,tx.proof_r2_key,receiptId,tx.payment_method);
    const evidence = {amount:amountPaise,date:String(tx.payment_date),method:String(tx.payment_method)};
    const requestId = tx.payment_request_id as string | null;
    const resolveDuplicate = async (id: string) => {
      await db.batch([
        db.prepare(`UPDATE simple_payment_transactions SET status='REJECTED',verified_by=?,verified_at=CURRENT_TIMESTAMP,
          updated_at=CURRENT_TIMESTAMP,rejection_reason=? WHERE id=? AND status='AWAITING_VERIFICATION'`)
          .bind(user.id,`Duplicate of receipt ${id}`,transactionId),
        ...(retry ? [retry.statement(id)] : []),
        ...(requestId ? [updatePaymentRequest(db,requestId)] : []),
      ]).catch(async error => {
        if (!(await retry?.replay())) throw error;
      });
      return context.json({success:true,receiptId:id,isDuplicate:true});
    };
    const original = await originalReceipt(db,duplicate,evidence);
    if (original) return resolveDuplicate(original);
    const reconcile = Boolean(requestId && options.data.reconcileExcess);
    if (reconcile && !options.data.reason) {
      throw new ApiError(422,"RECONCILIATION_REASON_REQUIRED","Enter a reason to record this receipt separately from its request.");
    }
    const reason = reconcile ? `Unallocated receipt for request ${requestId}. ${options.data.reason}` : "Verified via Payments Module";
    let accountId: string | null = null;
    if (!expenseOnly && commonWallet) {
      accountId = (await requireCompanyWallet(db)).id;
    } else if (!expenseOnly) {
      const current = await db.prepare("SELECT id FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY' LIMIT 1")
        .bind(projectId).first<string>("id");
      accountId = current ?? crypto.randomUUID();
      if (!current) await db.prepare(`INSERT INTO financial_accounts (id,project_id,holder_type,name)
        SELECT ?,?,'COMPANY','Company account' WHERE NOT EXISTS
          (SELECT 1 FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY')`).bind(accountId,projectId,projectId).run();
      if (!current) accountId = (await db.prepare("SELECT id FROM financial_accounts WHERE project_id=? AND holder_type='COMPANY' LIMIT 1")
        .bind(projectId).first<string>("id"))!;
    }
    const posting = accountId ? prepareCompanyWalletCollection(db,{
      projectId,amountPaise,referenceType:"PAYMENT_MODULE",referenceId:transactionId,actorId:user.id,accountId,
    }) : null;
    try {
      const result = await db.batch([
        db.prepare(`UPDATE simple_payment_transactions SET status='PAID',verified_by=?,verified_at=?,updated_at=?,
          payment_request_id=CASE WHEN ? THEN NULL ELSE payment_request_id END
          WHERE id=? AND status='AWAITING_VERIFICATION' AND NOT EXISTS (${duplicate.sql})
            AND NOT EXISTS (SELECT 1 FROM ledger_entries WHERE reference_type='PAYMENT_MODULE' AND reference_id=? AND direction='CREDIT')
            AND ${requestCapacitySql("'PAID'")}`).bind(user.id,now,now,Number(reconcile),transactionId,...duplicate.params,
          transactionId,reconcile ? null : requestId,requestId,amountPaise),
        ...(posting?.statements ?? []),
        db.prepare(`INSERT INTO client_payment_submissions (id,project_id,client_id,amount_paise,payment_date,payment_mode,
          transaction_reference,notes,status,intended_recipient_type,receiving_account_id,submitted_by,decided_by,decided_at,
          decision_reason,receipt_r2_key,receipt_file_name)
          SELECT ?,?,?,?,?,?,?,?,'CONFIRMED','COMPANY',?,?,?,?,?,?,? WHERE ${posting ? "EXISTS (SELECT 1 FROM ledger_entries WHERE id=?)" : "changes()=1"}`)
          .bind(receiptId,projectId,client.id,amountPaise,tx.payment_date,tx.payment_method,tx.transaction_reference || "",tx.notes || "",
            accountId,tx.payer_user_id,user.id,now,reason,tx.proof_r2_key,tx.proof_file_name,...(posting ? [posting.ledgerId] : [])),
        ...(retry ? [retry.statement(receiptId)] : []),
        ...(requestId ? [updatePaymentRequest(db,requestId,"EXISTS (SELECT 1 FROM client_payment_submissions WHERE id=?)",[receiptId])] : []),
      ]);
      if (!result[0]?.meta.changes) {
        const duplicateId = await originalReceipt(db,duplicate,evidence);
        if (duplicateId) return resolveDuplicate(duplicateId);
        throw new ApiError(409,requestId && !reconcile ? "RECEIPT_RECONCILIATION_REQUIRED" : "PAYMENT_POSTING_CONFLICT",
          requestId && !reconcile ? "This receipt remains pending. Record it separately with a reconciliation reason if it exceeds the request."
            : "The client receipt was already processed or requires reconciliation.");
      }
      return context.json({success:true,receiptId,message:"Payment verified."});
    } catch (error) {
      const prior = await retry?.replay();
      if (prior) return context.json({success:true,receiptId:prior.id,isDuplicate:true});
      throw error;
    }
  }

  const isVaultTransfer = Boolean(projectId && !isMoneyReceived && isAdministrativeRole(tx.payer_role));
  if (tx.payment_type === "INTERNAL_TRANSFER" || (commonWallet && !isVaultTransfer)) {
    throw new ApiError(409, "CUSTODY_TRANSFER_REQUIRED", "This payment has no reserved custody funds. Submit it through the wallet transfer workflow.");
  }
  if (isVaultTransfer) {
    const db = context.env.DB;
    const employee = await db.prepare(`
      SELECT e.id, e.full_name FROM employees e
      JOIN project_employee_assignments a ON a.employee_id = e.id
      WHERE e.user_id = ? AND a.project_id = ? AND a.removed_at IS NULL
    `).bind(tx.recipient_user_id, projectId).first<{ id: string; full_name: string }>();
    if (!employee) {
      throw new ApiError(409, "EMPLOYEE_NOT_ASSIGNED", "The recipient needs an active assignment to the payment project");
    }

    if (commonWallet) await requireCompanyWallet(db);
    const transferId = crypto.randomUUID();
    const eligiblePayment = `EXISTS (
      SELECT 1 FROM simple_payment_transactions WHERE id = ? AND status = 'AWAITING_VERIFICATION'
    ) AND NOT EXISTS (
      SELECT 1 FROM ledger_entries WHERE reference_type = 'PAYMENT_MODULE' AND reference_id = ?
    )`;
    const posting = "SELECT 1 FROM fund_transfers WHERE id = ?";
    const result = await db.batch([
      ...(!commonWallet ? [db.prepare(`
        INSERT INTO financial_accounts (id, project_id, holder_type, name)
        SELECT ?, ?, 'COMPANY', 'Company account'
        WHERE ${eligiblePayment} AND NOT EXISTS (
          SELECT 1 FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'
        )
      `).bind(crypto.randomUUID(), projectId, transactionId, transactionId, projectId)] : []),
      ...(!canonical ? [db.prepare(`
        INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name)
        SELECT ?, ?, 'EMPLOYEE', ?, ? WHERE ${eligiblePayment}
        ON CONFLICT(project_id, holder_type, holder_employee_id) DO NOTHING
      `).bind(crypto.randomUUID(), projectId, employee.id, `${employee.full_name} Custody Account`, transactionId, transactionId)] : []),
      db.prepare(`
        INSERT INTO fund_transfers (
          id, project_id, from_account_id, to_account_id, amount_paise, transfer_date,
          payment_mode, reference, notes, status, transfer_type, initiated_by, decided_by, decided_at, idempotency_key
        )
        SELECT ?, ?, source.id, destination.id, ?, ?, ?, ?, ?,
               'CONFIRMED', 'COMPANY_TO_ENGINEER', ?, ?, ?, ?
        FROM financial_accounts source
        JOIN financial_accounts destination ON destination.project_id IS ?
        WHERE ${commonWallet ? "source.id = ?" : "source.project_id = ?"} AND source.holder_type = 'COMPANY'
          AND destination.holder_type = 'EMPLOYEE' AND destination.holder_employee_id = ?
          AND source.available_paise >= ?
          AND ${eligiblePayment}
        ORDER BY source.created_at, source.id LIMIT 1
      `).bind(transferId,projectId, amountPaise, tx.payment_date, tx.payment_method,
        tx.transaction_reference || tx.payment_reference, tx.notes || "",
        tx.payer_user_id, user.id, now, `payment-module:${transactionId}`,
        canonical ? null : projectId, commonWallet ? companyWalletAccountId : projectId, employee.id, amountPaise, transactionId, transactionId),
      ...(["DEBIT", "CREDIT"] as const).flatMap((direction) => {
        const debit = direction === "DEBIT";
        const accountColumn = debit ? "from_account_id" : "to_account_id";
        return [
          db.prepare(`
            UPDATE financial_accounts SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = (SELECT ${accountColumn} FROM fund_transfers WHERE id = ?)
          `).bind(debit ? -amountPaise : amountPaise, transferId),
          db.prepare(`
            INSERT INTO ledger_entries (
              id, project_id, account_id, transaction_type, direction, amount_paise,
              reference_type, reference_id, description, created_by
            )
            SELECT ?, project_id, ${accountColumn}, 'INTERNAL_TRANSFER', ?, amount_paise,
                   'PAYMENT_MODULE', ?, 'Project funding payment verified', ?
            FROM fund_transfers WHERE id = ?
          `).bind(crypto.randomUUID(), direction, transactionId, user.id, transferId),
        ];
      }),
      db.prepare(`
        UPDATE simple_payment_transactions SET status = 'PAID', verified_by = ?, verified_at = ?, updated_at = ?
        WHERE id = ? AND status = 'AWAITING_VERIFICATION' AND EXISTS (${posting})
      `).bind(user.id, now, now, transactionId, transferId),
    ]);
    if (!result.at(-1)?.meta.changes) {
      throw new ApiError(409, "PAYMENT_POSTING_CONFLICT", "Payment was already decided or requires ledger reconciliation");
    }
  } else if (projectId) {
    // Get or create company financial account for this project
    let companyAccount = await context.env.DB.prepare(
      "SELECT id, available_paise, reserved_paise FROM financial_accounts WHERE project_id = ? AND holder_type = 'COMPANY'"
    ).bind(projectId).first<{ id: string; available_paise: number; reserved_paise: number }>();

    if (!companyAccount) {
      const newAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await context.env.DB.prepare(`
        INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
        VALUES (?, ?, 'COMPANY', NULL, 'Company account', 0, 0)
      `).bind(newAccId, projectId).run();
      companyAccount = { id: newAccId, available_paise: 0, reserved_paise: 0 };
    }

    {
      // Money Paid (Company -> Employee)
      // 1. Deduct available balance (can become negative)
      await context.env.DB.prepare(`
        UPDATE financial_accounts
        SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).bind(amountPaise, companyAccount.id).run();

      // 2. Post debit entry to ledger_entries
      const ledgerId = `led_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await context.env.DB.prepare(`
        INSERT INTO ledger_entries (
          id, project_id, account_id, transaction_type, direction, amount_paise, reference_type, reference_id, description, created_by
        ) VALUES (
          ?, ?, ?, 'EXPENSE', 'DEBIT', ?, 'PAYMENT_MODULE', ?, 'Company payment to employee verified', ?
        )
      `).bind(ledgerId, projectId, companyAccount.id, amountPaise, transactionId, user.id).run();
    }
  }

  // Mark transaction PAID
  if (!isVaultTransfer) await context.env.DB.prepare(`
    UPDATE simple_payment_transactions
    SET status = 'PAID', verified_by = ?, verified_at = ?, updated_at = ?
    WHERE id = ?
  `).bind(user.id, now, now, transactionId).run();

  // If linked to payment request, update request status and paid_amount_paise
  if (tx.payment_request_id) {
    const verifiedSum = await context.env.DB.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS totalPaid
      FROM simple_payment_transactions
      WHERE payment_request_id = ? AND status = 'PAID'
    `).bind(tx.payment_request_id).first<{ totalPaid: number }>();

    const totalPaid = Number(verifiedSum?.totalPaid || 0);

    const req = await context.env.DB.prepare(
      "SELECT amount_paise FROM simple_payment_requests WHERE id = ?"
    ).bind(tx.payment_request_id).first<{ amount_paise: number }>();

    const targetAmount = Number(req?.amount_paise || 0);
    const isFullyPaid = totalPaid >= targetAmount;

    const pendingTx = await context.env.DB.prepare(`
      SELECT COUNT(*) AS count
      FROM simple_payment_transactions
      WHERE payment_request_id = ? AND status = 'AWAITING_VERIFICATION'
    `).bind(tx.payment_request_id).first<{ count: number }>();
    const hasAwaitingTx = Number(pendingTx?.count || 0) > 0;

    const requestStatus = isFullyPaid
      ? "PAID"
      : hasAwaitingTx
        ? "AWAITING_VERIFICATION"
        : totalPaid > 0
          ? "PARTIALLY_PAID"
          : "PENDING";

    await context.env.DB.prepare(`
      UPDATE simple_payment_requests
      SET status = ?, paid_amount_paise = ?, updated_at = ?
      WHERE id = ?
    `).bind(requestStatus, totalPaid, now, tx.payment_request_id).run();
  }

  return context.json({
    success: true,
    message: "Payment successfully verified and marked as Paid",
  });
});

// -------------------------------------------------------------
// POST /api/payments/transactions/:id/reject
// Reject a recorded payment claim with reason
// -------------------------------------------------------------
paymentRoutes.post("/transactions/:id/cancel", async context => {
  if (!(await getActivePlan(context)).features.includes("money_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Wallet transfers require Business.");
  }
  const tx = await context.env.DB.prepare("SELECT * FROM simple_payment_transactions WHERE id=?")
    .bind(context.req.param("id")).first<any>();
  if (!tx || tx.payer_user_id !== context.get("user").id || tx.payment_type !== "INTERNAL_TRANSFER" ||
      !await hasLinkedPaymentTransfers(context.env.DB,tx)) {
    throw new ApiError(404,"TRANSFER_NOT_FOUND","Pending wallet transfer not found.");
  }
  await decideLinkedPayment(context.env.DB,tx,context.get("user"),"CANCELLED","Cancelled by sender");
  await createNotification(context.env.DB, {
    userId: tx.recipient_user_id, projectId: tx.project_id, type: "PAYMENT_CANCELLED",
    title: "Payment cancelled", message: "The sender cancelled this pending transfer.",
    targetPath: "/payments?tab=history", dedupeKey: `payment-decision:${tx.id}`,
  });
  return context.json({success:true});
});

paymentRoutes.post("/transactions/:id/reject", async (context) => {
  await ensurePaymentModuleTables(context.env.DB);
  const user = context.get("user") as AuthUser;
  const transactionId = context.req.param("id");
  const body = await parseJson(context, rejectSimplePaymentTransactionSchema);

  const tx = await context.env.DB.prepare(
    "SELECT * FROM simple_payment_transactions WHERE id = ?"
  ).bind(transactionId).first<any>();

  if (tx && tx.payment_type !== "MONEY_RECEIVED" && tx.payer_role !== "CLIENT" &&
      !(await getActivePlan(context)).features.includes("money_management")) {
    throw new ApiError(403,"PLAN_FEATURE_UNAVAILABLE","Wallet transfers require Business.");
  }
  if (!tx) {
    throw new ApiError(404, "TRANSACTION_NOT_FOUND", "Payment transaction not found");
  }

  if (user.role === "CLIENT") {
    if (!tx.project_id) throw new ApiError(403, "PROJECT_REQUIRED", "This payment is not available in your project scope");
    await assertProjectAccess(context, tx.project_id);
  } else if (!isAdministrativeRole(user.role)) {
    if (tx.project_id && tx.payment_type !== "INTERNAL_TRANSFER") {
      await assertProjectAccess(context, tx.project_id);
    }
  }

  if (tx.status !== "AWAITING_VERIFICATION") {
    throw new ApiError(400, "ALREADY_DECIDED", `Payment transaction is already ${tx.status}`);
  }

  // Sender cannot reject their own payment claim
  if (tx.payer_user_id === user.id) {
    throw new ApiError(403, "SELF_REJECTION_FORBIDDEN", "Payment sender cannot reject their own payment claim");
  }

  // Permission check
  const isMoneyReceived = tx.payment_type === "MONEY_RECEIVED" || tx.payer_role === "CLIENT";

  if (isMoneyReceived) {
    if (!isAdministrativeRole(user.role)) {
      throw new ApiError(403, "REJECTION_FORBIDDEN", "Only authorized administrators can reject client payments");
    }
    if (tx.project_id) await assertFinancialProject(context.env.DB,user,tx.project_id);
  } else if (isAdministrativeRole(tx.payer_role as UserRole)) {
    if (user.id !== tx.recipient_user_id && !isAdministrativeRole(user.role)) {
      throw new ApiError(403, "REJECTION_FORBIDDEN", "Only the recipient employee or administrator can reject/dispute this payment");
    }
  }

  const now = new Date().toISOString();
  const amountPaise = Number(tx.amount_paise);

  if (tx.payment_type === "INTERNAL_TRANSFER" && await hasLinkedPaymentTransfers(context.env.DB,tx)) {
    await decideLinkedPayment(context.env.DB,tx,user,"REJECTED",body.rejectionReason);
    await createNotification(context.env.DB,{
      userId:tx.payer_user_id,projectId:tx.project_id,type:"PAYMENT_REJECTED",
      title:"Payment rejected",message:"The recipient rejected the transfer. Reserved funds were released.",
      targetPath:"/payments?tab=history",dedupeKey:`payment-decision:${tx.id}`,
    });
    return context.json({success:true,message:"Payment rejected and reserved funds released."});
  }

  // Update transaction to REJECTED (balances are untouched!)
  const rejected = await context.env.DB.prepare(`
    UPDATE simple_payment_transactions
    SET status = 'REJECTED', rejection_reason = ?, verified_by = ?, verified_at = ?, updated_at = ?
    WHERE id = ? AND status = 'AWAITING_VERIFICATION'
  `).bind(body.rejectionReason, user.id, now, now, transactionId).run();
  if (!rejected.meta.changes) {
    throw new ApiError(409, "ALREADY_DECIDED", "Payment transaction was already decided");
  }

  // If linked to payment request, update request status based on remaining payments
  if (tx.payment_request_id) {
    const verifiedSum = await context.env.DB.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS totalPaid
      FROM simple_payment_transactions
      WHERE payment_request_id = ? AND status = 'PAID'
    `).bind(tx.payment_request_id).first<{ totalPaid: number }>();

    const totalPaid = Number(verifiedSum?.totalPaid || 0);

    const req = await context.env.DB.prepare(
      "SELECT amount_paise FROM simple_payment_requests WHERE id = ?"
    ).bind(tx.payment_request_id).first<{ amount_paise: number }>();

    const targetAmount = Number(req?.amount_paise || 0);
    const isFullyPaid = totalPaid >= targetAmount;

    const pendingTx = await context.env.DB.prepare(`
      SELECT COUNT(*) AS count
      FROM simple_payment_transactions
      WHERE payment_request_id = ? AND status = 'AWAITING_VERIFICATION'
    `).bind(tx.payment_request_id).first<{ count: number }>();
    const hasAwaitingTx = Number(pendingTx?.count || 0) > 0;

    const requestStatus = isFullyPaid
      ? "PAID"
      : hasAwaitingTx
        ? "AWAITING_VERIFICATION"
        : totalPaid > 0
          ? "PARTIALLY_PAID"
          : "PENDING";

    await context.env.DB.prepare(`
      UPDATE simple_payment_requests
      SET status = ?, paid_amount_paise = ?, updated_at = ?
      WHERE id = ?
    `).bind(requestStatus, totalPaid, now, tx.payment_request_id).run();
  }

  return context.json({
    success: true,
    message: "Payment claim has been rejected",
    rejectionReason: body.rejectionReason,
  });
});

// -------------------------------------------------------------
// POST /api/payments/proof
// Upload receipt proof to R2
// -------------------------------------------------------------
paymentRoutes.post("/proof", async (context) => {
  const user = context.get("user") as AuthUser;
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }

  const body = await context.req.parseBody();
  const file = body.file;

  if (user.role === "CLIENT") {
    const rawProjectId = body.projectId ?? context.req.query("projectId");
    const projectId = typeof rawProjectId === "string" ? rawProjectId.trim() : null;
    if (projectId) {
      await requireClientPortalPermission(context, "make_payments_submit_proof", projectId);
    } else if (user.clientId) {
      const caps = await getClientPortalCapabilities(context.env.DB, user.clientId);
      const canSubmitAny = Object.values(caps.projects).some((p) => p.make_payments_submit_proof);
      if (!canSubmitAny) {
        throw new ApiError(
          403,
          "CLIENT_PORTAL_PERMISSION_DENIED",
          "Payment proof upload is not permitted",
          { permission: "make_payments_submit_proof" },
        );
      }
    }
  }

  if (!(file instanceof File)) {
    throw new ApiError(422, "FILE_REQUIRED", "Receipt file is required");
  }

  const allowedTypes = new Set([
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
    "image/bmp",
    "image/x-ms-bmp",
    "image/tiff",
  ]);

  if (file.size > 10 * 1024 * 1024) {
    throw new ApiError(
      422,
      "INVALID_FILE",
      "Payment receipt must be PDF or image under 10MB"
    );
  }

  const prepared = await prepareR2Upload(context.env.IMAGES, file, `payments/proofs/${crypto.randomUUID()}/${file.name}`);
  if (!prepared.convertedImage && !allowedTypes.has(file.type)) {
    throw new ApiError(422, "INVALID_FILE", "Payment receipt must be PDF or supported image under 10MB");
  }

  if (context.env.DOCUMENTS) {
    await context.env.DOCUMENTS.put(prepared.r2Key, prepared.body, {
      httpMetadata: { contentType: prepared.contentType },
      customMetadata: { uploadedBy: user.id, fileName: prepared.fileName },
    });
  }

  return context.json({ r2Key: prepared.r2Key, fileName: prepared.fileName }, 201);
});

// -------------------------------------------------------------
// GET /api/payments/proof
// Download / view receipt proof from R2
// -------------------------------------------------------------
paymentRoutes.get("/proof", async (context) => {
  const user = context.get("user") as AuthUser;
  const key = context.req.query("key");

  if (!key) {
    throw new ApiError(400, "KEY_REQUIRED", "Proof key is required");
  }

  // Access control: find transaction referencing this key
  const tx = await context.env.DB.prepare(`
    SELECT payer_user_id, recipient_user_id, proof_file_name, project_id
    FROM simple_payment_transactions
    WHERE proof_r2_key = ?
  `).bind(key).first<{ payer_user_id: string; recipient_user_id: string; proof_file_name: string; project_id: string | null }>();

  if (!tx) throw new ApiError(404, "PROOF_NOT_FOUND", "Payment proof not found");
  const isParty = user.id === tx.payer_user_id || user.id === tx.recipient_user_id;
  if (!isParty && !isAdministrativeRole(user.role)) {
    throw new ApiError(403, "FORBIDDEN", "You do not have access to this payment proof");
  }
  if (user.role === "CLIENT") {
    if (!tx.project_id || !user.clientId) throw new ApiError(403, "FORBIDDEN", "You do not have access to this payment proof");
    const permission = await resolveClientPortalPermissions(context.env.DB, { clientId: user.clientId, projectId: tx.project_id });
    if (!permission.payment_history.enabled) throw new ApiError(403, "CLIENT_PORTAL_PERMISSION_DENIED", "Payment history is not available");
  }

  if (!context.env.DOCUMENTS) {
    throw new ApiError(503, "STORAGE_UNAVAILABLE", "Document storage not configured");
  }

  const object = await context.env.DOCUMENTS.get(key);
  if (!object) {
    throw new ApiError(404, "FILE_NOT_FOUND", "Proof file not found");
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  if (!headers.get("content-type")) {
    headers.set("content-type", "application/octet-stream");
  }

  return new Response(object.body, { headers });
});
