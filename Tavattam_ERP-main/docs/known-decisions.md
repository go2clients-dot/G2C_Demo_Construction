# Requirements and decisions register

## Conservative implementation decisions

- Client accounts and project records are separate; the schema supports one client on multiple projects.
- A project snapshots selected master stages and begins with every stage locked.
- The current baseline treats one associated client approval as the initial activation decision. This must be revised if joint clients are enabled.
- Each project has a company custody account and an account for each assigned employee. Client receipt confirmation requires selecting the actual holder account.
- Site stage completion currently activates the next stage immediately.
- Unpaid site expenses are recorded without debiting a custody account.

## Open decisions blocking final behavior

| ID | Decision |
|---|---|
| OD-01 | Final dashboard fields, formulas and filters |
| OD-02 | Approval authority with multiple Civil Engineers |
| OD-03 | Engineer review between supervisor completion and next-stage activation |
| OD-04 | Joint client ownership and account lifecycle |
| OD-05 | Company bank versus engineer custody policy |
| OD-06 | Vendor creation and procurement authority |
| OD-07 | Expense approvals, reimbursements, refunds and unpaid purchase settlement |
| OD-08 | Client visibility into internal cost and expenditure |
| OD-09 | Cancellation, reopening, change orders and handover |
| OD-10 | Notifications, reports, backup retention and recovery objectives |

No money, legal-record or authorization policy in this table should be guessed in production implementation.
