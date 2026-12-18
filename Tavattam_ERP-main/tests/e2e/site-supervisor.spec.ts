import { expect, test } from "@playwright/test";

const email = process.env.E2E_SUPERVISOR_EMAIL;
const password = process.env.E2E_SUPERVISOR_PASSWORD;

test("Site Supervisor sees the six-item operational workspace", async ({ page }) => {
  test.skip(!email || !password, "Set E2E_SUPERVISOR_EMAIL and E2E_SUPERVISOR_PASSWORD for the authenticated supervisor test");
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email!);
  await page.locator('input[autocomplete="current-password"]').fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  if ((page.viewportSize()?.width ?? 1280) < 1024) await page.getByRole("button", { name: "Open navigation" }).click();

  const navigation = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(navigation.getByRole("link")).toHaveCount(6);
  for (const label of ["Dashboard", "My Projects", "Project Stages", "Site Expenses", "Site Reports", "My Profile"]) {
    await expect(navigation.getByRole("link", { name: label, exact: true })).toBeVisible();
  }
  await expect(navigation.getByRole("link", { name: "Financial Reports", exact: true })).toHaveCount(0);
  await expect(navigation.getByRole("link", { name: "Company Expenses", exact: true })).toHaveCount(0);

  await page.goto("/projects");
  await expect(page).toHaveURL(/\/my-projects$/);
  await expect(page.getByRole("heading", { name: "My Projects" })).toBeVisible();
  await page.goto("/projects/00000000-0000-4000-8000-000000000000/edit");
  await expect(page).toHaveURL(/\/$/);
});
