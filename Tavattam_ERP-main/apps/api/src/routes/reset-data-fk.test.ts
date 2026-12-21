import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  getResettableSchemaTables, getUnclassifiedSchemaTables, PROTECTED_BOQ_TABLES, PROTECTED_RESET_TABLES, RESET_DEFAULT_TABLES, VERIFIED_INTERNAL_TABLES, VERIFIED_OPERATIONAL_TABLES, VERIFIED_SYSTEM_TABLES,
} from "../services/erp-reset-registry";

describe("ERP reset schema registry", () => {
  it("explicitly classifies the current migration and ORM schemas with no overlapping classifications", () => {
    const directory = resolve("packages/database/migrations");
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
      for (const file of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
        db.exec(readFileSync(resolve(directory, file), "utf8"));
      }
      const current = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => String(row.name));
      const source = readFileSync(resolve("packages/database/src/schema.ts"), "utf8");
      const ormTables = Array.from(source.matchAll(/sqliteTable\(\s*["']([^"']+)["']/g), match => match[1]!);
      expect(getUnclassifiedSchemaTables([...current, ...ormTables])).toEqual([]);
      for (const table of new Set([...current, ...ormTables].filter(name => !name.startsWith("sqlite_")))) {
        expect([VERIFIED_SYSTEM_TABLES, VERIFIED_OPERATIONAL_TABLES, RESET_DEFAULT_TABLES, VERIFIED_INTERNAL_TABLES, PROTECTED_BOQ_TABLES]
          .filter(group => group.has(table)), table).toHaveLength(1);
      }
    } finally {
      db.close();
    }
  });

  it("fails closed on unknown names, including names that resemble system and recovery tables", () => {
    expect(getUnclassifiedSchemaTables(["_cf_KV", "erp_restore_jobs", "erp_backup_lifecycle_settings", "erp_reset_jobs",
      "_unknown_table", "erp_reset_unknown", "_cf_unknown"])).toEqual(["erp_restore_jobs", "erp_backup_lifecycle_settings", "_unknown_table", "erp_reset_unknown", "_cf_unknown"]);
  });

  it("includes future application tables by default while protecting plan and metadata tables", () => {
    const tables = ["future_attendance_events", "Plan", "users", "d1_migrations", "erp_reset_jobs", "_cf_KV", "sqlite_sequence"];
    expect(getResettableSchemaTables(tables)).toEqual(["future_attendance_events"]);
    expect(getUnclassifiedSchemaTables(tables)).toEqual([]);
  });

  it("preserves BOQ templates and library while clearing estimate records", () => {
    const protectedTables = [
      "boq_templates",
      "boq_template_items",
      "boq_custom_library_items",
    ];
    const operationalTables = [
      "boq_estimate_versions",
      "boq_estimates",
      "boq_sections",
      "boq_items",
      "boq_measurements",
    ];
    expect(getResettableSchemaTables([...protectedTables, ...operationalTables])).toEqual(operationalTables);
    expect(protectedTables.every((table) => PROTECTED_RESET_TABLES.has(table))).toBe(true);
  });
});
