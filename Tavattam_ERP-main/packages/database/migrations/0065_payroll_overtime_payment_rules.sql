-- Existing payroll policies have automated overtime payments disabled.
ALTER TABLE payroll_settings ADD COLUMN overtime_payment_rules_json text;
