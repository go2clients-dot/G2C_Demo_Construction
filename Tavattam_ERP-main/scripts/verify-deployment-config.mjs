// Deployment safeguard: fails when a branch, Worker name, API service binding,
// WEB_ORIGIN, D1 database, R2 bucket, local dev binding, or mobile bucket
// target does not match the intended environment.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ACCOUNT_ID, readWranglerConfig, targets } from "./deployment-targets.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) {
  args.set(process.argv[index], process.argv[index + 1]);
}

const environment = args.get("--environment");
const branch = args.get("--branch");

function fail(message) {
  console.error(`Deployment safeguard failed: ${message}`);
  process.exit(1);
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) fail(`${label} must be ${expected}; received ${actual ?? "undefined"}`);
}

if (!Object.hasOwn(targets, environment)) fail("--environment must be exactly dev or production");

const target = targets[environment];
const other = targets[environment === "dev" ? "production" : "dev"];
assertEqual(branch, target.branch, `${environment} deployment branch`);

const apiConfig = readWranglerConfig("api");
const webConfig = readWranglerConfig("web");
assertEqual(apiConfig.account_id, ACCOUNT_ID, "API Cloudflare account");
assertEqual(webConfig.account_id, ACCOUNT_ID, "frontend Cloudflare account");
const apiEnvironment = apiConfig.env?.[environment];
const webEnvironment = webConfig.env?.[environment];
const findBinding = (list, key, value) => list?.find((entry) => entry[key] === value);
const database = findBinding(apiEnvironment?.d1_databases, "binding", "DB");
const documents = findBinding(apiEnvironment?.r2_buckets, "binding", "DOCUMENTS");
const apiService = findBinding(webEnvironment?.services, "binding", "API");

assertEqual(apiConfig.keep_vars, true, "API dashboard variables and secrets preservation (keep_vars)");
assertEqual(apiEnvironment?.name, target.apiWorker, `${environment} API Worker`);
assertEqual(webEnvironment?.name, target.webWorker, `${environment} frontend Worker`);
assertEqual(apiService?.service, target.apiWorker, `${environment} frontend API service binding`);
assertEqual(apiEnvironment?.vars?.WEB_ORIGIN, target.webUrl, `${environment} WEB_ORIGIN / CORS origin`);
assertEqual(apiEnvironment?.vars?.DEPLOY_ENVIRONMENT, target.deployEnvironment, `${environment} DEPLOY_ENVIRONMENT`);
assertEqual(apiEnvironment?.vars?.ENVIRONMENT, target.runtimeEnvironment, `${environment} ENVIRONMENT`);
assertEqual(database?.database_name, target.databaseName, `${environment} D1 database name`);
assertEqual(database?.database_id, target.databaseId, `${environment} D1 database ID`);
assertEqual(documents?.bucket_name, target.sourceBucket, `${environment} R2 DOCUMENTS bucket`);

// Cross-environment leakage checks: no value belonging to the other environment
// may appear anywhere in this environment's API or frontend configuration.
const serialized = JSON.stringify({ api: apiEnvironment, web: webEnvironment });
for (const foreign of [other.apiWorker, other.webUrl, other.apiUrl, other.databaseName, other.databaseId, other.sourceBucket]) {
  if (serialized.includes(`"${foreign}"`) || serialized.includes(`${foreign}/`)) {
    fail(`${environment} configuration references ${other.label} resource ${foreign}`);
  }
}
const legacyResourceMarkers = [
  "g2c-construction-db",
  "g2c-construction-assets",
  "514f761e-f2b5-4fa7-a3a9-9f81684ab822",
  "f7624b19-2395-48d7-963b-fee4d369e3e8",
];
if (legacyResourceMarkers.some((marker) => serialized.includes(marker))) {
  fail(`${environment} configuration references a previous-account resource`);
}

if (targets.dev.databaseId === targets.production.databaseId) fail("testing and production D1 IDs must differ");
if (targets.dev.sourceBucket === targets.production.sourceBucket) fail("testing and production R2 buckets must differ");

// Verify local development runtime bindings and scripts never target production or remote by default.
const rootPkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
const apiPkg = JSON.parse(readFileSync(resolve("apps/api/package.json"), "utf8"));
if (!rootPkg.scripts?.dev?.includes("npm:dev:api") || rootPkg.scripts.dev.includes("dev:api:remote")) {
  fail("root package.json dev script must use local npm:dev:api by default");
}
if (!rootPkg.scripts?.["dev:local"]?.includes("npm:dev:api") || rootPkg.scripts["dev:local"].includes("dev:api:remote")) {
  fail("root package.json dev:local script must use local npm:dev:api");
}
if (!rootPkg.scripts?.["dev:remote"]?.includes("npm:dev:api:remote")) {
  fail("root package.json dev:remote script must explicitly use npm:dev:api:remote");
}
if (!apiPkg.scripts?.dev?.includes("--local")) {
  fail("apps/api/package.json dev script must run wrangler dev with --local");
}
if (!apiPkg.scripts?.["dev:remote"]?.includes("--env dev") || apiPkg.scripts["dev:remote"].includes("production")) {
  fail("apps/api/package.json dev:remote script must target --env dev and never production");
}

const localDb = findBinding(apiConfig.d1_databases, "binding", "DB");
const localDocs = findBinding(apiConfig.r2_buckets, "binding", "DOCUMENTS");
const localApiService = findBinding(webConfig.services, "binding", "API");
assertEqual(apiConfig.vars?.DEPLOY_ENVIRONMENT, "local", "local DEPLOY_ENVIRONMENT");
assertEqual(apiConfig.vars?.WEB_ORIGIN, "http://localhost:5173", "local WEB_ORIGIN");
assertEqual(localDb?.database_name, "g2c-construction-db-local", "local D1 database name");
assertEqual(localDocs?.bucket_name, "g2c-construction-assets-local", "local R2 DOCUMENTS bucket");
assertEqual(localApiService?.service, "g2c-construction-api-local", "local frontend API service binding");
if (localDb?.remote === true || localDocs?.remote === true) {
  fail("local development Wrangler bindings must not set remote: true");
}

// Mobile releases run through Expo Workflows; GitHub Actions must not own the
// mobile dispatch path.
if (existsSync(resolve(".github/workflows/mobile-ci-cd.yml"))) {
  fail("mobile releases must run through Expo Workflows; remove .github/workflows/mobile-ci-cd.yml");
}
for (const [file, branch, channel] of [
  ["production-mobile.yml", "main", "production"],
  ["preview-mobile.yml", "dev", "preview"],
]) {
  const easWorkflow = readFileSync(resolve("apps/employee-expo/.eas/workflows", file), "utf8");
  if (file === "production-mobile.yml") {
    if (!/^\s*push:/m.test(easWorkflow)) fail(`${file} must have a push trigger`);
    if (!new RegExp(`branches:\\s*\\[${branch}\\]`).test(easWorkflow)) fail(`${file} must trigger only from ${branch}`);
    if (!/type: fingerprint/.test(easWorkflow) || !/type: get-build/.test(easWorkflow)) fail(`${file} must fingerprint and look up a compatible production build`);
    if (/type: build|stage_native_apk|release\/upload/.test(easWorkflow)) fail(`${file} must not build or stage APKs automatically`);
    if (!/app_identifier:\s*com\.go2clients\.democonstruction/.test(easWorkflow)) fail(`${file} must validate the G2C Android package`);
    if (!/runtime_version:\s*1\.0\.0/.test(easWorkflow)) fail(`${file} must validate the distributed runtime version`);
  } else if (!/^\s*workflow_dispatch:/m.test(easWorkflow)) {
    fail(`${file} must remain manually triggered`);
  }
  if (!/type: update/.test(easWorkflow)) fail(`${file} must publish an EAS OTA update`);
  if (!new RegExp(`channel:\\s*${channel}`).test(easWorkflow)) fail(`${file} must publish only to the ${channel} channel`);
}
const productionMobile = readFileSync(resolve("apps/employee-expo/.eas/workflows/production-mobile.yml"), "utf8");
if (!/type: update/.test(productionMobile) || /type: build|stage_native_apk|release\/upload/.test(productionMobile)) {
  fail("production-mobile.yml must retain only the compatible OTA path without APK builds or release staging");
}
const expoConfig = JSON.parse(readFileSync(resolve("apps/employee-expo/app.json"), "utf8")).expo;
assertEqual(expoConfig.owner, "go2clients-app", "Expo owner");
assertEqual(expoConfig.slug, "g2c-demo-construction", "Expo slug");
assertEqual(expoConfig.extra?.eas?.projectId, "3d730a7a-ac3e-4d2e-bef6-c4099b717c6f", "Expo project ID");
assertEqual(expoConfig.updates?.url, "https://u.expo.dev/3d730a7a-ac3e-4d2e-bef6-c4099b717c6f", "Expo Updates URL");
assertEqual(expoConfig.android?.package, "com.go2clients.democonstruction", "production Android package");

console.log(
  `Verified ${branch} -> ${target.apiWorker}, then ${target.webWorker}; D1 ${target.databaseName}; R2 ${target.sourceBucket}; origin ${target.webUrl}`,
);
