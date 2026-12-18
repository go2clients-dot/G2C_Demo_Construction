import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("Record Expense offers general categories and exports the standalone expense under Other Expenses", async ({ page }) => {
  const row = { id: "expense:fixture", sourceId: "fixture", source: "expense", category: "other", typeName: null,
    date: "2026-12-07", projectName: "Fixture Project", particulars: "Manual site cost", party: "Fixture",
    incurredPaise: 100000, cashPaise: 100000, offsetPaise: 0, settledPaise: 100000, outstandingPaise: 0 };
  const exports: string[] = [];
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/auth/me": return route.fulfill({ json: {
        user: { id: "owner", role: "OWNER", displayName: "Fixture Owner", permissions: ["reports.read"],
          modules: ["company_expenses", "financial_reports"], mustChangePassword: false },
        csrfToken: "fixture", plan: { name: "BUSINESS", valid: true, features: ["expenses", "expense_types", "financial_reports"] },
      } });
      case "/api/expense-types": return route.fulfill({ json: { items: [
        { id: "et_labour", name: "Labour & Wages", code: "LABOUR" },
        { id: "et_salary", name: "Employee Salary", code: "SALARY" },
        { id: "et_material", name: "Construction Materials", code: "MATERIAL" },
        { id: "custom", name: "Office stationery", code: "STATIONERY" },
      ] } });
      case "/api/employee-money-management/workspace": return route.fulfill({ json: {
        isAdmin: true, assignedProjects: [], balances: { totalAvailablePaise: 100000 },
      } });
      case "/api/expenses/reporting":
        if (url.searchParams.get("view") === "options") return route.fulfill({ json: {
          projects: [], types: [], canExport: true, company: true, categories: ["labour", "salary", "purchase", "other"],
        } });
        if (url.searchParams.get("view") === "export") {
          exports.push(url.searchParams.get("category") ?? "");
          return route.fulfill({ json: [row] });
        }
        return route.fulfill({ json: { rows: [row], total: 1 } });
      default: return route.fulfill({ json: { items: [], counts: {} } });
    }
  });
  await page.goto("/expenses?tab=records");
  await page.getByRole("button", { name: "Record Expense" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Expense Type" }).click();
  await expect(dialog.getByText("Office stationery", { exact: true })).toBeVisible();
  for (const name of ["Labour & Wages", "Employee Salary", "Construction Materials"]) {
    await expect(dialog.getByText(name, { exact: true })).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Expense Category" }).click();
  await page.getByRole("option", { name: "Other Expenses" }).click();
  await expect(page.getByRole("row", { name: /Other Expenses.*Manual site cost/ })).toBeVisible();

  for (const [label, extension] of [["Excel", "xlsx"], ["PDF", "pdf"]] as const) {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: label, exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^expense-records.*\\.${extension}$`));
    const file = await readFile((await download.path())!);
    if (extension === "xlsx") {
      const { read, utils } = await import("xlsx");
      const workbook = read(file);
      const cells = utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]!]!, { header: 1 });
      expect(cells).toContainEqual(expect.arrayContaining(["Other Expenses", "Manual site cost"]));
    } else {
      expect(file.subarray(0, 5).toString()).toBe("%PDF-");
    }
  }
  expect(exports).toEqual(["other", "other"]);
});

test("Labour Wages card shows only the paid amount and still opens the wage records", async ({ page }) => {
  const labour = { key: "labour", label: "labour", incurredPaise: 675000, cashPaise: 0,
    settledPaise: 0, offsetPaise: 0, outstandingPaise: 675000 };
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/me") return route.fulfill({ json: {
      user: { id: "owner", role: "OWNER", displayName: "Fixture Owner", permissions: ["reports.read"],
        modules: ["company_expenses", "financial_reports"], mustChangePassword: false },
      csrfToken: "fixture", plan: { name: "BUSINESS", valid: true, features: ["expenses", "financial_reports"] },
    } });
    if (url.pathname === "/api/expenses/reporting") {
      switch (url.searchParams.get("view")) {
        case "options": return route.fulfill({ json: { projects: [], types: [], categories: ["labour"], company: true } });
        case "summary": return route.fulfill({ json: { totals: labour, categories: [labour], projects: [], paidLabourWagesPaise: 100000 } });
        case "group": return route.fulfill({ json: [{ ...labour, label: "Fixture worker" }] });
        case "records":
          expect(url.searchParams.get("category")).toBe("labour");
          return route.fulfill({ json: { rows: [], total: 0 } });
      }
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/expenses");
  const card = page.getByRole("button", { name: /Labour Wages/ });
  await expect(card).toContainText("₹1,000");
  await expect(card).not.toContainText(/outstanding|₹6,750/);
  await expect(page.getByText("Total Outstanding", { exact: true }).locator("..")).toContainText("₹6,750");
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Labour Wages" });
  await expect(dialog.getByText("Fixture worker")).toBeVisible();
  await dialog.getByRole("button", { name: "View Records" }).click();
  await expect(page).toHaveURL(/tab=records/);
});
