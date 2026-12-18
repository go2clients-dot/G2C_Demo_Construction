import { expect, test } from "@playwright/test";

test("employee can inspect every stage and act only on their assigned stage", async ({ page }, testInfo) => {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const projectId = "riverside";
  const stages = [
    { id: "foundation", sequence: 1, name: "Foundation", departmentName: "Civil Works", status: "IN_PROGRESS",
      assignedToStage: 1, taskCount: 2, incompleteTaskCount: 1, subStages: [], canRework: true },
    { id: "electrical", sequence: 2, name: "Electrical", departmentName: "Building Services", status: "IN_PROGRESS",
      assignedToStage: 0, taskCount: 1, incompleteTaskCount: 0, subStages: [] },
  ];
  const task = (id: string, title: string, fullName: string, completed = false) => ({
    id, title, status: completed ? "COMPLETED" : "IN_PROGRESS", taskDate: today,
    completedAt: completed ? `${today}T06:30:00Z` : null,
    assignedEmployees: [{ employeeId: fullName === "Arun Kumar" ? "arun" : "meera", fullName }],
  });
  const photoUrl = "/api/tasks/photos/conduit";
  const update = {
    id: "electrical-update", taskId: "conduit", projectId, projectStageId: "electrical", employeeName: "Meera Shah",
    submissionDate: today, title: "Conduit installation", remarks: "Conduit routing checked against the electrical drawing.",
    createdAt: `${today}T06:30:00Z`, photos: [{ id: "conduit", fileName: "conduit.jpg", url: photoUrl }],
  };
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/auth/me": return route.fulfill({ json: {
        user: { id: "arun-user", employeeId: "arun", role: "EMPLOYEE", displayName: "Arun Kumar", department: "Civil Works",
          modules: ["dashboard", "projects", "gallery", "update_task", "manage_stages"],
          permissions: ["projects.read", "project_stages.read", "project_stages.submit_completion", "tasks.read", "tasks.submit_update", "tasks.history"] },
        csrfToken: "fixture", plan: { valid: true, name: "BUSINESS", features: ["dashboard", "projects", "gallery", "site_reviews"] },
      } });
      case "/api/admin/branding": return route.fulfill({ json: { companyName: "Tavattam" } });
      case `/api/projects/${projectId}`: return route.fulfill({ json: {
        project: { id: projectId, name: "Riverside Residence", projectCode: "RIVER", status: "ACTIVE", address: "Chennai" },
        stages, assignments: [], accounts: [], payments: [], paymentRequests: [], transfers: [], expenses: [], activity: [],
      } });
      case `/api/site/stages/${projectId}`: return route.fulfill({ json: { stages, evidence: [], history: [], photos: [] } });
      case "/api/tasks": return route.fulfill({ json: {
        items: url.searchParams.get("stageId") === "foundation"
          ? [task("footing", "Inspect footing reinforcement", "Arun Kumar"), task("layout", "Verify foundation layout", "Arun Kumar", true)]
          : [task("conduit", "Inspect conduit installation", "Meera Shah", true)],
      } });
      case "/api/tasks/daily-updates": return route.fulfill({ json: {
        items: url.searchParams.get("stageId") === "electrical" ? [update] : [],
      } });
      case photoUrl: return route.fulfill({ contentType: "image/svg+xml", body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><path fill="#e7e1d4" d="M0 0h480v300H0z"/><path stroke="#b5aa9b" stroke-width="2" d="M0 100h480M0 200h480M100 0v100m250 0v100m-175 0v100"/><path d="M60 36h280q22 0 22 22v179m-304-167h246q24 0 24 25v142" fill="none" stroke="#526473" stroke-width="15"/><rect x="295" y="225" width="105" height="52" rx="8" fill="#82919e"/></svg>',
      });
      default: return route.fulfill({ json: { items: [], counts: {} } });
    }
  });
  await page.goto(`/projects/${projectId}`);
  const foundation = page.getByRole("button", { name: "Stage 1: Foundation", exact: true });
  const electrical = page.getByRole("button", { name: "Stage 2: Electrical", exact: true });
  await expect(foundation).toBeVisible();
  await expect(electrical).toBeVisible();
  await foundation.click();
  const closeDetails = page.getByRole("button", { name: "Collapse details" });
  const capture = async (name: string) => {
    if (process.env.STAGE_PERMISSION_SCREENSHOTS) {
      await closeDetails.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
    }
  };
  await expect(page.getByRole("button", { name: "Upload task photo", exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: 'Mark "Inspect footing reinforcement" as completed' })).toBeEnabled();
  await expect(page.getByRole("button", { name: /rework|redo task/i })).toHaveCount(0);
  await expect(page.getByText("View Only", { exact: true })).toHaveCount(0);
  await capture("assigned-stage");

  await electrical.click();
  await expect(page.getByText("View Only", { exact: true })).toBeVisible();
  await expect(page.getByText("Meera Shah", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /add task|upload task photo|edit task|delete task|submit|rework|redo task/i })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /mark .* as completed/i })).toHaveCount(0);
  await page.getByRole("button", { name: /inspect conduit installation/i }).click();
  await capture("unassigned-stage");
  await page.getByRole("button", { name: "View Stage Gallery" }).click();
  await expect(page.locator(`img[src$="${photoUrl}"]`).last()).toBeVisible();
});
