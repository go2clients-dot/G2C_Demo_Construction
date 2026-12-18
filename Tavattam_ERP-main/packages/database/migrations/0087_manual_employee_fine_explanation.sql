-- Keep employee explanations separate from statutory clearance evidence.
ALTER TABLE standard_employee_attendance ADD COLUMN fine_employee_explanation TEXT;
