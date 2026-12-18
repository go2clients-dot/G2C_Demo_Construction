import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const detectorSource = readFileSync("scripts/detect-mobile-native-change.mjs", "utf8");

function git(repo, ...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function fixture() {
  const repo = mkdtempSync(join(tmpdir(), "tavattam-mobile-classifier-"));
  git(repo, "init", "--quiet");
  git(repo, "config", "user.email", "test@example.invalid");
  git(repo, "config", "user.name", "Classifier Test");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "apps/employee-expo/src/api"), { recursive: true });
  writeFileSync(join(repo, "scripts-detect.mjs"), detectorSource);
  writeFileSync(join(repo, "apps/employee-expo/eas.json"), JSON.stringify({
    build: {
      preview: { channel: "preview", env: {
        EXPO_PUBLIC_API_URL: "https://g2c-demo-construction-api-dev.go2clients.workers.dev/api",
        EXPO_PUBLIC_WEB_URL: "https://g2c-demo-construction-dev.go2clients.workers.dev",
      } },
      production: { channel: "production", android: { buildType: "apk" }, env: {
        EXPO_PUBLIC_API_URL: "https://g2c-demo-construction-api.go2clients.workers.dev/api",
        EXPO_PUBLIC_WEB_URL: "https://g2c-demo-construction.go2clients.workers.dev",
      } },
    },
  }, null, 2));
  writeFileSync(join(repo, "apps/employee-expo/src/api/client.ts"), `
export const DEV_API_URL = "https://g2c-demo-construction-api-dev.go2clients.workers.dev/api";
export const PROD_API_URL = "https://g2c-demo-construction-api.go2clients.workers.dev/api";
export const DEV_WEB_URL = "https://g2c-demo-construction-dev.go2clients.workers.dev";
export const PROD_WEB_URL = "https://g2c-demo-construction.go2clients.workers.dev";
`);
  writeFileSync(join(repo, "apps/employee-expo/app.json"), JSON.stringify({ expo: { version: "1.2.6" } }));
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "base");
  return repo;
}

function classify(repo) {
  const base = git(repo, "rev-parse", "HEAD^");
  const head = git(repo, "rev-parse", "HEAD");
  return JSON.parse(execFileSync(process.execPath, ["scripts-detect.mjs", "--base", base, "--head", head], { cwd: repo, encoding: "utf8" }));
}

function finish(repo) {
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "change");
  return classify(repo);
}

test("allows matching frontend/API URL-only eas.json changes", () => {
  const repo = fixture();
  try {
    const easPath = join(repo, "apps/employee-expo/eas.json");
    const clientPath = join(repo, "apps/employee-expo/src/api/client.ts");
    const eas = JSON.parse(readFileSync(easPath, "utf8"));
    eas.build.production.env.EXPO_PUBLIC_API_URL = "https://erp.tavattam.com/api";
    eas.build.production.env.EXPO_PUBLIC_WEB_URL = "https://erp.tavattam.com";
    writeFileSync(easPath, JSON.stringify(eas, null, 2));
    writeFileSync(clientPath, readFileSync(clientPath, "utf8").replaceAll("https://g2c-demo-construction-api.go2clients.workers.dev/api", "https://erp.example.invalid/api").replaceAll("https://g2c-demo-construction.go2clients.workers.dev", "https://erp.example.invalid"));
    const result = finish(repo);
    if (result.nativeChanged || !result.otaCompatible) throw new Error(JSON.stringify(result));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("blocks actual native eas.json changes", () => {
  const repo = fixture();
  try {
    const easPath = join(repo, "apps/employee-expo/eas.json");
    const eas = JSON.parse(readFileSync(easPath, "utf8"));
    eas.build.production.android.buildType = "app-bundle";
    writeFileSync(easPath, JSON.stringify(eas, null, 2));
    const result = finish(repo);
    if (!result.nativeChanged || result.otaCompatible) throw new Error(JSON.stringify(result));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("blocks mixed URL and native changes", () => {
  const repo = fixture();
  try {
    const easPath = join(repo, "apps/employee-expo/eas.json");
    const appPath = join(repo, "apps/employee-expo/app.json");
    const eas = JSON.parse(readFileSync(easPath, "utf8"));
    eas.build.production.env.EXPO_PUBLIC_WEB_URL = "https://erp.tavattam.com";
    writeFileSync(easPath, JSON.stringify(eas, null, 2));
    writeFileSync(appPath, JSON.stringify({ expo: { version: "1.2.7" } }));
    const result = finish(repo);
    if (!result.nativeChanged || result.otaCompatible) throw new Error(JSON.stringify(result));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("ignores unrelated ERP changes", () => {
  const repo = fixture();
  try {
    writeFileSync(join(repo, "apps/web-change.ts"), "export const unrelated = true;\n");
    const result = finish(repo);
    if (result.mobileChanged || result.nativeChanged || result.otaCompatible) throw new Error(JSON.stringify(result));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
