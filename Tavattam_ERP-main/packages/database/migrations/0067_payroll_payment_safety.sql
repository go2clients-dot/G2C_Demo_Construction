-- Existing payment history retains its original rows and amounts.
ALTER TABLE payroll_payments ADD COLUMN idempotency_key text;
--> statement-breakpoint
ALTER TABLE payroll_payments ADD COLUMN result_json text;
--> statement-breakpoint
CREATE UNIQUE INDEX payroll_payments_idempotency_unique ON payroll_payments (idempotency_key);
