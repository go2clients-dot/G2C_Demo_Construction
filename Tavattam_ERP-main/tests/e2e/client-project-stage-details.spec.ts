import { expect, test } from "@playwright/test";

test("client stage details show recorded information and only actionable approval status", async ({ page }, testInfo) => {
  const photoUrl = "/api/projects/client-stage-approvals/approval/evidence/evidence";
  const stageBase = { startedAt: null, completionRequestSubmittedAt: null, hasVisibleCompletionRequest: false, approvedPhotos: [] };
  const stages = [
    { ...stageBase, id: "foundation", sequence: 1, name: "Foundation", status: "IN_PROGRESS", displayStatus: "IN_PROGRESS",
      startedAt: "2026-11-02", workingDaysCount: 3, taskCount: 6, completedTaskCount: 4 },
    { ...stageBase, id: "framing", sequence: 2, name: "Structural Framing", status: "AWAITING_CLIENT_APPROVAL",
      startedAt: "2026-11-10", workingDaysCount: 5, taskCount: 8, completedTaskCount: 8,
      completionRequestSubmittedAt: "2026-11-17 06:30:00", hasVisibleCompletionRequest: true,
      pendingCompletionSubmission: { id: "approval", status: "AWAITING_CLIENT_APPROVAL", remarks: "Structural inspection complete." },
      clientCompletionAttachments: [{ id: "evidence", fileName: "inspection.svg", contentType: "image/svg+xml", url: photoUrl }] },
    { ...stageBase, id: "roof", sequence: 3, name: "Roofing", status: "NOT_STARTED",
      workingDaysCount: 0, taskCount: 0, completedTaskCount: 0 },
    { ...stageBase, id: "legacy", sequence: 4, name: "Site Preparation", status: "COMPLETED",
      workingDaysCount: null, taskCount: 0, completedTaskCount: 0, hasVisibleCompletionRequest: true },
  ];
  const internalRequests: string[] = [];
  let approvals = 0;
  await page.route("**/api/**", async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.startsWith("/api/tasks") || pathname.includes("/stages/submissions/")) internalRequests.push(pathname);
    switch (pathname) {
      case "/api/auth/me": return route.fulfill({ json: {
        user: { id: "client-user", clientId: "client", role: "CLIENT", displayName: "Priya Shah",
          permissions: ["projects.read", "project_stages.read"], modules: ["dashboard", "projects"], mustChangePassword: false },
        csrfToken: "fixture", plan: { name: "BUSINESS", valid: true, features: ["dashboard", "projects", "site_reviews"] },
      } });
      case "/api/projects/client-capabilities": return route.fulfill({ json: { project_details: true, stage_progress: true, stage_approval: true } });
      case "/api/projects/riverside": return route.fulfill({ json: {
        project: { id: "riverside", name: "Riverside Residence", project_code: "RIVER", status: "ACTIVE", address: "Chennai", clientCanDecide: true },
        stages, stageDepartments: stages.map(stage => ({ stageId: stage.id, departmentName: "Civil Works" })),
        capabilities: { project_details: true, stage_progress: true, stage_approval: true, stage_redo_request: true },
        assignments: [], accounts: [], payments: [], paymentRequests: [], transfers: [], expenses: [], activity: [],
      } });
      case photoUrl: return route.fulfill({ contentType: "image/svg+xml", body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300"><path fill="#dce5eb" d="M0 0h480v300H0z"/><path fill="#9c9184" d="M0 217h480v83H0z"/><path fill="#d9d4cc" d="M108 72h270v167H108z"/><path fill="#a7b3bd" d="M122 88h106v58H122zm135 0h107v58H257zm-135 78h106v60H122zm135 0h107v60H257z"/><path fill="#b7aca0" d="M96 65h294v18H96zm0 82h294v18H96zm0 81h294v14H96z"/></svg>',
      });
      case "/api/site/reviews/stages/approval":
        expect(route.request().postDataJSON()).toMatchObject({ decision: "APPROVE" });
        approvals++;
        Object.assign(stages[1]!, { status: "COMPLETED", pendingCompletionSubmission: undefined });
        return route.fulfill({ json: { id: "approval", status: "APPROVED" } });
      default: return route.fulfill({ json: { items: [], counts: {} } });
    }
  });

  await page.goto("/projects/riverside");
  const foundation = page.getByRole("button", { name: "Stage 1: Foundation", exact: true });
  const framing = page.getByRole("button", { name: "Stage 2: Structural Framing", exact: true });
  await expect(foundation).toContainText("In Progress");
  await expect(framing).toContainText("Awaiting Your Approval");
  const capture = async (view: string) => {
    if (process.env.CLIENT_STAGE_SCREENSHOTS) {
      await page.getByRole("region", { name: "Stage details" }).screenshot({ path: testInfo.outputPath(`${view}.png`), animations: "disabled" });
    }
  };
  const field = (name: string) => page.getByText(name, { exact: true }).locator("..");

  await foundation.click();
  await expect(field("Stage Started Date")).toContainText("2 Nov 2026");
  await expect(field("Completion Request Date & Time")).toContainText("Not Submitted");
  await expect(field("Working Days")).toContainText("3");
  await expect(field("Total Tasks")).toContainText("6");
  await expect(field("Completed Tasks")).toContainText("4");
  await expect(field("Remaining Tasks")).toContainText("2");
  await expect(page.getByRole("progressbar", { name: "Task completion" })).toHaveAttribute("aria-valuenow", "67");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Pending Admin Approval|Pending Redo Review/)).toHaveCount(0);
  await capture("in-progress");

  await framing.click();
  await expect(field("Completion Request Date & Time")).toContainText("17-11-2026 · 12:00 PM");
  await expect(field("Total Tasks")).toContainText("8");
  await expect(page.getByText("Stage Completion Attachments (1)")).toBeVisible();
  await expect(page.locator(`img[src$="${photoUrl}"]`).first()).toBeVisible();
  await capture("awaiting-approval");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(framing).toContainText("Completed");
  expect(approvals).toBe(1);

  await page.getByRole("button", { name: "Stage 3: Roofing", exact: true }).click();
  await expect(field("Stage Started Date")).toContainText("Not Started");
  await expect(field("Completion Request Date & Time")).toContainText("Not Submitted");
  await page.getByRole("button", { name: "Stage 4: Site Preparation", exact: true }).click();
  await expect(field("Stage Started Date")).toContainText("Not Recorded");
  await expect(field("Completion Request Date & Time")).toContainText("Not Recorded");
  await expect(field("Working Days")).toContainText("Not Recorded");
  expect(internalRequests).toEqual([]);
});
