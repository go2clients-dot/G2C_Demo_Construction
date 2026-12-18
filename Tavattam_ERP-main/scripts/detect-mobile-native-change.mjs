import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const valueFor = (flag) => args[args.indexOf(flag) + 1];
const base = valueFor("--base");
const head = valueFor("--head") ?? "HEAD";

function fail(message) {
  console.error(message);
  process.exit(1);
}

function git(...gitArgs) {
  const result = spawnSync("git", gitArgs, { encoding: "utf8" });
  if (result.status !== 0) fail(result.stderr?.trim() || `git ${gitArgs.join(" ")} failed`);
  return result.stdout;
}

function gitFile(ref, path) {
  return git("show", `${ref}:${path}`);
}

function parseJson(ref, path) {
  return JSON.parse(gitFile(ref, path));
}

function collectChangedPaths(before, after, path = []) {
  if (before === after) return [];
  if (!before || !after || typeof before !== "object" || typeof after !== "object" || Array.isArray(before) || Array.isArray(after)) {
    return [path.join(".")];
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].flatMap((key) => collectChangedPaths(before[key], after[key], [...path, key]));
}

const easUrlPath = /^build\.(development|preview|production|production-bundle)\.env\.EXPO_PUBLIC_(API|WEB)_URL$/;
const validHttpsUrl = (value, kind) => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" &&
      url.search === "" && url.hash === "" &&
      (kind === "WEB" ? url.pathname === "/" || url.pathname === "" : url.pathname === "/api");
  } catch {
    return false;
  }
};

function clientUrls(ref) {
  const source = gitFile(ref, "apps/employee-expo/src/api/client.ts");
  const valueFor = (name) => source.match(new RegExp(`export const ${name} = [\\\"']([^\\\"']+)[\\\"']`))?.[1];
  return {
    DEV_API_URL: valueFor("DEV_API_URL"),
    PROD_API_URL: valueFor("PROD_API_URL"),
    DEV_WEB_URL: valueFor("DEV_WEB_URL"),
    PROD_WEB_URL: valueFor("PROD_WEB_URL"),
  };
}

function easUrlChangesAreCompatible(after, changedPaths, head) {
  if (!changedPaths.length || changedPaths.some((path) => !easUrlPath.test(path))) return false;
  const urls = clientUrls(head);
  for (const path of changedPaths) {
    const [, profile, kind] = path.match(easUrlPath);
    const value = profile === "production" || profile === "production-bundle"
      ? after.build[profile].env[`EXPO_PUBLIC_${kind}_URL`]
      : after.build[profile].env[`EXPO_PUBLIC_${kind}_URL`];
    if (!validHttpsUrl(value, kind)) return false;
    const expected = profile === "production" || profile === "production-bundle"
      ? urls[`PROD_${kind}_URL`]
      : urls[`DEV_${kind}_URL`];
    if (value !== expected) return false;
  }
  return true;
}

if (!base) fail("Usage: node scripts/detect-mobile-native-change.mjs --base <commit> [--head <commit>]");

const files = git("diff", "--name-only", base, head).split(/\r?\n/).filter(Boolean);
const reasons = [];
const mobileChanged = files.some((file) =>
  /^packages\/shared\//.test(file) ||
  /^apps\/employee-expo\/(?:src\/|App\.tsx$|index\.|package\.json$|package-lock\.json$|app\.json$|app\.config\.ts$|eas\.json$|plugins\/|assets\/)/.test(file));
const nativePackagePattern = /^(expo($|-)|@expo\/|react-native($|-)|@react-native\/|react-native-)/;
const nativeConfigPattern = /(^|\n)[+\-]\s*["']?(plugins|permissions|runtimeVersion|versionCode|version|package|android|ios|icon|splash|updates)["']?\s*:/;

if (files.some((file) => /^apps\/employee-expo\/(android|ios)\//.test(file))) reasons.push("native source tree changed");
if (files.some((file) => /^apps\/employee-expo\/plugins\//.test(file))) reasons.push("Expo config plugin changed");
if (files.some((file) => /^apps\/employee-expo\/assets\/(icon|adaptive-icon|splash|notification-icon)/.test(file))) reasons.push("native asset changed");
if (files.includes("apps/employee-expo/eas.json")) {
  const beforeEas = parseJson(base, "apps/employee-expo/eas.json");
  const afterEas = parseJson(head, "apps/employee-expo/eas.json");
  const changedPaths = collectChangedPaths(beforeEas, afterEas);
  if (!easUrlChangesAreCompatible(afterEas, changedPaths, head)) {
    reasons.push("EAS configuration changed outside approved OTA URL settings");
  }
}
if (files.includes("apps/employee-expo/app.config.ts")) reasons.push("Expo dynamic config changed");

if (files.includes("apps/employee-expo/app.json")) {
  const diff = git("diff", "--unified=0", base, head, "--", "apps/employee-expo/app.json");
  if (nativeConfigPattern.test(diff)) reasons.push("native Expo configuration changed");
}

for (const manifest of ["apps/employee-expo/package.json", "package.json"]) {
  if (!files.includes(manifest)) continue;
  const before = parseJson(base, manifest);
  const after = parseJson(head, manifest);
  const beforeDeps = { ...(before.dependencies ?? {}), ...(before.devDependencies ?? {}) };
  const afterDeps = { ...(after.dependencies ?? {}), ...(after.devDependencies ?? {}) };
  for (const name of new Set([...Object.keys(beforeDeps), ...Object.keys(afterDeps)])) {
    if (nativePackagePattern.test(name) && beforeDeps[name] !== afterDeps[name]) reasons.push(`native dependency changed: ${name}`);
  }
}

for (const lockfile of ["apps/employee-expo/package-lock.json", "package-lock.json"]) {
  if (!files.includes(lockfile)) continue;
  const diff = git("diff", "--unified=0", base, head, "--", lockfile);
  if (nativePackagePattern.test(diff.replaceAll("node_modules/", ""))) reasons.push(`native lockfile dependency changed: ${lockfile}`);
}

const uniqueReasons = [...new Set(reasons)];
const nativeChanged = uniqueReasons.length > 0;
const mobileInputChanged = mobileChanged || nativeChanged;
console.log(JSON.stringify({ base, head, mobileChanged: mobileInputChanged, nativeChanged, otaCompatible: mobileInputChanged && !nativeChanged, reasons: uniqueReasons, changedFiles: files }, null, 2));
