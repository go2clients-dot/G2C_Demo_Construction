import { spawnSync } from "node:child_process";

const baseline = process.env.MOBILE_BASELINE_SHA;
const head = process.env.DEPLOYED_COMMIT || process.env.GITHUB_SHA;
if (!baseline || !/^[0-9a-f]{40}$/i.test(baseline)) throw new Error("MOBILE_BASELINE_SHA must be a 40-character commit SHA.");
if (!head || !/^[0-9a-f]{40}$/i.test(head)) throw new Error("DEPLOYED_COMMIT must be a 40-character commit SHA.");

const result = spawnSync(process.execPath, ["scripts/detect-mobile-native-change.mjs", "--base", baseline, "--head", head], { encoding: "utf8" });
if (result.status !== 0) throw new Error(result.stderr?.trim() || "Mobile change detection failed.");
const decision = JSON.parse(result.stdout);
const mode = decision.nativeChanged ? "native" : decision.otaCompatible ? "ota" : "skip";
const output = { ...decision, mode, baseline, head };
if (process.env.GITHUB_OUTPUT) {
  const fs = await import("node:fs");
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nmobile_baseline_sha=${baseline}\n`);
}
console.log(JSON.stringify(output, null, 2));
