import fs from "node:fs";

const token = process.env.GITHUB_TOKEN;
const repository = process.env.GITHUB_REPOSITORY;
const commit = process.env.DEPLOYED_COMMIT;
const currentRunId = process.env.GITHUB_RUN_ID;
const currentAttempt = Number(process.env.GITHUB_RUN_ATTEMPT || "1");

function fail(message) {
  console.error(`Expo dispatch state check failed: ${message}`);
  process.exit(1);
}

function setDispatchRequired(value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) fail("GITHUB_OUTPUT is required.");
  fs.appendFileSync(outputPath, `dispatch_required=${value}\n`);
}

if (!token) fail("GITHUB_TOKEN is required.");
if (!repository || !/^[^/]+\/[^/]+$/.test(repository)) fail("GITHUB_REPOSITORY is invalid.");
if (!commit || !/^[0-9a-f]{40}$/i.test(commit)) fail("DEPLOYED_COMMIT must be the exact 40-character deployed commit SHA.");
if (!currentRunId || !/^\d+$/.test(currentRunId)) fail("GITHUB_RUN_ID is required.");
if (!Number.isInteger(currentAttempt) || currentAttempt < 1) fail("GITHUB_RUN_ATTEMPT is invalid.");

const headers = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "X-GitHub-Api-Version": "2022-11-28",
};

async function githubJson(url) {
  const response = await fetch(url, { headers });
  if (!response.ok) fail(`GitHub state request returned HTTP ${response.status}; dispatch is blocked.`);
  return response.json();
}

async function readDurableState() {
  const response = await fetch(`${base}/contents/.github/mobile-release-state.json?ref=mobile-release-state`, { headers });
  if (response.status === 404) return null;
  if (!response.ok) fail(`GitHub durable release-state request returned HTTP ${response.status}; dispatch is blocked.`);
  const payload = await response.json();
  if (!payload?.content) fail("GitHub durable release-state response was invalid; dispatch is blocked.");
  try { return JSON.parse(Buffer.from(payload.content.replace(/\s/g, ""), "base64").toString("utf8")); }
  catch { fail("GitHub durable release-state content was invalid; dispatch is blocked."); }
}

const base = `https://api.github.com/repos/${repository}`;
const durable = await readDurableState();
if (durable?.commit?.toLowerCase() === commit.toLowerCase()) {
  if (durable.status === "success") {
    setDispatchRequired("false");
    console.log("APK dispatch skipped — already dispatched for this commit.");
    process.exit(0);
  }
  if (["dispatched"].includes(durable.status) && durable.runId) {
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `dispatch_required=false\nreuse_workflow_run_id=${durable.runId}\n`);
    console.log(`Reusing existing Expo workflow ${durable.runId} for ${commit}.`);
    process.exit(0);
  }
  fail(`Existing Expo release state is ${durable.status || "ambiguous"}; dispatch is blocked.`);
}
const runsPayload = await githubJson(`${base}/actions/runs?head_sha=${commit}&per_page=100`);
if (!Array.isArray(runsPayload.workflow_runs)) fail("GitHub workflow state response was invalid; dispatch is blocked.");

async function jobsFor(runId, attempt) {
  const url = attempt
    ? `${base}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`
    : `${base}/actions/runs/${runId}/jobs?per_page=100`;
  const payload = await githubJson(url);
  if (!Array.isArray(payload.jobs)) fail("GitHub job state response was invalid; dispatch is blocked.");
  return payload.jobs;
}

for (const run of runsPayload.workflow_runs) {
  const runId = String(run.id);
  const attempts = runId === currentRunId ? Array.from({ length: Math.max(0, currentAttempt - 1) }, (_, index) => index + 1) : [null];
  for (const attempt of attempts) {
    const jobs = await jobsFor(runId, attempt);
    const dispatchJob = jobs.find((job) => job.name === "Dispatch production Expo APK");
    if (!dispatchJob) continue;
    if (dispatchJob.conclusion === "skipped") continue;
    if (dispatchJob.conclusion === "success") {
      setDispatchRequired("false");
      console.log(`APK dispatch skipped — already dispatched for this commit.`);
      process.exit(0);
    }
    console.error(`A prior production Expo dispatch job exists for ${commit} (run ${runId}${attempt ? ` attempt ${attempt}` : ""}); dispatch is blocked to prevent duplication.`);
    process.exit(2);
  }
}

setDispatchRequired("true");
console.log(`No prior production Expo dispatch job found for ${commit}.`);
