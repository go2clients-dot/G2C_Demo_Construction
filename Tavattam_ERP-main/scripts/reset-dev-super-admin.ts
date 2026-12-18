import { pathToFileURL } from "node:url";
import {
  assertSuperAdminDatabaseTarget,
  parseResetSuperAdminArgs,
  runSuperAdminPasswordReset,
  selectSuperAdminAccount,
  validateNewPasswordPair,
} from "./reset-super-admin";

export const DEFAULT_DEV_SUPER_ADMIN_EMAIL = "superadmin@g2c-construction.dev";

export function parseResetDevArgs(argv: string[]) {
  return parseResetSuperAdminArgs(argv, "dev");
}

export function assertDevDatabaseTarget() {
  return assertSuperAdminDatabaseTarget("dev");
}

export function selectDevSuperAdminAccount<T extends { id: string; email: string; role: string }>(
  accounts: T[],
  requestedEmail?: string,
): T {
  return selectSuperAdminAccount(accounts, "dev", requestedEmail);
}

export { validateNewPasswordPair };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSuperAdminPasswordReset("dev", process.argv.slice(2)).catch((error) => {
    console.error("Super Admin password reset failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
