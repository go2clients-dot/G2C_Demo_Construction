import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Hono } from "hono";
import { expect, it } from "vitest";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { AppBindings, Env } from "../types";
import { boqRoutes } from "./boq";

type SavedMeasurement = { id: string };
type SavedItem = { id: string; code: string; measurements: SavedMeasurement[] };
type SavedSection = { id: string; code: string; items: SavedItem[] };
type SavedEstimate = {
  id: string;
  projectTypeId: string;
  projectType: string;
  sections: SavedSection[];
};

it("saves, reorders and removes BOQ rows without changing retained IDs, measurements or prices", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(`
      CREATE TABLE "Plan" (plan_token TEXT NOT NULL);
      CREATE TABLE users (id TEXT PRIMARY KEY, display_name TEXT, is_active INTEGER);
      CREATE TABLE clients (id TEXT PRIMARY KEY, full_name TEXT, email TEXT, contact_number TEXT, client_code TEXT, user_id TEXT);
      CREATE TABLE project_types (id TEXT PRIMARY KEY, name TEXT, code TEXT, is_active INTEGER);
      CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE office_attendance_settings (id TEXT PRIMARY KEY, office_address TEXT);
      INSERT INTO users VALUES ('admin', 'Test Admin', 1);
      INSERT INTO clients VALUES ('client', 'Test Client', NULL, NULL, 'C-1', 'admin');
      INSERT INTO project_types VALUES ('pt_residential', 'Residential', 'RESIDENTIAL', 1), ('pt_heritage', 'Heritage Restoration', 'HERITAGE', 1), ('pt_archived', 'Archived', 'ARCHIVED', 0);
      INSERT INTO system_settings VALUES ('company_branding', '{"companyEmail":"office@example.test"}');
      INSERT INTO office_attendance_settings VALUES ('default', 'Configured office address');
    `);
    sqlite.prepare('INSERT INTO "Plan" (plan_token) VALUES (?)').run(PLAN_TOKENS.BUSINESS);
    for (const file of ["0044_boq_calculator.sql", "0046_boq_editable_versions.sql", "0047_boq_custom_formula_units.sql", "0049_boq_contractor_profit.sql"]) {
      sqlite.exec(readFileSync(`packages/database/migrations/${file}`, "utf8"));
    }

    const prepare = (query: string, values: SQLInputValue[] = []) => ({
      bind: (...bindings: SQLInputValue[]) => prepare(query, bindings),
      first: async () => sqlite.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sqlite.prepare(query).all(...values) }),
      run: () => sqlite.prepare(query).run(...values),
    });
    const env = { DB: { prepare, batch: async (statements: ReturnType<typeof prepare>[]) => statements.map((statement) => statement.run()) } } as unknown as Env;
    const app = new Hono<AppBindings>();
    app.use("*", async (context, next) => {
      context.set("user", { id: "admin", email: "admin@example.test", displayName: "Test Admin", role: "SUPER_ADMIN", permissions: [], modules: [], department: null, mustChangePassword: false, employeeId: null, employeeCode: null, clientId: null });
      await next();
    });
    app.route("/boq", boqRoutes);

    const contextResponse = await app.request("/boq/context", undefined, env);
    expect(await contextResponse.json()).toMatchObject({
      projectTypes: [{ id: "pt_heritage", name: "Heritage Restoration" }, { id: "pt_residential", name: "Residential" }],
      company: { address: "Configured office address", email: "office@example.test" },
    });
    for (const [type, template] of [["pt_residential", "boq_tpl_residential"], ["pt_heritage", "boq_tpl_custom"], ["Residential%20Building", "boq_tpl_residential"]]) {
      const response = await app.request(`/boq/templates/${type}`, undefined, env);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ template: { id: template }, items: expect.arrayContaining([expect.objectContaining({ code: "H.1" })]) });
    }

    const estimateInput = {
      clientId: "client", projectTypeId: "pt_heritage", estimateDate: "2026-11-29",
      adjustments: { gstPercent: 0, contingencyPercent: 0, overheadPercent: 0, discountPercent: 0 },
      sections: [{ code: "H", name: "Flooring and Tiling", items: [{
        code: "H.1", name: "Floor Tiling", unit: "m²", formulaType: "COUNT_LW",
        measurementFields: ["number", "length", "width"], ratePaise: 100, materialRatePaise: 60, labourRatePaise: 40,
        measurements: [
          { id: "legacy", label: "Rectangle", values: { length: 5, width: 2 } },
          { id: "alternative", label: "Courtyard", measurementMethod: "quadrilateral", values: { number: 2, sideAB: 3, sideBC: 4, sideCD: 3, sideDA: 4, diagonalAC: 5 } },
          { id: "opening", kind: "DEDUCTION", appliesToMeasurementId: "alternative", measurementMethod: "triangle", values: { width: 2, height: 1 } },
          { id: "direct", kind: "DEDUCTION", calculationMode: "DIRECT", appliesToMeasurementId: "legacy", values: { quantity: 2 } },
        ],
      }, {
        code: "H.3", name: "Custom trim", unit: "m", formulaType: "CUSTOM", formulaExpression: "number * length",
        measurementFields: ["number", "length"], variableUnits: { number: "No.", length: "m" }, isCustom: true, ratePaise: 200,
        measurements: [{ values: { number: 2, length: 3 } }],
      }, {
        code: "H.2", name: "Wall Tiling", unit: "m²", formulaType: "COUNT_LH", measurementFields: ["length", "height"], ratePaise: null, measurements: [],
      }] }, { code: "A", name: "Earthwork", items: [] }, { code: "B", name: "Foundation Works", items: [] }],
    };

    const post = (body: object) => app.request("/boq", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, env);
    const saved = await post(estimateInput);
    expect(saved.status).toBe(201);
    const { id } = await saved.json() as { id: string };
    const response = await app.request(`/boq/${id}`, undefined, env);
    expect(response.status).toBe(200);
    const estimate = await response.json() as SavedEstimate;
    expect(estimate).toMatchObject({ projectTypeId: "pt_heritage", projectType: "Heritage Restoration" });
    expect(sqlite.prepare("SELECT project_type FROM boq_estimates WHERE id=?").get(id)).toEqual({ project_type: "pt_heritage" });
    const [flooring, earthwork] = estimate.sections;
    const [floor, custom] = flooring!.items;
    const [legacy, alternative, opening, direct] = floor!.measurements;
    expect(legacy).toMatchObject({ values: { length: 5, width: 2 }, calculatedQuantity: 10 });
    expect(legacy).not.toHaveProperty("measurementMethod");
    expect(alternative).toMatchObject({ measurementMethod: "quadrilateral", values: { diagonalAC: 5 }, calculatedQuantity: 24 });
    expect(opening).toMatchObject({ measurementMethod: "triangle", appliesToMeasurementId: alternative!.id, calculatedQuantity: 1 });
    expect(direct).toMatchObject({ calculationMode: "DIRECT", appliesToMeasurementId: legacy!.id, calculatedQuantity: 2 });
    expect(floor).toMatchObject({ formulaType: "COUNT_LW", quantity: 31, ratePaise: 100, materialRatePaise: 60, labourRatePaise: 40, amountPaise: 3100 });
    expect(custom).toMatchObject({ formulaExpression: "number * length", quantity: 6, amountPaise: 1200 });

    sqlite.exec("UPDATE project_types SET name='Historic Restoration', is_active=0 WHERE id='pt_heritage'");
    const resaved = await post({ ...estimate, sections: [earthwork, { ...flooring, items: [custom, floor] }] });
    expect(resaved.status).toBe(200);
    const reopened = await app.request(`/boq/${id}`, undefined, env);
    expect(reopened.status).toBe(200);
    const updated = await reopened.json() as SavedEstimate;
    expect(updated).toMatchObject({ projectTypeId: "pt_heritage", projectType: "Historic Restoration" });
    expect(updated.sections.map(({ id, code }) => ({ id, code }))).toEqual([{ id: earthwork!.id, code: "A" }, { id: flooring!.id, code: "H" }]);
    const items = updated.sections[1]!.items;
    expect(items.map(({ id, code }) => ({ id, code }))).toEqual([{ id: custom!.id, code: "H.3" }, { id: floor!.id, code: "H.1" }]);
    expect(items[1]).toMatchObject({ quantity: 31, ratePaise: 100, amountPaise: 3100, measurements: [
      { id: legacy!.id, calculatedQuantity: 10 },
      { id: alternative!.id, measurementMethod: "quadrilateral" },
      { id: opening!.id, measurementMethod: "triangle", appliesToMeasurementId: alternative!.id },
      { id: direct!.id, calculationMode: "DIRECT", appliesToMeasurementId: legacy!.id },
    ] });

    const generated = await post({ ...updated, status: "FINALIZED" });
    expect(generated.status).toBe(200);
    expect(await generated.json()).toMatchObject({ id, status: "FINALIZED", referenceNumber: expect.stringMatching(/^BOQ-/) });
    expect(sqlite.prepare("SELECT COUNT(*) AS total FROM boq_estimates").get()).toEqual({ total: 1 });

    sqlite.prepare("UPDATE boq_estimates SET project_type='Residential Building' WHERE id=?").run(id);
    expect(await (await app.request(`/boq/${id}`, undefined, env)).json()).toMatchObject({ projectTypeId: "pt_residential", projectType: "Residential" });
  } finally {
    sqlite.close();
  }
});
