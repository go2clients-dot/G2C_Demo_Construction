ALTER TABLE holiday_calendar ADD COLUMN group_effective_on TEXT;
--> statement-breakpoint
CREATE TABLE employee_holiday_groups (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  holiday_ids TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  effective_on TEXT NOT NULL,
  CONSTRAINT employee_holiday_groups_holiday_ids CHECK (json_valid(holiday_ids) AND json_type(holiday_ids) = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX employee_holiday_groups_name ON employee_holiday_groups (name COLLATE NOCASE) WHERE is_active = 1;
--> statement-breakpoint
CREATE UNIQUE INDEX employee_holiday_groups_default ON employee_holiday_groups (is_default) WHERE is_active = 1 AND is_default = 1;
--> statement-breakpoint
CREATE TABLE employee_holiday_group_versions (
  group_id TEXT NOT NULL REFERENCES employee_holiday_groups(id),
  effective_on TEXT NOT NULL,
  holiday_ids TEXT NOT NULL,
  is_default INTEGER NOT NULL,
  is_active INTEGER NOT NULL,
  PRIMARY KEY (group_id, effective_on)
);
--> statement-breakpoint
CREATE TABLE employee_holiday_group_assignments (
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_on TEXT NOT NULL,
  group_id TEXT REFERENCES employee_holiday_groups(id),
  PRIMARY KEY (employee_id, effective_on)
);
--> statement-breakpoint
CREATE TRIGGER employee_holiday_group_created AFTER INSERT ON employee_holiday_groups
BEGIN
  INSERT INTO employee_holiday_group_versions VALUES (NEW.id, NEW.effective_on, NEW.holiday_ids, NEW.is_default, NEW.is_active);
END;
--> statement-breakpoint
CREATE TRIGGER employee_holiday_group_updated AFTER UPDATE ON employee_holiday_groups
BEGIN
  INSERT INTO employee_holiday_group_versions VALUES (NEW.id, NEW.effective_on, NEW.holiday_ids, NEW.is_default, NEW.is_active)
  ON CONFLICT (group_id, effective_on) DO UPDATE SET
    holiday_ids = excluded.holiday_ids, is_default = excluded.is_default, is_active = excluded.is_active;
END;
