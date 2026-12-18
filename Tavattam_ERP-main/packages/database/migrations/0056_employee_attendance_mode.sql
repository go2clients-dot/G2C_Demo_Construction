ALTER TABLE attendance_settings
  ADD COLUMN attendance_mode text CHECK (attendance_mode IN ('MANUAL', 'AUTOMATED'));
