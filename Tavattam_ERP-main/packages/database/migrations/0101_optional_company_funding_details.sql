-- Company Wallet funding no longer requires a payment method or external reference.
-- Keep the columns for historical compatibility, but allow new funding records to
-- contain only amount, date and the declared funding source.
PRAGMA defer_foreign_keys = ON;

DROP INDEX IF EXISTS company_wallet_funding_payment_reference;
DROP INDEX IF EXISTS company_wallet_funding_document_reference;

ALTER TABLE company_wallet_fundings RENAME TO company_wallet_fundings_legacy;

CREATE TABLE company_wallet_fundings (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  funding_date TEXT NOT NULL,
  payment_method TEXT CHECK (payment_method IN ('BANK_TRANSFER', 'UPI', 'CASH', 'CHEQUE')),
  funding_source TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  document_reference TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO company_wallet_fundings
  (id, account_id, amount_paise, funding_date, payment_method, funding_source,
   reference, document_reference, recorded_by, idempotency_key, created_at)
SELECT id, account_id, amount_paise, funding_date, payment_method, funding_source,
       reference, document_reference, recorded_by, idempotency_key, created_at
FROM company_wallet_fundings_legacy;

DROP TABLE company_wallet_fundings_legacy;

CREATE UNIQUE INDEX company_wallet_funding_payment_reference
ON company_wallet_fundings (lower(trim(reference))) WHERE length(trim(reference)) > 0;

CREATE UNIQUE INDEX company_wallet_funding_document_reference
ON company_wallet_fundings (lower(trim(document_reference))) WHERE length(trim(document_reference)) > 0;
