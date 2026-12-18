# Project workflows

## Creation

Admin records project details, selects an ordered subset of active master stages, assigns employees, uploads initial documents, provisions a client account and reviews the result. The API snapshots stages and creates project/employee custody accounts in one D1 batch. The initial status is `AWAITING_CLIENT_APPROVAL`; every stage is `LOCKED`.

## Approval and execution

The associated client approval moves the project to `ACTIVE` and activates stage 1. Only an assigned Site Supervisor can complete the active stage. Completion activates the next configured stage; completing the last stage marks the project complete.

This is the conservative baseline. Whether stage completion needs Civil Engineer review is open and must be decided before that behavior is considered final.

## Payments and site funds

Client submission → Civil Engineer confirmation to an actual custody account → Engineer transfer reserves available funds → assigned recipient confirms actual receipt → paid expenses debit the recipient account.
