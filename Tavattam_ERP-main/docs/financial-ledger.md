# Financial ledger

## Invariants

1. All amounts are positive integer paise.
2. A pending client submission is not a collection.
3. Confirming a collection credits the explicitly selected custody account once.
4. Starting a transfer moves source funds from `available` to `reserved`; it is not an expense.
5. Recipient confirmation removes the source reservation and credits the recipient account once.
6. Only a paid expense debits an account. An unpaid expense is a liability record, not cash movement.
7. Every posted movement has a debit or credit ledger entry with a stable business reference.
8. Operation/target uniqueness and business-reference uniqueness reject concurrent duplicate processing.

## D1 write strategy

Sensitive operations use one D1 `batch()` containing state transition, balance update, ledger insert and activity/idempotency insert. D1 executes a batch as a transaction and rolls it back if a statement fails. Conditional `INSERT ... SELECT ... WHERE` statements stop insufficient-fund records from being created. Unique constraints turn retries and concurrent decisions into explicit conflicts.

## Still required before production money use

- Automated Miniflare/D1 concurrency tests across separate requests.
- Reversal/adjustment workflows and reconciliation report.
- Confirmed company-bank custody policy (OD-05).
- Correction, refund, partial receipt and disputed transfer policies.
- Independent financial review and staging failure-injection exercise.

## Local workflow evidence

`scripts/api-smoke.ps1` provisions isolated local users/project data and verifies the complete one-stage workflow. The latest run confirmed exact post-transfer/post-expense balances, project completion, a 409 duplicate-confirmation response, and a 403 response when a Client attempted an Admin endpoint. This is development evidence, not a substitute for the remaining concurrent-request and failure-injection tests.
