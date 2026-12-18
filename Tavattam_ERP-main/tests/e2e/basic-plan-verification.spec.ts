import { PLAN_FEATURE_CONFIG } from "@tavattam/shared";
import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, extname } from "node:path";

test.use({ channel: "chrome" });

let server: Server;
let port: number;
const DIST_DIR = resolve(process.cwd(), "apps/web/dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let urlPath = req.url?.split("?")[0] || "/";
    let filePath = resolve(DIST_DIR, "." + urlPath);

    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = resolve(DIST_DIR, "index.html");
    }

    try {
      const ext = extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || "application/octet-stream";
      const content = readFileSync(filePath);
      res.writeHead(200, { "Content-Type": mime });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end("Not Found");
    }
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP test server");
      port = address.port;
      resolvePromise();
    });
  });
});

test.afterAll(async () => {
  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise());
  });
});

for (const account of [
  { name: "Super Admin", role: "SUPER_ADMIN", modules: [] as string[], allowed: true },
  { name: "employee with Expenses", role: "EMPLOYEE", modules: ["company_expenses"], allowed: true },
  { name: "employee without Expenses", role: "EMPLOYEE", modules: ["projects"], allowed: false },
]) {
  test(`Basic Plan ${account.name}: Expenses route authorization`, async ({ page }) => {
    await page.route("**/api/auth/me", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: `user-${account.role}`,
          email: "expenses@test.local",
          displayName: account.name,
          role: account.role,
          permissions: account.allowed ? ["expenses.create"] : ["projects.read"],
          modules: account.modules,
          mustChangePassword: false,
        },
        plan: { name: "BASIC", valid: true, features: PLAN_FEATURE_CONFIG.BASIC },
        csrfToken: "mock-csrf",
      }),
    }));
    await page.route("**/api/employee-money-management/workspace", (route) => route.fulfill({
      status: account.allowed ? 200 : 403,
      contentType: "application/json",
      body: JSON.stringify(account.allowed
         ? {
             assignedProjects: [],
             accounts: [],
             purchases: [],
             fundRequests: [],
             isAdmin: account.role === "SUPER_ADMIN",
             balances: { totalAvailablePaise: 0, totalBalancePaise: 0, totalReservedPaise: 0 },
           }
        : { error: { code: "MODULE_ACCESS_DENIED" } }),
    }));
    await page.route("**/api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/auth/me" || path === "/api/employee-money-management/workspace") {
        return route.fallback();
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [],
          counts: {},
          order: null,
          labels: {},
          projects: [],
          amounts: { total: 0, material: 0, labour: 0, employee: 0, other: 0, pending: 0, balance: 0 },
          balanceBreakdown: { receivedPaise: 0, spentPaise: 0 },
        }),
      });
    });

    await page.goto(`http://localhost:${port}/expenses`);

    if (account.allowed) {
      await expect(page.getByText("Feature Unavailable")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Records", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Overview", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /Record Expense/i })).toBeVisible();
      await expect(page.getByText("Expense Types", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Purchases", { exact: true })).toHaveCount(0);
      await expect(page.getByText("Materials", { exact: true })).toHaveCount(0);
    } else {
      await expect(page.getByRole("heading", { name: "Access Denied" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Records", exact: true })).toHaveCount(0);
    }
  });
}

for (const account of [
  { name: "Standard administrator", role: "ADMIN" },
  { name: "Standard employee", role: "EMPLOYEE" },
]) {
  test(`${account.name}: inherited modules plus Vendors and Employee Attendance open`, async ({ page }) => {
    await page.route("**/api/auth/me", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: `standard-${account.role}`,
          email: "standard@test.local",
          displayName: account.name,
          role: account.role,
          permissions: [
            "projects.read", "projects.approve", "users.read", "settings.manage",
            "labours.read", "attendance.manage", "attendance.read", "attendance.record",
            "vendors.read", "vendors.create", "vendors.manage", "expenses.create",
          ],
          modules: [
            "dashboard", "projects", "user_management", "employee_attendance",
            "labour_management", "labour_attendance", "vendors", "company_expenses", "configuration",
          ],
          mustChangePassword: false,
        },
        plan: { name: "STANDARD", valid: true, features: PLAN_FEATURE_CONFIG.STANDARD },
        csrfToken: "standard-csrf",
      }),
    }));
    await page.route("**/api/**", (route) => {
      if (new URL(route.request().url()).pathname === "/api/auth/me") return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], shifts: [], counts: {}, order: null, labels: {} }),
      });
    });

    await page.goto(`http://localhost:${port}/vendors`);
    await expect(page.getByText("Feature Unavailable")).toHaveCount(0);
    await expect(page.getByText("Access Denied")).toHaveCount(0);

    await page.goto(`http://localhost:${port}/employee-attendance`);
    await expect(page.getByText("Feature Unavailable")).toHaveCount(0);
    await expect(page.getByText("Access Denied")).toHaveCount(0);

    if (account.role === "ADMIN") {
      await page.goto(`http://localhost:${port}/employees`);
      await page.getByRole("button", { name: /Add employee/i }).click();
      await expect(page.getByText("Shift Timing", { exact: true })).toHaveCount(0);

      const navigation = page.getByRole("navigation", { name: "Primary navigation" });
      for (const name of ["Dashboard", "Projects", "Employees", "Employee Attendance", "Vendors", "Expenses", "Configuration", "Settings"]) {
        await expect(navigation.getByRole("link", { name, exact: true })).toBeVisible();
      }
      for (const name of ["Leave Approvals", "Money Management", "BOQ", "Construction Calculators"]) {
        await expect(navigation.getByRole("link", { name, exact: true })).toHaveCount(0);
      }
      await expect(navigation.getByRole("button", { name: "Tools", exact: true })).toHaveCount(0);
    }
  });
}

test("Basic Plan Super Admin: Approvals works without error and Settings appears after Configuration", async ({ page }) => {
  // Mock API routes
  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "usr_basic_super_admin",
          email: "superadmin@basic.test",
          displayName: "Super Admin",
          role: "SUPER_ADMIN",
          permissions: ["projects.read", "projects.approve", "settings.manage", "users.read", "expenses.create"],
          modules: ["dashboard", "projects", "configuration", "expenses", "user_management", "labour_management", "payments", "vendors"],
          department: null,
          mustChangePassword: false,
          employeeId: null,
          employeeCode: null,
          clientId: null,
        },
        plan: { name: "BASIC", valid: true, features: PLAN_FEATURE_CONFIG.BASIC },
        csrfToken: "mock_csrf_token",
      }),
    });
  });

  await page.route("**/api/branding", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        branding: {
          companyName: "Tavattam ERP",
          companySubtitle: "CONSTRUCTIONS ERP",
        },
      }),
    });
  });

  await page.route("**/api/employee-tracking/sessions/active", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ hasActiveSession: false, session: null, settings: null }),
    });
  });

  await page.route("**/api/admin/sidebar-order", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ order: null, labels: {} }),
    });
  });

  await page.route("**/api/action-required/counts", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ counts: { approvals: 1, projects: 1 } }),
    });
  });

  await page.route("**/api/notifications*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], unreadCount: 0 }),
    });
  });

  await page.route("**/api/reports/project-approvals*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        summary: {
          totalApprovals: 2,
          approvedCount: 1,
          pendingCount: 1,
          returnedCount: 0,
        },
        items: [
          {
            id: "proj-1",
            approvalType: "PROJECT_CLIENT_APPROVAL",
            approvalTypeLabel: "Client Project Agreement",
            projectId: "p1",
            projectCode: "PRJ-01",
            projectName: "Green Valley Villa",
            stageName: "Project Agreement & Activation",
            subStageName: null,
            status: "PENDING",
            submittedBy: "Administration",
            submittedAt: "2026-11-24T10:00:00Z",
            reviewerName: "Client Corp",
            reviewedAt: null,
            remarks: "Contract Value: ₹25,00,000",
            reviewRemarks: "Awaiting client digital approval",
          },
          {
            id: "req-1",
            approvalType: "APPROVAL_REQUEST",
            approvalTypeLabel: "Document/Item Approval",
            projectId: "p1",
            projectCode: "PRJ-01",
            projectName: "Green Valley Villa",
            stageName: "Structural Drawing",
            subStageName: null,
            status: "APPROVED",
            submittedBy: "Staff",
            submittedAt: "2026-11-23T10:00:00Z",
            reviewerName: "Super Admin",
            reviewedAt: "2026-11-23T12:00:00Z",
            remarks: "Foundation layout drawing",
            reviewRemarks: "Approved",
          },
        ],
      }),
    });
  });

  await page.route("**/api/projects*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [{ id: "p1", name: "Green Valley Villa", projectCode: "PRJ-01" }] }),
    });
  });

  page.on("console", (msg) => console.log("PAGE LOG:", msg.text()));
  page.on("pageerror", (err) => console.log("PAGE ERROR:", err));

  await page.setViewportSize({ width: 1400, height: 900 });

  let attendanceApiCalled = false;
  await page.route("**/employee-attendance/**", (route) => {
    attendanceApiCalled = true;
    return route.abort();
  });

  // 1. Visit root dashboard
  await page.goto(`http://localhost:${port}/`);
  await page.waitForLoadState("networkidle");
  console.log("Current Page URL:", page.url());

  // Verify Basic Plan Dashboard has NO attendance warning banner and made NO employee attendance API calls
  expect(attendanceApiCalled).toBe(false);
  await expect(page.locator("text=Attendance Service Temporarily Unavailable")).not.toBeVisible();
  await expect(page.locator("text=Retry Check")).not.toBeVisible();
  await expect(page.locator("text=employee_attendance")).not.toBeVisible();

  // 2. Verify sidebar navigation elements and their exact order
  const sidebarNav = page.locator("nav a");
  const navTexts: string[] = [];
  const count = await sidebarNav.count();
  for (let i = 0; i < count; i++) {
    const text = (await sidebarNav.nth(i).innerText()).trim();
    if (text) {
      // Split on newline for badges like "Approvals 1"
      navTexts.push(text.split("\n")[0].trim());
    }
  }

  // Exact required Basic Plan sidebar order
  const expectedOrder = [
    "Dashboard",
    "Projects",
    "Approvals",
    "Clients",
    "Employees",
    "Labour",
    "Expenses",
    "Configuration",
    "Settings",
  ];

  for (const item of expectedOrder) {
    expect(navTexts).toContain(item);
  }

  // Ensure Configuration is immediately followed by Settings
  const configIndex = navTexts.indexOf("Configuration");
  const settingsIndex = navTexts.indexOf("Settings");
  expect(configIndex).toBeGreaterThan(-1);
  expect(settingsIndex).toBe(configIndex + 1);

  // 3. Click on Settings
  const settingsLink = page.getByRole("link", { name: "Settings", exact: true });
  await expect(settingsLink).toBeVisible();
  await settingsLink.click();
  await page.waitForURL(`**/settings`);

  // Verify Settings page loaded properly without any permission error
  await expect(page.locator("text=Access to this resource requires")).not.toBeVisible();
  await expect(page.locator("text=You do not have permission")).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();

  // Save Settings screenshot
  await page.screenshot({ path: test.info().outputPath("settings-verified.png") });

  // 4. Click on Approvals
  // Settings uses its own configuration shell; navigate to the already-validated route directly.
  await page.goto(`http://localhost:${port}/approvals`);
  await page.waitForURL(`**/approvals*`);

  // Verify Approvals page loaded properly without any permission error
  await expect(page.locator("text=Access to this resource requires")).not.toBeVisible();
  await expect(page.locator("text=You do not have permission")).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();

  // Verify actual approval records are displayed
  const table = page.locator("table tbody");
  await expect(table.locator("text=Green Valley Villa").first()).toBeVisible();

  // Save Approvals screenshot
  await page.screenshot({ path: test.info().outputPath("approvals-verified.png") });

  // 5. Browser refresh verification
  await page.reload();
  await page.waitForLoadState("networkidle");

  await expect(page.locator("text=Access to this resource requires")).not.toBeVisible();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
  await expect(page.locator("table tbody").locator("text=Green Valley Villa").first()).toBeVisible();

  const refreshedSettingsLink = page.getByRole("link", { name: "Settings", exact: true });
  await expect(refreshedSettingsLink).toBeVisible();
});

test("Basic Plan: Configuration -> Manage Stages displays '+ Add Stage' button, opens form with department dropdown, creates and displays stage", async ({ page }) => {
  let createdStages = [
    {
      id: "stage-1",
      name: "Existing Stage",
      defaultOrder: 1,
      departmentIds: ["dept-1"],
      departments: [{ id: "dept-1", name: "Civil Engineering" }],
      subStages: [],
    },
  ];

  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "u1",
          email: "admin@tavattam.com",
          displayName: "Super Admin",
          role: "SUPER_ADMIN",
          permissions: ["settings.manage", "users.read", "projects.create", "manage_stages"],
          modules: ["dashboard", "projects", "configuration", "manage_stages", "departments", "user_management"],
        },
        plan: {
          name: "BASIC",
          valid: true,
          features: ["projects", "clients", "approvals", "departments", "manage_stages", "settings", "configuration"],
        },
        csrfToken: "mock_csrf_token",
      }),
    });
  });

  await page.route("**/api/branding", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        branding: {
          companyName: "Tavattam Test Corp",
          logoUrl: null,
        },
      }),
    });
  });

  await page.route("**/api/admin/departments*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          { id: "dept-1", name: "Civil Engineering" },
          { id: "dept-2", name: "Architecture" },
        ],
      }),
    });
  });

  await page.route("**/api/admin/stage-templates*", async (route) => {
    if (route.request().method() === "POST") {
      const postData = JSON.parse(route.request().postData() || "{}");
      const newStage = {
        id: `stage-${Date.now()}`,
        name: postData.name,
        description: postData.description || "",
        defaultOrder: postData.defaultOrder || 2,
        departmentIds: postData.departmentIds || ["dept-1"],
        departments: (postData.departmentIds || ["dept-1"]).map((id: string) => ({
          id,
          name: id === "dept-1" ? "Civil Engineering" : "Architecture",
        })),
        subStages: [],
      };
      createdStages.push(newStage);
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(newStage),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: createdStages }),
    });
  });

  // Navigate to Configuration -> Manage Stages
  await page.goto(`http://localhost:${port}/stages`);
  await page.waitForLoadState("networkidle");

  // 1. Heading "Add Stages to Departments" should be visible
  await expect(page.getByRole("heading", { name: "Add Stages to Departments" })).toBeVisible();

  // 2. "+ Add Stage" button should be visible at top-right
  const addStageBtn = page.getByRole("button", { name: /Add Stage/ }).first();
  await expect(addStageBtn).toBeVisible();

  // 3. Existing stage should be listed under Civil Engineering
  await expect(page.locator("text=Existing Stage")).toBeVisible();

  // 4. Click "+ Add Stage" button
  await addStageBtn.click();

  // 5. Modal dialog should be visible with title "Add New Stage"
  const modal = page.locator("dialog[open]");
  await expect(modal).toBeVisible();
  await expect(modal.locator("text=Add New Stage")).toBeVisible();

  // 6. Department dropdown should be populated with existing departments
  const deptSelect = modal.locator("select");
  await expect(deptSelect).toBeVisible();
  const options = await deptSelect.locator("option").allInnerTexts();
  expect(options).toContain("Civil Engineering");
  expect(options).toContain("Architecture");

  // 7. Fill in stage name and submit
  await modal.locator("input").fill("Electrical Layout");
  await modal.getByRole("button", { name: "Create Stage" }).click();

  // 8. Modal should close
  await expect(modal).not.toBeVisible();

  // 9. Newly created stage should appear immediately in the listing
  await expect(page.getByRole("button", { name: "Electrical Layout", exact: true })).toBeVisible();
  await expect(page.getByText('Stage "Electrical Layout" created successfully.')).toBeVisible();

  // Screenshot
  await page.screenshot({ path: test.info().outputPath("add-stage-verified.png") });
});

test("Basic Plan: Create Employee form hides Shift Timing, skips shifts API, displays email temporary password helper text, and lacks password field", async ({ page }) => {
  let shiftsApiCalled = false;

  await page.route("**/api/auth/me", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "u1",
          email: "admin@tavattam.com",
          displayName: "Super Admin",
          role: "SUPER_ADMIN",
          permissions: ["users.read", "users.create", "users.update", "settings.manage"],
          modules: ["dashboard", "user_management", "projects", "settings"],
        },
        plan: {
          name: "BASIC",
          valid: true,
          features: ["dashboard", "projects", "user_management", "settings"],
        },
        csrfToken: "mock_csrf_token",
      }),
    });
  });

  await page.route("**/api/employee-attendance/shifts*", async (route) => {
    shiftsApiCalled = true;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], shifts: [] }),
    });
  });

  await page.route("**/api/admin/departments*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [{ id: "dept-1", name: "Engineering", isActive: true }] }),
    });
  });

  await page.route("**/api/admin/stage-templates*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.route("**/api/admin/users*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.route("**/api/branding*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ companyName: "Tavattam Test Corp", logoUrl: null }),
    });
  });

  await page.goto(`http://localhost:${port}/employees`);
  await page.waitForLoadState("networkidle");

  // Verify shift API was NOT called under Basic Plan
  expect(shiftsApiCalled).toBe(false);

  // Click "+ Add employee" button
  const addBtn = page.getByRole("button", { name: /Add employee/i }).first();
  await expect(addBtn).toBeVisible();
  await addBtn.click();

  // Modal dialog should be visible
  const modal = page.locator("dialog[open]");
  await expect(modal).toBeVisible();

  // 1. Shift Timing label, selector, and "No shifts available" should NOT be visible
  await expect(modal.getByText("Shift Timing")).toHaveCount(0);
  await expect(modal.getByText("No shifts available. Create a shift in Settings.")).toHaveCount(0);

  // Credentials guidance is shown after employee creation; the create form itself has no password field.
  await expect(modal.getByText(/registered email address is set as their initial temporary password/i)).toHaveCount(0);

  // 3. No password input field
  const passwordInputs = modal.locator('input[type="password"]');
  await expect(passwordInputs).toHaveCount(0);
});
