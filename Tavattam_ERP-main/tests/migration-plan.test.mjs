import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMigrationPlan, duplicatePrefixes, readJournalTags, readMigrationNames, validateMigrationPlan } from "../scripts/migration-plan.mjs";

describe("release migration plan", () => {
  it("preserves the repository migration order and identifies duplicate prefixes", () => {
    const names = readMigrationNames();
    assert.equal(names.length, 128);
    assert.deepEqual(names.slice(-2), ["0122_erp_reset_without_backup.sql", "0123_repair_erp_reset_backup_id.sql"]);
    assert.ok(names.indexOf("0119_backfill_direct_labour_fines.sql") < names.indexOf("0120_labour_fine_backup_revision_triggers.sql"));
    assert.deepEqual(duplicatePrefixes(names).map((group) => group.prefix), [56, 57, 58, 70]);
  });

  it("calculates only unapplied migrations without rewriting applied names", () => {
    const names = readMigrationNames();
    const plan = getMigrationPlan({ localNames: names, appliedNames: names.slice(0, 73) });
    assert.equal(plan.pending.length, names.length - 73);
    assert.equal(plan.pending[0], "0070_employee_tracking_distance.sql");
    assert.deepEqual(plan.unknownApplied, []);
    assert.equal(validateMigrationPlan(plan).length, 1);
    assert.deepEqual(validateMigrationPlan(getMigrationPlan({ localNames: names, appliedNames: ["missing.sql"] })), [
      "Applied migrations are missing from the repository: missing.sql",
      "Duplicate migration prefixes require explicit review: 56 (0056_employee_attendance_mode.sql, 0056_user_address.sql); 57 (0057_employee_attendance_sessions.sql, 0057_user_profile_details_and_documents.sql); 58 (0058_employee_attendance_punctuality.sql, 0058_nullable_ledger_project_scope.sql); 70 (0070_employee_tracking_distance.sql, 0070_vendor_payment_company_scope.sql)",
    ]);
  });

  it("does not treat the incomplete Drizzle journal as the D1 ledger", () => {
    assert.equal(readJournalTags().length, 15);
    assert.equal(readJournalTags().at(-1), "0014_system_backups.sql");
  });
});
