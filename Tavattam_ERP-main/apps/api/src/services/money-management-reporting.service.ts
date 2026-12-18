import { isAdministrativeRole } from "../lib/permissions";
import { financialProjectIds } from "./payment-safety.service";
import { adminEmployeeWalletVisibility, hasCommonEmployeeWallets } from "./employee-wallet.service";
import { readCompanyWallet } from "./company-wallet.service";
import { resolveClientPortalPermissions } from "./client-portal-permissions.service";
import type { AuthUser } from "../types";

export async function readMoneyOverview(db: D1Database, user: AuthUser, canBrowseWallets: boolean) {
  const canonical = await hasCommonEmployeeWallets(db);
  const admin = isAdministrativeRole(user.role);
  const projects = admin && canBrowseWallets ? await financialProjectIds(db, user) : null;
  const delegated = admin && canBrowseWallets && projects !== null;
  const gate = !admin || !canBrowseWallets ? "AND e.id=?1"
    : delegated ? canonical ? adminEmployeeWalletVisibility
      : "AND a.project_id IN (SELECT value FROM json_each(?1))" : "";
  const args = !admin || !canBrowseWallets ? [user.employeeId ?? ""] : delegated
    ? [JSON.stringify(projects), ...(canonical ? [user.employeeId ?? ""] : [])] : [];
  const [company, wallets] = await Promise.all([
    admin && user.role !== "ADMIN" ? readCompanyWallet(db) : null,
    db.prepare(`
      WITH visible_accounts AS (
        SELECT a.id, a.holder_employee_id employeeId, a.available_paise, a.reserved_paise
        FROM financial_accounts a JOIN employees e ON e.id=a.holder_employee_id
        WHERE a.holder_type='EMPLOYEE' ${gate}
      ), movements AS (
        SELECT target.employeeId, ft.amount_paise amount,
          CASE source.holder_type WHEN 'COMPANY' THEN 'ALLOCATED' ELSE 'PEER_RECEIVED' END kind
        FROM fund_transfers ft JOIN visible_accounts target ON target.id=ft.to_account_id
        JOIN financial_accounts source ON source.id=ft.from_account_id
        WHERE ft.status='CONFIRMED' AND ft.reimbursement_claim_id IS NULL
        UNION ALL
        SELECT source.employeeId, ft.amount_paise,
          CASE target.holder_type WHEN 'COMPANY' THEN 'RETURNED' ELSE 'PEER_SENT' END
        FROM fund_transfers ft JOIN visible_accounts source ON source.id=ft.from_account_id
        JOIN financial_accounts target ON target.id=ft.to_account_id
        WHERE ft.status='CONFIRMED' AND ft.reimbursement_claim_id IS NULL
      ), totals AS (
        SELECT employeeId,
          SUM(CASE WHEN kind='ALLOCATED' THEN amount ELSE 0 END) allocated,
          SUM(CASE WHEN kind='RETURNED' THEN amount ELSE 0 END) returned,
          SUM(CASE WHEN kind='PEER_RECEIVED' THEN amount ELSE 0 END) peerReceived,
          SUM(CASE WHEN kind='PEER_SENT' THEN amount ELSE 0 END) peerSent
        FROM movements GROUP BY employeeId
      ), spending AS (
        SELECT a.employeeId, SUM(CASE le.direction WHEN 'DEBIT' THEN le.amount_paise ELSE -le.amount_paise END) amount
        FROM ledger_entries le JOIN visible_accounts a ON a.id=le.account_id
        WHERE le.reference_type NOT IN ('FUND_TRANSFER','EMPLOYEE_WALLET_MIGRATION') AND (
          le.reference_type IN ('EXPENSE','EXPENSE_REVERSAL','VENDOR_PAYMENT','LABOUR_PAYMENT','LABOUR_ADVANCE')
          OR le.transaction_type IN ('EXPENSE','SITE_EXPENSE','EXPENSE_PAYMENT','MATERIAL_PURCHASE','VENDOR_PAYMENT','LABOUR_PAYMENT','LABOUR_ADVANCE')
        ) GROUP BY a.employeeId
      )
      SELECT e.id, e.user_id userId, e.full_name name, e.designation, SUM(a.available_paise) availablePaise,
        SUM(a.reserved_paise) reservedPaise, COALESCE(s.amount,0) spentPaise,
        COALESCE(t.allocated,0) allocatedPaise, COALESCE(t.returned,0) returnedPaise,
        COALESCE(t.peerReceived,0) peerReceivedPaise, COALESCE(t.peerSent,0) peerSentPaise
      FROM employees e JOIN visible_accounts a ON a.employeeId=e.id
      LEFT JOIN spending s ON s.employeeId=e.id LEFT JOIN totals t ON t.employeeId=e.id
      GROUP BY e.id ORDER BY e.full_name COLLATE NOCASE,e.id
    `).bind(...args).all(),
  ]);
  return { company, wallets: wallets.results, completeScope: admin && canBrowseWallets && projects === null };
}

export async function readClientFinancialRecords(db: D1Database, user: AuthUser) {
  const projects = await financialProjectIds(db, user);
  const scope = projects === null ? "" : "AND p.id IN (SELECT value FROM json_each(?))";
  // A project has one contract balance. List all associated clients against it without repeating that balance.
  const { results } = await db.prepare(`
    SELECT p.id projectId, p.name projectName, p.agreed_value_paise agreedValuePaise,
      EXISTS (SELECT 1 FROM project_clients pc WHERE pc.project_id=p.id AND pc.is_primary=1) hasPrimaryClient,
      (SELECT json_group_array(full_name) FROM (
        SELECT c.full_name FROM project_clients pc JOIN clients c ON c.id=pc.client_id
        WHERE pc.project_id=p.id ORDER BY pc.is_primary DESC, c.full_name COLLATE NOCASE, c.id
      )) clientNamesJson,
      COALESCE((SELECT SUM(amount_paise) FROM client_payment_submissions
        WHERE project_id=p.id AND status='CONFIRMED'),0) totalReceivedPaise
    FROM projects p WHERE EXISTS (SELECT 1 FROM project_clients pc WHERE pc.project_id=p.id) ${scope}
    ORDER BY p.name COLLATE NOCASE,p.id
  `).bind(...(projects === null ? [] : [JSON.stringify(projects)])).all<{
    projectId: string; projectName: string; agreedValuePaise: number; clientNamesJson: string; totalReceivedPaise: number; hasPrimaryClient: number;
  }>();
  return results.map(({ clientNamesJson, hasPrimaryClient, ...record }) => ({
    ...record,
    clientNames: JSON.parse(clientNamesJson) as string[],
    hasPrimaryClient: Boolean(hasPrimaryClient),
    outstandingPaise: Math.max(0, record.agreedValuePaise - record.totalReceivedPaise),
  }));
}

export async function readProjectPaymentRequests(db: D1Database, user: AuthUser) {
  const projects = await financialProjectIds(db,user);
  const admin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";
  const scope = JSON.stringify(projects ?? []);
  const { results } = await db.prepare(`SELECT r.id,r.project_id projectId,p.name projectName,r.created_at createdAt,
      r.requester_user_id requesterId,s.display_name requester,r.target_user_id recipientId,COALESCE(t.display_name,'Project clients') recipient,
      r.amount_paise amountPaise,r.fulfilled_amount_paise fulfilledPaise,r.status,r.purpose
      FROM payment_requests r JOIN projects p ON p.id=r.project_id JOIN users s ON s.id=r.requester_user_id
      LEFT JOIN users t ON t.id=r.target_user_id WHERE r.target_role='CLIENT'
        AND (?1 OR r.project_id IN (SELECT value FROM json_each(?2)))
        AND (?3 OR (?4 AND (r.target_user_id IS NULL OR r.target_user_id=?5)) OR r.requester_user_id=?5)
      ORDER BY r.created_at DESC,r.id DESC`).bind(projects === null,scope,admin,isClient,user.id).all<{projectId:string}>();
  if (!isClient || !user.clientId) return results;
  const permission = new Map(await Promise.all([...new Set(results.map(row => row.projectId))].map(async projectId => [
    projectId, (await resolveClientPortalPermissions(db, {projectId, clientId:user.clientId!})).view_payment_requests.enabled,
  ] as const)));
  return results.filter(row => permission.get(row.projectId));
}

export async function readMoneyActivity(db: D1Database, user: AuthUser, receiptsOnly = false) {
  const projects = await financialProjectIds(db, user);
  const admin = isAdministrativeRole(user.role);
  const isClient = user.role === "CLIENT";
  const scope = JSON.stringify(projects ?? []);
  const [receipts, transfers, fundings] = await Promise.all([
    db.prepare(`SELECT c.id,c.project_id projectId,p.name projectName,c.payment_date date,c.payment_mode method,
      c.amount_paise amountPaise,c.status,cl.full_name sender,
      COALESCE(e.full_name,'Company Wallet') recipient,cl.user_id senderId,e.user_id recipientId,
      e.id walletEmployeeId,c.transaction_reference reference,c.notes,c.decision_reason reason,
      c.intended_recipient_type receivingHolder,c.receipt_file_name proofFileName,
      CASE WHEN f.holder_type='COMPANY' AND f.project_id IS NOT NULL THEN 'legacy' END walletScope,
      COALESCE((SELECT tx.id FROM ledger_entries le JOIN simple_payment_transactions tx
        ON le.reference_type='PAYMENT_MODULE' AND le.reference_id=tx.id
        WHERE c.status='CONFIRMED' AND le.direction='CREDIT' AND le.account_id=c.receiving_account_id AND tx.status='PAID'
          AND tx.payer_user_id=cl.user_id AND tx.project_id=c.project_id AND tx.payment_date=c.payment_date
          AND tx.amount_paise=c.amount_paise AND tx.payment_method=c.payment_mode AND le.created_by=c.decided_by
          AND ((NULLIF(c.transaction_reference,'') IS NOT NULL AND tx.transaction_reference=c.transaction_reference)
            OR (c.receipt_r2_key IS NOT NULL AND tx.proof_r2_key=c.receipt_r2_key)
            OR (c.decided_at IS NOT NULL AND tx.verified_at=c.decided_at))
        ORDER BY tx.id LIMIT 1),c.id) ledgerReference
      FROM client_payment_submissions c JOIN clients cl ON cl.id=c.client_id JOIN projects p ON p.id=c.project_id
      LEFT JOIN financial_accounts f ON f.id=c.receiving_account_id
      LEFT JOIN employees e ON e.id=COALESCE(f.holder_employee_id,c.intended_recipient_employee_id)
      WHERE (?1 OR c.project_id IN (SELECT value FROM json_each(?2)))
        AND (?3 OR (?4 AND cl.user_id=?5) OR e.user_id=?5 OR c.submitted_by=?5)
        AND COALESCE(c.decision_reason,'') NOT LIKE 'Duplicate of receipt %'
      ORDER BY c.payment_date DESC,c.created_at DESC,c.id DESC`).bind(projects === null,scope,admin,isClient,user.id).all<{projectId:string}>(),
    isClient || receiptsOnly ? {results: []} : await db.prepare(`SELECT f.id,f.project_id projectId,p.name projectName,f.transfer_date date,f.payment_mode method,
      f.amount_paise amountPaise,f.status,COALESCE(a.full_name,'Company Wallet') sender,
      COALESCE(b.full_name,'Company Wallet') recipient,a.user_id senderId,b.user_id recipientId,
      s.holder_type sourceType,t.holder_type targetType,a.id senderEmployeeId,b.id recipientEmployeeId,
      CASE WHEN (s.holder_type='COMPANY' AND s.project_id IS NOT NULL)
        OR (t.holder_type='COMPANY' AND t.project_id IS NOT NULL) THEN 'legacy' END walletScope,
      f.reference,f.notes,f.initiated_by initiatedBy,f.reimbursement_claim_id reimbursementId,
      tx.id transactionId,tx.transaction_reference transactionReference
      FROM fund_transfers f JOIN financial_accounts s ON s.id=f.from_account_id JOIN financial_accounts t ON t.id=f.to_account_id
      LEFT JOIN employees a ON a.id=s.holder_employee_id LEFT JOIN employees b ON b.id=t.holder_employee_id
      LEFT JOIN projects p ON p.id=f.project_id
      LEFT JOIN simple_payment_transactions tx ON tx.id=f.reference AND tx.payer_user_id=f.initiated_by AND tx.payment_type IN ('INTERNAL_TRANSFER','MONEY_PAID')
      WHERE (s.holder_type='EMPLOYEE' OR t.holder_type='EMPLOYEE') AND f.reimbursement_claim_id IS NULL
        AND (?1 OR (?2 AND f.project_id IN (SELECT value FROM json_each(?3)))
          OR a.user_id=?4 OR b.user_id=?4 OR f.initiated_by=?4)
      ORDER BY f.transfer_date DESC,f.created_at DESC,f.id DESC`).bind(projects === null,admin,scope,user.id).all(),
    admin && !receiptsOnly ? await db.prepare(`SELECT f.id,f.funding_date date,f.created_at createdAt,f.payment_method method,f.funding_source sender,
      f.amount_paise amountPaise,f.reference,f.document_reference notes,
      COALESCE(u.display_name,u.email,'Administrator') addedBy,
      'Company Wallet' recipient,'CONFIRMED' status FROM company_wallet_fundings f
      LEFT JOIN users u ON u.id=f.recorded_by
      WHERE ? OR f.recorded_by=? ORDER BY f.funding_date DESC,f.created_at DESC,f.id DESC`).bind(projects === null,user.id).all() : {results: []},
  ]);
  if (isClient && user.clientId) {
    const permissions = new Map(await Promise.all([...new Set(receipts.results.map(row=>row.projectId))]
      .map(async projectId => [projectId,await resolveClientPortalPermissions(db,{projectId,clientId:user.clientId!})] as const)));
    return {
      receipts: receipts.results.filter(row=>permissions.get(row.projectId)?.payment_history.enabled),
      transfers: [], fundings: [],
    };
  }
  return {receipts: receipts.results, transfers: transfers.results, fundings: fundings.results};
}
