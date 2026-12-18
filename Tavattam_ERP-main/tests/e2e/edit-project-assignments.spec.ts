import { expect, test } from "@playwright/test";

const apiBase = process.env.E2E_API_BASE ?? "http://127.0.0.1:8787/api";
const adminEmail = process.env.E2E_ADMIN_EMAIL;
const adminPassword = process.env.E2E_ADMIN_PASSWORD;

test("edit project assignments are prefilled and persist", async ({ page, request }, testInfo) => {
  test.skip(!adminEmail || !adminPassword, "Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD for this workflow test");
  const suffix = `${testInfo.project.name}-${Date.now()}`;
  const loginResponse = await request.post(`${apiBase}/auth/login`, {
    data: { identifier: adminEmail!, password: adminPassword!, portal: "ADMIN" },
  });
  expect(loginResponse.ok()).toBeTruthy();
  const { csrfToken } = (await loginResponse.json()) as { csrfToken: string };
  const headers = { "X-CSRF-Token": csrfToken };

  const [projectManagerResponse, siteEngineerResponse, stageResponse] = await Promise.all([
    request.post(`${apiBase}/admin/users`, {
      headers,
      data: {
        fullName: `Assignment Manager ${suffix}`,
        email: `manager.${suffix}@local.test`,
        role: "PROJECT_MANAGER",
        department: "Projects",
        contactNumber: "9876500001",
        designation: "Project Manager",
        joiningDate: "2026-10-16",
      },
    }),
    request.post(`${apiBase}/admin/users`, {
      headers,
      data: {
        fullName: `Assignment Engineer ${suffix}`,
        email: `engineer.${suffix}@local.test`,
        role: "SITE_ENGINEER",
        department: "Field",
        contactNumber: "9876500002",
        designation: "Site Engineer",
        joiningDate: "2026-10-16",
      },
    }),
    request.post(`${apiBase}/admin/stage-templates`, {
      headers,
      data: {
        name: `Assignment Stage ${suffix}`,
        description: "Browser verification stage",
        defaultOrder: 1,
      },
    }),
  ]);
  expect(projectManagerResponse.ok()).toBeTruthy();
  expect(siteEngineerResponse.ok()).toBeTruthy();
  expect(stageResponse.ok()).toBeTruthy();
  const projectManager = (await projectManagerResponse.json()) as { employeeId: string };
  const siteEngineer = (await siteEngineerResponse.json()) as { employeeId: string };
  const stage = (await stageResponse.json()) as { id: string };

  const projectResponse = await request.post(`${apiBase}/projects`, {
    headers,
    data: {
      name: `Assignment UI ${testInfo.project.name}`,
      description: "Browser verification project",
      projectType: "Residential",
      address: "123 Browser Test Road, Kochi",
      siteInformation: "",
      clientRequirements: "",
      clientBudgetPaise: 10_000_000,
      estimatedCostPaise: 9_000_000,
      agreedValuePaise: 9_500_000,
      expectedStartDate: "2026-10-20",
      expectedCompletionDate: "2027-10-20",
      stageTemplateIds: [stage.id],
      assignments: [{ employeeId: projectManager.employeeId, role: "PROJECT_MANAGER" }],
      client: {
        fullName: "Browser Client",
        email: `${suffix}@local.test`,
        contactNumber: "9876500010",
        temporaryPassword: "Browser-Client-2026!",
      },
    },
  });
  expect(projectResponse.ok()).toBeTruthy();
  const projectId = ((await projectResponse.json()) as { id: string }).id;

  await page.goto("/login");
  await page.getByLabel("Email address").fill(adminEmail!);
  await page.locator('input[autocomplete="current-password"]').fill(adminPassword!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto(`/projects/${projectId}/edit`);
  await expect(page.getByRole("heading", { name: "Edit Project" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Assigned Employees" })).toBeVisible();

  const projectManagerCheckbox = page
    .locator("label")
    .filter({ hasText: `Assignment Manager ${suffix}` })
    .getByRole("checkbox");
  const siteEngineerCheckbox = page
    .locator("label")
    .filter({ hasText: `Assignment Engineer ${suffix}` })
    .getByRole("checkbox");
  await expect(projectManagerCheckbox).toBeChecked();
  await expect(siteEngineerCheckbox).not.toBeChecked();
  await expect(
    page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).resolves.toBe(true);
  await page.screenshot({ path: testInfo.outputPath("prefilled.png"), fullPage: true });

  await siteEngineerCheckbox.check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

  await page.goto(`/projects/${projectId}/edit`);
  await expect(projectManagerCheckbox).toBeChecked();
  await expect(siteEngineerCheckbox).toBeChecked();

  await projectManagerCheckbox.uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

  await page.goto(`/projects/${projectId}/edit`);
  await expect(projectManagerCheckbox).not.toBeChecked();
  await expect(siteEngineerCheckbox).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("updated.png"), fullPage: true });
  expect((await page.context().cookies()).some((cookie) => cookie.name === "tavattam_session")).toBe(true);
});
