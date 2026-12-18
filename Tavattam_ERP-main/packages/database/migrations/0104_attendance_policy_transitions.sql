ALTER TABLE employee_late_policies ADD COLUMN effective_on TEXT NOT NULL DEFAULT '0001-01-01';
--> statement-breakpoint
CREATE TABLE employee_late_policy_assignments_dated (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL DEFAULT '0001-01-01',
  policy_id TEXT REFERENCES employee_late_policies(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
INSERT INTO employee_late_policy_assignments_dated (employee_id, policy_id) SELECT employee_id, policy_id FROM employee_late_policy_assignments;
--> statement-breakpoint
DROP TABLE employee_late_policy_assignments;
--> statement-breakpoint
ALTER TABLE employee_late_policy_assignments_dated RENAME TO employee_late_policy_assignments;
--> statement-breakpoint
CREATE INDEX employee_late_policy_assignments_policy ON employee_late_policy_assignments(policy_id);
--> statement-breakpoint
ALTER TABLE employee_early_departure_policies ADD COLUMN effective_on TEXT NOT NULL DEFAULT '0001-01-01';
--> statement-breakpoint
CREATE TABLE employee_early_departure_policy_assignments_dated (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL DEFAULT '0001-01-01',
  policy_id TEXT REFERENCES employee_early_departure_policies(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
INSERT INTO employee_early_departure_policy_assignments_dated (employee_id, policy_id) SELECT employee_id, policy_id FROM employee_early_departure_policy_assignments;
--> statement-breakpoint
DROP TABLE employee_early_departure_policy_assignments;
--> statement-breakpoint
ALTER TABLE employee_early_departure_policy_assignments_dated RENAME TO employee_early_departure_policy_assignments;
--> statement-breakpoint
CREATE INDEX employee_early_departure_policy_assignments_policy ON employee_early_departure_policy_assignments(policy_id);
--> statement-breakpoint
ALTER TABLE employee_overtime_policies ADD COLUMN effective_on TEXT NOT NULL DEFAULT '0001-01-01';
--> statement-breakpoint
CREATE TABLE employee_overtime_policy_assignments_dated (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL DEFAULT '0001-01-01',
  policy_id TEXT REFERENCES employee_overtime_policies(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
INSERT INTO employee_overtime_policy_assignments_dated (employee_id, policy_id) SELECT employee_id, policy_id FROM employee_overtime_policy_assignments;
--> statement-breakpoint
DROP TABLE employee_overtime_policy_assignments;
--> statement-breakpoint
ALTER TABLE employee_overtime_policy_assignments_dated RENAME TO employee_overtime_policy_assignments;
--> statement-breakpoint
CREATE INDEX employee_overtime_policy_assignments_policy ON employee_overtime_policy_assignments(policy_id);
--> statement-breakpoint
ALTER TABLE employee_working_hours_policies ADD COLUMN effective_on TEXT NOT NULL DEFAULT '0001-01-01';
--> statement-breakpoint
CREATE TABLE employee_working_hours_policy_assignments_dated (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL DEFAULT '0001-01-01',
  policy_id TEXT REFERENCES employee_working_hours_policies(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
INSERT INTO employee_working_hours_policy_assignments_dated (employee_id, policy_id) SELECT employee_id, policy_id FROM employee_working_hours_policy_assignments;
--> statement-breakpoint
DROP TABLE employee_working_hours_policy_assignments;
--> statement-breakpoint
ALTER TABLE employee_working_hours_policy_assignments_dated RENAME TO employee_working_hours_policy_assignments;
--> statement-breakpoint
CREATE INDEX employee_working_hours_policy_assignments_policy ON employee_working_hours_policy_assignments(policy_id);
--> statement-breakpoint
ALTER TABLE employee_leave_policy_versions ADD COLUMN carry_existing_balance INTEGER NOT NULL DEFAULT 0 CHECK (carry_existing_balance IN (0, 1));
--> statement-breakpoint
CREATE TABLE employee_leave_balance_transitions (
  employee_id TEXT NOT NULL REFERENCES employees(id),
  effective_on TEXT NOT NULL,
  source_group_id TEXT REFERENCES employee_leave_policy_groups(id),
  target_group_id TEXT NOT NULL REFERENCES employee_leave_policy_groups(id),
  carry_existing_balance INTEGER NOT NULL CHECK (carry_existing_balance IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (employee_id, effective_on),
  FOREIGN KEY (employee_id, effective_on) REFERENCES employee_leave_policy_assignments(employee_id, effective_on)
);
--> statement-breakpoint
CREATE TABLE employee_leave_balance_transition_items (
  employee_id TEXT NOT NULL,
  effective_on TEXT NOT NULL,
  source_type_id TEXT NOT NULL REFERENCES leave_types(id),
  target_type_id TEXT REFERENCES leave_types(id),
  target_period TEXT,
  transferred_days REAL NOT NULL DEFAULT 0 CHECK (transferred_days >= 0),
  protected_days REAL NOT NULL DEFAULT 0 CHECK (protected_days >= 0 AND protected_days <= transferred_days),
  expired_days REAL NOT NULL DEFAULT 0 CHECK (expired_days >= 0),
  reserved_days REAL NOT NULL DEFAULT 0 CHECK (reserved_days >= 0),
  source_period TEXT NOT NULL,
  PRIMARY KEY (employee_id, effective_on, source_type_id),
  FOREIGN KEY (employee_id, effective_on) REFERENCES employee_leave_balance_transitions(employee_id, effective_on),
  CHECK ((transferred_days = 0 AND target_type_id IS NULL AND target_period IS NULL)
    OR (transferred_days > 0 AND target_type_id IS NOT NULL AND target_period IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX employee_leave_transition_items_target ON employee_leave_balance_transition_items(employee_id, target_type_id, target_period);
--> statement-breakpoint
CREATE TABLE employee_leave_policy_transition_schedule (
  id TEXT PRIMARY KEY NOT NULL,
  employee_id TEXT NOT NULL REFERENCES employees(id),
  effective_on TEXT NOT NULL,
  target_group_id TEXT NOT NULL REFERENCES employee_leave_policy_groups(id),
  finalized_at TEXT,
  cancelled_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_leave_one_pending_transition
  ON employee_leave_policy_transition_schedule(employee_id) WHERE finalized_at IS NULL AND cancelled_at IS NULL;
--> statement-breakpoint
CREATE INDEX employee_leave_pending_transition_date
  ON employee_leave_policy_transition_schedule(effective_on, employee_id) WHERE finalized_at IS NULL AND cancelled_at IS NULL;
--> statement-breakpoint
CREATE TABLE employee_leave_transition_reservations (
  request_id TEXT PRIMARY KEY NOT NULL REFERENCES leave_requests(id),
  employee_id TEXT NOT NULL,
  effective_on TEXT NOT NULL,
  source_type_id TEXT NOT NULL,
  target_type_id TEXT REFERENCES leave_types(id),
  reserved_days REAL NOT NULL CHECK (reserved_days > 0),
  protected_days REAL NOT NULL CHECK (protected_days BETWEEN 0 AND reserved_days),
  released_on TEXT,
  released_period TEXT,
  transferred_days REAL NOT NULL DEFAULT 0 CHECK (transferred_days BETWEEN 0 AND reserved_days),
  expired_days REAL NOT NULL DEFAULT 0 CHECK (expired_days BETWEEN 0 AND reserved_days),
  FOREIGN KEY (employee_id, effective_on, source_type_id)
    REFERENCES employee_leave_balance_transition_items(employee_id, effective_on, source_type_id),
  CHECK (
    (released_on IS NULL AND released_period IS NULL AND transferred_days = 0 AND expired_days = 0)
    OR (released_on IS NOT NULL AND abs(transferred_days + expired_days - reserved_days) < 0.000000001
      AND transferred_days >= protected_days
      AND ((transferred_days = 0 AND released_period IS NULL)
        OR (transferred_days > 0 AND target_type_id IS NOT NULL AND released_period IS NOT NULL)))
  )
);
--> statement-breakpoint
CREATE INDEX employee_leave_reservations_target
  ON employee_leave_transition_reservations(employee_id, target_type_id, released_period);
