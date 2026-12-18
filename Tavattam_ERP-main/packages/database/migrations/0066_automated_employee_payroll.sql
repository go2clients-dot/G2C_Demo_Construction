-- Existing payroll settings versions continue using the Manual workflow.
ALTER TABLE payroll_settings ADD COLUMN automated_payroll_enabled integer NOT NULL DEFAULT 0
  CHECK (automated_payroll_enabled IN (0, 1));
