// Post-deployment smoke test verifying API health, database connectivity,
// frontend availability, frontend-to-API service binding, and CORS isolation.
import { pathToFileURL } from "node:url";
import { targets } from "./deployment-targets.mjs";

async function assertHealth(url, label, expectedDeployEnvironment) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`);
  const body = await res.json();
  if (body.status !== "ok" || body.database !== "ok" || body.deployment !== expectedDeployEnvironment) {
    throw new Error(`${label} returned unexpected payload: ${JSON.stringify(body)}`);
  }
  return { status: res.status, body };
}

export async function runSmokeTests(environment) {
  if (!environment || !Object.hasOwn(targets, environment)) {
    throw new Error("Usage: node scripts/smoke-test.mjs --environment <dev|production>");
  }

  const target = targets[environment];
  const other = targets[environment === "dev" ? "production" : "dev"];

  const api = await assertHealth(`${target.apiUrl}/api/health`, "API health", target.deployEnvironment);
  const webRes = await fetch(target.webUrl, { signal: AbortSignal.timeout(15_000) });
  if (!webRes.ok) throw new Error(`Frontend returned HTTP ${webRes.status}`);
  const proxy = await assertHealth(`${target.webUrl}/api/health`, "Frontend-to-API proxy health", target.deployEnvironment);

  const corsAllowed = await fetch(`${target.apiUrl}/api/health`, {
    method: "OPTIONS",
    headers: { Origin: target.webUrl, "Access-Control-Request-Method": "GET" },
    signal: AbortSignal.timeout(15_000),
  });
  const allowOrigin = corsAllowed.headers.get("access-control-allow-origin");
  if (allowOrigin !== target.webUrl) {
    throw new Error(`CORS allow-origin mismatch: expected ${target.webUrl}, got ${allowOrigin}`);
  }

  const corsForeign = await fetch(`${target.apiUrl}/api/health`, {
    method: "OPTIONS",
    headers: { Origin: other.webUrl, "Access-Control-Request-Method": "GET" },
    signal: AbortSignal.timeout(15_000),
  });
  const foreignAllowOrigin = corsForeign.headers.get("access-control-allow-origin");
  if (foreignAllowOrigin === other.webUrl) {
    throw new Error(`CORS isolation breach: ${target.apiUrl} allowed foreign origin ${other.webUrl}`);
  }

  const summary = {
    smokeTest: "passed",
    environment: target.label,
    apiHealth: api.body,
    frontendStatus: webRes.status,
    proxyHealth: proxy.body,
    corsAllowedOrigin: allowOrigin,
    corsRejectedForeignOrigin: foreignAllowOrigin ?? null,
  };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const envArgIndex = process.argv.indexOf("--environment");
  const environment = envArgIndex !== -1 ? process.argv[envArgIndex + 1] : undefined;
  runSmokeTests(environment).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
