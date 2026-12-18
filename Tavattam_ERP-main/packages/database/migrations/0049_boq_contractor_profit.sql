PRAGMA foreign_keys = ON;

-- Contractor profit is retained separately for internal estimating while
-- client-facing BOQs incorporate it into their priced item totals.
ALTER TABLE `boq_estimates` ADD COLUMN `contractor_profit_percent` real;
