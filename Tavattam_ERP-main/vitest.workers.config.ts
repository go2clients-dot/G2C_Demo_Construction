import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./apps/api/wrangler.jsonc" },
      miniflare: { bindings: { RESET_FIXTURE_MIGRATIONS: await readD1Migrations("./packages/database/migrations") } },
    }),
  ],
  test: {
    include: ["apps/**/*.workers.test.ts"],
  },
});
