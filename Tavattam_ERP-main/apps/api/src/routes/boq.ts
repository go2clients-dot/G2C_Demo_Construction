import { requireWorkspaceModule } from "../middleware/auth";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { calculateBoqAlternativeQuantity, calculateBoqEstimateAdjustments, calculateBoqQuantityInBillingUnit, compatibleBoqBillingUnits, defaultBoqVariableUnit, extractBoqFormulaVariables, validateBoqCustomFormula, type BoqFormulaType } from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings } from "../types";

export const boqRoutes = new Hono<AppBindings>();

const formulaTypes = ["COUNT_LWH", "COUNT_LW", "COUNT_L", "COUNT_LH", "QUANTITY_WEIGHT", "REINFORCEMENT", "WALL_VOLUME", "WALL_AREA", "CIRCULAR_VOLUME", "DIRECT_WEIGHT", "NUMBER", "LUMP_SUM", "MANUAL", "CUSTOM"] as const;
const measurementSchema = z.object({
  id: z.string().optional(), kind: z.enum(["ADDITION", "DEDUCTION"]).default("ADDITION"), label: z.string().trim().max(120).default(""),
  lengthUnit: z.enum(["m", "ft", "in", "cm", "mm", "kg", "t"]).default("m"), values: z.record(z.string(), z.number().finite().min(0).max(1_000_000_000)),
  appliesToMeasurementId: z.string().nullable().optional(), calculationMode: z.enum(["FORMULA", "DIRECT"]).default("FORMULA"),
  measurementMethod: z.string().min(1).max(32).optional(),
});
const itemSchema = z.object({
  id: z.string().optional(), code: z.string().trim().min(1).max(30), name: z.string().trim().min(1).max(180), description: z.string().trim().max(2000).default(""),
  unit: z.string().trim().min(1).max(20), formulaType: z.enum(formulaTypes), formulaExpression: z.string().trim().max(240).nullable().optional(),
  measurementFields: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(20), variableUnits: z.record(z.string(), z.string().max(20)).default({}), isCustom: z.boolean().default(false), measurements: z.array(measurementSchema).max(100),
  ratePaise: z.number().int().min(0).max(100_000_000_000).nullable(), materialRatePaise: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
  labourRatePaise: z.number().int().min(0).max(100_000_000_000).nullable().optional(),
});
const sectionSchema = z.object({
  code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(160), items: z.array(itemSchema).max(100),
});
const saveSchema = z.object({
  id: z.string().optional(), clientId: z.string().min(1), projectTypeId: z.string().trim().min(1).optional(), projectType: z.string().trim().min(1).optional(),
  estimateDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(["DRAFT", "FINALIZED"]).default("DRAFT"), sections: z.array(sectionSchema).max(50),
  adjustments: z.object({ gstPercent: z.number().min(0).max(100).nullable(), contingencyPercent: z.number().min(0).max(100).nullable(), overheadPercent: z.number().min(0).max(100).nullable(), contractorProfitPercent: z.number().min(0).max(100).nullable().default(0), discountPercent: z.number().min(0).max(100).nullable() }),
});
const librarySchema = z.object({
  categoryCode: z.string().trim().min(1).max(20), categoryName: z.string().trim().min(1).max(160), itemCode: z.string().trim().min(1).max(30),
  name: z.string().trim().min(1).max(180), description: z.string().trim().max(2000).default(""), unit: z.string().trim().min(1).max(20), formulaType: z.enum(formulaTypes),
  formulaExpression: z.string().trim().max(240).nullable().optional(), measurementFields: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).max(20), variableUnits: z.record(z.string(), z.string().max(20)).default({}),
});
function assertBoqAccess(context: Context<AppBindings>) {
  const user = context.get("user") as AppBindings["Variables"]["user"];
  if (user.role === "CLIENT" || (!isAdministrativeRole(user.role) && !user.permissions.includes("projects.read") && !user.permissions.includes("users.read"))) {
    throw new ApiError(403, "BOQ_ACCESS_FORBIDDEN", "You do not have permission to access BOQ estimates");
  }
}

function parseJsonColumn<T>(value: string | null | undefined, fallback: T): T {
  try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; }
}

// The existing BOQ column stores the configured ID for new saves and a template label for older records.
const projectTypeJoin = `LEFT JOIN project_types pt ON pt.id = COALESCE(
  (SELECT id FROM project_types WHERE id=e.project_type),
  (SELECT id FROM project_types WHERE name=e.project_type COLLATE NOCASE LIMIT 1),
  (SELECT id FROM project_types WHERE name || ' Building'=e.project_type COLLATE NOCASE LIMIT 1)
)`;

async function loadEstimate(db: D1Database, id: string) {
  const estimate = await db.prepare(`SELECT e.*, c.full_name clientName, c.email clientEmail, c.contact_number clientContactNumber,
    u.display_name createdByName, pt.id projectTypeId, COALESCE(pt.name, e.project_type) projectType
    FROM boq_estimates e JOIN clients c ON c.id=e.client_id JOIN users u ON u.id=e.created_by ${projectTypeJoin} WHERE e.id=?`).bind(id).first<any>();
  if (!estimate) throw new ApiError(404, "BOQ_NOT_FOUND", "BOQ estimate not found");
  const [sections, items, measurements] = await Promise.all([
    db.prepare("SELECT * FROM boq_sections WHERE estimate_id=? ORDER BY display_order").bind(id).all<any>(),
    db.prepare("SELECT i.* FROM boq_items i JOIN boq_sections s ON s.id=i.section_id WHERE s.estimate_id=? ORDER BY i.display_order").bind(id).all<any>(),
    db.prepare("SELECT m.* FROM boq_measurements m JOIN boq_items i ON i.id=m.item_id JOIN boq_sections s ON s.id=i.section_id WHERE s.estimate_id=? ORDER BY m.display_order").bind(id).all<any>(),
  ]);
  const measurementsByItem = new Map<string, any[]>();
  for (const row of measurements.results ?? []) {
    const storedValues = parseJsonColumn<Record<string, any>>(row.values_json, {});
    const metadata = storedValues.__boqMetadata ?? {};
    delete storedValues.__boqMetadata;
    const entry = { id: row.id, kind: row.kind, label: row.label, lengthUnit: row.length_unit, values: storedValues, calculatedQuantity: row.calculated_quantity,
      appliesToMeasurementId: row.applies_to_measurement_id ?? metadata.appliesToMeasurementId ?? null, calculationMode: row.calculation_mode ?? metadata.calculationMode ?? "FORMULA",
      measurementMethod: metadata.measurementMethod };
    measurementsByItem.set(row.item_id, [...(measurementsByItem.get(row.item_id) ?? []), entry]);
  }
  const itemsBySection = new Map<string, any[]>();
  for (const row of items.results ?? []) {
    const entry = { id: row.id, code: row.item_code, name: row.name, description: row.description, unit: row.unit, formulaType: row.formula_type,
      formulaExpression: row.formula_expression, measurementFields: parseJsonColumn(row.measurement_fields_json, []), quantity: row.quantity,
      variableUnits: parseJsonColumn(row.variable_units_json, {}),
      grossQuantity: row.gross_quantity || (measurementsByItem.get(row.id) ?? []).filter((m) => m.kind === "ADDITION").reduce((sum, m) => sum + m.calculatedQuantity, 0),
      deductionQuantity: row.deduction_quantity || (measurementsByItem.get(row.id) ?? []).filter((m) => m.kind === "DEDUCTION").reduce((sum, m) => sum + m.calculatedQuantity, 0),
      ratePaise: row.rate_paise, materialRatePaise: row.material_rate_paise ?? null, labourRatePaise: row.labour_rate_paise ?? null,
      amountPaise: row.amount_paise, isCustom: Boolean(row.is_custom), measurements: measurementsByItem.get(row.id) ?? [] };
    itemsBySection.set(row.section_id, [...(itemsBySection.get(row.section_id) ?? []), entry]);
  }
  return {
    id: estimate.id, referenceNumber: estimate.reference_number, clientId: estimate.client_id, clientName: estimate.clientName,
    clientEmail: estimate.clientEmail, clientContactNumber: estimate.clientContactNumber, projectTypeId: estimate.projectTypeId, projectType: estimate.projectType, status: estimate.status,
    estimateDate: estimate.estimate_date, subtotalPaise: estimate.subtotal_paise, grandTotalPaise: estimate.grand_total_paise, finalizedAt: estimate.finalized_at,
    createdAt: estimate.created_at, updatedAt: estimate.updated_at, createdByName: estimate.createdByName,
    adjustments: { gstPercent: estimate.gst_percent ?? 0, contingencyPercent: estimate.contingency_percent ?? 0, overheadPercent: estimate.overhead_percent ?? 0, contractorProfitPercent: estimate.contractor_profit_percent ?? 0, discountPercent: estimate.discount_percent ?? 0 },
    sections: (sections.results ?? []).map((row) => ({ id: row.id, code: row.code, name: row.name, subtotalPaise: row.subtotal_paise, items: itemsBySection.get(row.id) ?? [] })),
  };
}

boqRoutes.use("*", requireWorkspaceModule("tools"), async (context, next) => { assertBoqAccess(context); await next(); });

boqRoutes.get("/context", async (context) => {
  const [clients, templates, projectTypes, branding, office] = await Promise.all([
    context.env.DB.prepare("SELECT c.id, c.client_code clientCode, c.full_name fullName, c.email, c.contact_number contactNumber FROM clients c JOIN users u ON u.id=c.user_id WHERE u.is_active=1 ORDER BY c.full_name").all<any>(),
    context.env.DB.prepare("SELECT id, name, project_type projectType FROM boq_templates WHERE is_active=1 ORDER BY project_type").all<any>(),
    context.env.DB.prepare("SELECT id, name FROM project_types WHERE is_active=1 ORDER BY name").all<{ id: string; name: string }>(),
    context.env.DB.prepare("SELECT value FROM system_settings WHERE key='company_branding'").first<{ value: string }>(),
    context.env.DB.prepare("SELECT office_address address FROM office_attendance_settings WHERE id='default'").first<{ address: string }>(),
  ]);
  const details = parseJsonColumn<Record<string, unknown>>(branding?.value, {}) ?? {};
  const setting = (key: string) => typeof details[key] === "string" ? details[key].trim() : undefined;
  return context.json({ clients: clients.results ?? [], templates: templates.results ?? [], projectTypes: projectTypes.results ?? [], company: {
    address: setting("companyAddress") || office?.address?.trim(),
    phone: setting("companyPhone"), email: setting("companyEmail"), gstin: setting("companyGstin"),
  } });
});

boqRoutes.get("/templates/:projectType", async (context) => {
  const key = context.req.param("projectType");
  const type = await context.env.DB.prepare("SELECT name, code FROM project_types WHERE id=? AND is_active=1").bind(key).first<{ name: string; code: string }>();
  const template = await context.env.DB.prepare(`SELECT id, name, project_type projectType FROM boq_templates
    WHERE is_default=1 AND is_active=1 AND (
      project_type=? COLLATE NOCASE OR project_type=? COLLATE NOCASE
      OR REPLACE(project_type, ' ', '_') COLLATE NOCASE IN (?, ?) OR id=?
    ) ORDER BY CASE WHEN project_type=? COLLATE NOCASE THEN 0 WHEN id='boq_tpl_custom' THEN 2 ELSE 1 END LIMIT 1`)
    .bind(type?.name ?? key, type ? `${type.name} Building` : null, type?.code ?? null, type ? `${type.code}_BUILDING` : null, type ? "boq_tpl_custom" : null, type?.name ?? key).first<any>();
  if (!template) throw new ApiError(404, "BOQ_TEMPLATE_NOT_FOUND", "No BOQ template is configured for this project type");
  const rows = await context.env.DB.prepare(`SELECT category_code categoryCode, category_name categoryName, item_code code, name, description, unit,
    formula_type formulaType, formula_expression formulaExpression, measurement_fields_json measurementFieldsJson, allows_deductions allowsDeductions
    FROM boq_template_items WHERE template_id=? ORDER BY display_order`).bind(template.id).all<any>();
  return context.json({ template, items: (rows.results ?? []).map((row) => ({ ...row, measurementFields: parseJsonColumn(row.measurementFieldsJson, []), allowsDeductions: Boolean(row.allowsDeductions), measurementFieldsJson: undefined })) });
});

boqRoutes.get("/library", async (context) => {
  const rows = await context.env.DB.prepare(`SELECT id, category_code categoryCode, category_name categoryName, item_code code, name, description, unit,
    formula_type formulaType, formula_expression formulaExpression, measurement_fields_json measurementFieldsJson, variable_units_json variableUnitsJson
    FROM boq_custom_library_items ORDER BY category_name, created_at`).all<any>();
  return context.json({ items: (rows.results ?? []).map((row) => ({ ...row, measurementFields: parseJsonColumn(row.measurementFieldsJson, []), variableUnits: parseJsonColumn(row.variableUnitsJson, {}), measurementFieldsJson: undefined, variableUnitsJson: undefined, isCustom: true })) });
});

boqRoutes.post("/library", async (context) => {
  const input = await parseJson(context, librarySchema);
  const actor = context.get("user");
  const variableUnits = input.formulaType === "CUSTOM" ? Object.fromEntries(input.measurementFields.map((field) => [field, input.variableUnits[field] ?? defaultBoqVariableUnit(field)])) : {};
  if (input.formulaType === "CUSTOM") {
    const variables = extractBoqFormulaVariables(input.formulaExpression ?? "");
    if (variables.some((name) => !input.measurementFields.includes(name)) || input.measurementFields.some((name) => !variables.includes(name))) throw new ApiError(422, "INVALID_BOQ_FORMULA", "Measurement fields must match the formula variables");
    try { validateBoqCustomFormula(input.formulaExpression ?? "", variableUnits, input.unit); } catch (error) { throw new ApiError(422, "INVALID_BOQ_FORMULA", error instanceof Error ? error.message : "Invalid BOQ formula"); }
  } else if (!compatibleBoqBillingUnits(input.formulaType as BoqFormulaType).includes(input.unit) && input.formulaType !== "MANUAL") {
    throw new ApiError(422, "INVALID_BOQ_UNIT", "Billing unit is not compatible with the calculation method");
  }
  const existing = await context.env.DB.prepare(`SELECT id FROM boq_custom_library_items WHERE lower(category_name)=lower(?) AND lower(name)=lower(?) AND unit=? AND formula_type=? AND COALESCE(formula_expression,'')=COALESCE(?,'') LIMIT 1`)
    .bind(input.categoryName, input.name, input.unit, input.formulaType, input.formulaExpression ?? null).first<{ id: string }>();
  if (existing) return context.json({ id: existing.id, created: false });
  const id = crypto.randomUUID();
  await context.env.DB.prepare(`INSERT INTO boq_custom_library_items (id,category_code,category_name,item_code,name,description,unit,formula_type,formula_expression,measurement_fields_json,variable_units_json,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, input.categoryCode, input.categoryName, input.itemCode, input.name, input.description, input.unit, input.formulaType, input.formulaExpression ?? null, JSON.stringify(input.measurementFields), JSON.stringify(variableUnits), actor.id).run();
  return context.json({ id, created: true }, 201);
});

boqRoutes.get("/", async (context) => {
  const rows = await context.env.DB.prepare(`SELECT e.id, e.reference_number referenceNumber, pt.id projectTypeId, COALESCE(pt.name, e.project_type) projectType, e.status, e.estimate_date estimateDate,
    e.grand_total_paise grandTotalPaise, e.updated_at updatedAt, c.full_name clientName FROM boq_estimates e JOIN clients c ON c.id=e.client_id ${projectTypeJoin} ORDER BY e.updated_at DESC`).all<any>();
  return context.json({ items: rows.results ?? [] });
});

boqRoutes.get("/:id", async (context) => context.json(await loadEstimate(context.env.DB, context.req.param("id"))));

boqRoutes.post("/", async (context) => {
  const input = await parseJson(context, saveSchema);
  const actor = context.get("user");
  const existing = input.id ? await context.env.DB.prepare("SELECT status, reference_number referenceNumber, project_type projectType, created_by createdBy, created_at createdAt, finalized_at finalizedAt FROM boq_estimates WHERE id=?").bind(input.id).first<any>() : null;
  if (input.id && !existing) throw new ApiError(404, "BOQ_NOT_FOUND", "BOQ estimate not found");
  const previousEstimate = input.id ? await loadEstimate(context.env.DB, input.id) : null;
  let projectType: string;
  if (input.projectTypeId) {
    const type = await context.env.DB.prepare("SELECT id, is_active isActive FROM project_types WHERE id=?").bind(input.projectTypeId).first<{ id: string; isActive: number }>();
    if (!type || (!type.isActive && type.id !== previousEstimate?.projectTypeId)) throw new ApiError(422, "INVALID_BOQ_PROJECT_TYPE", "Select an active project type");
    projectType = type.id;
  } else if (input.projectType && input.projectType === previousEstimate?.projectType) {
    projectType = existing.projectType;
  } else if (input.projectType && await context.env.DB.prepare("SELECT id FROM boq_templates WHERE project_type=? AND is_default=1 AND is_active=1").bind(input.projectType).first()) {
    projectType = input.projectType;
  } else {
    throw new ApiError(422, "INVALID_BOQ_PROJECT_TYPE", "Select an active project type");
  }
  const finalizedSnapshot = existing?.status === "FINALIZED" ? previousEstimate : null;
  const previousSections = new Map((previousEstimate?.sections ?? []).map((section) => [section.code, section]));
  const client = await context.env.DB.prepare("SELECT id FROM clients WHERE id=?").bind(input.clientId).first();
  if (!client) throw new ApiError(422, "CLIENT_NOT_FOUND", "Selected client does not exist");

  const estimateId = input.id ?? crypto.randomUUID();
  const referenceNumber = existing?.referenceNumber ?? `BOQ-${input.estimateDate.replaceAll("-", "")}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const sectionRecords: { id: string; code: string; name: string; subtotalPaise: number; items: any[] }[] = [];
  let subtotalPaise = 0;
  for (const [sectionIndex, section] of input.sections.entries()) {
    const previousSection = previousSections.get(section.code);
    const previousItems = new Map((previousSection?.items ?? []).map((item: { id: string; measurements: { id: string }[] }) => [item.id, item] as const));
    const itemRecords: any[] = [];
    let sectionSubtotal = 0;
    for (const [itemIndex, item] of section.items.entries()) {
      const previousItem = item.id ? previousItems.get(item.id) : undefined;
      if (previousItem) previousItems.delete(previousItem.id);
      const previousMeasurementIds = new Set(previousItem?.measurements.map(({ id }) => id));
      const variableUnits = item.formulaType === "CUSTOM" ? Object.fromEntries(item.measurementFields.map((field) => [field, item.variableUnits[field] ?? defaultBoqVariableUnit(field)])) : item.variableUnits;
      if (!compatibleBoqBillingUnits(item.formulaType as BoqFormulaType).includes(item.unit) && item.formulaType !== "CUSTOM" && item.formulaType !== "MANUAL") {
        throw new ApiError(422, "INVALID_BOQ_UNIT", `${item.unit} is not compatible with ${item.name}`);
      }
      if (item.formulaType === "CUSTOM") {
        try {
          const variables = extractBoqFormulaVariables(item.formulaExpression ?? "");
          if (variables.some((name) => !item.measurementFields.includes(name)) || item.measurementFields.some((name) => !variables.includes(name))) throw new Error("Measurement fields must match the formula variables");
          validateBoqCustomFormula(item.formulaExpression ?? "", variableUnits, item.unit);
        } catch (error) { throw new ApiError(422, "INVALID_BOQ_FORMULA", error instanceof Error ? error.message : "Invalid BOQ formula"); }
      }
      const additionIds = new Set(item.measurements.filter((measurement) => measurement.kind === "ADDITION").map((measurement) => measurement.id).filter(Boolean));
      const additionQuantities = new Map<string, number>();
      const targetDeductions = new Map<string, number>();
      const deductionSignatures = new Set<string>();
      let grossQuantity = 0;
      let deductionQuantity = 0;
      if ((item.formulaType === "LUMP_SUM" || item.unit === "LS") && item.measurements.some((measurement) => measurement.kind === "DEDUCTION")) {
        throw new ApiError(422, "INVALID_LUMP_SUM_DEDUCTION", "Lump sum items must be adjusted through their rate or amount");
      }
      const calculatedMeasurements = item.measurements.map((measurement) => {
        let calculated: number;
        try {
          if (measurement.kind === "DEDUCTION" && measurement.calculationMode === "DIRECT") {
            if (measurement.measurementMethod) throw new Error("Direct deductions cannot use an alternative measurement method");
            calculated = Math.max(0, measurement.values.quantity ?? 0);
          } else if (measurement.measurementMethod) {
            calculated = calculateBoqAlternativeQuantity(item, measurement.measurementMethod, measurement.values, measurement.lengthUnit);
          } else {
            calculated = calculateBoqQuantityInBillingUnit(item.formulaType as BoqFormulaType, measurement.values, measurement.lengthUnit, item.unit, item.formulaExpression, variableUnits);
          }
        }
        catch (error) { throw new ApiError(422, "INVALID_BOQ_FORMULA", error instanceof Error ? error.message : "Invalid BOQ formula"); }
        if (measurement.kind === "ADDITION") {
          grossQuantity += calculated;
          if (measurement.id) additionQuantities.set(measurement.id, calculated);
        } else {
          const target = measurement.appliesToMeasurementId ?? "__item__";
          if (measurement.appliesToMeasurementId && !additionIds.has(measurement.appliesToMeasurementId)) {
            throw new ApiError(422, "INVALID_DEDUCTION_TARGET", `Deduction target for ${item.name} is invalid`);
          }
          const signature = `${target}|${measurement.label.trim().toLowerCase()}|${measurement.calculationMode}|${measurement.measurementMethod ?? ""}|${measurement.lengthUnit}|${JSON.stringify(measurement.values)}`;
          if (deductionSignatures.has(signature)) throw new ApiError(422, "DUPLICATE_DEDUCTION", `Duplicate deduction found for ${item.name}`);
          deductionSignatures.add(signature);
          targetDeductions.set(target, (targetDeductions.get(target) ?? 0) + calculated);
          deductionQuantity += calculated;
        }
        return { ...measurement, calculatedQuantity: calculated, persistedId: measurement.id && previousMeasurementIds.delete(measurement.id) ? measurement.id : crypto.randomUUID() };
      }).filter((measurement) => measurement.calculatedQuantity > 0 || measurement.measurementMethod);
      for (const [target, amount] of targetDeductions) {
        if (target !== "__item__" && amount > (additionQuantities.get(target) ?? 0) + 0.00005) {
          throw new ApiError(422, "DEDUCTION_EXCEEDS_MEASUREMENT", `A deduction exceeds its selected measurement for ${item.name}`);
        }
      }
      if (deductionQuantity > grossQuantity + 0.00005) throw new ApiError(422, "DEDUCTION_EXCEEDS_ITEM", `Deductions exceed gross quantity for ${item.name}`);
      grossQuantity = Math.round(grossQuantity * 10000) / 10000;
      deductionQuantity = Math.round(deductionQuantity * 10000) / 10000;
      const quantity = Math.round((grossQuantity - deductionQuantity) * 10000) / 10000;
      if (grossQuantity > 0 && quantity <= 0) throw new ApiError(422, "INVALID_NET_QUANTITY", `Net quantity must be greater than zero for ${item.name}`);
      const amountPaise = item.ratePaise === null ? null : Math.round(quantity * item.ratePaise);
      if (amountPaise !== null) sectionSubtotal += amountPaise;
      itemRecords.push({ ...item, variableUnits, id: previousItem?.id ?? crypto.randomUUID(), displayOrder: itemIndex, grossQuantity, deductionQuantity, quantity, amountPaise, measurements: calculatedMeasurements });
    }
    subtotalPaise += sectionSubtotal;
    sectionRecords.push({ id: previousSection?.id ?? crypto.randomUUID(), code: section.code, name: section.name, subtotalPaise: sectionSubtotal, items: itemRecords });
  }
  if (input.status === "FINALIZED") {
    const missingRates = sectionRecords.flatMap((s) => s.items).filter((item) => item.quantity > 0 && item.ratePaise === null);
    if (missingRates.length) throw new ApiError(422, "BOQ_MISSING_RATES", "Enter a unit rate for every used item before generating the final BOQ");
  }
  const pct = input.adjustments;
  const grandTotalPaise = calculateBoqEstimateAdjustments(subtotalPaise, pct).grandTotalPaise;
  const statements: D1PreparedStatement[] = [];
  if (input.id) {
    if (finalizedSnapshot) {
      const version = await context.env.DB.prepare("SELECT COALESCE(MAX(version_number), 0) + 1 versionNumber FROM boq_estimate_versions WHERE estimate_id=?").bind(estimateId).first<{ versionNumber: number }>();
      statements.push(context.env.DB.prepare("INSERT INTO boq_estimate_versions (id,estimate_id,version_number,reference_number,snapshot_json,finalized_at,archived_by) VALUES (?,?,?,?,?,?,?)")
        .bind(crypto.randomUUID(), estimateId, version?.versionNumber ?? 1, referenceNumber, JSON.stringify(finalizedSnapshot), existing.finalizedAt ?? finalizedSnapshot.finalizedAt ?? new Date().toISOString(), actor.id));
    }
    statements.push(context.env.DB.prepare("DELETE FROM boq_sections WHERE estimate_id=?").bind(estimateId));
    statements.push(context.env.DB.prepare(`UPDATE boq_estimates SET client_id=?, project_type=?, status=?, estimate_date=?, subtotal_paise=?, gst_percent=?, contingency_percent=?, overhead_percent=?, contractor_profit_percent=?, discount_percent=?, grand_total_paise=?, finalized_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
      .bind(input.clientId, projectType, input.status, input.estimateDate, subtotalPaise, pct.gstPercent, pct.contingencyPercent, pct.overheadPercent, pct.contractorProfitPercent, pct.discountPercent, grandTotalPaise, input.status === "FINALIZED" ? new Date().toISOString() : null, estimateId));
  } else {
    statements.push(context.env.DB.prepare(`INSERT INTO boq_estimates (id,reference_number,client_id,project_type,status,estimate_date,subtotal_paise,gst_percent,contingency_percent,overhead_percent,contractor_profit_percent,discount_percent,grand_total_paise,created_by,finalized_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(estimateId, referenceNumber, input.clientId, projectType, input.status, input.estimateDate, subtotalPaise, pct.gstPercent, pct.contingencyPercent, pct.overheadPercent, pct.contractorProfitPercent, pct.discountPercent, grandTotalPaise, actor.id, input.status === "FINALIZED" ? new Date().toISOString() : null));
  }
  for (const [sectionIndex, section] of sectionRecords.entries()) {
    statements.push(context.env.DB.prepare("INSERT INTO boq_sections (id,estimate_id,code,name,display_order,subtotal_paise) VALUES (?,?,?,?,?,?)").bind(section.id, estimateId, section.code, section.name, sectionIndex, section.subtotalPaise));
    for (const item of section.items) {
      statements.push(context.env.DB.prepare(`INSERT INTO boq_items (id,section_id,item_code,name,description,unit,formula_type,formula_expression,measurement_fields_json,variable_units_json,quantity,rate_paise,material_rate_paise,labour_rate_paise,amount_paise,display_order,is_custom) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .bind(item.id, section.id, item.code, item.name, item.description, item.unit, item.formulaType, item.formulaExpression ?? null, JSON.stringify(item.measurementFields), JSON.stringify(item.variableUnits), item.quantity, item.ratePaise, item.materialRatePaise ?? null, item.labourRatePaise ?? null, item.amountPaise, item.displayOrder, item.isCustom ? 1 : 0));
      const measurementIds = new Map<string, string>();
      for (const measurement of item.measurements) if (measurement.id) measurementIds.set(measurement.id, measurement.persistedId);
      const orderedMeasurements = [...item.measurements].sort((a, b) => a.kind === b.kind ? 0 : a.kind === "ADDITION" ? -1 : 1);
      for (const [measurementIndex, measurement] of orderedMeasurements.entries()) {
        const targetId = measurement.appliesToMeasurementId ? measurementIds.get(measurement.appliesToMeasurementId) ?? null : null;
        const storedValues = { ...measurement.values, __boqMetadata: { appliesToMeasurementId: targetId, calculationMode: measurement.calculationMode, measurementMethod: measurement.measurementMethod } };
        statements.push(context.env.DB.prepare("INSERT INTO boq_measurements (id,item_id,kind,label,length_unit,values_json,calculated_quantity,display_order) VALUES (?,?,?,?,?,?,?,?)")
          .bind(measurement.persistedId, item.id, measurement.kind, measurement.label, measurement.lengthUnit, JSON.stringify(storedValues), measurement.calculatedQuantity, measurementIndex));
      }
    }
  }
  await context.env.DB.batch(statements);
  return context.json(await loadEstimate(context.env.DB, estimateId), input.id ? 200 : 201);
});

