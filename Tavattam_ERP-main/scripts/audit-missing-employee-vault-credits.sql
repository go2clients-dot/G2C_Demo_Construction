-- Read-only candidate report. Run against an authorized snapshot with the payment module schema.
-- A candidate is not a posting instruction. Match the original payment evidence and check for
-- manual adjustments or unlinked transfers before approving an individual payment for repair.
--
-- Repair each approved payment in one atomic D1 batch:
-- 1. Recheck the candidate predicates for the reviewed payment ID and exact paise amount.
-- 2. Resolve or create the EMPLOYEE account for the candidate's project and employee, using
--    the unique account key (project_id, holder_type, holder_employee_id).
-- 3. Insert a CONFIRMED COMPANY_TO_ENGINEER fund_transfers row using the original debit account,
--    original payment details and idempotency key 'payment-module:' || payment_id. Insert only
--    while the candidate still matches. Use a fresh transfer ID for this attempt.
-- 4. Condition both the recipient balance increase and INTERNAL_TRANSFER CREDIT ledger insert
--    on that fresh transfer ID. Use PAYMENT_MODULE and the original payment ID as the ledger
--    reference. Keep the existing debit and do not touch the company balance or payment status.
-- 5. Require one transfer and one credit for success. A retry matches no candidate because the
--    transfer or credit exists. Verify the recipient balance and both histories on the snapshot.
-- If the legacy EXPENSE debit also needs reclassification for reporting, review it separately
-- with accounting. Preserve its amount and account and do not add a second debit.

SELECT
  tx.id AS payment_id,
  tx.payment_reference,
  tx.project_id,
  e.id AS employee_id,
  src.id AS debited_account_id,
  dst.id AS recipient_account_id,
  tx.amount_paise,
  tx.payment_date,
  tx.verified_at
FROM simple_payment_transactions tx
JOIN employees e ON e.user_id = tx.recipient_user_id
JOIN ledger_entries debit
  ON debit.reference_type = 'PAYMENT_MODULE' AND debit.reference_id = tx.id
  AND debit.project_id = tx.project_id AND debit.direction = 'DEBIT'
  AND debit.transaction_type = 'EXPENSE' AND debit.amount_paise = tx.amount_paise
  AND debit.description = 'Company payment to employee verified'
JOIN financial_accounts src
  ON src.id = debit.account_id AND src.project_id = tx.project_id AND src.holder_type = 'COMPANY'
LEFT JOIN financial_accounts dst
  ON dst.project_id = tx.project_id AND dst.holder_type = 'EMPLOYEE' AND dst.holder_employee_id = e.id
WHERE tx.status = 'PAID'
  AND tx.verified_at IS NOT NULL
  AND tx.payer_role IN ('ADMIN', 'SUPER_ADMIN')
  AND tx.payment_type = 'MONEY_PAID'
  AND tx.amount_paise > 0
  AND (SELECT COUNT(*) FROM ledger_entries l
       WHERE l.reference_type = 'PAYMENT_MODULE' AND l.reference_id = tx.id AND l.direction = 'DEBIT') = 1
  AND NOT EXISTS (
    SELECT 1 FROM ledger_entries l WHERE l.reference_id = tx.id AND l.direction = 'CREDIT'
  )
  AND NOT EXISTS (
    SELECT 1 FROM fund_transfers ft
    JOIN financial_accounts recipient ON recipient.id = ft.to_account_id
    WHERE ft.idempotency_key = 'payment-module:' || tx.id
       OR (ft.project_id = tx.project_id AND recipient.holder_employee_id = e.id
           AND ft.amount_paise = tx.amount_paise AND ft.status = 'CONFIRMED'
           AND (ft.reference = tx.payment_reference
                OR (tx.transaction_reference <> '' AND ft.reference = tx.transaction_reference)
                OR ft.transfer_date = tx.payment_date))
  )
ORDER BY tx.verified_at, tx.id;
