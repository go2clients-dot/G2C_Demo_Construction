import { spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { hashPassword } from "../apps/api/src/lib/crypto";
import { passwordChangeSchema } from "../packages/shared/src/index";
import { readWranglerConfig, targets } from "./deployment-targets.mjs";

export type ResetEnvironment = "dev" | "production";

export const PRODUCTION_CONFIRMATION_PHRASE = "RESET PRODUCTION SUPER ADMIN";

const FORBIDDEN_FLAGS = new Set([
  "--env",
  "-e",
  "--prod",
  "--production",
  "--dev",
  "--testing",
  "--local",
  "--database",
  "--db",
  "--password",
  "-p",
  "--config",
]);

export function getEnvironmentSpec(environment: ResetEnvironment) {
  const target = targets[environment];
  return {
    environment,
    label: target.label,
    databaseName: target.databaseName,
    databaseId: target.databaseId,
    apiOrigin: target.webUrl,
    auditAction: environment === "production" ? "PROD_ADMIN_PASSWORD_RECOVERY" : "DEV_ADMIN_PASSWORD_RECOVERY",
    auditSource: environment === "production" ? "npm:admin:reset:prod" : "npm:admin:reset:dev",
    commandName: environment === "production" ? "npm run admin:reset:prod" : "npm run admin:reset:dev",
    requireConfirmationPhrase: environment === "production",
  };
}

export function parseResetSuperAdminArgs(argv: string[], environment: ResetEnvironment): { email?: string } {
  const spec = getEnvironmentSpec(environment);
  const oppositeDb = environment === "production" ? targets.dev.databaseName : targets.production.databaseName;
  const oppositeEnvTokens = environment === "production" ? new Set(["dev", "testing", oppositeDb]) : new Set(["production", "prod", oppositeDb]);

  for (const arg of argv) {
    if (FORBIDDEN_FLAGS.has(arg) || arg.startsWith("--env=") || arg.startsWith("--password=")) {
      throw new Error(
        `Refusing disallowed flag '${arg}'. This command targets only ${spec.databaseName} and reads passwords via masked prompt.`,
      );
    }
    if (/tavattam/i.test(arg) || oppositeEnvTokens.has(arg.toLowerCase())) {
      throw new Error(`Refusing forbidden target argument: ${arg}`);
    }
  }

  let email: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--email") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("--email requires a valid email address");
      }
      email = next.trim().toLowerCase();
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (email === undefined) return {};
  const parsedEmail = z.string().trim().email("Invalid Super Admin email address").max(254).safeParse(email);
  if (!parsedEmail.success) {
    throw new Error(parsedEmail.error.issues[0]?.message ?? "Invalid email");
  }
  return { email: parsedEmail.data.toLowerCase() };
}

export function assertSuperAdminDatabaseTarget(environment: ResetEnvironment) {
  const spec = getEnvironmentSpec(environment);
  const expected = targets[environment];
  if (expected.databaseName !== spec.databaseName) {
    throw new Error(`Database mismatch: expected ${spec.databaseName}, got ${expected.databaseName}`);
  }
  const apiConfig = readWranglerConfig("api") as {
    env?: Record<string, { d1_databases?: Array<{ binding: string; database_name: string; database_id: string }> }>;
  };
  const envConfig = apiConfig.env?.[environment];
  const d1 = envConfig?.d1_databases?.find((db) => db.binding === "DB");
  if (!d1 || d1.database_name !== spec.databaseName || d1.database_id !== spec.databaseId) {
    throw new Error(`apps/api/wrangler.jsonc ${environment} D1 binding does not match ${spec.databaseName} (${spec.databaseId}).`);
  }
  const legacyMarkers = [
    "go2clients",
    "g2c-construction-db",
    "g2c-construction-assets",
    "g2c-construction-backups",
    "514f761e-f2b5-4fa7-a3a9-9f81684ab822",
    "f7624b19-2395-48d7-963b-fee4d369e3e8",
  ];
  if (legacyMarkers.some((marker) => JSON.stringify(d1).includes(marker))) {
    throw new Error(`Refusing operation: previous-account reference detected in ${environment} D1 config.`);
  }
  return {
    databaseName: spec.databaseName,
    databaseId: spec.databaseId,
    apiOrigin: spec.apiOrigin,
  };
}

export function selectSuperAdminAccount<T extends { id: string; email: string; role: string }>(
  accounts: T[],
  environment: ResetEnvironment,
  requestedEmail?: string,
): T {
  const spec = getEnvironmentSpec(environment);
  if (requestedEmail) {
    const match = accounts.find((account) => account.email.toLowerCase() === requestedEmail.toLowerCase());
    if (!match) {
      throw new Error(`No SUPER_ADMIN account found for ${requestedEmail} in ${spec.databaseName}.`);
    }
    return match;
  }
  if (accounts.length === 0) {
    throw new Error(`No SUPER_ADMIN account found in ${spec.databaseName}.`);
  }
  if (accounts.length > 1) {
    const emails = accounts.map((account) => account.email).join(", ");
    throw new Error(`Multiple SUPER_ADMIN accounts found (${emails}). Re-run with --email <email> to select one.`);
  }
  return accounts[0]!;
}

export function validateNewPasswordPair(newPassword: string, confirmPassword: string) {
  const result = passwordChangeSchema.safeParse({ newPassword, confirmPassword });
  if (!result.success) {
    throw new Error(result.error.issues[0]?.message ?? "Password does not meet application policy.");
  }
  return result.data.newPassword;
}

export function assertProductionConfirmation(response: string) {
  if (response.trim() !== PRODUCTION_CONFIRMATION_PHRASE) {
    throw new Error(`Production password reset aborted: confirmation phrase did not match "${PRODUCTION_CONFIRMATION_PHRASE}".`);
  }
}

function promptMaskedPassword(promptText: string, commandName: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(`Interactive TTY required for masked password input. Run \`${commandName}\` directly in your terminal.`);
  }
  return new Promise((resolvePrompt, rejectPrompt) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = "";
    const wasRaw = stdin.isRaw;

    const cleanup = () => {
      stdin.removeListener("data", onData);
      if (stdin.isTTY) stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          stdout.write("\n");
          cleanup();
          rejectPrompt(new Error("Password reset cancelled by user."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          stdout.write("\n");
          cleanup();
          resolvePrompt(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (ch >= " ") {
          value += ch;
          stdout.write("*");
        }
      }
    };

    stdout.write(promptText);
    stdin.resume();
    stdin.setRawMode(true);
    stdin.on("data", onData);
  });
}

async function promptTextLine(promptText: string, commandName: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(`Interactive TTY required for confirmation. Run \`${commandName}\` directly in your terminal.`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(promptText);
  } finally {
    rl.close();
  }
}

function runWranglerD1(environment: ResetEnvironment, databaseName: string, args: string[]) {
  const wrangler = resolve("node_modules/wrangler/bin/wrangler.js");
  const result = spawnSync(
    process.execPath,
    [wrangler, "d1", "execute", databaseName, "--remote", "--env", environment, "--config", "apps/api/wrangler.jsonc", ...args],
    { cwd: resolve("."), encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`${environment} D1 operation failed (exit ${result.status ?? "unknown"}).`);
  }
  return result.stdout ?? "";
}

function escapeSql(value: string): string {
  return value.replaceAll("'", "''");
}

async function verifySuperAdminLogin(apiOrigin: string, email: string, password: string) {
  const loginRes = await fetch(`${apiOrigin}/api/auth/super-admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: apiOrigin },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!loginRes.ok) {
    throw new Error(`API login verification failed (HTTP ${loginRes.status}).`);
  }
  const cookieHeader = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  if (!cookieHeader) {
    throw new Error("API login succeeded but did not issue a session cookie.");
  }

  const meRes = await fetch(`${apiOrigin}/api/auth/me`, {
    headers: { Cookie: cookieHeader },
    signal: AbortSignal.timeout(15_000),
  });
  if (!meRes.ok) {
    throw new Error(`API /api/auth/me verification failed (HTTP ${meRes.status}).`);
  }
  const meBody = (await meRes.json()) as { user?: { role?: string }; csrfToken?: string };
  if (meBody.user?.role !== "SUPER_ADMIN") {
    throw new Error(`Unexpected role returned during verification: ${meBody.user?.role ?? "unknown"}`);
  }

  await fetch(`${apiOrigin}/api/auth/logout`, {
    method: "POST",
    headers: {
      Cookie: cookieHeader,
      Origin: apiOrigin,
      "X-CSRF-Token": meBody.csrfToken ?? "",
    },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => undefined);
}

export async function runSuperAdminPasswordReset(environment: ResetEnvironment, argv: string[]) {
  const spec = getEnvironmentSpec(environment);
  const { email: requestedEmail } = parseResetSuperAdminArgs(argv, environment);
  const { databaseName, databaseId, apiOrigin } = assertSuperAdminDatabaseTarget(environment);

  console.log(`Target database: ${databaseName} (${spec.label}, id=${databaseId})`);

  const lookupOut = runWranglerD1(environment, databaseName, [
    "--command",
    "SELECT id, email, role, is_active FROM users WHERE role = 'SUPER_ADMIN' ORDER BY created_at;",
    "--json",
  ]);
  const lookupParsed = JSON.parse(lookupOut) as Array<{ results?: Array<{ id: string; email: string; role: string }> }>;
  const user = selectSuperAdminAccount(lookupParsed[0]?.results ?? [], environment, requestedEmail);
  const email = user.email.trim().toLowerCase();
  console.log(`Super Admin email: ${email}`);

  if (spec.requireConfirmationPhrase) {
    const confirmation = await promptTextLine(
      `Type "${PRODUCTION_CONFIRMATION_PHRASE}" to confirm resetting production Super Admin credentials for ${email}: `,
      spec.commandName,
    );
    assertProductionConfirmation(confirmation);
  }

  let newPassword = "";
  let confirmPassword = "";
  const sqlPath = join(tmpdir(), `g2c-${environment}-admin-reset-${process.pid}-${Date.now()}.sql`);

  try {
    newPassword = await promptMaskedPassword("Enter new Super Admin password (min 8 chars): ", spec.commandName);
    confirmPassword = await promptMaskedPassword("Confirm new Super Admin password: ", spec.commandName);
    const validatedPassword = validateNewPasswordPair(newPassword, confirmPassword);
    const passwordHash = await hashPassword(validatedPassword);

    const safeUserId = escapeSql(user.id);
    const safeHash = escapeSql(passwordHash);

    writeFileSync(
      sqlPath,
      [
        `UPDATE users SET password_hash = '${safeHash}', password_version = password_version + 1, password_changed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, must_change_password = 0, is_active = 1 WHERE id = '${safeUserId}' AND role = 'SUPER_ADMIN';`,
        `DELETE FROM sessions WHERE user_id = '${safeUserId}';`,
        `INSERT INTO security_audit_logs (id, actor_id, action, target_type, target_id, outcome, context_json) VALUES (lower(hex(randomblob(16))), '${safeUserId}', '${spec.auditAction}', 'USER', '${safeUserId}', 'SUCCESS', '{"source":"${spec.auditSource}"}');`,
      ].join("\n"),
      { encoding: "utf8", mode: 0o600, flag: "wx" },
    );

    runWranglerD1(environment, databaseName, ["--file", sqlPath]);
    console.log(`Password updated in ${databaseName} and existing sessions revoked.`);

    await verifySuperAdminLogin(apiOrigin, email, validatedPassword);
    console.log(`Verified Super Admin authentication against ${apiOrigin} for ${email}.`);
  } finally {
    newPassword = "";
    confirmPassword = "";
    if (existsSync(sqlPath)) {
      try {
        writeFileSync(sqlPath, "", { encoding: "utf8" });
      } catch {
        // Ignore overwrite error before unlink
      }
      try {
        unlinkSync(sqlPath);
      } catch {
        // Ignore unlink error
      }
    }
  }
}
