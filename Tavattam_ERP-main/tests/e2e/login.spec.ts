import { expect, test } from "@playwright/test";

test("login screen is usable", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeEditable();
  await expect(page.locator('input[autocomplete="current-password"]')).toBeEditable();
  await expect(page.getByRole("button", { name: "Sign in to Workspace" })).toBeEnabled();
});


test("Super Admin has a separate login form", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("link", { name: /super admin/i })).toHaveCount(0);
  await page.goto("/super-admin/login");
  await expect(page.getByRole("heading", { name: "Super Admin Login" })).toBeVisible();
  await expect(page.getByLabel("Email address")).toBeEditable();
  await expect(page.getByLabel("Password", { exact: true })).toBeEditable();
  await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeEnabled();
});

test("Super Admin sign-in and dashboard metrics finish before secondary startup requests", async ({ page }) => {
  let releaseSessionCheck!: () => void;
  const sessionCheck = new Promise<void>((resolve) => { releaseSessionCheck = resolve; });
  let releaseProjects!: () => void;
  const projects = new Promise<void>((resolve) => { releaseProjects = resolve; });
  const calls: string[] = [];
  await page.route("**/api/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    calls.push(pathname);
    switch (pathname) {
      case "/api/auth/me":
        await sessionCheck;
        return route.fulfill({ status: 401, json: { error: { code: "AUTH_REQUIRED" } } }).catch(() => undefined);
      case "/api/auth/super-admin/login":
        return route.fulfill({ json: {
          csrfToken: "fixture-token",
          user: { id: "fixture", role: "SUPER_ADMIN", displayName: "Fixture Admin", permissions: ["reports.read"], mustChangePassword: false },
          plan: { name: "BUSINESS", valid: true, features: ["dashboard", "projects", "money_management"] },
        } });
      case "/api/admin/dashboard":
        return route.fulfill({ json: { planName: "BUSINESS", metrics: { totalProjects: 7 } } });
      case "/api/projects":
        await projects;
        return route.fulfill({ status: 503, json: { error: { code: "FIXTURE_UNAVAILABLE" } } });
      default:
        return route.fulfill({ json: {} });
    }
  });
  try {
    await page.goto("/super-admin/login");
    await expect.poll(() => calls.filter((path) => path === "/api/auth/me").length).toBe(1);
    await page.getByLabel("Email address").fill("fixture@example.test");
    await page.getByLabel("Password", { exact: true }).fill("disposable-fixture-password");
    const submit = page.getByRole("button", { name: "Sign In", exact: true });
    await expect(submit).toBeEnabled();
    await submit.click();
    const total = page.getByRole("link", { name: /Total Projects/ }).first();
    await expect(total).toContainText("7");
    await expect(page.getByRole("status", { name: "Loading project progress" })).toBeVisible();
    expect(calls.filter((path) => path === "/api/auth/me")).toHaveLength(1);
    expect(calls.filter((path) => path === "/api/admin/dashboard")).toHaveLength(1);
    expect(calls.filter((path) => path === "/api/projects")).toHaveLength(1);
    releaseSessionCheck();
    releaseProjects();
    await expect(page.getByText("Could not load the project selector.")).toBeVisible();
    await expect(total).toContainText("7");
  } finally {
    releaseSessionCheck();
    releaseProjects();
  }
});
