import { expect, test } from "@playwright/test";

test.use({ timezoneId: "America/Los_Angeles" });

test("filters a historical day and returns to live polling without losing search or filters", async ({ page }) => {
  // UTC and browser dates are Nov 30; the configured business date is Dec 1.
  await page.clock.install({ time: new Date("2026-11-30T18:35:00.000Z") });
  await page.clock.pauseAt(new Date("2026-11-30T18:35:01.000Z"));
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/auth/me": return route.fulfill({ json: {
        user: { id: "fixture", role: "OWNER", displayName: "Fixture", permissions: [], mustChangePassword: false },
        csrfToken: "fixture-token",
        plan: { name: "BUSINESS", valid: true, features: ["employee_tracking", "employee_attendance_automation"] },
      } });
      case "/api/admin/branding": return route.fulfill({ json: { companyName: "Location fixture", logoUrl: null } });
      case "/api/notifications": return route.fulfill({ json: { items: [], unreadCount: 0 } });
      case "/api/action-required/counts": return route.fulfill({ json: { counts: {} } });
      case "/api/employee-tracking/sessions": return route.fulfill({ json: { intervalSeconds: 60, sessions: [], punches: [] } });
      case "/api/employee-tracking/live": {
        const date = url.searchParams.get("date");
        requests.push(date ?? "today");
        const historical = Boolean(date);
        const recordedAt = historical ? `${date}T18:29:59.000Z` : "2026-11-30T18:34:59.000Z";
        const items = date === "2026-11-28" ? [] : ["Mala Raman", "Other Employee"].map((fullName, index) => ({
          employeeId: `employee-${index}`, employeeCode: `E0${index + 1}`, fullName,
          projectId: `project-${index}`, projectName: index ? "South Site" : "North Site",
          departmentId: `department-${index}`, departmentName: index ? "Operations" : "Engineering",
          projects: [{ id: `project-${index}`, name: index ? "South Site" : "North Site" }],
          sessionId: `session-${index}`, status: historical ? "ENDED" : "ACTIVE",
          locationStatus: historical ? "CHECKED_OUT" : "LIVE", attendanceDate: date ?? "2026-12-01",
          checkInTime: recordedAt, lastInterruption: null,
          latestFix: { latitude: 13.08 + index, longitude: 80.27, accuracyMeters: 10, recordedAt, receivedAt: recordedAt },
        }));
        return route.fulfill({ json: { asOf: "2026-11-30T18:35:00.000Z", intervalSeconds: 60, items, geofences: [] } });
      }
      default: return route.fulfill({ json: {} });
    }
  });
  // No external Maps requests or production data are needed for this interaction test.
  await page.route(/https:\/\/.*googleapis\.com\/.*/, (route) => route.abort());
  await page.goto("/live-location");
  const picker = page.getByLabel("Location date", { exact: true });
  const search = page.getByRole("textbox", { name: "Search employee" });
  await expect(picker).toHaveValue("2026-12-01");
  await expect(picker).toHaveAttribute("max", "2026-12-01");
  await search.click();
  await expect(page.getByLabel("Employee search results").getByRole("button")).toHaveCount(2);
  await search.press("Escape");
  const initialReads = requests.length;
  await page.clock.runFor(5_000);
  await expect.poll(() => requests.length).toBe(initialReads + 1);

  await picker.fill("2026-11-29");
  await expect(page.getByText(/Historical locations · 2026-11-29/)).toBeVisible();
  await expect.poll(() => requests.at(-1)).toBe("2026-11-29");
  const historicalReads = requests.length;
  await page.clock.runFor(60_000);
  expect(requests).toHaveLength(historicalReads);
  await search.fill("e01");
  const results = page.getByLabel("Employee search results");
  await expect(results.getByRole("button")).toHaveCount(1);
  await expect(results).toContainText("Mala Raman");
  await expect(results).toContainText("29 Nov 2026");
  await expect(results).toContainText("11:59:59 pm IST");

  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const department = page.getByRole("combobox", { name: "Department", exact: true });
  const project = page.getByRole("combobox", { name: "Project", exact: true });
  const status = page.getByRole("combobox", { name: "Tracking status", exact: true });
  const noMatches = page.getByText(/No employee locations recorded on 2026-11-29/);
  await department.selectOption("department-1");
  await expect(noMatches).toBeVisible();
  await department.selectOption("department-0");
  await expect(noMatches).toHaveCount(0);
  await project.selectOption("project-1");
  await expect(noMatches).toBeVisible();
  await project.selectOption("project-0");
  await expect(noMatches).toHaveCount(0);
  await status.selectOption("LIVE");
  await expect(noMatches).toBeVisible();
  await status.selectOption("CHECKED_OUT");
  await expect(noMatches).toHaveCount(0);
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await search.click();
  await expect(results.getByRole("button")).toHaveCount(1);
  const detailRequest = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/employee-tracking/sessions");
  await results.getByRole("button").click();
  const detailParams = new URL((await detailRequest).url()).searchParams;
  expect(detailParams.get("calendarDay")).toBe("1");
  expect(detailParams.get("date")).toBe("2026-11-29");
  await expect(page).toHaveURL(/employeeId=employee-0/);
  expect(new URL(page.url()).searchParams.get("date")).toBe("2026-11-29");
  await page.getByRole("button", { name: "All employees" }).click();
  await expect(picker).toHaveValue("2026-11-29");
  await expect(search).toHaveValue("e01");

  await picker.fill("2026-11-28");
  await expect(page.getByText(/No employee locations recorded on 2026-11-28/)).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(picker).toHaveValue("2026-12-01");
  await expect(page.getByText(/Historical locations ·/)).toHaveCount(0);
  await expect.poll(() => requests.at(-1)).toBe("today");
  await expect(search).toHaveValue("e01");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(department).toHaveValue("department-0");
  await expect(project).toHaveValue("project-0");
  await expect(status).toHaveValue("CHECKED_OUT");
  await status.selectOption("");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await search.click();
  await expect(results.getByRole("button")).toHaveCount(1);
  await expect(results).toContainText("Live");
  const beforePoll = requests.length;
  await page.clock.runFor(5_000);
  await expect.poll(() => requests.length).toBeGreaterThan(beforePoll);
  await picker.fill("2026-12-02");
  await expect(picker).toHaveValue("2026-12-01");
  expect(requests).not.toContain("2026-12-02");
  expect(errors).toEqual([]);
});
