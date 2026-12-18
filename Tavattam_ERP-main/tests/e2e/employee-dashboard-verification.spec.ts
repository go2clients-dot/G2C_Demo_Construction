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

const mockEmployeeUser = {
  id: "user-emp-1",
  email: "ravi.kumar@tavattam.com",
  displayName: "Ravi Kumar",
  role: "SITE_ENGINEER",
  employeeId: "emp-1",
  departmentId: "dept-civil",
  department: "Civil",
  permissions: ["projects.read", "project_stages.read", "expenses.create"],
  modules: ["dashboard", "projects", "company_expenses", "employee_attendance"],
};

const mockBusinessPlan = {
  valid: true,
  plan: "BUSINESS",
  features: PLAN_FEATURE_CONFIG.BUSINESS,
};

const mockEmployeeDashboardData = {
  employee: {
    id: "emp-1",
    fullName: "Ravi Kumar",
    employeeCode: "EMP042",
    designation: "Site Engineer",
    departmentId: "dept-civil",
    departmentName: "Civil",
  },
  todayAttendance: {
    id: "att-today-1",
    status: "ON_WORKING",
    checkInTime: "2026-11-25T03:30:00Z", // 09:00 AM IST
    checkOutTime: null,
    attendanceDate: "2026-11-25",
    authorizedLocationName: "Sunrise Villa Site",
    attendanceSource: "SELF_GPS",
  },
  assignedStagesCount: 6,
  monthAttendance: {
    presentDays: 22,
    eligibleWorkingDays: 26,
    absentDays: 1,
    leaveDays: 2,
  },
  monthExpensesTotalPaise: 4850000, // ₹48,500
  stages: [
    {
      id: "stage-1",
      projectId: "proj-1",
      projectName: "Sunrise Villa",
      stageName: "Foundation & Footing",
      departmentName: "Civil",
      sequence: 1,
      status: "COMPLETED",
      completionPercentage: 100,
    },
    {
      id: "stage-2",
      projectId: "proj-1",
      projectName: "Sunrise Villa",
      stageName: "RCC Column & Beam Structure",
      departmentName: "Civil",
      sequence: 2,
      status: "IN_PROGRESS",
      completionPercentage: 65,
    },
    {
      id: "stage-3",
      projectId: "proj-2",
      projectName: "Metro Residency",
      stageName: "Brickwork & Masonry",
      departmentName: "Civil",
      sequence: 3,
      status: "ACTIVE",
      completionPercentage: 40,
    },
    {
      id: "stage-4",
      projectId: "proj-2",
      projectName: "Metro Residency",
      stageName: "Internal Electrical Conduit Laying",
      departmentName: "Electrical",
      sequence: 4,
      status: "LOCKED",
      completionPercentage: 0,
    },
  ],
  projects: [
    {
      id: "proj-1",
      projectCode: "PRJ-001",
      name: "Sunrise Villa",
      status: "ACTIVE",
      bannerR2Key: null,
      departmentName: "Civil",
    },
    {
      id: "proj-2",
      projectCode: "PRJ-002",
      name: "Metro Residency",
      status: "ACTIVE",
      bannerR2Key: null,
      departmentName: "Civil",
    },
    {
      id: "proj-3",
      projectCode: "PRJ-003",
      name: "Green Horizon Apartments",
      status: "APPROVED",
      bannerR2Key: null,
      departmentName: "Architecture",
    },
  ],
  recentExpenses: [
    {
      id: "exp-1",
      description: "Cement Bags Purchase (50 bags)",
      amountPaise: 1850000,
      expenseDate: "2026-11-24",
      projectName: "Sunrise Villa",
    },
    {
      id: "exp-2",
      description: "Site Safety Equipment & Helmets",
      amountPaise: 650000,
      expenseDate: "2026-11-22",
      projectName: "Sunrise Villa",
    },
    {
      id: "exp-3",
      description: "Binding Wire & Nails Batch",
      amountPaise: 350000,
      expenseDate: "2026-11-19",
      projectName: "Metro Residency",
    },
  ],
  entitlements: {
    hasAttendance: true,
    hasExpenses: true,
    hasProjects: true,
  },
};

test("Employee Dashboard - Business Plan Desktop View", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === "/api/auth/me" || path === "/api/auth/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: mockEmployeeUser,
          plan: mockBusinessPlan,
          csrfToken: "mock-csrf-token",
        }),
      });
    }

    if (path === "/api/employee-attendance/my-status") {
      return route.fulfill({ json: { nextAction: "CHECK_OUT", todayAttendance: mockEmployeeDashboardData.todayAttendance } });
    }

    if (path === "/api/employee/dashboard") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockEmployeeDashboardData),
      });
    }

    if (path === "/api/notifications") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items: [], unreadCount: 0 }),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.goto(`http://localhost:${port}/dashboard`);
  await page.waitForLoadState("networkidle");

  // Verify Header & Welcome message
  await expect(page.locator("text=Welcome back, Ravi Kumar!")).toBeVisible();
  await expect(page.locator("text=Site Engineer")).toBeVisible();

  // Verify 4 Top Summary Cards
  await expect(page.locator("text=Attendance Today")).toBeVisible();
  await expect(page.locator("text=My Stages").first()).toBeVisible();
  await expect(page.locator("text=Attendance This Month")).toBeVisible();
  await expect(page.locator("text=My Expenses")).toBeVisible();

  // Verify attendance values
  await expect(page.getByText(/^In: \d{2}:\d{2} (am|pm)$/i)).toBeVisible();
  await expect(page.locator("text=22 / 26")).toBeVisible();
  await expect(page.locator("text=₹48,500")).toBeVisible();

  // An active session exposes only Check Out.
  const checkInBtn = page.locator("button:has-text('Check In')");
  const checkOutBtn = page.getByRole("button", { name: "Check Out", exact: true });
  await expect(checkInBtn).toHaveCount(0);
  await expect(checkOutBtn).toBeEnabled();

  // Verify Second Row
  await expect(page.locator("h2:has-text('My Stages')")).toBeVisible();
  await expect(page.locator("text=Foundation & Footing")).toBeVisible();
  await expect(page.locator("text=RCC Column & Beam Structure")).toBeVisible();
  await expect(page.locator("h2:has-text('My Projects')")).toBeVisible();
  await expect(page.locator("text=Sunrise Villa").first()).toBeVisible();
  await expect(page.locator("text=Metro Residency").first()).toBeVisible();

  // Verify Third Row
  await expect(page.locator("h2:has-text('Attendance Overview')")).toBeVisible();
  await expect(page.locator("text=Present Days")).toBeVisible();
  await expect(page.locator("text=Absent Days")).toBeVisible();
  await expect(page.locator("text=Leave Days")).toBeVisible();
  await expect(page.locator("h2:has-text('Recent Expenses')")).toBeVisible();
  await expect(page.locator("text=Cement Bags Purchase")).toBeVisible();

  // Take screenshot
  await page.screenshot({
    path: test.info().outputPath("dashboard-business-desktop.png"),
    fullPage: true,
  });
});

test("Employee Dashboard - Mobile Responsive Layout", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });

  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === "/api/auth/me" || path === "/api/auth/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: mockEmployeeUser,
          plan: mockBusinessPlan,
          csrfToken: "mock-csrf-token",
        }),
      });
    }

    if (path === "/api/employee-attendance/my-status") {
      return route.fulfill({ json: { nextAction: "CHECK_OUT", todayAttendance: mockEmployeeDashboardData.todayAttendance } });
    }

    if (path === "/api/employee/dashboard") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockEmployeeDashboardData),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.goto(`http://localhost:${port}/dashboard`);
  await page.waitForLoadState("networkidle");

  // Verify Attendance Today is at the top
  await expect(page.locator("text=Attendance Today")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check Out", exact: true })).toBeVisible();

  // Take mobile screenshot
  await page.screenshot({
    path: test.info().outputPath("dashboard-mobile.png"),
    fullPage: true,
  });
});

test("Employee Dashboard - Standard Plan Desktop View", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const mockStandardPlan = {
    valid: true,
    plan: "STANDARD",
    features: [
      "dashboard",
      "projects",
      "user_management",
      "labour_management",
      "labour_attendance",
      "company_expenses",
      "configuration",
      "employee_attendance",
      "purchases",
      "vendors",
      "expenses",
    ],
  };

  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === "/api/auth/me" || path === "/api/auth/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: mockEmployeeUser,
          plan: mockStandardPlan,
          csrfToken: "mock-csrf-token",
        }),
      });
    }

    if (path === "/api/employee/dashboard") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockEmployeeDashboardData),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.goto(`http://localhost:${port}/dashboard`);
  await page.waitForLoadState("networkidle");

  await page.screenshot({
    path: test.info().outputPath("dashboard-standard-desktop.png"),
    fullPage: true,
  });
});

test("Employee Dashboard - Basic Plan (Attendance Hidden, Cards Rearranged)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const mockBasicPlan = {
    valid: true,
    plan: "BASIC",
    features: [
      "dashboard",
      "projects",
      "user_management",
      "labour_management",
      "labour_attendance",
      "company_expenses",
      "configuration",
    ],
  };

  const mockBasicDashboardData = {
    ...mockEmployeeDashboardData,
    todayAttendance: null,
    monthAttendance: {
      presentDays: 0,
      eligibleWorkingDays: 26,
      absentDays: 0,
      leaveDays: 0,
    },
    entitlements: {
      hasAttendance: false,
      hasExpenses: true,
      hasProjects: true,
    },
  };

  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path === "/api/auth/me" || path === "/api/auth/session") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: {
            ...mockEmployeeUser,
            modules: ["dashboard", "projects", "company_expenses"],
          },
          plan: mockBasicPlan,
          csrfToken: "mock-csrf-token",
        }),
      });
    }

    if (path === "/api/employee/dashboard") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockBasicDashboardData),
      });
    }

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [] }),
    });
  });

  await page.goto(`http://localhost:${port}/dashboard`);
  await page.waitForLoadState("networkidle");

  // Verify Attendance cards are hidden
  await expect(page.locator("text=Attendance Today")).not.toBeVisible();
  await expect(page.locator("text=Attendance This Month")).not.toBeVisible();
  await expect(page.locator("text=Attendance Overview")).not.toBeVisible();

  // Verify Remaining Cards are displayed cleanly
  await expect(page.locator("text=My Stages").first()).toBeVisible();
  await expect(page.locator("text=My Expenses")).toBeVisible();
  await expect(page.locator("h2:has-text('Recent Expenses')")).toBeVisible();

  // Take Basic plan screenshot
  await page.screenshot({
    path: test.info().outputPath("dashboard-basic-desktop.png"),
    fullPage: true,
  });
});
