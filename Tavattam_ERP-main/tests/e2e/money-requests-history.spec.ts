import { expect, test } from "@playwright/test";

for (const role of ["OWNER", "ADMIN", "EMPLOYEE"] as const) {
  test(`${role} sees unresolved payments only in Requests and finalized payment details are read-only`, async ({ page }) => {
    const userId = role.toLowerCase();
    const employee = role === "EMPLOYEE";
    let finalized = false;
    let walletRefreshes = 0;
    let countRefreshes = 0;
    const date = "2026-12-07";
    const visiblePayment = {
      id: "pending-payment", payerUserId: "payer", payerName: employee ? "Fund Sender" : "Client Payer",
      payerRole: employee ? "OWNER" : "CLIENT", recipientUserId: userId, recipientName: "Test User", recipientRole: role,
      paymentType: employee ? "INTERNAL_TRANSFER" : "MONEY_RECEIVED", paymentDate: date, paymentMethod: "UPI",
      paymentReference: "PENDING-REF", notes: "Pending example", amountPaise: 12000, proofR2Key: "private-proof",
    };
    const outgoing = { ...visiblePayment, id: "outgoing", payerUserId: userId, payerName: "Outgoing Example", payerRole: role,
      recipientUserId: "other", recipientRole: "EMPLOYEE", paymentType: "INTERNAL_TRANSFER", status: "AWAITING_VERIFICATION" };
    const collection = { id: "project-receipt", sender: "Project Client", recipient: "Company Wallet", projectId: "site",
      projectName: "North Site", date, amountPaise: 6000, method: "UPI", status: "PENDING_CONFIRMATION", receivingHolder: "COMPANY" };
    await page.route("**/api/**", route => {
      const path = new URL(route.request().url()).pathname;
      const payment = { ...visiblePayment, status: finalized ? "PAID" : "AWAITING_VERIFICATION" };
      switch (path) {
        case "/api/auth/me": return route.fulfill({ json: {
          user: { id: userId, role, employeeId: `${userId}-employee`, displayName: "Test User", modules: ["money_management", "projects"], permissions: ["reports.read"], mustChangePassword: false },
          plan: { name: "BUSINESS", valid: true, features: ["projects", "payments", "money_management"] }, csrfToken: "fixture",
        } });
        case "/api/payments/context": return route.fulfill({ json: { role, projects: [], projectClients: [], projectEmployees: [], eligibleRecipientsForRequest: [], eligibleRecipientsForPayment: [] } });
        case "/api/payments/requests": return route.fulfill({ json: { items: [], incomingPayments: employee && !finalized ? [payment] : [], outgoingPendingPayments: [outgoing] } });
        case "/api/payments/history": return route.fulfill({ json: { items: [payment, outgoing, { ...outgoing, id: "closed", payerName: "Already Closed", status: "REJECTED" }] } });
        case "/api/payments/money-activity": return route.fulfill({ json: { receipts: employee ? [] : [collection], transfers: [], fundings: [] } });
        case "/api/employee-money-management/requests": return route.fulfill({ json: { items: [
          { id: "fund-request", requesterEmployeeId: `${userId}-employee`, requesterName: "Site Team", purpose: "Unresolved fund request",
            requestedAmountPaise: 500, createdAt: date, status: "PENDING" },
          { id: "closed-fund-request", requesterName: "Site Team", purpose: "Closed fund request", requestedAmountPaise: 500, createdAt: date, status: "DISBURSED" },
        ] } });
        case "/api/payments/wallet-overview": return route.fulfill({ json: { company: null, completeScope: false, wallets: [] } });
        case "/api/admin/company-wallet":
        case "/api/employee-money-management/my-balance":
          walletRefreshes++;
          return route.fulfill({ json: { availableBalancePaise: finalized ? 12000 : 0, totalAvailablePaise: finalized ? 12000 : 0 } });
        case "/api/action-required/counts":
          countRefreshes++;
          return route.fulfill({ json: { counts: { payments: finalized ? 0 : 1 } } });
        case "/api/payments/transactions/pending-payment/verify":
          expect(route.request().method()).toBe("POST");
          finalized = true;
          return route.fulfill({ json: { success: true } });
        default: return route.fulfill({ json: { items: [], counts: {} } });
      }
    });

    page.on("dialog", dialog => dialog.accept());
    await page.goto("/payments?tab=history");
    await expect(page.getByRole("row", { name: /Already Closed/ })).toBeVisible();
    await expect(page.getByRole("row", { name: new RegExp(visiblePayment.payerName) })).toHaveCount(0);
    await expect(page.getByRole("row", { name: /Outgoing Example|Project Client/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Requests", exact: true }).click();
    const pending = page.getByRole("row", { name: new RegExp(visiblePayment.payerName) });
    await expect(pending).toHaveCount(1);
    await expect(page.getByRole("row", { name: /Already Closed/ })).toHaveCount(0);
    const request = page.getByRole("row", { name: /Unresolved fund request/ });
    await expect(request).toBeVisible();
    await expect(request.getByRole("button", { name: "Approve", exact: true })).toHaveCount(employee ? 0 : 1);
    await expect(page.getByRole("row", { name: /Closed fund request/ })).toHaveCount(0);
    const sent = page.getByRole("row", { name: /Outgoing Example/ });
    await expect(sent.getByRole("button", { name: "Cancel Transfer" })).toBeVisible();
    await expect(sent.getByRole("button", { name: /Accept Payment|Verify|Reject/ })).toHaveCount(0);
    if (!employee) await expect(page.getByRole("row", { name: /Project Client/ }).getByRole("link", { name: "Open project payment" })).toBeVisible();
    const initialWalletReads = walletRefreshes;
    const initialCountReads = countRefreshes;
    await pending.getByRole("button", { name: employee ? "Accept Payment" : "Verify", exact: true }).click();
    await expect(pending).toHaveCount(0);
    await expect.poll(() => walletRefreshes).toBeGreaterThan(initialWalletReads);
    await expect.poll(() => countRefreshes).toBeGreaterThan(initialCountReads);

    await page.getByRole("button", { name: "History", exact: true }).click();
    const completed = page.getByRole("row", { name: new RegExp(visiblePayment.payerName) });
    await expect(completed).toHaveCount(1);
    await completed.getByRole("button", { name: "View transaction" }).click();
    const detail = page.getByRole("dialog");
    await expect(detail.getByText("Confirmed", { exact: true })).toBeVisible();
    await expect(detail.getByRole("link", { name: "View Proof" })).toBeVisible();
    await expect(detail.getByRole("button", { name: /Accept|Verify|Reject|Cancel|Approve/ })).toHaveCount(0);
  });
}
