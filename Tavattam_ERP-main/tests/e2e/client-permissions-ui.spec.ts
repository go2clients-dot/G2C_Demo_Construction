import { expect, test } from "@playwright/test";
import { clientPortalCompatibilityDefaults, clientPortalPermissionControls } from "@tavattam/shared";

test("client permission modal remains usable on desktop and mobile", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/me") return route.fulfill({ json: {
      user: { id: "admin-1", email: "admin@test.local", displayName: "Administrator", role: "SUPER_ADMIN", permissions: ["users.read", "users.create", "users.update", "users.disable", "projects.read", "projects.update"], modules: ["user_management", "projects", "dashboard"], department: null, mustChangePassword: false, employeeId: null, clientId: null },
      csrfToken: "test-csrf", plan: { name: "BUSINESS", valid: true, features: ["user_management", "projects"] },
    } });
    if (path === "/api/admin/users") return route.fulfill({ json: { items: [{ id: "client-user-1", userId: "client-user-1", clientId: "client-1", clientCode: "TAV-001", displayName: "Sample Client", email: "client@test.local", role: "CLIENT", isActive: 1, clientContactNumber: "9876543210", moduleIds: [] }] } });
    if (path === "/api/admin/clients/client-1/permissions") return route.fulfill({ json: { clientId: "client-1", permissions: clientPortalCompatibilityDefaults, clientPortalPermissionControls } });
    if (path.includes("/departments") || path.includes("/stage-templates") || path.includes("/shifts")) return route.fulfill({ json: { items: [], shifts: [] } });
    return route.fulfill({ json: { items: [] } });
  });

  await page.goto("/clients");
  await expect(page.getByRole("heading", { name: /^Clients\b/ })).toBeVisible();
  await page.getByRole("button", { name: "Add client" }).click();
  await expect(page.getByText("Client Portal Permissions")).toBeVisible();
  const permissions = page.getByRole("region", { name: "Client Portal Permissions" });
  const total = clientPortalPermissionControls.length;
  await expect(permissions.getByText(`0 of ${total} permissions enabled`)).toBeVisible();
  await permissions.getByRole("button", { name: "Select all" }).click();
  await expect(permissions.getByText(`${total} of ${total} permissions enabled`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add client", exact: true }).last()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("permission-modal.png") });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  const row = page.getByTestId("user-row").filter({ hasText: "Sample Client" });
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("heading", { name: "Edit Client" })).toBeVisible();
  const enabled = clientPortalPermissionControls.filter(({ keys }) => keys.every(key => clientPortalCompatibilityDefaults[key])).length;
  await expect(permissions.getByText(`${enabled} of ${total} permissions enabled`)).toBeVisible();
});
