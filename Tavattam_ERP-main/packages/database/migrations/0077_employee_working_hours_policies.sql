CREATE TABLE employee_working_hours_policies (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  conditions TEXT NOT NULL CHECK (json_valid(conditions) AND json_type(conditions) = 'object'),
  is_active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_working_hours_policies_name ON employee_working_hours_policies(name COLLATE NOCASE) WHERE is_active = 1;
--> statement-breakpoint
CREATE TABLE employee_working_hours_policy_assignments (
  employee_id TEXT PRIMARY KEY NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  policy_id TEXT NOT NULL REFERENCES employee_working_hours_policies(id)
);
--> statement-breakpoint
CREATE INDEX employee_working_hours_policy_assignments_policy ON employee_working_hours_policy_assignments(policy_id);
