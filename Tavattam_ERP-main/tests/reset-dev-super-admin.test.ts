import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertDevDatabaseTarget,
  parseResetDevArgs,
  selectDevSuperAdminAccount,
  validateNewPasswordPair,
} from "../scripts/reset-dev-super-admin";

describe("reset-dev-super-admin", () => {
  it("supports dynamic Super Admin selection when --email is omitted and explicit --email override", () => {
    assert.deepEqual(parseResetDevArgs([]), {});
    assert.deepEqual(parseResetDevArgs(["--email", "Admin@Gmail.com"]), { email: "admin@gmail.com" });

    const single = selectDevSuperAdminAccount([
      { id: "u1", email: "admin@gmail.com", role: "SUPER_ADMIN" },
    ]);
    assert.equal(single.email, "admin@gmail.com");

    assert.throws(
      () =>
        selectDevSuperAdminAccount([
          { id: "u1", email: "admin@gmail.com", role: "SUPER_ADMIN" },
          { id: "u2", email: "other@gmail.com", role: "SUPER_ADMIN" },
        ]),
      /Multiple SUPER_ADMIN accounts found/,
    );
    assert.equal(
      selectDevSuperAdminAccount(
        [
          { id: "u1", email: "admin@gmail.com", role: "SUPER_ADMIN" },
          { id: "u2", email: "other@gmail.com", role: "SUPER_ADMIN" },
        ],
        "admin@gmail.com",
      ).id,
      "u1",
    );
  });

  it("rejects production, legacy Tavattam, and plaintext password flags", () => {
    assert.throws(() => parseResetDevArgs(["--env", "production"]), /disallowed flag/i);
    assert.throws(() => parseResetDevArgs(["--production"]), /disallowed flag/i);
    assert.throws(() => parseResetDevArgs(["--password", "secret"]), /disallowed flag/i);
    assert.throws(() => parseResetDevArgs(["--email", "admin@tavattam.com"]), /forbidden target/i);
    assert.throws(() => parseResetDevArgs(["g2c-demo-construction-db"]), /forbidden target/i);
  });

  it("verifies dev database target is strictly g2c-demo-construction-db-dev", () => {
    const target = assertDevDatabaseTarget();
    assert.equal(target.databaseName, "g2c-demo-construction-db-dev");
    assert.equal(target.apiOrigin, "https://g2c-demo-construction-dev.go2clients.workers.dev");
  });

  it("validates password policy and confirmation match using shared schema", () => {
    assert.throws(() => validateNewPasswordPair("short", "short"), /at least 8 characters/i);
    assert.throws(() => validateNewPasswordPair("ValidPass123", "Mismatch123"), /must match/i);
    assert.equal(validateNewPasswordPair("ValidPass123", "ValidPass123"), "ValidPass123");
  });
});
