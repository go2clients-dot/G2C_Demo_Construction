import { expect, test } from "@playwright/test";

for (const role of ["OWNER", "ADMIN", "SUPER_ADMIN"] as const) {
  test(`workspace revalidates without reloading branding or overlapping background reads for ${role}`, async ({ page }) => {
    const counts = new Map<string, number>();
    const read = (path: string) => counts.get(path) ?? 0;
    await page.clock.install();
    await page.addInitScript(() => {
      let hidden = false;
      Object.defineProperty(document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
      window.addEventListener("test-hide", () => { hidden = true; document.dispatchEvent(new Event("visibilitychange")); });
      window.addEventListener("test-show", () => { hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
    });
    let companyName = "Polling Fixture";
    let expired = false;
    await page.route("**/api/**", async (route) => {
      const { pathname } = new URL(route.request().url());
      counts.set(pathname, read(pathname) + 1);
      switch (pathname) {
        case "/api/auth/me":
          if (expired) return route.fulfill({ status: 401, json: { error: { code: "SESSION_EXPIRED" } } });
          return route.fulfill({ json: {
            user: { id: "fixture", role, employeeId: role === "ADMIN" ? "admin-employee-fixture" : undefined, displayName: "Fixture", permissions: ["reports.read"], mustChangePassword: false },
            csrfToken: "fixture-token",
            plan: { name: "BUSINESS", valid: true, features: ["dashboard", "projects", "money_management"] },
          } });
        case "/api/admin/dashboard": return route.fulfill({ json: { planName: "BUSINESS", metrics: { totalProjects: 7 } } });
        case "/api/admin/company-wallet": return route.fulfill({ json: { availableBalancePaise: 50000 } });
        case "/api/employee-money-management/my-balance": return route.fulfill({ json: { totalAvailablePaise: 25000 } });
        case "/api/admin/branding": return route.fulfill({ json: { companyName, logoUrl: null } });
        case "/api/notifications": return route.fulfill({ json: { items: [], unreadCount: 0 } });
        case "/api/action-required/counts": return route.fulfill({ json: { counts: { approvals: 2 } } });
        default: return route.fulfill({ json: {} });
      }
    });

    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: /Total Projects/ }).first()).toContainText("7");
    await expect(page.getByText(companyName, { exact: true }).first()).toBeVisible();

    const watched = ["/api/auth/me", "/api/admin/branding", "/api/notifications", "/api/action-required/counts", "/api/admin/company-wallet"];
    const snapshot = () => watched.map(read);
    if (role === "OWNER") {
      await expect(page.getByText("Company Wallet:", { exact: true })).toBeVisible();
    } else {
      await expect(page.getByText("Company Wallet:", { exact: true })).toHaveCount(0);
      if (role === "ADMIN") await expect(page.getByLabel("Available balance: ₹250", { exact: true })).toBeVisible();
    }
    const initial = snapshot();
    expect(initial[4]).toBe(role === "OWNER" ? 1 : 0);
    const advances = (index: number) => index !== 1 && (index !== 4 || role === "OWNER");
    await page.clock.runFor(30_000);
    await expect.poll(snapshot).toEqual(initial.map((count, index) => count + Number(advances(index))));
    await page.clock.runFor(30_000);
    await expect.poll(snapshot).toEqual(initial.map((count, index) => count + (advances(index) ? 2 : 0)));

    await page.evaluate(() => window.dispatchEvent(new Event("test-hide")));
    const beforeHidden = snapshot();
    await page.clock.runFor(60_000);
    expect(snapshot()).toEqual(beforeHidden);

    await page.evaluate(() => {
      window.dispatchEvent(new Event("test-show"));
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(snapshot).toEqual(beforeHidden.map((count, index) => count + Number(advances(index))));

    companyName = "Updated Polling Fixture";
    await page.evaluate(() => window.dispatchEvent(new Event("tavattam:branding-updated")));
    await expect(page.getByText(companyName, { exact: true }).first()).toBeVisible();
    expect(read(watched[1]!)).toBe(initial[1]! + 1);

    companyName = "Branding Updated in Another Tab";
    await page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: "tavattam:branding-updated", newValue: "revision" })));
    await expect(page.getByText(companyName, { exact: true }).first()).toBeVisible();
    expect(read(watched[1]!)).toBe(initial[1]! + 2);

    expired = true;
    await page.clock.runFor(30_000);
    await expect(page.getByRole("heading", { name: role === "SUPER_ADMIN" ? "Super Admin Login" : "Welcome back" })).toBeVisible();
  });
}
