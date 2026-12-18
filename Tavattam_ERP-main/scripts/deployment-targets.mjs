// Single source of truth for G2C_Construction Cloudflare deployment targets.
// Every deployment script imports this file so resource names cannot drift
// between the safeguard and release scripts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const ACCOUNT_ID = "59e886148cd47e39851b7157b02627f6";
export const ACCOUNT_SUBDOMAIN = "go2clients";

export const targets = Object.freeze({
  dev: Object.freeze({
    label: "testing",
    branch: "dev",
    apiWorker: "g2c-demo-construction-api-dev",
    webWorker: "g2c-demo-construction-dev",
    apiUrl: `https://g2c-demo-construction-api-dev.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    webUrl: `https://g2c-demo-construction-dev.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    databaseName: "g2c-demo-construction-db-dev",
    databaseId: "74aa3ee1-f90f-4ea6-807e-e464da4192ee",
    sourceBucket: "g2c-demo-construction-assets-dev",
    deployEnvironment: "testing",
    runtimeEnvironment: "development",
  }),
  production: Object.freeze({
    label: "production",
    branch: "main",
    apiWorker: "g2c-demo-construction-api",
    webWorker: "g2c-demo-construction",
    apiUrl: `https://g2c-demo-construction-api.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    webUrl: `https://g2c-demo-construction.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    databaseName: "g2c-demo-construction-db",
    databaseId: "7cbe5765-1c66-481f-9b3f-7d6f9da2bca9",
    sourceBucket: "g2c-demo-construction-assets",
    deployEnvironment: "production",
    runtimeEnvironment: "production",
  }),
});

/** Parses Wrangler JSONC (comments + trailing commas) without extra dependencies. */
export function parseJsonc(text) {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      output += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 1;
      continue;
    }
    output += char;
  }
  return JSON.parse(output.replace(/,(\s*[}\]])/g, "$1"));
}

export function readWranglerConfig(component) {
  return parseJsonc(readFileSync(resolve("apps", component, "wrangler.jsonc"), "utf8"));
}
