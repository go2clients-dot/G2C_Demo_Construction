-- Keep approvals bound to the account that reserved the funds across a wallet cutover.
-- Earlier approvals retain their project-account funding.
ALTER TABLE employee_fund_requests ADD COLUMN reserved_account_id TEXT REFERENCES financial_accounts(id);
