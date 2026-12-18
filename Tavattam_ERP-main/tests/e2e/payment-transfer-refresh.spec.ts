import { expect, test } from "@playwright/test";

test("Admin send recovers a lost response with the same key and refreshes wallet and history", async ({ page }) => {
  const keys: string[] = [];
  let balance = 100000;
  let historyReads = 0;
  let incoming = false;
  await page.clock.install();
  await page.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    switch (pathname) {
      case "/api/auth/me": return route.fulfill({ json: {
        user: { id: "sender", role: "ADMIN", employeeId: "sender-employee", displayName: "Sender",
          permissions: ["reports.read"], modules: ["dashboard", "money_management"], mustChangePassword: false },
        csrfToken: "fixture", plan: { name: "BUSINESS", valid: true, features: ["dashboard", "payments", "money_management"] },
      } });
      case "/api/admin/branding": return route.fulfill({ json: { companyName: "Wallet fixture" } });
      case "/api/employee-money-management/my-balance": return route.fulfill({ json: { totalAvailablePaise: balance } });
      case "/api/payments/context": return route.fulfill({ json: {
        role: "ADMIN", projects: [], projectClients: [], projectEmployees: [],
        eligibleRecipientsForRequest: [{ userId: "support", role: "SUPER_ADMIN", displayName: "Technical Support" }],
        eligibleRecipientsForPayment: [
          { userId: "employee", role: "EMPLOYEE", displayName: "Employee Recipient" },
          { userId: "support", role: "SUPER_ADMIN", displayName: "Technical Support" },
        ],
      } });
      case "/api/notifications": return route.fulfill({ json: {
        items: incoming ? [{ id: "incoming-transfer", type: "PAYMENT_ACCEPTANCE_REQUIRED", title: "Incoming payment",
          message: "A payment is awaiting acceptance", createdAt: "2026-12-07T11:05:00Z" }] : [],
      } });
      case "/api/payments/requests": return route.fulfill({ json: { items: [],
        incomingPayments: incoming ? [{ id: "incoming-transfer", payerUserId: "peer", payerName: "Peer Sender",
          recipientUserId: "sender", recipientName: "Sender", paymentType: "INTERNAL_TRANSFER", amountPaise: 15000,
          status: "AWAITING_VERIFICATION", paymentDate: "2026-12-07" }] : [],
      } });
      case "/api/payments/history":
        historyReads++;
        return route.fulfill({ json: { items: [] } });
      case "/api/payments/money-activity": return route.fulfill({ json: { transfers: [], receipts: [], fundings: [] } });
      case "/api/payments/wallet-overview": return route.fulfill({ json: { company: null, wallets: [], completeScope: false } });
      case "/api/payments/transactions": {
        keys.push(route.request().postDataJSON().idempotencyKey);
        if (keys.length === 1) {
          balance -= 10000;
          return route.abort("failed");
        }
        return route.fulfill({ json: { transactionId: "fixture-transfer", isDuplicate: true } });
      }
      default: return route.fulfill({ json: { items: [], counts: {} } });
    }
  });
  await page.goto("/payments");
  await expect(page.getByLabel("Available balance: ₹1,000", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Send Money" }).click();
  const modal = page.getByRole("dialog", { name: "Send Money" });
  await modal.getByRole("button", { name: "Select recipient" }).click();
  await expect(modal.getByRole("option", { name: "Technical Support" })).toHaveCount(0);
  await modal.getByRole("option", { name: "Employee Recipient" }).click();
  await modal.getByPlaceholder("Enter amount in ₹").fill("100");
  await modal.getByPlaceholder("Enter payment purpose").fill("Test transfer");
  const initialHistoryReads = historyReads;
  await modal.getByRole("button", { name: "Send Payment" }).click();
  await expect(modal.getByText(/Retry this same submission/)).toBeVisible();
  await modal.getByRole("button", { name: "Send Payment" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByText(/This payment was already recorded/)).toBeVisible();
  await expect(page.getByLabel("Available balance: ₹900", { exact: true })).toBeVisible();
  await expect.poll(() => historyReads).toBeGreaterThan(initialHistoryReads);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);

  await page.getByRole("button", { name: "Requests", exact: true }).click();
  incoming = true;
  await page.clock.runFor(30_000);
  await expect(page.getByRole("heading", { name: "Pending Transactions (1)" })).toBeVisible();
});
