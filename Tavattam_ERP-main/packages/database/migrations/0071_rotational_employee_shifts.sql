ALTER TABLE shifts ADD COLUMN rotation_schedule text CHECK (rotation_schedule IS NULL OR json_valid(rotation_schedule));
--> statement-breakpoint
CREATE TRIGGER shifts_validate_rotation_insert BEFORE INSERT ON shifts
WHEN NEW.rotation_schedule IS NOT NULL AND EXISTS (
  SELECT 1 FROM json_each(NEW.rotation_schedule, '$.shiftIds') w
  WHERE NOT EXISTS (SELECT 1 FROM shifts s WHERE s.id = w.value AND s.id <> NEW.id
    AND s.rotation_schedule IS NULL AND s.is_active = 1)
)
BEGIN
  SELECT RAISE(ABORT, 'Shift rotation requires active fixed shifts.');
END;
--> statement-breakpoint
CREATE TRIGGER shifts_validate_rotation_update BEFORE UPDATE OF rotation_schedule, is_active ON shifts
WHEN NEW.rotation_schedule IS NOT NULL AND (NEW.rotation_schedule IS NOT OLD.rotation_schedule OR NEW.is_active = 1) AND EXISTS (
  SELECT 1 FROM json_each(NEW.rotation_schedule, '$.shiftIds') w
  WHERE NOT EXISTS (SELECT 1 FROM shifts s WHERE s.id = w.value AND s.id <> NEW.id
    AND s.rotation_schedule IS NULL AND s.is_active = 1)
)
BEGIN
  SELECT RAISE(ABORT, 'Shift rotation requires active fixed shifts.');
END;
--> statement-breakpoint
CREATE TRIGGER shifts_protect_rotation_members BEFORE UPDATE OF rotation_schedule, is_active ON shifts
WHEN OLD.rotation_schedule IS NULL AND (NEW.rotation_schedule IS NOT NULL OR (OLD.is_active = 1 AND NEW.is_active = 0))
  AND EXISTS (SELECT 1 FROM shifts s, json_each(s.rotation_schedule, '$.shiftIds') w
    WHERE s.rotation_schedule IS NOT NULL AND s.is_active = 1 AND w.value = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Shift is used by an active rotation.');
END;
