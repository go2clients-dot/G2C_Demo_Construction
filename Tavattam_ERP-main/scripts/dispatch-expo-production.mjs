import { appendFileSync } from "node:fs";

const token = process.env.EXPO_TOKEN;
const appId = process.env.EXPO_PROJECT_ID;
const gitRef = process.env.DEPLOYED_COMMIT;
const workflowFile = process.env.EXPO_WORKFLOW_FILE || "production-mobile.yml";
const releaseMode = process.env.MOBILE_RELEASE_MODE || "native";

function fail(message) {
  console.error(`Expo production dispatch failed: ${message}`);
  process.exit(1);
}

if (!token) fail("EXPO_TOKEN is required.");
if (!appId) fail("EXPO_PROJECT_ID is required.");
if (!gitRef || !/^[0-9a-f]{40}$/i.test(gitRef)) {
  fail("DEPLOYED_COMMIT must be the exact 40-character deployed commit SHA.");
}

const response = await fetch("https://api.expo.dev/v2/workflows/dispatch", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ appId, gitRef, fileName: workflowFile, inputs: { git_ref: gitRef, release_mode: releaseMode } }),
});

const body = await response.text();
let payload;
try {
  payload = body ? JSON.parse(body) : {};
} catch {
  fail(`Expo returned a non-JSON response (HTTP ${response.status}).`);
}

if (!response.ok) fail(`Expo returned HTTP ${response.status}; no retry was attempted.`);

const runId = payload.data?.id ?? payload.id ?? payload.workflowRunId ?? payload.runId;
if (!runId) fail("Expo dispatch response did not contain a workflow run identifier; no retry was attempted.");

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, `expo_workflow_run_id=${runId}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### Expo production APK dispatch\n- Workflow run: \`${runId}\`\n- Commit: \`${gitRef}\`\n`,
  );
}
console.log(`Expo production workflow dispatched: ${runId} for ${gitRef}.`);
