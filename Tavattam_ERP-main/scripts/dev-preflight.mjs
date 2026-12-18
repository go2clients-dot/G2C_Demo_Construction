import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ports = [5173, 8787];

function listenerPidsWindows(port) {
  let output = "";
  try {
    // Do not filter with `-p tcp`: on Windows that omits IPv6 listeners such
    // as Vite's default localhost (::1) socket.
    output = execFileSync("netstat", ["-ano"], {
      encoding: "utf8",
      windowsHide: true,
    });
  } catch {
    return [];
  }

  const pids = new Set();
  for (const line of output.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 5 || columns[0] !== "TCP" || columns[3] !== "LISTENING") continue;
    if (!columns[1].endsWith(`:${port}`)) continue;
    const pid = Number(columns[4]);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.add(pid);
  }
  return [...pids];
}

function listenerPidsUnix(port) {
  try {
    return execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], {
      encoding: "utf8",
    })
      .split(/\s+/)
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  } catch {
    return [];
  }
}

const pause = (milliseconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

for (const port of ports) {
  let cleanChecks = 0;
  for (let attempt = 0; attempt < 20 && cleanChecks < 3; attempt += 1) {
    const pids = process.platform === "win32" ? listenerPidsWindows(port) : listenerPidsUnix(port);
    if (pids.length === 0) {
      cleanChecks += 1;
      pause(250);
      continue;
    }

    cleanChecks = 0;
    for (const pid of new Set(pids)) {
      console.log(`[dev] Stopping stale listener on port ${port} (PID ${pid})`);
      try {
        if (process.platform === "win32") {
          execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
        } else {
          process.kill(pid, "SIGTERM");
        }
      } catch {
        // The process may have exited between discovery and termination. The
        // final listener check below decides whether startup must be blocked.
      }
    }
    pause(250);
  }

  const remaining = process.platform === "win32" ? listenerPidsWindows(port) : listenerPidsUnix(port);
  if (remaining.length > 0) {
    console.error(`[dev] Port ${port} is still occupied by PID ${remaining.join(", ")}; startup aborted.`);
    process.exitCode = 1;
  }
}

if (process.exitCode) process.exit();

console.log(`[dev] Workspace: ${workspace}`);
console.log("[dev] Frontend: http://localhost:5173");
console.log("[dev] API:      http://localhost:8787");
