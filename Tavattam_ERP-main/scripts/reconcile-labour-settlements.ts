import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { existsSync, readdirSync, copyFileSync } from "node:fs";

export interface ReconciliationPreconditions {
  targetPayments: {
    workerName: string;
    expectedAmountPaise: number;
    paymentId?: string;
    projectId?: string;
  }[];
  expectedTotalPaise: number;
  expectedStartingWalletBalancePaise?: number;
}

export const DEV_RECONCILIATION_TARGETS: ReconciliationPreconditions = {
  targetPayments: [
    { workerName: "Labour 1", expectedAmountPaise: 400000 },
    { workerName: "Manigandan", expectedAmountPaise: 50000 },
  ],
  expectedTotalPaise: 450000, // ₹4,500
  expectedStartingWalletBalancePaise: 307460000, // ₹30,74,600
};

export function findLocalSqlite(): string | null {
  const dir = resolve("apps/api/.wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir).filter((f) => f.endsWith(".sqlite") && !f.startsWith("metadata"));
  return files.length > 0 ? resolve(dir, files[0]!) : null;
}

/**
 * Generates the safe, atomic, idempotent SQL script that can be executed against
 * Cloudflare D1 development database (tavattam-erp-dev) or local SQLite.
 */
export function generateReconciliationSql(
  labour1PaymentId: string,
  manigandanPaymentId: string,
  projectId: string,
  companyAccountId: string,
): string {
  return `-- ==============================================================================
-- TAVATTAM ERP: ATOMIC & IDEMPOTENT LABOUR SETTLEMENT WALLET RECONCILIATION
-- TARGET: Development Company Wallet & Labour Settlements
-- Labour 1: ₹4,000 (Payment: ${labour1PaymentId})
-- Manigandan: ₹500 (Payment: ${manigandanPaymentId})
-- Company Wallet Account: ${companyAccountId}
-- ==============================================================================

-- 1. PRECONDITION VALIDATION:
-- Ensure both payments exist and have not already been debited
SELECT CASE
  WHEN (SELECT COUNT(*) FROM labour_payments WHERE id IN ('${labour1PaymentId}', '${manigandanPaymentId}')) != 2
  THEN RAISE(ABORT, 'Precondition Failed: Labour payment records not found')
  WHEN (SELECT COUNT(*) FROM ledger_entries WHERE reference_type = 'LABOUR_PAYMENT' AND reference_id IN ('${labour1PaymentId}', '${manigandanPaymentId}')) > 0
  THEN RAISE(ABORT, 'Precondition Failed: Wallet debit ledger entries already exist for one or both payments')
  WHEN (SELECT available_paise FROM financial_accounts WHERE id = '${companyAccountId}' AND holder_type = 'COMPANY') < 450000
  THEN RAISE(ABORT, 'Precondition Failed: Company Wallet has insufficient balance for ₹4,500 deduction')
END;

-- 2. CREATE DEBIT LEDGER ENTRY FOR LABOUR 1 (₹4,000)
INSERT INTO ledger_entries (
  id, project_id, account_id, transaction_type, direction,
  amount_paise, reference_type, reference_id, description, created_by
)
SELECT
  'led_rec_' || substr(hex(randomblob(12)), 1, 24),
  '${projectId}',
  '${companyAccountId}',
  'LABOUR_PAYMENT',
  'DEBIT',
  400000,
  'LABOUR_PAYMENT',
  '${labour1PaymentId}',
  'Reconciled: Labour wage settlement to Labour 1 (CASH)',
  (SELECT recorded_by FROM labour_payments WHERE id = '${labour1PaymentId}')
WHERE NOT EXISTS (
  SELECT 1 FROM ledger_entries
  WHERE reference_type = 'LABOUR_PAYMENT' AND reference_id = '${labour1PaymentId}'
);

-- 3. CREATE DEBIT LEDGER ENTRY FOR MANIGANDAN (₹500)
INSERT INTO ledger_entries (
  id, project_id, account_id, transaction_type, direction,
  amount_paise, reference_type, reference_id, description, created_by
)
SELECT
  'led_rec_' || substr(hex(randomblob(12)), 1, 24),
  '${projectId}',
  '${companyAccountId}',
  'LABOUR_PAYMENT',
  'DEBIT',
  50000,
  'LABOUR_PAYMENT',
  '${manigandanPaymentId}',
  'Reconciled: Labour wage settlement to Manigandan (CASH)',
  (SELECT recorded_by FROM labour_payments WHERE id = '${manigandanPaymentId}')
WHERE NOT EXISTS (
  SELECT 1 FROM ledger_entries
  WHERE reference_type = 'LABOUR_PAYMENT' AND reference_id = '${manigandanPaymentId}'
);

-- 4. ATOMICALLY DEDUCT ₹4,500 (450,000 paise) FROM COMPANY WALLET
UPDATE financial_accounts
SET available_paise = available_paise - 450000,
    updated_at = CURRENT_TIMESTAMP
WHERE id = '${companyAccountId}'
  AND holder_type = 'COMPANY'
  AND available_paise >= 450000;

-- 5. RECLASSIFY FUNDING SOURCE TO FINANCIAL_ACCOUNT & LINK SOURCE ACCOUNT
UPDATE labour_payments
SET funding_source = 'FINANCIAL_ACCOUNT',
    source_account_id = '${companyAccountId}'
WHERE id IN ('${labour1PaymentId}', '${manigandanPaymentId}')
  AND funding_source != 'FINANCIAL_ACCOUNT';

-- 6. PRESERVE AUDIT TRAIL: CANCEL ORPHAN REIMBURSEMENT CLAIMS (INSTEAD OF DELETING)
UPDATE reimbursement_claims
SET status = 'CANCELLED',
    reimbursement_status = 'CANCELLED',
    description = description || ' [CANCELLED: Reconciled to Company Wallet account ${companyAccountId}]'
WHERE labour_payment_id IN ('${labour1PaymentId}', '${manigandanPaymentId}')
  AND status = 'PENDING';
`;
}

/**
 * Validates the local or development database state against required safety preconditions.
 */
export function validateDatabasePreconditions(db: DatabaseSync) {
  console.log(`\n======================================================`);
  console.log(`READ-ONLY SAFETY AUDIT & PRECONDITION VALIDATION`);
  console.log(`======================================================\n`);

  // 1. Audit unlinked settlements matching Labour 1 and Manigandan
  const settlements = db.prepare(`
    SELECT
      lp.id AS paymentId,
      lp.labour_id AS labourId,
      l.name AS labourName,
      lp.project_id AS projectId,
      p.name AS projectName,
      lp.amount_paise AS amountPaise,
      lp.wage_settlement_paise AS wageSettlementPaise,
      lp.funding_source AS fundingSource,
      lp.source_account_id AS sourceAccountId,
      lp.payment_date AS paymentDate,
      lp.payment_mode AS paymentMode
    FROM labour_payments lp
    JOIN labours l ON l.id = lp.labour_id
    JOIN projects p ON p.id = lp.project_id
    WHERE l.name IN ('Labour 1', 'Manigandan')
       OR lp.amount_paise IN (400000, 50000)
    ORDER BY lp.created_at ASC
  `).all() as any[];

  console.log(`Matching labour payment records found: ${settlements.length}`);
  for (const s of settlements) {
    console.log(`- Worker: ${s.labourName} | Payment ID: ${s.paymentId}`);
    console.log(`  Amount: ₹${(s.amountPaise / 100).toLocaleString("en-IN")} | Wage Settled: ₹${(s.wageSettlementPaise / 100).toLocaleString("en-IN")}`);
    console.log(`  Funding Source: ${s.fundingSource} | Source Account: ${s.sourceAccountId || "NULL"}`);

    // Check if ledger entry already exists
    const existingLedger = db.prepare(`
      SELECT id, amount_paise, direction FROM ledger_entries
      WHERE reference_type = 'LABOUR_PAYMENT' AND reference_id = ?
    `).get(s.paymentId) as any;

    if (existingLedger) {
      console.log(`  ⚠️ ALREADY DEBITED: Ledger entry ${existingLedger.id} (${existingLedger.direction} ₹${existingLedger.amount_paise / 100}) exists!`);
    } else {
      console.log(`  ✓ NOT DEBITED: No ledger entry found.`);
    }

    // Check reimbursement claim status
    const claim = db.prepare(`
      SELECT id, status, reimbursement_status FROM reimbursement_claims
      WHERE labour_payment_id = ?
    `).get(s.paymentId) as any;

    if (claim) {
      console.log(`  ℹ️ Reimbursement Claim: ${claim.id} (Status: ${claim.status}, Reimbursement Status: ${claim.reimbursement_status})`);
    }
  }

  // 2. Audit Company Wallet Accounts
  const compAccounts = db.prepare(`
    SELECT fa.id, fa.project_id AS projectId, p.name AS projectName, fa.name, fa.available_paise AS availablePaise
    FROM financial_accounts fa
    LEFT JOIN projects p ON p.id = fa.project_id
    WHERE fa.holder_type = 'COMPANY'
  `).all() as any[];

  console.log(`\nCompany Wallet Accounts found: ${compAccounts.length}`);
  for (const ca of compAccounts) {
    console.log(`- Account ID: ${ca.id} | Project: ${ca.projectName || ca.projectId} | Balance: ₹${(ca.availablePaise / 100).toLocaleString("en-IN")}`);
  }
}

if (process.argv[1]?.endsWith("reconcile-labour-settlements.ts")) {
  const dbPath = findLocalSqlite();
  if (dbPath) {
    const db = new DatabaseSync(dbPath);
    validateDatabasePreconditions(db);
  } else {
    console.log("No local SQLite database found at default miniflare path.");
  }
}
