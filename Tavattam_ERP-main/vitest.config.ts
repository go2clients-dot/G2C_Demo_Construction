import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL("./tests/cloudflare-workers-test-shim.ts", import.meta.url).pathname,
    },
  },
  test: {
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts"],
    exclude: ["**/dist/**", "**/node_modules/**", "**/*.workers.test.ts", "tests/e2e/**", ".git-*/**"],
    setupFiles: ["./tests/setup-test-env.ts"],
  },
});
