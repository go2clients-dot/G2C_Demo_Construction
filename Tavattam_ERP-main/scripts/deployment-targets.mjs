// Single source of truth for G2C_Construction Cloudflare deployment targets.
// Every deployment script imports this file so resource names cannot drift
// between the safeguard and release scripts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const ACCOUNT_ID = "86e8f3461770ae3ead1208da169dfec8";
export const ACCOUNT_SUBDOMAIN = "paperoffice";

export const targets = Object.freeze({
  dev: Object.freeze({
    label: "testing",
    branch: "dev",
    apiWorker: "tavattam-erp-api-dev",
    webWorker: "tavattam-erp-dev",
    apiUrl: `https://tavattam-erp-api-dev.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    webUrl: `https://tavattam-erp-dev.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    databaseName: "tavattam-erp-db-dev",
    databaseId: "32bd804e-2e62-42ea-ab28-6cbe4d701fea",
    sourceBucket: "tavattam-erp-assets-dev",
    deployEnvironment: "testing",
    runtimeEnvironment: "development",
  }),
  production: Object.freeze({
    label: "production",
    branch: "main",
    apiWorker: "tavattam-erp-api",
    webWorker: "tavattam-erp",
    apiUrl: `https://tavattam-erp-api.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    webUrl: `https://tavattam-erp.${ACCOUNT_SUBDOMAIN}.workers.dev`,
    databaseName: "tavattam-erp-db",
    databaseId: "7a181799-1495-4061-9b05-68be2a5a9b79",
    sourceBucket: "tavattam-erp-assets",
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
