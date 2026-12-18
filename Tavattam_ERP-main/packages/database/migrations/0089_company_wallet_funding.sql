-- Direct company contributions are separate from client receipts and project revenue.
CREATE TABLE company_wallet_fundings (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  funding_date TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('BANK_TRANSFER', 'UPI', 'CASH', 'CHEQUE')),
  funding_source TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  document_reference TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (length(trim(reference)) > 0 OR length(trim(document_reference)) > 0)
);

CREATE UNIQUE INDEX company_wallet_funding_payment_reference
ON company_wallet_fundings (lower(trim(reference))) WHERE length(trim(reference)) > 0;

CREATE UNIQUE INDEX company_wallet_funding_document_reference
ON company_wallet_fundings (lower(trim(document_reference))) WHERE length(trim(document_reference)) > 0;
