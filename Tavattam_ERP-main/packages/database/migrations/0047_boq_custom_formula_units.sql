PRAGMA foreign_keys = ON;

-- Stores the dimensional unit assigned to every custom formula variable so
-- saved formulas reopen with identical measurement inputs and validation.
ALTER TABLE `boq_items` ADD COLUMN `variable_units_json` text NOT NULL DEFAULT '{}';
