CREATE TABLE employee_overtime_policies (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  conditions TEXT NOT NULL CHECK (json_valid(conditions) AND json_type(conditions) = 'object'),
  is_active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_overtime_policies_name ON employee_overtime_policies(name COLLATE NOCASE) WHERE is_active = 1;
--> statement-breakpoint
CREATE TABLE employee_overtime_policy_assignments (
  employee_id TEXT PRIMARY KEY NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  policy_id TEXT NOT NULL REFERENCES employee_overtime_policies(id)
);
--> statement-breakpoint
CREATE INDEX employee_overtime_policy_assignments_policy ON employee_overtime_policy_assignments(policy_id);
