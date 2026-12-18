CREATE TABLE employee_leave_policy_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_leave_policy_groups_name ON employee_leave_policy_groups (name COLLATE NOCASE);
--> statement-breakpoint
ALTER TABLE leave_types ADD COLUMN policy_group_id TEXT REFERENCES employee_leave_policy_groups(id);
--> statement-breakpoint
CREATE TABLE employee_leave_policy_versions (
  group_id TEXT NOT NULL REFERENCES employee_leave_policy_groups(id),
  effective_on TEXT NOT NULL,
  frequency TEXT NOT NULL,
  carry_forward INTEGER NOT NULL,
  leave_entries TEXT NOT NULL,
  CONSTRAINT employee_leave_policy_frequency CHECK (frequency IN ('MONTHLY', 'YEARLY')),
  CONSTRAINT employee_leave_policy_entries CHECK (json_valid(leave_entries) AND json_type(leave_entries) = 'array'),
  PRIMARY KEY (group_id, effective_on)
);
--> statement-breakpoint
CREATE TABLE employee_leave_policy_assignments (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL,
  group_id TEXT REFERENCES employee_leave_policy_groups(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
CREATE TABLE employee_leave_period_usage (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type_id TEXT NOT NULL REFERENCES leave_types(id),
  period_start TEXT NOT NULL,
  used_days REAL NOT NULL,
  CONSTRAINT employee_leave_period_used_days CHECK (used_days >= 0),
  PRIMARY KEY (employee_id, leave_type_id, period_start)
);
