const token = process.env.EXPO_TOKEN;
const runId = process.env.EXPO_WORKFLOW_RUN_ID;
const expectedCommit = process.env.DEPLOYED_COMMIT;
const mode = process.env.MOBILE_RELEASE_MODE || "native";
const timeoutMs = Number(process.env.EXPO_WORKFLOW_TIMEOUT_MS || 45 * 60_000);
const pollMs = Number(process.env.EXPO_WORKFLOW_POLL_MS || 10_000);

function fail(message) { console.error(`Expo production release failed: ${message}`); process.exit(1); }
if (!token) fail("EXPO_TOKEN is required.");
if (!runId) fail("EXPO_WORKFLOW_RUN_ID is required.");
if (!expectedCommit || !/^[0-9a-f]{40}$/i.test(expectedCommit)) fail("DEPLOYED_COMMIT is invalid.");
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(pollMs) || pollMs <= 0) fail("Expo monitoring timeout is invalid.");

const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
const url = `https://api.expo.dev/v2/workflows/runs/${encodeURIComponent(runId)}`;
const transient = new Set([429, 500, 502, 503, 504]);
const terminal = new Set(["success", "failure", "canceled"]);
const requiredJobs = mode === "ota" ? ["verify_production_deployment", "publish_ota"] : ["verify_production_deployment", "build_android", "stage_native_apk"];

async function readRun() {
  let delay = 1000;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) {
        const payload = await response.json();
        if (!payload?.data || typeof payload.data !== "object") fail("Expo returned an invalid workflow response.");
        return payload.data;
      }
      if (!transient.has(response.status)) fail(`Expo workflow status returned HTTP ${response.status}.`);
    } catch (error) {
      if (attempt === 4) fail(`Expo workflow status could not be read: ${error instanceof Error ? error.message : "network error"}.`);
    }
    await new Promise(resolve => setTimeout(resolve, delay));
    delay *= 2;
  }
  fail("Expo workflow status could not be read.");
}

function jobKey(job) { return String(job?.key || ""); }
function jobError(job) {
  const errors = Array.isArray(job?.errors) ? job.errors.map(error => typeof error === "string" ? error : error?.message).filter(Boolean) : [];
  return errors.length ? errors.join("; ") : `${job?.name || jobKey(job) || "unknown job"} reported ${job?.status || "unknown status"}`;
}

const deadline = Date.now() + timeoutMs;
let run;
while (Date.now() <= deadline) {
  run = await readRun();
  const source = String(run.gitCommitHash || "").toLowerCase();
  if (!source || source !== expectedCommit.toLowerCase()) fail(`Expo source commit ${source || "missing"} does not match deployed commit ${expectedCommit}.`);
  console.log(`Expo workflow ${run.id || runId}: ${run.status}`);
  if (terminal.has(run.status)) break;
  if (run.status === "action-required") fail("Expo workflow requires manual action; release is incomplete.");
  await new Promise(resolve => setTimeout(resolve, pollMs));
}
if (!run || !terminal.has(run.status)) fail("Expo workflow did not reach a terminal state before the monitoring deadline (INCOMPLETE).");
if (run.status !== "success") {
  const failed = (run.jobs || []).filter(job => ["failure", "canceled", "skipped"].includes(job.status));
  fail(`${run.status}: ${failed.map(jobError).join("; ") || "no successful terminal result"}`);
}
const jobs = new Map((run.jobs || []).map(job => [jobKey(job), job]));
for (const key of requiredJobs) {
  const job = jobs.get(key);
  if (!job || job.status !== "success") fail(`required Expo job ${key} did not succeed.`);
}
const build = [...jobs.values()].find(job => job.type === "build" || jobKey(job) === "build_android");
const result = { status: "success", runId: run.id || runId, url: run.url, commit: expectedCommit, mode,
  buildId: build?.buildId || null, buildUrl: build?.buildId ? `https://expo.dev/accounts/${process.env.EXPO_OWNER || "go2clients-app"}/projects/${process.env.EXPO_PROJECT_ID}/builds/${build.buildId}` : null };
if (process.env.GITHUB_OUTPUT) {
  const fs = await import("node:fs");
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `expo_status=success\nexpo_workflow_url=${result.url || ""}\nexpo_build_id=${result.buildId || ""}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const fs = await import("node:fs");
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Mobile release result\n- SUCCESS — ${mode === "ota" ? "compatible OTA published" : "APK built, verified and staged"}\n- Source commit: \`${expectedCommit}\`\n- Expo workflow: ${result.url || result.runId}\n- Expo build ID: \`${result.buildId || "not applicable"}\`\n`);
}
console.log(JSON.stringify(result, null, 2));
