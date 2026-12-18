const token = process.env.MOBILE_BASELINE_GITHUB_TOKEN;
const repository = process.env.GITHUB_REPOSITORY || "paperooffice-maker/Tavattam_ERP";
const commit = process.env.GITHUB_SHA;
const branch = "mobile-production-baseline";

if (!token) throw new Error("MOBILE_BASELINE_GITHUB_TOKEN is required.");
if (!/^[0-9a-f]{40}$/i.test(commit || "")) throw new Error("GITHUB_SHA must be a 40-character commit SHA.");

const headers = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "X-GitHub-Api-Version": "2022-11-28",
};
const refUrl = `https://api.github.com/repos/${repository}/git/refs/heads/${branch}`;
const current = await fetch(refUrl, { headers });
if (current.status === 200) {
  const response = await fetch(refUrl, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ sha: commit, force: false }),
  });
  if (!response.ok) throw new Error(`Could not advance ${branch}: HTTP ${response.status}`);
} else if (current.status === 404) {
  const response = await fetch(`https://api.github.com/repos/${repository}/git/refs`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit }),
  });
  if (!response.ok) throw new Error(`Could not create ${branch}: HTTP ${response.status}`);
} else {
  throw new Error(`Could not inspect ${branch}: HTTP ${current.status}`);
}
console.log(`Advanced ${branch} to ${commit}.`);
