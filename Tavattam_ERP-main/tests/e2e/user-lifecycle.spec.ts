import { expect, test } from "@playwright/test";

const adminEmail = process.env.E2E_ADMIN_EMAIL;
const adminPassword = process.env.E2E_ADMIN_PASSWORD;

test.describe("End-to-End User Lifecycle & Authentication Flows", () => {
  test("complete lifecycle: super admin login, admin creation, employee creation, edit, onboarding, password change, and RBAC", async ({ page }) => {
    test.skip(!adminEmail || !adminPassword, "Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD for authenticated lifecycle test");

    const suffix = Date.now().toString().slice(-6);
    const newAdminEmail = `qa-admin-${suffix}@local.test`;
    const newEmployeeEmail = `qa-emp-${suffix}@local.test`;
    const empPermanentPassword = `Emp-Perm-Secure-${suffix}!`;

    // 1. Super Admin login
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: /Sign in to your (account|workspace)/i })).toBeVisible();
    await page.getByLabel("Email address").fill(adminEmail!);
    await page.locator('input[autocomplete="current-password"]').fill(adminPassword!);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toBeVisible();

    // 2. Navigate to User Management
    await page.goto("/employees");
    await expect(page.getByRole("heading", { name: "Employees", exact: true })).toBeVisible();

    // 3. Create an Administrator
    await page.getByRole("button", { name: /Administrators/ }).click();
    await expect(page.getByRole("heading", { name: "Administrators", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Add administrator" }).click();
    await page.getByLabel("Full name").fill(`Test Admin ${suffix}`);
    await page.getByLabel("Email").fill(newAdminEmail);
    await page.getByLabel("Department").fill("Operations Control");
    await page.getByRole("button", { name: "Create administrator" }).click();

    // Verify temporary password issued and dismiss
    await expect(page.getByText("Temporary Credentials Issued")).toBeVisible();
    await page.getByRole("button", { name: /Dismiss/ }).click();
    await expect(page.getByText(newAdminEmail)).toBeVisible();

    // 4. Create an Employee
    await page.getByRole("button", { name: /Employees/ }).click();
    await expect(page.getByRole("heading", { name: "Employees", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Add employee" }).click();
    await page.getByLabel("Full name").fill(`Test Employee ${suffix}`);
    await page.getByLabel("Email").fill(newEmployeeEmail);
    await page.getByLabel("Contact number").fill("9876543210");
    await page.getByLabel("Designation").fill("Civil Supervisor");
    await page.getByLabel("Department").fill("Site Engineering");
    await page.getByLabel("Joining date").fill("2026-10-12");
    await page.getByRole("button", { name: "Create employee" }).click();

    // Verify temporary password and capture text
    await expect(page.getByText("Temporary Credentials Issued")).toBeVisible();
    const tempPasswordEl = page.locator(".select-all");
    const temporaryPassword = (await tempPasswordEl.textContent())?.trim();
    expect(temporaryPassword).toBeTruthy();
    await page.getByRole("button", { name: /Dismiss/ }).click();

    // 5. Edit Employee details
    const empRow = page.getByTestId("user-row").filter({ hasText: newEmployeeEmail });
    await empRow.getByRole("button", { name: "Edit" }).click();
    await expect(page.getByRole("heading", { name: "Edit User Details" })).toBeVisible();
    await page.getByLabel("Department").fill("Site Engineering Prime");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(empRow.getByText("Site Engineering Prime")).toBeVisible();

    // 6. Deactivate and Reactivate Employee
    await empRow.getByRole("button", { name: "Deactivate" }).click();
    await expect(empRow.getByText("DISABLED")).toBeVisible();

    await empRow.getByRole("button", { name: "Reactivate" }).click();
    await expect(empRow.getByText("ACTIVE")).toBeVisible();

    // 7. Sign out Super Admin
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: /Sign in to your (account|workspace)/i })).toBeVisible();

    // 8. Employee logs in with temporary password -> Mandatory password change redirect
    await page.getByRole("tab", { name: "Employee Login" }).click();
    await page.getByLabel("Employee ID or email").fill(newEmployeeEmail);
    await page.locator('input[autocomplete="current-password"]').fill(temporaryPassword!);
    await page.getByRole("button", { name: "Sign in" }).click();

    // Expect mandatory redirect to /profile
    await expect(page).toHaveURL(/.*\/profile/);
    await expect(page.getByRole("heading", { name: "Change password" })).toBeVisible();

    // 9. Employee changes password
    await page.getByLabel("Current password").fill(temporaryPassword!);
    await page.getByLabel("New password").fill(empPermanentPassword);
    await page.getByRole("button", { name: "Change password" }).click();

    // Session is revoked on password change, redirecting back to login
    await expect(page).toHaveURL(/.*\/login/);
    await expect(page.getByRole("heading", { name: /Sign in to your (account|workspace)/i })).toBeVisible();

    // 10. Employee logs in with new permanent password
    await page.getByRole("tab", { name: "Employee Login" }).click();
    await page.getByLabel("Employee ID or email").fill(newEmployeeEmail);
    await page.locator('input[autocomplete="current-password"]').fill(empPermanentPassword);
    await page.getByRole("button", { name: "Sign in" }).click();

    // Verify successful entry to dashboard
    await expect(page).toHaveURL("http://localhost:5173/");

    // 11. RBAC enforcement: Employee cannot access admin-only /stages
    await page.goto("/stages");
    // Should be redirected away from stages to / because employee lacks settings.manage permission
    await expect(page).toHaveURL("http://localhost:5173/");
  });
});
