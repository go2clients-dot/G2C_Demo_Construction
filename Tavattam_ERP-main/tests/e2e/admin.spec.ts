import { expect, test } from "@playwright/test";

const email = process.env.E2E_ADMIN_EMAIL;
const password = process.env.E2E_ADMIN_PASSWORD;

test("administrator can enter the protected workspace", async ({ page }) => {
  test.skip(!email || !password, "Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD for the authenticated smoke test");
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email!);
  await page.locator('input[autocomplete="current-password"]').fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    await page.getByRole("button", { name: "Open navigation" }).click();
  }
  await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Projects", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create project", exact: false })).toBeVisible();
  await page.goto("/employees");
  await expect(page.getByRole("heading", { name: "Employees", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Deactivate|Reactivate/ }).first()).toBeVisible();
  await page.goto("/stages");
  await expect(page.getByRole("heading", { name: "Manage Stages", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Deactivate|Reactivate/ }).first()).toBeVisible();
});
