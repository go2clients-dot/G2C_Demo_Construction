import { Buffer } from "node:buffer";

const token = process.env.GITHUB_TOKEN;
const repository = process.env.GITHUB_REPOSITORY;
const commit = process.env.DEPLOYED_COMMIT;
const runId = process.env.EXPO_WORKFLOW_RUN_ID || "";
const mode = process.env.MOBILE_RELEASE_MODE || "native";
const status = process.env.MOBILE_RELEASE_STATE_STATUS || "dispatched";
const url = process.env.EXPO_WORKFLOW_URL || "";
const branch = "mobile-release-state";
const path = ".github/mobile-release-state.json";

function fail(message) { console.error(`Expo release state persistence failed: ${message}`); process.exit(1); }
if (!token || !repository || !commit || !/^[0-9a-f]{40}$/i.test(commit)) fail("required state fields are missing or invalid.");
if (!/^(skip|ota|native)$/.test(mode)) fail("mobile release mode is invalid.");
if (!/^(dispatched|success|failure|ambiguous)$/.test(status)) fail("mobile release state is invalid.");

const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" };
const base = `https://api.github.com/repos/${repository}`;
async function request(endpoint, init = {}) {
  const response = await fetch(`${base}${endpoint}`, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await response.text();
  let body = {};
  try { body = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
  return { response, body };
}

let ref = await request(`/git/ref/heads/${branch}`);
if (ref.response.status === 404) {
  const main = await request("/git/ref/heads/main");
  if (!main.response.ok || !main.body.object?.sha) fail("could not initialize the durable state branch.");
  const created = await request("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: main.body.object.sha }) });
  if (!created.response.ok && created.response.status !== 422) fail("could not initialize the durable state branch.");
  ref = await request(`/git/ref/heads/${branch}`);
}
if (!ref.response.ok || !ref.body.object?.sha) fail("could not read the durable state branch.");

const current = await request(`/contents/${path}?ref=${branch}`);
const state = { commit, runId, mode, status, url, updatedAt: new Date().toISOString() };
const content = Buffer.from(JSON.stringify(state, null, 2) + "\n").toString("base64");
const payload = { message: `ci: record Expo release state for ${commit.slice(0, 12)}`, content, branch };
if (current.response.ok && current.body.sha) payload.sha = current.body.sha;
const saved = await request(`/contents/${path}`, { method: "PUT", body: JSON.stringify(payload) });
if (!saved.response.ok) fail(`GitHub returned HTTP ${saved.response.status} while saving release state.`);
console.log(`Recorded Expo release state ${status} for ${commit}.`);
