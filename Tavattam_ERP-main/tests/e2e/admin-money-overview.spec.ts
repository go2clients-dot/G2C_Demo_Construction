import { expect, test } from "@playwright/test";

for (const role of ["ADMIN", "OWNER"] as const) {
  test(`${role} sees authorized employee and client financial records`, async ({ page }, testInfo) => {
    const isAdmin = role === "ADMIN";
    const transferLabel = isAdmin ? "Send Money" : "Allocate Funds";
    const wallets = [
      { id: "admin-wallet", userId: "admin", name: "Kavya Raman", designation: "Operations Admin", allocatedPaise: 300000, spentPaise: 72000,
        returnedPaise: 10000, availablePaise: 180000, reservedPaise: 38000, peerReceivedPaise: 0, peerSentPaise: 0 },
      { id: "employee-wallet", userId: "employee", name: "Arun Kumar", designation: "Site Engineer", allocatedPaise: 160000, spentPaise: 56000,
        returnedPaise: 15000, availablePaise: 79000, reservedPaise: 10000, peerReceivedPaise: 0, peerSentPaise: 0 },
      { id: "zero-wallet", userId: "zero", name: "Meera Joseph", designation: "Project Coordinator", allocatedPaise: 45000, spentPaise: 35000,
        returnedPaise: 10000, availablePaise: 0, reservedPaise: 0, peerReceivedPaise: 0, peerSentPaise: 0 },
    ];
    const clientRecords = [
      { projectId: "river", projectName: "Riverfront Residence", clientNames: ["Nisha Rao", "Vikram Rao"], hasPrimaryClient: true,
        agreedValuePaise: 225000000, totalReceivedPaise: 135000000, outstandingPaise: 90000000 },
      { projectId: "garden", projectName: "Garden Annex", clientNames: ["Nisha Rao"], hasPrimaryClient: true,
        agreedValuePaise: 78000000, totalReceivedPaise: 62000000, outstandingPaise: 16000000 },
    ];
    const company = isAdmin ? null : { availablePaise: 64000000, reservedPaise: 2000000 };
    let finishOverview!: () => void;
    const overviewReady = new Promise<void>(resolve => { finishOverview = resolve; });
    let showEmpty = false;
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url());
      switch (url.pathname) {
        case "/api/auth/me": return route.fulfill({ json: {
          user: { id: isAdmin ? "admin" : "owner", role, employeeId: isAdmin ? "admin-wallet" : null, displayName: isAdmin ? "Kavya Raman" : "Priya Shah",
            permissions: ["reports.read"], modules: ["dashboard", "money_management", "projects"], mustChangePassword: false },
          csrfToken: "fixture", plan: { name: "BUSINESS", valid: true, features: ["dashboard", "payments", "money_management", "projects"] },
        } });
        case "/api/admin/branding": return route.fulfill({ json: { companyName: "Tavattam" } });
        case "/api/admin/company-wallet": return route.fulfill({ json: { availableBalancePaise: company?.availablePaise ?? 0 } });
        case "/api/employee-money-management/my-balance": return route.fulfill({ json: { totalAvailablePaise: 180000 } });
        case "/api/payments/context": return route.fulfill({ json: {
          role, projects: [], projectClients: [], projectEmployees: [],
          eligibleRecipientsForRequest: [], eligibleRecipientsForPayment: [
            { userId: "employee", role: "EMPLOYEE", displayName: "Arun Kumar" },
          ],
        } });
        case "/api/payments/wallet-overview":
          await overviewReady;
          return route.fulfill({ json: {
            company, wallets: showEmpty ? [] : wallets, completeScope: !isAdmin,
            clientRecords: showEmpty ? [] : clientRecords,
          } });
        case "/api/money-management/projects/river": return route.fulfill({ json: {
          project: { id: "river", name: "Riverfront Residence", projectCode: "RIVER", status: "ACTIVE" },
          client: { id: "nisha", name: "Nisha Rao" }, contract: { agreedValuePaise: 225000000 },
          clientPayments: { totalAgreedPaise: 225000000, totalReceivedPaise: 135000000, outstandingPaise: 90000000,
            totalPendingPaise: 0, confirmedHistory: [
              { id: "receipt-1", amountPaise: 85000000, paymentDate: "2026-12-07", paymentMode: "BANK_TRANSFER", transactionReference: "RIVER-102", notes: "Second instalment" },
              { id: "receipt-2", amountPaise: 50000000, paymentDate: "2026-12-01", paymentMode: "UPI", transactionReference: "RIVER-101", notes: "First instalment" },
            ], pendingSubmissions: [], paymentRequests: [] },
          employeeAllocations: { totalAllocatedPaise: 0, totalCustodyBalancePaise: 0, transfers: [], accounts: [], fundRequests: [] },
          availableFunds: { companyAccountAvailablePaise: 0, companyAccountReservedPaise: 0, availableForFutureTransfersPaise: 0, pendingTransfersPaise: 0 },
        } });
        case "/api/projects/river": return route.fulfill({ json: {
          project: { id: "river", name: "Riverfront Residence", projectCode: "RIVER", status: "ACTIVE" },
          stages: [], assignments: [], accounts: [], payments: [], paymentRequests: [], transfers: [], expenses: [], activity: [],
        } });
        case "/api/employee-money-management/wallet-passbook":
          expect(url.searchParams.get("employeeId")).toBe("employee-wallet");
          return route.fulfill({ json: { scope: "EMPLOYEE", items: [
            { id: "wallet-ledger-1", dateTime: "2026-12-07T06:30:00Z", paymentDate: "2026-12-07", transactionType: "FUND_TRANSFER",
              movementLabel: "Fund Allocation", direction: "CREDIT", paidToFrom: "Company", projectName: "Riverfront Residence",
              purpose: "Site allocation", method: "UPI", status: "COMPLETED", creditPaise: 50000, debitPaise: 0,
              balanceBeforePaise: 29000, balanceAfterPaise: 79000 },
          ], employeeWallets: [], projects: [], transactionTypes: [],
            summary: { currentAvailablePaise: 79000, reservedPaise: 10000, openingBalancePaise: 0,
              closingBalancePaise: 79000, totalReceivedPaise: 160000, totalDebitedPaise: 71000 },
            pagination: { page: 1, pageSize: 25, total: 1, totalPages: 1 } } });
        default: return route.fulfill({ json: { items: [], counts: {} } });
      }
    });

    await page.goto("/payments");
    await expect(page.getByText("Loading financial records…")).toBeVisible();
    finishOverview();
    if (isAdmin) {
      await expect(page.getByText("Other Employee Funds", { exact: true }).locator("..")).toContainText("₹790");
      await expect(page.getByText("My Wallet", { exact: true }).locator("..")).toContainText("₹380 reserved");
      await expect(page.getByText("Company Wallet", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Total Cash Held", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("listitem").filter({ hasText: /Kavya Raman.*You/ })).toHaveCount(1);
    } else {
      await expect(page.getByText("Total Cash Held", { exact: true }).locator("..")).toContainText("₹6,63,070");
      await expect(page.getByText("Employee Funds", { exact: true }).locator("..")).toContainText("₹2,590");
    }
    const myRow = page.getByRole("listitem").filter({ hasText: "Kavya Raman" });
    await expect(myRow.getByRole("button", { name: transferLabel })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Request Payment" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Money Management views" })).toContainText(/Overview.*Requests.*History/);
    await expect(page.getByRole("button", { name: "All Records", exact: true })).toHaveAttribute("aria-pressed", "true");
    const river = page.getByRole("listitem").filter({ hasText: "Riverfront Residence" });
    await expect(river).toContainText("Vikram Rao");
    await expect(river).toContainText("₹13,50,000");
    await expect(river).toContainText("₹9,00,000");
    await expect(river.getByText("Project Value", { exact: true })).toHaveCount(0);
    await expect(river.getByRole("link")).toHaveCount(1);
    await expect(myRow.getByText("Spent", { exact: true })).toHaveCount(0);
    await expect(myRow.getByText("Returned", { exact: true })).toHaveCount(0);
    await expect(myRow.getByRole("button")).toHaveCount(1);
    const screenshot = async (view: string) => {
      if (process.env.FINANCIAL_DIRECTORY_SCREENSHOTS) {
        await page.screenshot({ path: testInfo.outputPath(`${role.toLowerCase()}-${view}.png`), fullPage: view !== "employee-detail", animations: "disabled" });
      }
    };
    await screenshot("directory");
    const search = page.getByRole("textbox", { name: "Search employees, clients or projects" });
    for (const filter of ["All Records", "Employees", "Clients"]) {
      await page.getByRole("button", { name: filter, exact: true }).click();
      await expect(page.getByRole("button", { name: filter, exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    await expect(myRow).toHaveCount(0);
    await search.fill("Nisha");
    await expect(page.getByRole("listitem").filter({ hasText: "Nisha Rao" })).toHaveCount(2);
    await search.fill("Vikram");
    await expect(river).toBeVisible();
    await expect(page.getByText("Garden Annex", { exact: true })).toHaveCount(0);
    await search.fill("Riverfront");
    await expect(river).toBeVisible();
    await river.getByRole("link", { name: "Open client statement for Riverfront Residence" }).click();
    await expect(page).toHaveURL(/\/money-management\/projects\/river\?tab=client_payments/);
    await expect(page.getByText("Total Project Value", { exact: true })).toBeVisible();
    await expect(page.getByText("Total Received", { exact: true })).toBeVisible();
    await expect(page.getByText("Outstanding Amount", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Payment Statement", exact: true })).toBeVisible();
    await expect(page.getByText("RIVER-102", { exact: true })).toBeVisible();
    await screenshot("client-detail");
    await page.getByRole("button", { name: "Record Client Payment", exact: true }).click();
    await expect(page).toHaveURL(/\/projects\/river\?tab=payments&paymentAction=record/);
    await expect(page.getByRole("heading", { name: "Record Payment", exact: true })).toBeVisible();
    await page.goBack();
    await page.getByRole("button", { name: "Back to Money Management" }).click();
    await page.getByRole("button", { name: "Employees", exact: true }).click();
    const employeeRow = page.getByRole("listitem").filter({ hasText: "Arun Kumar" });
    await expect(employeeRow.getByRole("button", { name: transferLabel })).toHaveCount(0);
    await employeeRow.getByRole("button", { name: "Open employee statement for Arun Kumar" }).click();
    const statement = page.getByRole("dialog", { name: /Arun Kumar.*Employee Wallet Statement/ });
    for (const label of ["Total Allocated", "Total Spent", "Total Returned", "Available Balance"]) {
      await expect(statement.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(statement.getByText("₹100 reserved", { exact: true })).toBeVisible();
    await expect(statement.getByRole("button", { name: "Download Statement" })).toBeEnabled();
    await expect(statement.getByRole("heading", { name: "Transaction History" })).toBeVisible();
    await expect(statement.getByText("Fund Allocation", { exact: true }).filter({ visible: true })).toBeVisible();
    await screenshot("employee-detail");
    await statement.getByRole("button", { name: transferLabel }).click();
    const send = page.getByRole("dialog", { name: transferLabel });
    await expect(send.getByText("Arun Kumar", { exact: true })).toBeVisible();
    await send.getByRole("button", { name: "Close dialog" }).click();
    await page.getByRole("button", { name: "Wallet balance" }).click();
    await page.getByRole("option", { name: "Zero Balance" }).click();
    await expect(myRow).toHaveCount(0);
    await expect(page.getByRole("listitem").filter({ hasText: "Meera Joseph" })).toBeVisible();
    await search.fill("Arun");
    await expect(page.getByText("No matching financial records")).toBeVisible();
    showEmpty = true;
    await page.reload();
    await expect(page.getByText("No matching financial records")).toBeVisible();
  });
}
