import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDeploymentRequest } from "./deployment-guards.mjs";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

const [component, environment] = process.argv.slice(2);
const targets = {
  "api:dev": { branch: "dev", config: "apps/api/wrangler.jsonc", worker: "g2c-demo-construction-api-dev" },
  "web:dev": { branch: "dev", config: "apps/web/wrangler.jsonc", worker: "g2c-demo-construction-dev" },
  "api:production": { branch: "main", config: "apps/api/wrangler.jsonc", worker: "g2c-demo-construction-api" },
  "web:production": { branch: "main", config: "apps/web/wrangler.jsonc", worker: "g2c-demo-construction" },
};

function fail(message) {
  console.error(`Cloudflare Builds safeguard failed: ${message}`);
  process.exit(1);
}

function sourceCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  const value = result.status === 0 ? result.stdout.trim() : "";
  if (/^[0-9a-f]{7,64}$/i.test(value)) return value;
  if (/^[0-9a-f]{7,64}$/i.test(process.env.GITHUB_SHA ?? "")) return process.env.GITHUB_SHA;
  fail("unable to determine the source commit for deployment identity");
}

const target = targets[`${component}:${environment}`];
if (!target) fail("target must be api|web and dev|production");
const branch = process.env.WORKERS_CI_BRANCH;
if (!branch) fail("WORKERS_CI_BRANCH is required; deploys must run in Cloudflare Workers Builds");
try {
  validateDeploymentRequest({ component, environment, branch, accountId: process.env.CLOUDFLARE_ACCOUNT_ID });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}

const commit = sourceCommit();
if (component === "web") {
  const mapsKey = (process.env.VITE_GOOGLE_MAPS_API_KEY ?? "").trim();
  if (process.env.REQUIRE_GOOGLE_MAPS_API_KEY !== "true" || !mapsKey || mapsKey === "your_api_key_here") {
    fail("frontend deployment requires REQUIRE_GOOGLE_MAPS_API_KEY=true and VITE_GOOGLE_MAPS_API_KEY");
  }

  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const build = spawnSync(npmCommand, ["run", "build", "-w", "@tavattam/web"], {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (build.status !== 0) process.exit(build.status ?? 1);

  const attestationPath = resolve(repoRoot, "apps", "web", ".cloudflare-build-attestation.json");
  let attestedBuild = false;
  if (existsSync(attestationPath)) {
    try {
      const attestation = JSON.parse(readFileSync(attestationPath, "utf8"));
      attestedBuild = attestation.version === 1 && attestation.mapsConfigured === true && attestation.sourceCommit === commit;
    } catch {
      attestedBuild = false;
    }
  }
  if (!attestedBuild) {
    fail("frontend build attestation is missing or does not match the current source commit");
  }
}

const verify = spawnSync(process.execPath, [
  "scripts/verify-deployment-config.mjs", "--environment", environment, "--branch", branch,
], { stdio: "inherit", env: process.env });
if (verify.status !== 0) process.exit(verify.status ?? 1);

const databaseCheck = spawnSync(process.execPath, [
  "scripts/verify-database-compatibility.mjs", "--environment", environment, "--branch", branch,
], { stdio: "inherit", env: process.env });
if (databaseCheck.status !== 0) process.exit(databaseCheck.status ?? 1);

const wrangler = resolve("node_modules", "wrangler", "bin", "wrangler.js");
const deploymentEnv = { ...process.env };
if (component === "web") {
  delete deploymentEnv.WRANGLER_CI_OVERRIDE_NAME;
  delete deploymentEnv.WRANGLER_CI_MATCH_TAG;
} else {
  deploymentEnv.WRANGLER_CI_OVERRIDE_NAME = target.worker;
}
const deployment = spawnSync(process.execPath, [
  wrangler, "deploy", "--config", target.config, "--env", environment,
  "--var", `DEPLOYED_COMMIT:${commit}`,
], { stdio: "inherit", env: deploymentEnv });
process.exit(deployment.status ?? 1);
