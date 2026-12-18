import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { ExpensesPage } from "../pages/ExpensesPage";
import fs from "fs";
import path from "path";

vi.mock("../lib/api", () => ({ api: vi.fn(), API_URL: "" }));

describe("Global UI - No Duplicate Plus Symbols in Add/Create Buttons", () => {
  it("ensures no button or action combines a Plus icon with a literal '+' character in text", () => {
    const srcDir = path.resolve(__dirname, "..");
    const violations: string[] = [];

    function checkDir(dir: string) {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          checkDir(fullPath);
        } else if (entry.name.endsWith(".tsx")) {
          const content = fs.readFileSync(fullPath, "utf-8");
          const lines = content.split("\n");
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i] ?? "";
            if (line.includes("<Plus")) {
              const chunk = lines
                .slice(Math.max(0, i - 1), Math.min(lines.length, i + 5))
                .join(" ");
              // Detect if <Plus ... /> is followed by literal "+ Add" or "+ Record" or similar
              if (/<\s*Plus[^>]*>[\s\S]*?>\s*\+\s*[A-Za-z]/i.test(chunk)) {
                violations.push(`${path.relative(srcDir, fullPath)}:${i + 1} -> ${chunk.trim()}`);
              }
            }
          }
        }
      }
    }

    checkDir(path.join(srcDir, "pages"));
    checkDir(path.join(srcDir, "components"));

    expect(violations).toEqual([]);
  });

  it("renders the Expenses recording button with a single plus icon and a readable label", () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ExpensesPage)));
    const button = html.match(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?Record Expense<\/button>/)?.[0];
    expect(button).toBeDefined();
    expect(button?.match(/<svg\b/g)).toHaveLength(1);
    expect(button?.replace(/<[^>]+>/g, "").trim()).toBe("Record Expense");
  });

  it("verifies RecordPurchaseModal and ProjectMoneyDetailPage do not have '+ Add' or '+ Record' in text", () => {
    const recordPurchaseContent = fs.readFileSync(
      path.resolve(__dirname, "RecordPurchaseModal.tsx"),
      "utf-8"
    );
    expect(recordPurchaseContent).not.toContain("<span>+ Add Vendor</span>");
    expect(recordPurchaseContent).toContain("<span>Add Vendor</span>");

    const moneyDetailContent = fs.readFileSync(
      path.resolve(__dirname, "../pages/ProjectMoneyDetailPage.tsx"),
      "utf-8"
    );
    expect(moneyDetailContent).not.toContain("<span>+ Request Money</span>");
    expect(moneyDetailContent).toContain("<span>Request Money</span>");
  });
});
