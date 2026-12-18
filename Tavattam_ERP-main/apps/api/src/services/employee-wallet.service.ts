import { ApiError } from "../lib/http";

export async function hasCommonEmployeeWallets(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='employee_wallet_consolidation'").first());
}

export function readEmployeeWallet(db: D1Database, employeeId: string) {
  return db.prepare(`SELECT id,name,available_paise,reserved_paise FROM financial_accounts
    WHERE holder_type='EMPLOYEE' AND project_id IS NULL AND holder_employee_id=?
      AND NOT EXISTS (SELECT 1 FROM employees e JOIN users u ON u.id=e.user_id
        WHERE e.id=financial_accounts.holder_employee_id AND u.role IN ('OWNER','SUPER_ADMIN','CLIENT'))`)
    .bind(employeeId).first<{id:string;name:string;available_paise:number;reserved_paise:number}>();
}

export async function requireEmployeeWallet(db: D1Database, employeeId: string) {
  const wallet = await readEmployeeWallet(db,employeeId);
  if (!wallet) throw new ApiError(409,"EMPLOYEE_WALLET_UNAVAILABLE","The employee's operational wallet is unavailable.");
  return wallet;
}

export async function currentEmployeeFundingAccount(db:D1Database,accountId:string) {
  if (!await hasCommonEmployeeWallets(db)) return accountId;
  return (await db.prepare("SELECT wallet_id FROM employee_wallet_consolidation WHERE legacy_account_id=?")
    .bind(accountId).first<string>("wallet_id")) ?? accountId;
}

export const scopedEmployeeWalletVisibility = `
      AND EXISTS (SELECT 1 FROM project_employee_assignments a WHERE a.employee_id=e.id
        AND a.removed_at IS NULL AND a.project_id IN (SELECT value FROM json_each(?1)))
      AND NOT EXISTS (SELECT 1 FROM project_employee_assignments a WHERE a.employee_id=e.id
        AND a.removed_at IS NULL AND a.project_id NOT IN (SELECT value FROM json_each(?1)))
      AND NOT EXISTS (SELECT 1 FROM ledger_entries le JOIN financial_accounts a ON a.id=le.account_id
        WHERE a.holder_employee_id=e.id AND (le.project_id IS NULL
          OR le.project_id NOT IN (SELECT value FROM json_each(?1))))
      AND NOT EXISTS (SELECT 1 FROM fund_transfers ft
        JOIN financial_accounts a ON a.id IN (ft.from_account_id, ft.to_account_id)
        WHERE a.holder_employee_id=e.id AND ft.status='PENDING_RECEIPT'
          AND (ft.project_id IS NULL OR ft.project_id NOT IN (SELECT value FROM json_each(?1))))`;

// Both Admin wallet totals and statements must use the same delegated scope.
export const adminEmployeeWalletVisibility = `
  AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=e.user_id AND u.role IN ('OWNER','SUPER_ADMIN','CLIENT'))
  AND (e.id=?2 OR (1=1 ${scopedEmployeeWalletVisibility}))`;
