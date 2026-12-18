# Common Company Wallet cutover checklist

## Development reconciliation

Read-only snapshot on 3 December 2026. All 17 accounts matched ledger credits less debits to available plus reserved balances. There were no pending receipt transfers and no reserved funds.

| Account | ID | Project | Available |
| --- | --- | --- | ---: |
| Positive legacy company account | `0c021f38-e0ff-4b39-b62e-7c9ef1ade33e` | `TAV-P-KARTHICK-841B5B` | ₹78,000 |
| Negative legacy company account | `846364a5-5aae-45c7-b13a-f6ba602d60ca` | `TAV-P-BALU-DCB99A` | −₹20,000 |
| Other legacy company accounts | Two accounts | Raju and Alldo | ₹0 |
| Common Company Wallet | `company-funds` | Company | ₹0 |
| Employee custody | Twelve accounts | Existing scopes | ₹7,800 |

The ₹20,000 debit `ccbaba7d-ccf2-4b49-8c5c-f2880f0acb36` is the sole posting on the negative account. It links to expense `948684ee-d341-46b9-8fd4-84981ee6a230`, recorded as paid by UPI on 28 November 2026 and classified as Salary under the Balu project. There is no matching Standard or Business salary disbursement. The attached two-page document is a project valuation and quotation. It provides no UPI transaction ID or proof of payment. The ledger confirms the recorded expense, while the funding account and salary classification still need bank and payroll evidence. Keep this expense as a historical exception. If evidence establishes employee salary, record the authorized classification correction to company overhead with a reference to the original expense. If evidence establishes project labour or another purchase, retain the project and correct the category as applicable. A classification correction should preserve the original debit and must not record a second cash outflow.

The positive account also has a separate legacy ₹2,00,000 Payments Module debit `led_35c5a099d1184157`. Its source transaction records money paid to an employee, and the ledger classifies it as an expense. Confirm whether the recipient was an expense payee or received business funds in custody before treating the balance as verified against bank and custody records.

### Conditional postings

Use the following paired entries only if bank or UPI evidence confirms the ₹20,000 expense was paid from company money included in the ₹78,000 positive legacy balance, and the company approves the resulting ₹58,000 wallet opening position.

| Stable reference | Debit | Credit | Amount | Project reference |
| --- | --- | --- | ---: | --- |
| `wallet-cutover-dev-balu-source-948684ee` | `0c021f38-e0ff-4b39-b62e-7c9ef1ade33e` | `846364a5-5aae-45c7-b13a-f6ba602d60ca` | 2,000,000 paise | `dcb99a76-b9a1-4d0a-b3ee-42a94da70475` |
| `wallet-cutover-dev-karthick-available` | `0c021f38-e0ff-4b39-b62e-7c9ef1ade33e` | `company-funds` | 5,800,000 paise | `841b5b1c-2809-48df-ab6b-459d5f2dfe1f` |

Post each pair as `COMPANY_WALLET_RECONCILIATION`, with balance updates and both ledger entries in the same transaction and a unique retry key. Book no project revenue or expense for these movements. The expected final balances are ₹0 on all four legacy company accounts, ₹58,000 in the Company Wallet, and ₹7,800 in employee custody. Keep the original expense and ledger records. If evidence establishes a different payer or an erroneous expense, use the verified financing or approved correction instead and recompute the proposed wallet opening position. Neither posting was executed.

## Activation sequence

1. Verify the target D1 bindings and applied migration names for 0070 vendor company scope and 0088 through 0091. Run foreign-key and quick integrity checks. Capture a recovery bookmark and save account, ledger, payroll, outstanding balance and reservation snapshots.
2. Verify bank and UPI evidence for the ₹20,000 expense, determine its approved classification, and confirm the ₹2,00,000 legacy employee debit treatment. Resolve any overlapping legacy payroll advance deductions and verify unsettled salary-period owners. Confirm company funding and employee custody independently.
3. Run the isolated wallet tests with both switches enabled in the fixture. Check that company ledger movements, header, passbook and reports agree. Test one full and partial settlement and a retry for each payment family. Verify historical reservations use the original funding account. For direct allocations under cutover, confirm each intended recipient has an eligible project assignment for custody. Resolve or cancel any legacy payment awaiting verification that has no reserved employee custody funds.
4. Obtain approval for the exact account postings and rollout. Pause financial writes during reconciliation. Recheck the snapshot, post the signed-off batch, and verify the resulting wallet, custody, project reporting and ledger balances.
5. Enable `COMPANY_WALLET_CUTOVER_ENABLED` only on the approved environment. Keep live Add Funds paused while verifying the header, passbook, settlement APIs and reports. Enable `COMPANY_WALLET_FUNDING_ENABLED` only after that verification and explicit approval.
6. On a posting mismatch, pause new writes and Add Funds. Identify affected ledger entries and outstanding reservations before changing routing. If any post-cutover transactions exist, reconcile them before rolling routing back or restoring a snapshot.
