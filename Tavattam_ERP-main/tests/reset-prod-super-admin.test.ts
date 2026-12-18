import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertProdDatabaseTarget,
  assertProductionConfirmation,
  parseResetProdArgs,
  PRODUCTION_CONFIRMATION_PHRASE,
  selectProdSuperAdminAccount,
  validateNewPasswordPair,
} from "../scripts/reset-prod-super-admin";

describe("reset-prod-super-admin", () => {
  it("supports dynamic Super Admin selection when --email is omitted and explicit --email override", () => {
    assert.deepEqual(parseResetProdArgs([]), {});
    assert.deepEqual(parseResetProdArgs(["--email", "Admin@G2C.com"]), { email: "admin@g2c.com" });

    const single = selectProdSuperAdminAccount([
      { id: "u1", email: "superadmin@g2c-construction.com", role: "SUPER_ADMIN" },
    ]);
    assert.equal(single.email, "superadmin@g2c-construction.com");

    assert.throws(
      () =>
        selectProdSuperAdminAccount([
          { id: "u1", email: "superadmin@g2c-construction.com", role: "SUPER_ADMIN" },
          { id: "u2", email: "other@g2c-construction.com", role: "SUPER_ADMIN" },
        ]),
      /Multiple SUPER_ADMIN accounts found/,
    );
  });

  it("rejects testing, legacy Tavattam, and plaintext password flags", () => {
    assert.throws(() => parseResetProdArgs(["--env", "dev"]), /disallowed flag/i);
    assert.throws(() => parseResetProdArgs(["--dev"]), /disallowed flag/i);
    assert.throws(() => parseResetProdArgs(["--password", "secret"]), /disallowed flag/i);
    assert.throws(() => parseResetProdArgs(["--email", "admin@tavattam.com"]), /forbidden target/i);
    assert.throws(() => parseResetProdArgs(["tavattam-erp-db-dev"]), /forbidden target/i);
  });

  it("targets the verified production database", () => {
    const target = assertProdDatabaseTarget();
    assert.equal(target.databaseName, "tavattam-erp-db");
    assert.equal(target.databaseId, "7a181799-1495-4061-9b05-68be2a5a9b79");
    assert.equal(target.apiOrigin, "https://tavattam-erp.paperooffice.workers.dev");
  });

  it("requires exact production confirmation phrase", () => {
    assert.throws(() => assertProductionConfirmation("yes"), /aborted/i);
    assert.throws(() => assertProductionConfirmation(""), /aborted/i);
    assert.doesNotThrow(() => assertProductionConfirmation(PRODUCTION_CONFIRMATION_PHRASE));
  });

  it("validates password policy and confirmation match using shared schema", () => {
    assert.throws(() => validateNewPasswordPair("short", "short"), /at least 8 characters/i);
    assert.throws(() => validateNewPasswordPair("ValidProdPass123", "Mismatch123"), /must match/i);
    assert.equal(validateNewPasswordPair("ValidProdPass123", "ValidProdPass123"), "ValidProdPass123");
  });
});
