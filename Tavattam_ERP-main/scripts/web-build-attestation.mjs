import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const attestationPath = resolve(repoRoot, "apps", "web", ".cloudflare-build-attestation.json");

function sourceCommit() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" });
  const value = result.status === 0 ? result.stdout.trim() : "";
  return /^[0-9a-f]{7,64}$/i.test(value) ? value : (process.env.GITHUB_SHA ?? "");
}

const action = process.argv[2];
if (action === "prepare") {
  if (existsSync(attestationPath)) unlinkSync(attestationPath);
  process.exit(0);
}

if (action !== "attest") {
  console.error("Usage: web-build-attestation.mjs prepare|attest");
  process.exit(1);
}

const key = (process.env.VITE_GOOGLE_MAPS_API_KEY ?? "").trim();
if (process.env.REQUIRE_GOOGLE_MAPS_API_KEY !== "true" || !key || key === "your_api_key_here") {
  process.exit(0);
}

const commit = sourceCommit();
if (!commit) {
  console.error("Unable to attest the frontend source revision.");
  process.exit(1);
}

writeFileSync(attestationPath, `${JSON.stringify({ version: 1, sourceCommit: commit, mapsConfigured: true })}\n`, "utf8");
