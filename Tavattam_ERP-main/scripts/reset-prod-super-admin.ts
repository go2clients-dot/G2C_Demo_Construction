import { pathToFileURL } from "node:url";
import {
  assertProductionConfirmation,
  assertSuperAdminDatabaseTarget,
  parseResetSuperAdminArgs,
  PRODUCTION_CONFIRMATION_PHRASE,
  runSuperAdminPasswordReset,
  selectSuperAdminAccount,
  validateNewPasswordPair,
} from "./reset-super-admin";

export function parseResetProdArgs(argv: string[]) {
  return parseResetSuperAdminArgs(argv, "production");
}

export function assertProdDatabaseTarget() {
  return assertSuperAdminDatabaseTarget("production");
}

export function selectProdSuperAdminAccount<T extends { id: string; email: string; role: string }>(
  accounts: T[],
  requestedEmail?: string,
): T {
  return selectSuperAdminAccount(accounts, "production", requestedEmail);
}

export { assertProductionConfirmation, PRODUCTION_CONFIRMATION_PHRASE, validateNewPasswordPair };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSuperAdminPasswordReset("production", process.argv.slice(2)).catch((error) => {
    console.error("Production Super Admin password reset failed:", error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
