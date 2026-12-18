-- Existing payments retain an unknown salary period. Payment date is not a salary date.
ALTER TABLE employee_payments ADD COLUMN salary_year INTEGER CHECK (salary_year BETWEEN 2000 AND 9999);
--> statement-breakpoint
ALTER TABLE employee_payments ADD COLUMN salary_month INTEGER CHECK (salary_month BETWEEN 1 AND 12);
--> statement-breakpoint
ALTER TABLE employee_payments ADD COLUMN monthly_salary_paise INTEGER CHECK (monthly_salary_paise > 0);
--> statement-breakpoint
CREATE INDEX employee_payments_salary_period_idx
ON employee_payments (employee_id, salary_year, salary_month);
