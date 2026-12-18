import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("0119 direct labour fine backfill recovery", () => {
  it("updates only unlocked unsettled fines and preserves wage locks and settlements", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE project_labour_attendance (id TEXT PRIMARY KEY, total_wage_paise INTEGER NOT NULL);
      CREATE TABLE labour_attendance_fines (
        attendance_id TEXT PRIMARY KEY,
        recorded_paise INTEGER NOT NULL,
        approved_paise INTEGER NOT NULL DEFAULT 0,
        evidence_reference TEXT,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE labour_attendance_lock_state (
        id TEXT PRIMARY KEY,
        settled_paise INTEGER NOT NULL DEFAULT 0,
        historical_lock INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE labour_wage_settlement_allocations (
        attendance_id TEXT NOT NULL,
        fine_deduction_paise INTEGER NOT NULL
      );
      CREATE TABLE erp_backup_source_revision (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);
      INSERT INTO erp_backup_source_revision (id, revision) VALUES (1, 0);
      CREATE VIEW labour_attendance_wage_settlement AS
        SELECT id, settled_paise, historical_lock FROM labour_attendance_lock_state;
      CREATE TRIGGER labour_fine_locked_update
      BEFORE UPDATE ON labour_attendance_fines
      WHEN EXISTS (
        SELECT 1 FROM labour_attendance_wage_settlement s
        WHERE s.id=OLD.attendance_id AND (s.settled_paise>0 OR s.historical_lock=1)
      )
      BEGIN SELECT RAISE(ABORT, 'LABOUR_ATTENDANCE_WAGE_LOCKED'); END;
    `);

    db.exec(`
      INSERT INTO project_labour_attendance VALUES
        ('unlocked', 10000), ('partial', 10000), ('settled', 10000), ('historical', 10000), ('over-wage', 10000);
      INSERT INTO labour_attendance_fines (attendance_id, recorded_paise, approved_paise, evidence_reference) VALUES
        ('unlocked', 500, 0, 'legacy-clearance'),
        ('partial', 500, 0, 'partial-clearance'),
        ('settled', 500, 0, 'settled-clearance'),
        ('historical', 500, 0, 'historical-clearance'),
        ('over-wage', 12000, 0, 'over-wage');
      INSERT INTO labour_attendance_lock_state VALUES
        ('unlocked', 0, 0), ('partial', 5000, 0), ('settled', 10000, 0), ('historical', 0, 1), ('over-wage', 0, 0);
      INSERT INTO labour_wage_settlement_allocations VALUES ('partial', 5000), ('settled', 10000);
    `);

    db.exec(readFileSync(resolve("packages/database/migrations/0119_backfill_direct_labour_fines.sql"), "utf8"));
    db.exec(readFileSync(resolve("packages/database/migrations/0120_labour_fine_backup_revision_triggers.sql"), "utf8"));

    expect(db.prepare("SELECT attendance_id, recorded_paise, approved_paise, evidence_reference FROM labour_attendance_fines ORDER BY attendance_id").all()).toEqual([
      { attendance_id: "historical", recorded_paise: 500, approved_paise: 0, evidence_reference: "historical-clearance" },
      { attendance_id: "over-wage", recorded_paise: 12000, approved_paise: 0, evidence_reference: "over-wage" },
      { attendance_id: "partial", recorded_paise: 500, approved_paise: 0, evidence_reference: "partial-clearance" },
      { attendance_id: "settled", recorded_paise: 500, approved_paise: 0, evidence_reference: "settled-clearance" },
      { attendance_id: "unlocked", recorded_paise: 500, approved_paise: 500, evidence_reference: null },
    ]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM labour_wage_settlement_allocations").get()).toEqual({ count: 2 });
    expect(db.prepare("SELECT revision FROM erp_backup_source_revision WHERE id=1").get()).toEqual({ revision: 0 });
    db.prepare("UPDATE labour_attendance_fines SET approved_paise=400 WHERE attendance_id='unlocked'").run();
    expect(db.prepare("SELECT revision FROM erp_backup_source_revision WHERE id=1").get()).toEqual({ revision: 1 });
    expect(() => db.prepare("UPDATE labour_attendance_fines SET approved_paise=1 WHERE attendance_id='settled'").run())
      .toThrow("LABOUR_ATTENDANCE_WAGE_LOCKED");
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});
