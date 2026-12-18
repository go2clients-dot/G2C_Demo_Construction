CREATE TABLE employee_early_departure_policies (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  allowed_occurrences INTEGER NOT NULL CHECK (allowed_occurrences BETWEEN 0 AND 31),
  conditions TEXT NOT NULL CHECK (json_valid(conditions) AND json_type(conditions) = 'array'),
  is_active INTEGER NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_early_departure_policies_name ON employee_early_departure_policies(name COLLATE NOCASE) WHERE is_active = 1;
--> statement-breakpoint
CREATE TABLE employee_early_departure_policy_assignments (
  employee_id TEXT PRIMARY KEY NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  policy_id TEXT NOT NULL REFERENCES employee_early_departure_policies(id)
);
--> statement-breakpoint
CREATE INDEX employee_early_departure_policy_assignments_policy ON employee_early_departure_policy_assignments(policy_id);
