ALTER TABLE payroll_payments ADD COLUMN source_account_id TEXT REFERENCES financial_accounts(id);
ALTER TABLE payroll_payments ADD COLUMN advance_recovered_paise INTEGER NOT NULL DEFAULT 0
  CHECK (advance_recovered_paise >= 0 AND (advance_recovered_paise = 0 OR source_account_id IS NOT NULL));

CREATE UNIQUE INDEX payroll_payments_entry_recovery_unique ON payroll_payments(payroll_entry_id)
  WHERE advance_recovered_paise > 0;

CREATE VIEW employee_salary_advance_movements AS
SELECT employee_id, payment_date,
  CASE WHEN payment_kind = 'ADVANCE' THEN amount_paise ELSE 0 END AS issued_paise,
  advance_recovered_paise AS recovered_paise
FROM employee_payments WHERE payment_kind = 'ADVANCE' OR advance_recovered_paise > 0
UNION ALL
SELECT employee_id, payment_date, 0, advance_recovered_paise
FROM payroll_payments WHERE advance_recovered_paise > 0;
