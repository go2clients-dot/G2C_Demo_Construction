import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: { baseURL: "http://localhost:5173", trace: "retain-on-failure" },
  webServer: process.env.PLAYWRIGHT_NO_WEBSERVER ? undefined : [
    { command: "npm run dev:api", url: "http://127.0.0.1:8787/api/health", reuseExistingServer: true, timeout: 60_000 },
    { command: "npm run dev:web", url: "http://localhost:5173", reuseExistingServer: true, timeout: 60_000 },
  ],
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"] } },
  ],
});//