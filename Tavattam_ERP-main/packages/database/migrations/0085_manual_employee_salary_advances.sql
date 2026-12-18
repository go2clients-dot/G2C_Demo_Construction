-- Existing employee payments remain salary payments. Advances do not own or settle a salary period.
ALTER TABLE employee_payments ADD COLUMN payment_kind TEXT NOT NULL DEFAULT 'SALARY'
  CHECK (payment_kind IN ('SALARY', 'ADVANCE') AND (payment_kind = 'SALARY' OR
    (salary_year IS NULL AND salary_month IS NULL AND monthly_salary_paise IS NULL)));
ALTER TABLE employee_payments ADD COLUMN advance_recovered_paise INTEGER NOT NULL DEFAULT 0
  CHECK (advance_recovered_paise >= 0 AND (advance_recovered_paise = 0 OR
    (payment_kind = 'SALARY' AND salary_year IS NOT NULL AND salary_month IS NOT NULL)));
ALTER TABLE employee_payments ADD COLUMN advance_recovery_reference TEXT
  CHECK (advance_recovered_paise = 0 OR
    (advance_recovery_reference IS NOT NULL AND length(trim(advance_recovery_reference)) > 0));
ALTER TABLE employee_payments ADD COLUMN advance_recovery_limit_paise INTEGER
  CHECK (advance_recovered_paise = 0 OR
    (advance_recovery_limit_paise IS NOT NULL AND advance_recovery_limit_paise >= advance_recovered_paise));
CREATE INDEX employee_payments_advance_project_idx
  ON employee_payments (employee_id, project_id, payment_kind, payment_date);
