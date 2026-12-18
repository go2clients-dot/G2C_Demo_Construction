CREATE TABLE labour_worker_advances (
  id TEXT PRIMARY KEY NOT NULL,
  labour_id TEXT NOT NULL REFERENCES labours(id),
  account_id TEXT NOT NULL REFERENCES financial_accounts(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  payment_date TEXT NOT NULL,
  payment_mode TEXT NOT NULL,
  reference TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  receipt_r2_key TEXT,
  receipt_file_name TEXT,
  receipt_content_type TEXT,
  receipt_size_bytes INTEGER,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX labour_worker_advances_labour_date_idx ON labour_worker_advances(labour_id,payment_date,id);

CREATE TABLE labour_worker_advance_allocations (
  advance_id TEXT NOT NULL REFERENCES labour_worker_advances(id),
  payment_id TEXT NOT NULL REFERENCES labour_payments(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  PRIMARY KEY (advance_id,payment_id)
);
CREATE INDEX labour_worker_advance_payment_idx ON labour_worker_advance_allocations(payment_id);

CREATE TRIGGER labour_worker_advance_allocation_validate BEFORE INSERT ON labour_worker_advance_allocations
WHEN NOT EXISTS (
  SELECT 1 FROM labour_worker_advances a JOIN labour_payments p ON p.id=NEW.payment_id AND p.labour_id=a.labour_id
  WHERE a.id=NEW.advance_id AND a.payment_date<=p.payment_date
    AND NEW.amount_paise<=a.amount_paise-COALESCE((
      SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE advance_id=a.id),0)
    AND NEW.amount_paise<=p.advance_recovered_paise-COALESCE((
      SELECT SUM(amount_paise) FROM labour_worker_advance_allocations WHERE payment_id=p.id),0)-COALESCE((
      SELECT SUM(amount_paise) FROM labour_advance_recoveries WHERE payment_id=p.id),0)
)
BEGIN SELECT RAISE(ABORT,'LABOUR_WORKER_ADVANCE_ALLOCATION_INVALID'); END;
