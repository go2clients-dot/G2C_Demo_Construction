# Common Company Wallet reconciliation

## Development snapshot

Read-only verification on 3 December 2026 compared each account's available plus reserved balance with the sum of posted credits less debits. All 17 accounts reconciled to the ledger.

| Account scope | Accounts | Available | Reserved |
| --- | ---: | ---: | ---: |
| Company-held project accounts | 4 | ₹58,000 net | ₹0 |
| Common Company Wallet | 1 | ₹0 | ₹0 |
| Employee custody | 12 | ₹7,800 | ₹0 |

The project total comprises ₹78,000 in positive balances, one ₹20,000 deficit, and two zero balances. The deficit is the sole posting on its company project account. Its ₹20,000 debit matches a paid site expense on the same project. The project expense handler permits the debit without checking available funds. This explains the ledger result. The records examined do not establish where the money was actually paid from. There were no pending receipts on fund transfers.

## Approval and posting plan

1. At cutover, capture a D1 recovery bookmark and refresh the per-account available, reserved, and ledger totals. Reconcile project receipts, outstanding bank items, pending allocations, and the underlying cash or bank statement against the refreshed figures.
2. Review the negative account with the original expense, receipt and payment evidence. If another company project account actually funded the expense, document an equal, paired reclassification between the legacy accounts. If it was paid externally, record its verified financing source. If the posted expense is wrong, correct it through the approved reversal process. Leave the deficit open if the evidence is unresolved.
3. Present the exact source accounts, amounts, deficit treatment, evidence and expected post-cutover balances for explicit approval. Use the ₹58,000 ledger net as the starting reconciliation figure.
4. After approval and verification of the dependent routes, transfer each cleared company balance to the existing Company Wallet using a matched debit and credit with one stable reconciliation reference per movement. Use the ledger transaction type `COMPANY_WALLET_RECONCILIATION`. Retain the originating project reference for traceability and classify the movement as a transfer. Post the entries and corresponding balance changes atomically using a stable retry key.
5. Confirm that total company balances reconcile before and after, employee custody is unchanged, every movement nets to zero, and project receipts, costs, and liabilities are unchanged. Preserve historical account rows and original ledger entries.

## Activation

Migration `0089_company_wallet_funding.sql` stores new company funding evidence. It creates no financial account and posts no transactions. The existing Company Wallet is visible in the header and passbook. Administrators can still use the legacy project-wallet view for historical entries.

`COMPANY_WALLET_FUNDING_ENABLED` defaults to off. Some legacy payment routes select any funded company account and expect a project reference. Enable direct funding only after those routes are compatible with the Company Wallet and the cutover is approved. Use this setting with an isolated database to exercise Add Funds before cutover.

`COMPANY_WALLET_CUTOVER_ENABLED` defaults to off and stages the Phase 2 collection, allocation, and return paths. Apply migration `0090_employee_fund_request_wallet_reservation.sql` before enabling it. Earlier approvals use their original project account. New approvals record the account holding the reservation, so later disbursement can use the same account even if the flag changes. Keep the live cutover and Add Funds flags off until the remaining spending routes are verified, the existing balances are reconciled, and activation is approved.
