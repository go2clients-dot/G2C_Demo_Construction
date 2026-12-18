import { spawnSync } from "node:child_process";
import { PLAN_TOKENS } from "../apps/api/src/services/plan-validator.service";

const token = PLAN_TOKENS.BUSINESS;
const sqlToken = token.replaceAll("'", "''");
const result = spawnSync(process.execPath, [
  "node_modules/wrangler/bin/wrangler.js",
  "d1", "execute", "g2c-construction-db-local",
  "--local", "--config", "apps/api/wrangler.jsonc",
  "--persist-to", "apps/api/.wrangler/state",
  "--command", `
    INSERT INTO "Plan" (plan_token) SELECT '${sqlToken}' WHERE NOT EXISTS (SELECT 1 FROM "Plan");
  `,
  "--json",
], { encoding: "utf8" });

if (result.status !== 0) {
  const detail = result.error?.message || result.stderr || result.stdout;
  console.error(detail.replaceAll(token, "[redacted]").trim() || "Local Business plan initialization failed.");
  process.exit(1);
}

console.log("Local Business plan initialization finished. Existing installations keep their current plan.");
