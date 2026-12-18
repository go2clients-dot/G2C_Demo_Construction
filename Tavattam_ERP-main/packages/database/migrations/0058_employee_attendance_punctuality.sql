ALTER TABLE attendance_settings
  ADD COLUMN punctuality_rules text CHECK (punctuality_rules IS NULL OR json_valid(punctuality_rules));
