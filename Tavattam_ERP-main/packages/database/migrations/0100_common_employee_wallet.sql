-- Reconcile existing custody before changing any operational account.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE employee_wallet_migration_guard (violation TEXT CHECK (violation IS NULL));
INSERT INTO employee_wallet_migration_guard
SELECT 'Account balance does not reconcile to the ledger'
FROM financial_accounts a
LEFT JOIN (
  SELECT account_id,SUM(CASE direction WHEN 'CREDIT' THEN amount_paise ELSE -amount_paise END) AS posted
  FROM ledger_entries GROUP BY account_id
) l ON l.account_id=a.id
WHERE a.available_paise<0 OR a.reserved_paise<0
   OR a.available_paise+a.reserved_paise<>COALESCE(l.posted,0)
   OR (a.holder_type='EMPLOYEE' AND a.holder_employee_id IS NULL)
LIMIT 1;

-- A pre-cutover approval had no stored account. Resolve it only when its company
-- project account is unambiguous. Explicit reservation links remain unchanged.
INSERT INTO employee_wallet_migration_guard
SELECT 'Approved request has no unambiguous funding account'
FROM employee_fund_requests r
WHERE r.status='APPROVED' AND r.reserved_account_id IS NULL AND
  (SELECT COUNT(*) FROM financial_accounts a WHERE a.project_id=r.project_id AND a.holder_type='COMPANY')<>1
LIMIT 1;

INSERT INTO employee_wallet_migration_guard
WITH holds AS (
  SELECT from_account_id account_id,amount_paise amount
    FROM fund_transfers WHERE status='PENDING_RECEIPT'
  UNION ALL
  SELECT COALESCE(r.reserved_account_id,(SELECT a.id FROM financial_accounts a
    WHERE a.project_id=r.project_id AND a.holder_type='COMPANY')),
    COALESCE(r.approved_amount_paise,r.requested_amount_paise)
  FROM employee_fund_requests r WHERE r.status='APPROVED'
), totals AS (
  SELECT account_id,SUM(amount) amount FROM holds GROUP BY account_id
)
SELECT 'Reserved funds do not reconcile to pending obligations'
FROM financial_accounts a LEFT JOIN totals t ON t.account_id=a.id
WHERE a.reserved_paise<>COALESCE(t.amount,0)
LIMIT 1;

INSERT INTO employee_wallet_migration_guard
SELECT 'A pending transfer has invalid endpoints or amount'
FROM fund_transfers f LEFT JOIN financial_accounts a ON a.id=f.from_account_id
LEFT JOIN financial_accounts b ON b.id=f.to_account_id
WHERE f.status='PENDING_RECEIPT' AND (f.amount_paise<=0 OR a.id IS NULL OR b.id IS NULL)
LIMIT 1;

INSERT INTO employee_wallet_migration_guard
SELECT 'An administrator is required to attribute the migration ledger entries'
WHERE EXISTS (SELECT 1 FROM financial_accounts WHERE holder_type='EMPLOYEE' AND available_paise+reserved_paise>0)
  AND NOT EXISTS (SELECT 1 FROM users WHERE role IN ('SUPER_ADMIN','ADMIN') AND is_active=1);

DROP TRIGGER labour_employee_advance_scope_required;

CREATE TABLE financial_accounts_wallet_scope (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT REFERENCES projects(id),
  holder_type TEXT NOT NULL,
  holder_employee_id TEXT REFERENCES employees(id),
  name TEXT NOT NULL,
  available_paise INTEGER NOT NULL DEFAULT 0,
  reserved_paise INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (project_id IS NOT NULL OR
    (holder_type='COMPANY' AND holder_employee_id IS NULL) OR
    (holder_type='EMPLOYEE' AND holder_employee_id IS NOT NULL))
);
INSERT INTO financial_accounts_wallet_scope SELECT * FROM financial_accounts;
DROP TABLE financial_accounts;
ALTER TABLE financial_accounts_wallet_scope RENAME TO financial_accounts;
CREATE UNIQUE INDEX financial_account_holder_unique ON financial_accounts (project_id, holder_type, holder_employee_id);
CREATE UNIQUE INDEX financial_accounts_company_scope_unique ON financial_accounts(holder_type) WHERE project_id IS NULL AND holder_type='COMPANY';
CREATE INDEX financial_accounts_project_idx ON financial_accounts (project_id);
CREATE TABLE fund_transfers_wallet_scope (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`from_account_id` text NOT NULL,
	`to_account_id` text NOT NULL,
	`amount_paise` integer NOT NULL,
	`transfer_date` text NOT NULL,
	`payment_mode` text NOT NULL,
	`reference` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'PENDING_RECEIPT' NOT NULL,
	`initiated_by` text NOT NULL,
	`decided_by` text,
	`decided_at` text,
	`decision_reason` text,
	`idempotency_key` text NOT NULL,
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
  legacy_from_account_id TEXT REFERENCES financial_accounts(id),
  legacy_to_account_id TEXT REFERENCES financial_accounts(id), `payment_request_id` text REFERENCES `payment_requests`(`id`), `transfer_type` text DEFAULT 'INTERNAL' NOT NULL, `reimbursement_claim_id` text REFERENCES `reimbursement_claims`(`id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`from_account_id`) REFERENCES `financial_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`to_account_id`) REFERENCES `financial_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`initiated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
INSERT INTO fund_transfers_wallet_scope(id,project_id,from_account_id,to_account_id,amount_paise,transfer_date,payment_mode,reference,notes,status,initiated_by,decided_by,decided_at,decision_reason,idempotency_key,created_at,payment_request_id,transfer_type,reimbursement_claim_id) SELECT id,project_id,from_account_id,to_account_id,amount_paise,transfer_date,payment_mode,reference,notes,status,initiated_by,decided_by,decided_at,decision_reason,idempotency_key,created_at,payment_request_id,transfer_type,reimbursement_claim_id FROM fund_transfers;
DROP TABLE fund_transfers;
ALTER TABLE fund_transfers_wallet_scope RENAME TO fund_transfers;
CREATE UNIQUE INDEX `fund_transfer_reimbursement_unique` ON `fund_transfers` (`reimbursement_claim_id`) WHERE `reimbursement_claim_id` IS NOT NULL;
CREATE UNIQUE INDEX `fund_transfers_idempotency_unique` ON `fund_transfers` (`idempotency_key`);
CREATE INDEX `fund_transfers_project_status_idx` ON `fund_transfers` (`project_id`,`status`);
CREATE TABLE employee_fund_requests_wallet_scope (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text REFERENCES `projects`(`id`),
	`requester_employee_id` text NOT NULL REFERENCES `employees`(`id`),
	`requested_amount_paise` integer NOT NULL,
	`approved_amount_paise` integer,
	`purpose` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`reviewed_by` text REFERENCES `users`(`id`),
	`reviewed_at` text,
	`rejection_reason` text,
	`fund_transfer_id` text REFERENCES `fund_transfers`(`id`),
	`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,
	`updated_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL
, `description` text, `approval_reason` text, `disbursed_amount_paise` integer, `disbursed_by` text REFERENCES `users`(`id`), `disbursed_at` text, reserved_account_id TEXT REFERENCES financial_accounts(id));
INSERT INTO employee_fund_requests_wallet_scope
SELECT id,project_id,requester_employee_id,requested_amount_paise,approved_amount_paise,purpose,status,
  reviewed_by,reviewed_at,rejection_reason,fund_transfer_id,created_at,updated_at,
  description,approval_reason,disbursed_amount_paise,disbursed_by,disbursed_at,reserved_account_id
FROM employee_fund_requests;
DROP TABLE employee_fund_requests;
ALTER TABLE employee_fund_requests_wallet_scope RENAME TO employee_fund_requests;
CREATE INDEX `employee_fund_requests_employee_idx` ON `employee_fund_requests` (`requester_employee_id`);
CREATE INDEX `employee_fund_requests_project_status_idx` ON `employee_fund_requests` (`project_id`, `status`);
CREATE INDEX `employee_fund_requests_status_idx` ON `employee_fund_requests` (`status`);

CREATE UNIQUE INDEX financial_accounts_employee_scope_unique ON financial_accounts(holder_employee_id)
  WHERE project_id IS NULL AND holder_type='EMPLOYEE';

-- Keeping this table makes re-execution fail before any consolidation postings.
CREATE TABLE employee_wallet_consolidation (
  legacy_account_id TEXT PRIMARY KEY REFERENCES financial_accounts(id),
  wallet_id TEXT NOT NULL REFERENCES financial_accounts(id),
  available_paise INTEGER NOT NULL,
  reserved_paise INTEGER NOT NULL,
  consolidated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO financial_accounts(id,project_id,holder_type,holder_employee_id,name)
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),NULL,'EMPLOYEE',id,'Employee Wallet' FROM employees;

INSERT INTO employee_wallet_consolidation(legacy_account_id,wallet_id,available_paise,reserved_paise)
SELECT legacy.id,wallet.id,legacy.available_paise,legacy.reserved_paise
FROM financial_accounts legacy
JOIN financial_accounts wallet ON wallet.holder_employee_id=legacy.holder_employee_id
  AND wallet.holder_type='EMPLOYEE' AND wallet.project_id IS NULL
WHERE legacy.holder_type='EMPLOYEE' AND legacy.project_id IS NOT NULL;

-- Remap operational endpoints only for unsettled transfers. Keep original account
-- IDs, transaction references, metadata, and all decided transfers.
UPDATE fund_transfers
SET legacy_from_account_id=CASE WHEN from_account_id IN (SELECT legacy_account_id FROM employee_wallet_consolidation)
    THEN from_account_id END,
  legacy_to_account_id=CASE WHEN to_account_id IN (SELECT legacy_account_id FROM employee_wallet_consolidation)
    THEN to_account_id END,
  from_account_id=COALESCE((SELECT wallet_id FROM employee_wallet_consolidation WHERE legacy_account_id=from_account_id),from_account_id),
  to_account_id=COALESCE((SELECT wallet_id FROM employee_wallet_consolidation WHERE legacy_account_id=to_account_id),to_account_id)
WHERE status='PENDING_RECEIPT' AND (
  from_account_id IN (SELECT legacy_account_id FROM employee_wallet_consolidation)
  OR to_account_id IN (SELECT legacy_account_id FROM employee_wallet_consolidation)
);

INSERT INTO employee_wallet_migration_guard
SELECT 'Pending transfer resolves to one operational wallet'
FROM fund_transfers WHERE status='PENDING_RECEIPT' AND from_account_id=to_account_id
LIMIT 1;

INSERT INTO ledger_entries(id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
SELECT 'employee-wallet-move:debit:'||m.legacy_account_id,old.project_id,m.legacy_account_id,
  'INTERNAL_TRANSFER','DEBIT',m.available_paise+m.reserved_paise,'EMPLOYEE_WALLET_MIGRATION',m.legacy_account_id,
  'Employee Wallet custody consolidation',(SELECT id FROM users WHERE role IN ('SUPER_ADMIN','ADMIN') AND is_active=1
    ORDER BY (role='SUPER_ADMIN') DESC,created_at,id LIMIT 1)
FROM employee_wallet_consolidation m JOIN financial_accounts old ON old.id=m.legacy_account_id
WHERE m.available_paise+m.reserved_paise>0;

INSERT INTO ledger_entries(id,project_id,account_id,transaction_type,direction,amount_paise,reference_type,reference_id,description,created_by)
SELECT 'employee-wallet-move:credit:'||m.legacy_account_id,old.project_id,m.wallet_id,
  'INTERNAL_TRANSFER','CREDIT',m.available_paise+m.reserved_paise,'EMPLOYEE_WALLET_MIGRATION',m.legacy_account_id,
  'Employee Wallet custody consolidation',(SELECT id FROM users WHERE role IN ('SUPER_ADMIN','ADMIN') AND is_active=1
    ORDER BY (role='SUPER_ADMIN') DESC,created_at,id LIMIT 1)
FROM employee_wallet_consolidation m JOIN financial_accounts old ON old.id=m.legacy_account_id
WHERE m.available_paise+m.reserved_paise>0;

UPDATE financial_accounts
SET available_paise=COALESCE((SELECT SUM(available_paise) FROM employee_wallet_consolidation WHERE wallet_id=financial_accounts.id),0),
    reserved_paise=COALESCE((SELECT SUM(reserved_paise) FROM employee_wallet_consolidation WHERE wallet_id=financial_accounts.id),0)
WHERE holder_type='EMPLOYEE' AND project_id IS NULL;

UPDATE financial_accounts
SET available_paise=0,reserved_paise=0
WHERE id IN (SELECT legacy_account_id FROM employee_wallet_consolidation);

CREATE TRIGGER employee_create_operational_wallet AFTER INSERT ON employees
BEGIN
  INSERT INTO financial_accounts(id,holder_type,holder_employee_id,name)
  VALUES (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),'EMPLOYEE',NEW.id,'Employee Wallet');
END;

CREATE TRIGGER employee_wallet_no_new_legacy_account BEFORE INSERT ON financial_accounts
WHEN NEW.holder_type='EMPLOYEE' AND NEW.project_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_WALLET_CANONICAL_REQUIRED'); END;

CREATE TRIGGER employee_wallet_legacy_balance_readonly BEFORE UPDATE OF available_paise,reserved_paise ON financial_accounts
WHEN OLD.holder_type='EMPLOYEE' AND OLD.project_id IS NOT NULL
  AND (NEW.available_paise<>OLD.available_paise OR NEW.reserved_paise<>OLD.reserved_paise)
BEGIN SELECT RAISE(ABORT,'EMPLOYEE_WALLET_CANONICAL_REQUIRED'); END;


CREATE TRIGGER labour_employee_advance_scope_required
BEFORE INSERT ON labour_worker_advances
WHEN NEW.project_scope_json IS NULL AND EXISTS (
  SELECT 1 FROM financial_accounts WHERE id = NEW.account_id AND holder_type = 'EMPLOYEE'
)
BEGIN SELECT RAISE(ABORT, 'LABOUR_EMPLOYEE_ADVANCE_SCOPE_REQUIRED'); END;

INSERT INTO employee_wallet_migration_guard
SELECT 'Post-migration account balance does not reconcile to the ledger'
FROM financial_accounts a
LEFT JOIN (
  SELECT account_id,SUM(CASE direction WHEN 'CREDIT' THEN amount_paise ELSE -amount_paise END) posted
  FROM ledger_entries GROUP BY account_id
) l ON l.account_id=a.id
WHERE a.available_paise+a.reserved_paise<>COALESCE(l.posted,0)
LIMIT 1;

INSERT INTO employee_wallet_migration_guard SELECT 'Post-migration foreign key violation' FROM pragma_foreign_key_check LIMIT 1;
DROP TABLE employee_wallet_migration_guard;
PRAGMA defer_foreign_keys = OFF;
