import { getActivePlan } from "../services/plan-validator.service";
import { requireCompanyWalletFunds, operationalWalletMode, requireOperationalWalletActor } from "../services/company-wallet.service";
import { Hono } from "hono";
import { z } from "zod";
import {
  vendorInputSchema,
  vendorUpdateSchema,
  vendorStatusSchema,
  vendorPaymentSchema,
  formatCurrencyInr,
  getKolkataTodayIso,
} from "@tavattam/shared";
import { sha256 } from "../lib/crypto";
import { ApiError, parseJson } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import { isAdministrativeRole } from "../lib/permissions";
import { writeSecurityAudit } from "../lib/security-audit";
import {
  assertActiveProjectAssignment,
  assertProjectAccess,
  requireAnyModule,
  requireModule,
  requireAnyPermission,
  requirePermission, requireRole,
} from "../middleware/auth";
import type { AppBindings, AuthUser } from "../types";
import { canRecordVendorPayment, companyVendorBillOwnerId, getVendorSettlement, settleVendorPurchases, vendorBillPaidPaise, vendorPurchaseAccessScope, vendorPurchaseBillPredicate, vendorSettlementDate, vendorSettlementSchema } from "../services/vendor-settlement.service";
import { getVendorStatement, vendorStatementQuery } from "../services/vendor-statement.service";

export const vendorRoutes = new Hono<AppBindings>();

vendorRoutes.use("/api/vendor-types", requireAnyModule("vendors", "projects", "money_management", "purchases"));
vendorRoutes.use("/api/admin/vendor-types", requireModule("vendors"));
vendorRoutes.use("/api/admin/vendor-types/*", requireModule("vendors"));
vendorRoutes.use("/api/vendors", requireAnyModule("vendors", "projects"));
vendorRoutes.use("/api/vendors/*", requireAnyModule("vendors", "projects"));
vendorRoutes.use("/api/admin/vendors", requireModule("vendors"));
vendorRoutes.use("/api/admin/vendors/*", requireModule("vendors"));
vendorRoutes.use("/api/projects/:projectId/vendor-payables", requireAnyModule("vendors", "projects", "money_management"));
vendorRoutes.use("/api/projects/:projectId/vendor-payments", requireAnyModule("vendors", "projects", "money_management"));

const idSchema = z.string().uuid();
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function ensureVendorSchema(db: any) {
  try {
    const tableInfo: any = await db.prepare("PRAGMA table_info(vendors)").all();
    const cols = new Set((tableInfo.results ?? []).map((col: any) => col.name));
    const columnsToAdd: [string, string][] = [
      ["shop_name", "ALTER TABLE vendors ADD COLUMN shop_name text"],
      ["address", "ALTER TABLE vendors ADD COLUMN address text"],
      ["city", "ALTER TABLE vendors ADD COLUMN city text"],
      ["state", "ALTER TABLE vendors ADD COLUMN state text"],
      ["pincode", "ALTER TABLE vendors ADD COLUMN pincode text"],
      ["contact_person", "ALTER TABLE vendors ADD COLUMN contact_person text"],
      ["phone", "ALTER TABLE vendors ADD COLUMN phone text"],
      ["email", "ALTER TABLE vendors ADD COLUMN email text"],
      ["gstin", "ALTER TABLE vendors ADD COLUMN gstin text"],
      ["google_maps_url", "ALTER TABLE vendors ADD COLUMN google_maps_url text"],
    ];
    for (const [colName, alterSql] of columnsToAdd) {
      if (!cols.has(colName)) {
        try {
          await db.prepare(alterSql).run();
        } catch {}
      }
    }
  } catch {}
}

// ==========================================
// 1. VENDOR TYPES
// ==========================================
vendorRoutes.get("/api/vendor-types", async (context) => {
  context.header("Cache-Control", "private, no-store");
  const result = await context.env.DB.prepare(
    "SELECT id, name, code, description, is_active isActive FROM vendor_types WHERE is_active = 1 ORDER BY name ASC",
  ).all<any>();

  return context.json({
    items: (result.results ?? []).map((row) => ({
      ...row,
      isActive: Boolean(row.isActive),
    })),
  });
});

async function requireSelectableVendorType(db: D1Database, id: string, currentId?: string | null) {
  const type = await db.prepare("SELECT code, is_active AS isActive FROM vendor_types WHERE id = ?")
    .bind(id).first<{ code: string; isActive: number }>();
  if (!type || (!type.isActive && id !== currentId)) {
    throw new ApiError(422, "INVALID_VENDOR_TYPE", "Select an active vendor type.");
  }
  return type;
}

const vendorTypeName = z.string().trim().min(2).max(80);
const vendorTypeReferences = `v.vendor_type_id = vt.id OR (v.vendor_type_id IS NULL AND vt.id = COALESCE(
  (SELECT id FROM vendor_types WHERE code = TRIM(v.vendor_type) COLLATE NOCASE),
  (SELECT id FROM vendor_types WHERE TRIM(name) = TRIM(v.vendor_type) COLLATE NOCASE ORDER BY id LIMIT 1)
))`;

vendorRoutes.get("/api/admin/vendor-types", requirePermission("settings.manage"), async (context) => {
  const { results } = await context.env.DB.prepare(
    `SELECT vt.id, vt.name, vt.is_active AS isActive,
       (SELECT COUNT(*) FROM vendors v WHERE ${vendorTypeReferences}) AS vendorCount
     FROM vendor_types vt ORDER BY vt.name COLLATE NOCASE`,
  ).all<{ id: string; name: string; isActive: number; vendorCount: number }>();
  return context.json({ items: results.map(row => ({ ...row, isActive: Boolean(row.isActive) })) });
});

vendorRoutes.post("/api/admin/vendor-types", requirePermission("settings.manage"), async (context) => {
  const input = await parseJson(context, z.object({
    name: vendorTypeName,
    code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),
    description: z.string().trim().max(500).default(""),
  }));

  const id = crypto.randomUUID();
  const { name } = input;
  const code = input.code?.toUpperCase() ?? `VT_${id.replaceAll("-", "").toUpperCase()}`;
  const result = await context.env.DB.prepare(`
    INSERT INTO vendor_types (id, name, code, description, is_active) SELECT ?, ?, ?, ?, 1
    WHERE NOT EXISTS (SELECT 1 FROM vendor_types WHERE TRIM(name) = ? COLLATE NOCASE OR code = ? COLLATE NOCASE)
  `).bind(id, name, code, input.description, name, code).run();
  if (!result.meta.changes) throw new ApiError(409, "VENDOR_TYPE_EXISTS", "A vendor type with this name or code already exists");

  return context.json({
    id,
    name,
    code,
    description: input.description,
    isActive: true,
  }, 201);
});

vendorRoutes.patch("/api/admin/vendor-types/:id", requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const input = await parseJson(context, z.strictObject({
    name: vendorTypeName.optional(),
    isActive: z.boolean().optional(),
  }).refine(value => value.name !== undefined || value.isActive !== undefined, "Enter a vendor type name or status."));
  const db = context.env.DB;
  if (!await db.prepare("SELECT 1 FROM vendor_types WHERE id = ?").bind(id).first()) {
    throw new ApiError(404, "VENDOR_TYPE_NOT_FOUND", "Vendor type not found");
  }
  const results = await db.batch([
    // Keep name-based legacy associations intact when a type is renamed.
    db.prepare(`UPDATE vendors AS v SET vendor_type_id = ? WHERE v.vendor_type_id IS NULL AND ? IS NOT NULL
      AND EXISTS (SELECT 1 FROM vendor_types vt WHERE vt.id = ? AND (${vendorTypeReferences}))
      AND NOT EXISTS (SELECT 1 FROM vendor_types WHERE id <> ? AND TRIM(name) = ? COLLATE NOCASE)`)
      .bind(id, input.name ?? null, id, id, input.name ?? null),
    db.prepare(`UPDATE vendor_types SET name = COALESCE(?, name), is_active = COALESCE(?, is_active), updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND NOT EXISTS (SELECT 1 FROM vendor_types AS other WHERE other.id <> ? AND TRIM(other.name) = ? COLLATE NOCASE)`)
      .bind(input.name ?? null, input.isActive === undefined ? null : Number(input.isActive), id, id, input.name ?? null),
  ]);
  if (!results[1]?.meta.changes) throw new ApiError(409, "VENDOR_TYPE_EXISTS", "A vendor type with this name already exists");
  return context.json({ success: true });
});

// ==========================================
// 2. COMPANY-WIDE VENDORS (CENTRALIZED)
// ==========================================

// GET /api/vendors — company-wide active vendors for dropdowns/forms
vendorRoutes.get("/api/vendors", async (context) => {
  await ensureVendorSchema(context.env.DB);
  const activeOnly = context.req.query("activeOnly") !== "false";

  let query = `
    SELECT v.id, v.name, v.vendor_type vendorType, v.vendor_type_id vendorTypeId,
           v.description, v.shop_name shopName, v.address, v.city, v.state, v.pincode,
           v.contact_person contactPerson, v.phone, v.email, v.gstin, v.google_maps_url googleMapsUrl,
           v.is_active isActive, v.created_by createdBy,
           u.display_name creatorName, v.created_at createdAt, v.updated_at updatedAt
    FROM vendors v
    LEFT JOIN users u ON u.id = v.created_by
  `;

  if (activeOnly) {
    query += " WHERE v.is_active = 1";
  }

  query += " ORDER BY v.name COLLATE NOCASE ASC";

  const rows = await context.env.DB.prepare(query).all<any>();

  return context.json({
    items: (rows.results ?? []).map((r) => ({
      ...r,
      isActive: Boolean(r.isActive),
    })),
  });
});

// GET /api/vendors/records — vendor-linked material purchases for the Records tab.
vendorRoutes.get("/api/vendors/records", requirePermission("reports.read"), async (context) => {
  const user = context.get("user") as AuthUser;
  const scope = isAdministrativeRole(user.role)
    ? ""
    : ` AND (
        e.project_id IN (
          SELECT project_id FROM project_employee_assignments
          WHERE employee_id = ? AND removed_at IS NULL
        )
        OR (e.project_id IS NULL AND e.created_by = ?)
      )`;
  const scopeParams = isAdministrativeRole(user.role) ? [] : [user.employeeId, user.id];

  const rows = await context.env.DB.prepare(`
    SELECT e.id, e.project_id projectId,
           COALESCE(p.name, 'Company Expense') projectName,
           COALESCE(p.project_code, 'COMPANY') projectCode,
           e.account_id accountId, e.vendor_id vendorId, v.name vendorName,
           v.vendor_type vendorType, e.expense_date purchaseDate, e.description,
           e.amount_paise totalAmountPaise, e.amount_paid_paise amountPaidPaise,
           (e.amount_paise - e.amount_paid_paise) outstandingPaise,
           e.payment_status paymentStatus, e.reference,
           e.receipt_r2_key receiptR2Key, e.receipt_file_name receiptFileName,
           e.created_at createdAt, e.category, e.payment_method paymentMethod,
           e.payee_name payeeName, e.notes, e.expense_type expenseType,
           e.payment_type paymentType, e.expense_type_id expenseTypeId,
           COALESCE(et.name, e.category, '') expenseTypeName
    FROM expenses e
    JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN expense_types et ON et.id = e.expense_type_id
    WHERE e.corrected_by_id IS NULL
      AND (e.expense_type = 'MATERIAL' OR e.category IN ('MATERIAL', 'MATERIALS')
           OR EXISTS (SELECT 1 FROM employee_purchase_items i WHERE i.expense_id = e.id))
      ${scope}
    ORDER BY e.expense_date DESC, e.created_at DESC
  `).bind(...scopeParams).all<any>();

  const expenses = rows.results ?? [];
  const ids = expenses.map((row) => String(row.id));
  const itemsByExpense = new Map<string, any[]>();
  if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(",");
    const itemRows = await context.env.DB.prepare(`
      SELECT id, expense_id expenseId, material_id materialId, material_name materialName,
             quantity, unit, unit_price_paise unitPricePaise, total_paise totalPaise
      FROM employee_purchase_items
      WHERE expense_id IN (${placeholders})
      ORDER BY created_at ASC
    `).bind(...ids).all<any>();
    for (const item of itemRows.results ?? []) {
      const key = String(item.expenseId);
      const list = itemsByExpense.get(key) ?? [];
      list.push({ ...item, id: String(item.id), materialId: item.materialId ? String(item.materialId) : null });
      itemsByExpense.set(key, list);
    }
  }

  return context.json({
    items: expenses.map((row) => ({
      ...row,
      id: String(row.id),
      projectId: row.projectId ? String(row.projectId) : "",
      projectName: String(row.projectName || "Company Expense"),
      projectCode: String(row.projectCode || "COMPANY"),
      accountId: row.accountId ? String(row.accountId) : "",
      vendorId: String(row.vendorId),
      vendorName: String(row.vendorName || "Vendor"),
      amountPaise: Number(row.totalAmountPaise || 0),
      totalAmountPaise: Number(row.totalAmountPaise || 0),
      amountPaidPaise: Number(row.amountPaidPaise || 0),
      outstandingPaise: Number(row.outstandingPaise || 0),
      items: itemsByExpense.get(String(row.id)) ?? [],
      expenseType: (row.expenseType || "MATERIAL").toUpperCase(),
      paymentType: row.paymentType || "EXPENSE",
      paymentMethod: row.paymentMethod || "CASH",
    })),
  });
});

// GET /api/vendors/:vendorId — single vendor details
vendorRoutes.get("/api/vendors/:vendorId", async (context) => {
  const vendorId = context.req.param("vendorId");
  await ensureVendorSchema(context.env.DB);

  const vendor = await context.env.DB.prepare(`
    SELECT v.id, v.name, v.vendor_type vendorType, v.vendor_type_id vendorTypeId,
           v.description, v.shop_name shopName, v.address, v.city, v.state, v.pincode,
           v.contact_person contactPerson, v.phone, v.email, v.gstin, v.google_maps_url googleMapsUrl,
           v.is_active isActive, v.created_by createdBy,
           u.display_name creatorName, v.created_at createdAt, v.updated_at updatedAt
    FROM vendors v
    LEFT JOIN users u ON u.id = v.created_by
    WHERE v.id = ?
  `).bind(vendorId).first<any>();

  if (!vendor) {
    throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found");
  }

  const vendorData = {
    ...vendor,
    isActive: Boolean(vendor.isActive),
  };

  return context.json({
    vendor: vendorData,
    ...vendorData,
  });
});

// POST /api/vendors — create new vendor (Admin or Site Supervisor from site expenses)
vendorRoutes.post("/api/vendors", async (context) => {
  const user = context.get("user") as AuthUser;
  await ensureVendorSchema(context.env.DB);

  // Verify permission: Admin or Site Supervisor with site_expenses.create or vendors.create
  const canCreate =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("vendors.create") ||
    user.permissions.includes("site_expenses.create") ||
    user.permissions.includes("expenses.create");

  if (!canCreate) {
    throw new ApiError(403, "VENDOR_CREATE_FORBIDDEN", "You do not have permission to add vendors");
  }

  const input = await parseJson(context, vendorInputSchema);
  const name = input.name.trim();

  // Duplicate name check (case-insensitive)
  const existing = await context.env.DB.prepare(
    "SELECT id, name, is_active isActive FROM vendors WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
  ).bind(name).first<any>();

  if (existing) {
    throw new ApiError(
      409,
      "VENDOR_ALREADY_EXISTS",
      `A vendor named "${existing.name}" already exists`,
    );
  }

  const vendorId = crypto.randomUUID();
  const masterType = input.vendorTypeId ? await requireSelectableVendorType(context.env.DB, input.vendorTypeId) : undefined;
  const vendorType = masterType?.code ?? input.vendorType.trim();
  const gstinFormatted = input.gstin ? input.gstin.trim().toUpperCase() : null;

  await context.env.DB.batch([
    context.env.DB.prepare(
      `INSERT INTO vendors (
        id, name, vendor_type, vendor_type_id, description,
        shop_name, address, city, state, pincode,
        contact_person, phone, email, gstin, google_maps_url,
        is_active, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).bind(
      vendorId,
      name,
      vendorType,
      input.vendorTypeId ?? null,
      input.description ?? "",
      input.shopName ?? null,
      input.address ?? null,
      input.city ?? null,
      input.state ?? null,
      input.pincode ?? null,
      input.contactPerson ?? null,
      input.phone ?? null,
      input.email ?? null,
      gstinFormatted,
      input.googleMapsUrl ?? null,
      user.id,
    ),
    context.env.DB.prepare(
      `INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, notes)
       VALUES (?, ?, 'VENDOR_CREATED', 'VENDOR', ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      user.id,
      vendorId,
      `Created vendor ${name} (${vendorType})`,
    ),
  ]);

  const vendorObj = {
    id: vendorId,
    name,
    vendorType,
    vendorTypeId: input.vendorTypeId ?? null,
    description: input.description ?? "",
    shopName: input.shopName ?? null,
    address: input.address ?? null,
    city: input.city ?? null,
    state: input.state ?? null,
    pincode: input.pincode ?? null,
    contactPerson: input.contactPerson ?? null,
    phone: input.phone ?? null,
    email: input.email ?? null,
    gstin: gstinFormatted,
    googleMapsUrl: input.googleMapsUrl ?? null,
    isActive: true,
    createdBy: user.id,
  };

  return context.json(
    {
      ...vendorObj,
      vendor: vendorObj,
    },
    201,
  );
});

// GET /api/admin/vendors — Admin view with financial summary
vendorRoutes.get("/api/admin/vendors", requirePermission("reports.read"), async (context) => {
  await ensureVendorSchema(context.env.DB);
  const schema = await context.env.DB.prepare(`
    SELECT name FROM pragma_table_info('expenses') WHERE name IN ('payment_type', 'expense_type_id')
    UNION ALL SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'employee_purchase_items'
  `).all<{ name: string }>();
  const fields = new Set(schema.results?.map(row => row.name));
  const purchaseBill = vendorPurchaseBillPredicate(fields.has("payment_type"), fields.has("expense_type_id"), fields.has("employee_purchase_items"));
  const access = vendorPurchaseAccessScope(context.get("user"));
  const rows = await context.env.DB.prepare(`
    WITH purchase_bills AS (
      SELECT e.vendor_id, e.amount_paise, ${vendorBillPaidPaise} AS paidPaise, e.expense_date <= ? AS eligible
      FROM expenses e
      WHERE e.vendor_id IS NOT NULL AND e.corrected_by_id IS NULL AND ${purchaseBill} ${access.sql}
    ), purchase_totals AS (
      SELECT vendor_id, COUNT(*) AS purchaseCount,
        SUM(CASE WHEN eligible THEN amount_paise ELSE 0 END) AS totalBilledPaise,
        SUM(CASE WHEN eligible THEN paidPaise ELSE 0 END) AS totalPaidPaise,
        SUM(CASE WHEN eligible THEN MAX(amount_paise - paidPaise, 0) ELSE 0 END) AS outstandingPaise
      FROM purchase_bills GROUP BY vendor_id
    )
    SELECT v.id, v.name, v.vendor_type vendorType, v.vendor_type_id vendorTypeId,
           vt.name vendorTypeName,
           v.description, v.shop_name shopName, v.address, v.city, v.state, v.pincode,
           v.contact_person contactPerson, v.phone, v.email, v.gstin, v.google_maps_url googleMapsUrl,
           v.is_active isActive, v.created_by createdBy,
           u.display_name creatorName, v.created_at createdAt, v.updated_at updatedAt,
           COUNT(e.id) totalExpensesCount,
           COALESCE(pt.purchaseCount, 0) purchaseCount,
           COALESCE(pt.totalBilledPaise, 0) totalBilledPaise,
           COALESCE(pt.totalPaidPaise, 0) totalPaidPaise,
           COALESCE(pt.outstandingPaise, 0) outstandingPaise
    FROM vendors v
    LEFT JOIN users u ON u.id = v.created_by
    LEFT JOIN vendor_types vt ON vt.id = v.vendor_type_id
    LEFT JOIN purchase_totals pt ON pt.vendor_id = v.id
    LEFT JOIN expenses e ON e.vendor_id = v.id AND e.corrected_by_id IS NULL
    GROUP BY v.id
    ORDER BY v.name COLLATE NOCASE ASC
  `).bind(getKolkataTodayIso(), ...access.params).all<any>();

  return context.json({
    items: (rows.results ?? []).map((r) => ({
      ...r,
      isActive: Boolean(r.isActive),
      totalExpensesCount: Number(r.totalExpensesCount || 0),
      totalBilledPaise: Number(r.totalBilledPaise || 0),
      totalPaidPaise: Number(r.totalPaidPaise || 0),
      outstandingPaise: Number(r.outstandingPaise || 0),
    })),
  });
});

// PATCH /api/admin/vendors/:vendorId — Admin edit vendor
vendorRoutes.patch("/api/admin/vendors/:vendorId", requirePermission("settings.manage"), async (context) => {
  const vendorId = context.req.param("vendorId");
  const user = context.get("user") as AuthUser;
  await ensureVendorSchema(context.env.DB);
  const input = await parseJson(context, vendorUpdateSchema);

  const existing = await context.env.DB.prepare(
    "SELECT id, name, vendor_type_id AS vendorTypeId FROM vendors WHERE id = ?",
  ).bind(vendorId).first<{ id: string; name: string; vendorTypeId: string | null }>();

  if (!existing) {
    throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found");
  }

  if (input.name) {
    const duplicate = await context.env.DB.prepare(
      "SELECT id FROM vendors WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1",
    ).bind(input.name.trim(), vendorId).first();

    if (duplicate) {
      throw new ApiError(409, "VENDOR_NAME_CONFLICT", "Another vendor with this name already exists");
    }
  }

  const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
  const bindings: any[] = [];

  if (input.name !== undefined) {
    updates.push("name = ?");
    bindings.push(input.name.trim());
  }
  const masterType = input.vendorTypeId
    ? await requireSelectableVendorType(context.env.DB, input.vendorTypeId, existing.vendorTypeId)
    : undefined;
  if (input.vendorType !== undefined || masterType) {
    updates.push("vendor_type = ?");
    bindings.push(masterType?.code ?? input.vendorType?.trim());
  }
  if (input.vendorTypeId !== undefined) {
    updates.push("vendor_type_id = ?");
    bindings.push(input.vendorTypeId);
  }
  if (input.description !== undefined) {
    updates.push("description = ?");
    bindings.push(input.description ?? "");
  }
  if (input.shopName !== undefined) {
    updates.push("shop_name = ?");
    bindings.push(input.shopName);
  }
  if (input.address !== undefined) {
    updates.push("address = ?");
    bindings.push(input.address);
  }
  if (input.city !== undefined) {
    updates.push("city = ?");
    bindings.push(input.city);
  }
  if (input.state !== undefined) {
    updates.push("state = ?");
    bindings.push(input.state);
  }
  if (input.pincode !== undefined) {
    updates.push("pincode = ?");
    bindings.push(input.pincode);
  }
  if (input.contactPerson !== undefined) {
    updates.push("contact_person = ?");
    bindings.push(input.contactPerson);
  }
  if (input.phone !== undefined) {
    updates.push("phone = ?");
    bindings.push(input.phone);
  }
  if (input.email !== undefined) {
    updates.push("email = ?");
    bindings.push(input.email);
  }
  if (input.gstin !== undefined) {
    updates.push("gstin = ?");
    bindings.push(input.gstin ? input.gstin.trim().toUpperCase() : null);
  }
  if (input.googleMapsUrl !== undefined) {
    updates.push("google_maps_url = ?");
    bindings.push(input.googleMapsUrl);
  }
  if (input.isActive !== undefined) {
    updates.push("is_active = ?");
    bindings.push(input.isActive ? 1 : 0);
  }

  bindings.push(vendorId);

  await context.env.DB.prepare(
    `UPDATE vendors SET ${updates.join(", ")} WHERE id = ?`,
  ).bind(...bindings).run();

  await context.env.DB.prepare(
    `INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, notes)
     VALUES (?, ?, 'VENDOR_UPDATED', 'VENDOR', ?, ?)`,
  ).bind(crypto.randomUUID(), user.id, vendorId, `Updated vendor ${input.name || existing.name}`).run();

  const updated = await context.env.DB.prepare(`
    SELECT id, name, vendor_type vendorType, vendor_type_id vendorTypeId,
           description, shop_name shopName, address, city, state, pincode,
           contact_person contactPerson, phone, email, gstin, google_maps_url googleMapsUrl,
           is_active isActive, updated_at updatedAt
    FROM vendors WHERE id = ?
  `).bind(vendorId).first<any>();

  return context.json({
    ...updated,
    isActive: Boolean(updated.isActive),
  });
});

// PATCH /api/admin/vendors/:vendorId/status — Admin toggle active/inactive
vendorRoutes.patch("/api/admin/vendors/:vendorId/status", requirePermission("settings.manage"), async (context) => {
  const vendorId = context.req.param("vendorId");
  const user = context.get("user") as AuthUser;
  await ensureVendorSchema(context.env.DB);
  const input = await parseJson(context, vendorStatusSchema);

  const existing = await context.env.DB.prepare(
    "SELECT id, name FROM vendors WHERE id = ?",
  ).bind(vendorId).first<any>();

  if (!existing) {
    throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found");
  }

  await context.env.DB.batch([
    context.env.DB.prepare(
      "UPDATE vendors SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    ).bind(input.isActive ? 1 : 0, vendorId),
    context.env.DB.prepare(
      "INSERT INTO activity_logs (id, actor_id, action_type, target_type, target_id, notes) VALUES (?, ?, ?, 'VENDOR', ?, ?)",
    ).bind(
      crypto.randomUUID(),
      user.id,
      input.isActive ? "VENDOR_ACTIVATED" : "VENDOR_DEACTIVATED",
      vendorId,
      `Vendor ${existing.name} set to ${input.isActive ? "Active" : "Inactive"}`,
    ),
  ]);

  return context.json({ id: vendorId, isActive: input.isActive });
});

// GET /api/vendors/:vendorId/history — Vendor transaction history
vendorRoutes.get("/api/vendors/:vendorId/statement", async (context) => {
  const range = vendorStatementQuery.safeParse(context.req.query());
  if (!range.success) throw new ApiError(422, "INVALID_STATEMENT_RANGE", "Select a valid statement date range.");
  const result = await getVendorStatement(context.env.DB, context.get("user"), context.req.param("vendorId"), range.data);
  return context.json(result);
});

vendorRoutes.get("/api/vendors/:vendorId/history", async (context) => {
  const vendorId = context.req.param("vendorId");
  const user = context.get("user") as AuthUser;
  await ensureVendorSchema(context.env.DB);

  const vendor = await context.env.DB.prepare(`
    SELECT id, name, vendor_type vendorType, description,
           shop_name shopName, address, city, state, pincode,
           contact_person contactPerson, phone, email, gstin, google_maps_url googleMapsUrl,
           is_active isActive, created_at createdAt
    FROM vendors WHERE id = ?
  `).bind(vendorId).first<any>();

  if (!vendor) {
    throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found");
  }

  let projectFilter = "";
  const params: any[] = [vendorId];

  if (!isAdministrativeRole(user.role)) {
    if (user.role === "SITE_SUPERVISOR") {
      projectFilter = `
        AND e.project_id IN (
          SELECT project_id FROM project_employee_assignments
          WHERE employee_id = ? AND role = 'SITE_SUPERVISOR' AND removed_at IS NULL
        )
      `;
      params.push(user.employeeId);
    } else if (user.role === "CIVIL_ENGINEER") {
      projectFilter = `
        AND e.project_id IN (
          SELECT project_id FROM project_employee_assignments
          WHERE employee_id = ? AND role = 'CIVIL_ENGINEER' AND removed_at IS NULL
        )
      `;
      params.push(user.employeeId);
    } else {
      projectFilter = `
        AND e.project_id IN (
          SELECT project_id FROM project_employee_assignments
          WHERE employee_id = ? AND removed_at IS NULL
        )
      `;
      params.push(user.employeeId);
    }
  }

  const query = `
    SELECT e.id, e.project_id projectId, p.name projectName, p.project_code projectCode,
           e.description, e.category, e.expense_type_id expenseTypeId, et.name expenseTypeName,
           e.amount_paise amountPaise, e.amount_paid_paise amountPaidPaise,
           (e.amount_paise - e.amount_paid_paise) outstandingPaise,
           e.payment_status paymentStatus, e.settlement_type settlementType,
           e.expense_date expenseDate, e.receipt_file_name receiptFileName,
           e.reference, e.created_at createdAt
    FROM expenses e
    JOIN projects p ON p.id = e.project_id
    LEFT JOIN expense_types et ON et.id = e.expense_type_id
    WHERE e.vendor_id = ? AND e.corrected_by_id IS NULL ${projectFilter}
    ORDER BY e.expense_date DESC, e.created_at DESC
  `;

  const paymentsQuery = `
    SELECT vp.id, vp.expense_id expenseId, vp.project_id projectId, p.name projectName,
           vp.amount_paise amountPaise, vp.payment_date paymentDate, vp.payment_mode paymentMode,
           vp.reference, vp.notes, vp.receipt_file_name receiptFileName,
           u.display_name recordedByName, vp.created_at createdAt
    FROM vendor_payments vp
    JOIN projects p ON p.id = vp.project_id
    LEFT JOIN users u ON u.id = vp.recorded_by
    WHERE vp.vendor_id = ?
    ORDER BY vp.payment_date DESC, vp.created_at DESC
  `;

  const [expensesRes, paymentsRes] = await Promise.all([
    context.env.DB.prepare(query).bind(...params).all<any>(),
    context.env.DB.prepare(paymentsQuery).bind(vendorId).all<any>(),
  ]);

  const allPayments = paymentsRes.results ?? [];
  const items = (expensesRes.results ?? []).map((exp: any) => ({
    ...exp,
    payments: allPayments.filter((p: any) => p.expenseId === exp.id),
  }));
  const totalBilledPaise = items.reduce((acc, x) => acc + Number(x.amountPaise || 0), 0);
  const totalPaidPaise = items.reduce((acc, x) => acc + Number(x.amountPaidPaise || 0), 0);
  const outstandingPaise = items.reduce((acc, x) => acc + Number(x.outstandingPaise || 0), 0);

  return context.json({
    vendor: {
      ...vendor,
      isActive: Boolean(vendor.isActive),
    },
    summary: {
      totalBilledPaise,
      totalPaidPaise,
      outstandingPaise,
      transactionsCount: items.length,
    },
    transactions: items,
    items,
    payments: allPayments,
  });
});

// ==========================================
// 3. PROJECT VENDOR PAYABLES & SETTLEMENTS
// ==========================================

// GET /api/projects/:projectId/vendor-payables
vendorRoutes.get("/api/projects/:projectId/vendor-payables", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);

  const rows = await context.env.DB.prepare(`
    SELECT e.id, e.project_id projectId, e.vendor_id vendorId, v.name vendorName, v.vendor_type vendorType,
           e.description, e.category, e.expense_type_id expenseTypeId, et.name expenseTypeName,
           e.amount_paise amountPaise, e.amount_paid_paise amountPaidPaise,
           (e.amount_paise - e.amount_paid_paise) balanceDuePaise,
           (e.amount_paise - e.amount_paid_paise) outstandingPaise,
           e.payment_status paymentStatus, e.settlement_type settlementType,
           e.expense_date expenseDate, e.reference, e.receipt_file_name receiptFileName,
           e.created_at createdAt
    FROM expenses e
    JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN expense_types et ON et.id = e.expense_type_id
    WHERE e.project_id = ?
      AND e.corrected_by_id IS NULL
      AND e.payment_status IN ('UNPAID', 'PARTIALLY_PAID')
    ORDER BY e.expense_date ASC, e.created_at ASC
  `).bind(projectId).all<any>();

  return context.json({
    items: rows.results ?? [],
  });
});

// GET /api/projects/:projectId/vendor-payments
vendorRoutes.get("/api/projects/:projectId/vendor-payments", async (context) => {
  const projectId = context.req.param("projectId");
  await assertProjectAccess(context, projectId);

  const rows = await context.env.DB.prepare(`
    SELECT vp.id, vp.expense_id expenseId, vp.vendor_id vendorId, v.name vendorName,
           vp.project_id projectId, vp.source_account_id sourceAccountId, fa.name sourceAccountName,
           vp.amount_paise amountPaise, vp.payment_date paymentDate, vp.payment_mode paymentMode,
           vp.reference, vp.notes, vp.receipt_file_name receiptFileName,
           u.display_name recordedByName, vp.created_at createdAt,
           e.description expenseDescription
    FROM vendor_payments vp
    JOIN vendors v ON v.id = vp.vendor_id
    LEFT JOIN financial_accounts fa ON fa.id = vp.source_account_id
    JOIN expenses e ON e.id = vp.expense_id
    LEFT JOIN users u ON u.id = vp.recorded_by
    WHERE vp.project_id = ?
    ORDER BY vp.payment_date DESC, vp.created_at DESC
  `).bind(projectId).all<any>();

  return context.json({
    items: rows.results ?? [],
  });
});

// POST /api/projects/:projectId/vendor-payments and /api/vendors/vendor-payments
// Record a vendor settlement for either a project expense or a company-wide expense.
const handleVendorPayment = async (context: any, companyScope = false) => {
  const projectId = companyScope ? null : context.req.param("projectId");
  if (projectId) await assertProjectAccess(context, projectId);
  const user = context.get("user") as AuthUser;

  // Enforce permissions: Admin, Accounts, assigned Civil Engineer, or assigned Site Supervisor
  if (!canRecordVendorPayment(user)) {
    throw new ApiError(403, "PAYMENT_RECORDING_FORBIDDEN", "Only authorized financial users can record vendor payments");
  }

  if (user.role === "SITE_SUPERVISOR" && projectId) {
    const isAssigned = await context.env.DB.prepare(
      "SELECT 1 FROM project_employee_assignments a JOIN employees e ON e.id = a.employee_id WHERE a.project_id = ? AND e.user_id = ? AND a.role = 'SITE_SUPERVISOR' AND a.removed_at IS NULL LIMIT 1"
    ).bind(projectId, user.id).first();
    if (!isAssigned) {
      throw new ApiError(403, "PAYMENT_RECORDING_FORBIDDEN", "You can only record vendor payments for assigned projects");
    }
  }

  let input: any;
  let receiptFile: File | null = null;

  const contentType = context.req.header("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    const form = await context.req.formData();
    input = {
      expenseId: String(form.get("expenseId") || ""),
      sourceAccountId: form.get("sourceAccountId") ? String(form.get("sourceAccountId")) : null,
      fundingSource: String(form.get("fundingSource") || "FINANCIAL_ACCOUNT"),
      amountPaise: Number(form.get("amountPaise") || 0),
      paymentDate: String(form.get("paymentDate") || ""),
      paymentMode: String(form.get("paymentMode") || "BANK_TRANSFER"),
      reference: String(form.get("reference") || ""),
      notes: String(form.get("notes") || ""),
      idempotencyKey: String(form.get("idempotencyKey") || ""),
    };
    const file = form.get("receipt");
    if (file instanceof File && file.size > 0) {
      receiptFile = file;
    }
  } else {
    input = await parseJson(context, vendorPaymentSchema);
  }

  // Validate fields
  const parsed = vendorPaymentSchema.parse(input);

  // Validate expense exists and belongs to project
  const expense = await context.env.DB.prepare(`
    SELECT e.id, e.project_id projectId, e.vendor_id vendorId, e.amount_paise amountPaise,
           e.amount_paid_paise amountPaidPaise, ${vendorBillPaidPaise} recordedPaidPaise, e.description,
           e.expense_date expenseDate, e.created_by createdBy,
           v.name vendorName
    FROM expenses e
    JOIN vendors v ON v.id = e.vendor_id
    WHERE e.id = ? AND e.corrected_by_id IS NULL
      AND ${projectId ? "e.project_id = ?" : "e.project_id IS NULL"}
  `).bind(...(projectId ? [parsed.expenseId, projectId] : [parsed.expenseId])).first();

  if (!expense) {
    throw new ApiError(404, "EXPENSE_NOT_FOUND", "Payable expense not found on this project");
  }

  const companyBillOwner = companyVendorBillOwnerId(user);
  if (companyScope && companyBillOwner !== null && expense.createdBy !== companyBillOwner) {
    throw new ApiError(403, "PAYMENT_RECORDING_FORBIDDEN", "You can only settle company bills you recorded.");
  }

  const receipt = receiptFile ? { name: receiptFile.name, type: receiptFile.type, hash: await sha256(await receiptFile.arrayBuffer()) } : null;
  const requestHash = await sha256(JSON.stringify({ projectId, ...parsed, sourceAccountId: parsed.sourceAccountId ?? null, receipt }));
  const readReplay = async () => {
    const existing = await context.env.DB.prepare("SELECT operation, actor_id, request_hash FROM idempotency_records WHERE key = ?")
      .bind(parsed.idempotencyKey).first() as { operation: string; actor_id: string; request_hash: string } | null;
    if (!existing) return null;
    if (existing.operation === "VENDOR_PAYMENT" && existing.actor_id === user.id && existing.request_hash.startsWith("{")) {
      const stored = JSON.parse(existing.request_hash);
      if (stored.requestHash === requestHash) return stored.response;
    }
    throw new ApiError(409, "VENDOR_PAYMENT_KEY_CONFLICT", "This payment reference was already used.");
  };
  const replay = await readReplay();
  if (replay) return context.json(replay, 200);

  if (!vendorSettlementDate.safeParse(parsed.paymentDate).success) {
    throw new ApiError(422, "INVALID_PAYMENT_DATE", "Enter a valid payment date through today.");
  }
  if (parsed.paymentDate < expense.expenseDate) {
    throw new ApiError(422, "INVALID_PAYMENT_DATE", "Payment date cannot be earlier than the purchase date.");
  }

  try {
    const outstanding = Number(expense.amountPaise) - Number(expense.recordedPaidPaise);

    if (outstanding <= 0) {
      throw new ApiError(409, "EXPENSE_ALREADY_SETTLED", "This expense is already fully paid");
    }

    // Overpayment prevention
    if (parsed.amountPaise > outstanding) {
      throw new ApiError(
        422,
        "OVERPAYMENT_NOT_ALLOWED",
        `Payment amount of ${formatCurrencyInr(parsed.amountPaise)} exceeds outstanding balance of ${formatCurrencyInr(outstanding)}`,
      );
    }

    const expenseOnly = !(await getActivePlan(context)).features.includes("money_management");
    const walletMode = await operationalWalletMode(context.env.DB, context.env, user);
    if (!expenseOnly) requireOperationalWalletActor(user, walletMode.canonical);
    const commonWallet = !expenseOnly && walletMode.company;
    const custodyOnly = !expenseOnly && walletMode.common && !commonWallet;
    // Admin disbursements and personal reimbursements use distinct workflows.
    const fundingSource = expenseOnly ? "EXTERNAL" : commonWallet ? "FINANCIAL_ACCOUNT" : parsed.fundingSource;
    let sourceAccount: { id: string; project_id: string | null; holder_type: string; holder_employee_id: string | null; available_paise: number } | null;
    if (expenseOnly) {
      sourceAccount = null;
    } else if (commonWallet) {
      const wallet = await requireCompanyWalletFunds(context.env.DB, parsed.amountPaise);
      sourceAccount = { id: wallet.id, available_paise: wallet.availablePaise, project_id: null, holder_type: "COMPANY", holder_employee_id: null };
    } else if (custodyOnly && fundingSource === "FINANCIAL_ACCOUNT") {
      sourceAccount = await context.env.DB.prepare(`
        SELECT id, project_id, holder_type, holder_employee_id, available_paise FROM financial_accounts
        WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ? AND available_paise >= ?
        ORDER BY (id = ?) DESC, available_paise DESC, id LIMIT 1
      `).bind(user.employeeId ?? "", parsed.amountPaise, parsed.sourceAccountId ?? "").first();
      if (!sourceAccount) throw new ApiError(409, "INSUFFICIENT_FUNDS", "No eligible Employee Wallet account has sufficient available funds.");
    } else if (fundingSource === "SUPERVISOR_PERSONAL") {
      if (!projectId) {
        throw new ApiError(422, "FUNDING_SOURCE_INVALID", "Company expenses require a financial account payment source");
      }
      sourceAccount = await context.env.DB.prepare(
        "SELECT id, project_id, holder_type, holder_employee_id, available_paise FROM financial_accounts WHERE project_id = ? ORDER BY CASE WHEN holder_type='EMPLOYEE' THEN 1 ELSE 2 END LIMIT 1"
      ).bind(projectId).first();
    } else {
      if (!parsed.sourceAccountId) {
        throw new ApiError(422, "SOURCE_ACCOUNT_REQUIRED", "Source account ID is required for financial account payment");
      }
      sourceAccount = await context.env.DB.prepare(
        `SELECT id, project_id, holder_type, holder_employee_id, available_paise
         FROM financial_accounts WHERE id = ? AND id <> 'company-funds' ${projectId ? "AND project_id = ?" : ""}`,
      ).bind(...(projectId ? [parsed.sourceAccountId, projectId] : [parsed.sourceAccountId])).first();

      if (sourceAccount?.holder_type === "EMPLOYEE" && !isAdministrativeRole(user.role) &&
          user.role !== "ACCOUNTS" && sourceAccount.holder_employee_id !== user.employeeId) {
        throw new ApiError(403, "SOURCE_ACCOUNT_FORBIDDEN", "You can only disburse from your own account");
      }
    }
    if (!expenseOnly && !sourceAccount) throw new ApiError(422, "SOURCE_ACCOUNT_INVALID", "Payment source account not found");
    if (fundingSource === "FINANCIAL_ACCOUNT" && sourceAccount && sourceAccount.available_paise < parsed.amountPaise) {
      throw new ApiError(409, "INSUFFICIENT_FUNDS", "Source account has insufficient available balance");
    }

    let receiptR2Key: string | null = null;
    let receiptFileName: string | null = null;
    let receiptContentType: string | null = null;
    let receiptSizeBytes: number | null = null;

    const paymentId = crypto.randomUUID();

    if (receiptFile) {
      const scopeKey = projectId || "company";
      const prepared = await prepareR2Upload(context.env.IMAGES, receiptFile, `${scopeKey}/vendor-payments/${paymentId}`);
      receiptR2Key = prepared.r2Key;
      receiptFileName = prepared.fileName;
      receiptContentType = prepared.contentType;
      receiptSizeBytes = prepared.sizeBytes;

      await context.env.DOCUMENTS.put(receiptR2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
        customMetadata: { projectId: projectId || "company", ownerId: user.id },
      });
    }

    const newPaid = Number(expense.amountPaidPaise) + parsed.amountPaise;
    const newStatus = newPaid >= Number(expense.amountPaise) ? "PAID" : "PARTIALLY_PAID";

    const paymentResponse = {
      id: paymentId,
      expenseId: expense.id,
      vendorId: expense.vendorId,
      amountPaise: parsed.amountPaise,
      newPaidPaise: newPaid,
      outstandingPaise: Number(expense.amountPaise) - newPaid,
      paymentStatus: newStatus,
      expense: {
        id: expense.id,
        amountPaidPaise: newPaid,
        outstandingPaise: Number(expense.amountPaise) - newPaid,
        paymentStatus: newStatus,
      },
    };

    const batchStmts: any[] = [
      context.env.DB.prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'VENDOR_PAYMENT', ?, ?)",
      ).bind(parsed.idempotencyKey, user.id, JSON.stringify({ requestHash, response: paymentResponse })),
      // Update expense settlement status and paid amount
      context.env.DB.prepare(
        "UPDATE expenses SET amount_paid_paise = amount_paid_paise + ?, payment_status = ? WHERE id = ? AND corrected_by_id IS NULL AND (payment_status != 'PAID' OR amount_paid_paise > 0) AND amount_paid_paise = ? AND amount_paise - amount_paid_paise >= ? AND expense_date <= ?",
      ).bind(parsed.amountPaise, newStatus, expense.id, expense.amountPaidPaise, parsed.amountPaise, parsed.paymentDate),
      // Insert vendor payment record
      context.env.DB.prepare(`
        INSERT INTO vendor_payments (
          id, expense_id, vendor_id, project_id, source_account_id,
          funding_source, amount_paise, payment_date, payment_mode, reference, notes,
          receipt_r2_key, receipt_file_name, receipt_content_type, receipt_size_bytes,
          recorded_by, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, CASE WHEN changes() = 1 THEN ? END, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        paymentId,
        expense.id,
        expense.vendorId,
        expense.projectId,
        sourceAccount?.id ?? null,
        fundingSource,
        parsed.amountPaise,
        parsed.paymentDate,
        parsed.paymentMode,
        parsed.reference,
        parsed.notes,
        receiptR2Key,
        receiptFileName,
        receiptContentType,
        receiptSizeBytes,
        user.id,
        parsed.idempotencyKey,
      ),
    ];

    if (fundingSource === "SUPERVISOR_PERSONAL") {
      // Record supervisor reimbursement claim without debiting custody account
      const claimId = crypto.randomUUID();
      batchStmts.push(
        context.env.DB.prepare(`
          INSERT INTO reimbursement_claims (
            id, project_id, expense_id, requester_user_id, category, description,
            amount_paise, amount_reimbursed_paise, reimbursement_status, expense_date,
            status, receipt_r2_key, receipt_file_name, receipt_content_type, receipt_size_bytes,
            idempotency_key
          ) VALUES (?, ?, ?, ?, 'MATERIAL', ?, ?, 0, 'PENDING', ?, 'PENDING', ?, ?, ?, ?, ?)
        `).bind(
          claimId,
          projectId,
          expense.id,
          user.id,
          `Vendor payment to ${expense.vendorName}: ${expense.description}`,
          parsed.amountPaise,
          parsed.paymentDate,
          receiptR2Key || "vendor-payment-receipt",
          receiptFileName || "vendor-payment-receipt.txt",
          receiptContentType || "text/plain",
          receiptSizeBytes || 0,
          parsed.idempotencyKey + "-claim",
        )
      );
    } else if (sourceAccount) {
      // Deduct from source account
      batchStmts.push(
        context.env.DB.prepare(
          "UPDATE financial_accounts SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND available_paise >= ?",
        ).bind(parsed.amountPaise, sourceAccount.id, parsed.amountPaise),
        // Add ledger entry for actual disbursement (DEBIT)
        context.env.DB.prepare(`
          INSERT INTO ledger_entries (
            id, project_id, account_id, transaction_type, direction,
            amount_paise, reference_type, reference_id, description, created_by
          ) VALUES (?, ?, ?, 'VENDOR_PAYMENT', 'DEBIT', CASE WHEN changes() = 1 THEN ? END, 'VENDOR_PAYMENT', ?, ?, ?)
        `).bind(
          crypto.randomUUID(),
          expense.projectId,
          sourceAccount.id,
          parsed.amountPaise,
          paymentId,
          `Vendor payment to ${expense.vendorName}: ${expense.description}`,
          user.id,
        ),
      );
    }

    // Activity log
    batchStmts.push(
      context.env.DB.prepare(`
        INSERT INTO activity_logs (id, project_id, actor_id, action_type, target_type, target_id, notes)
        VALUES (?, ?, ?, 'VENDOR_PAYMENT_RECORDED', 'VENDOR_PAYMENT', ?, ?)
      `).bind(
        crypto.randomUUID(),
        projectId,
        user.id,
        paymentId,
        `Paid ${formatCurrencyInr(parsed.amountPaise)} to ${expense.vendorName} (${newStatus}, ${fundingSource})`,
      ),
    );

    try {
      await context.env.DB.batch(batchStmts);
    } catch (err: any) {
      if (receiptR2Key) {
        await context.env.DOCUMENTS.delete(receiptR2Key).catch(() => {});
      }
      throw new ApiError(
        409,
        "VENDOR_PAYMENT_CONFLICT",
        "Payment submission was retried or could not be processed",
      );
    }

    return context.json(paymentResponse, 201);
  } catch (error) {
    const replayed = await readReplay();
    if (replayed) return context.json(replayed, 200);
    throw error;
  }
};

vendorRoutes.post("/api/projects/:projectId/vendor-payments", (context) => handleVendorPayment(context));
vendorRoutes.post("/api/vendors/vendor-payments", (context) => handleVendorPayment(context, true));

vendorRoutes.use("/api/vendors/:vendorId/settlement", async (context, next) => {
  if (!canRecordVendorPayment(context.get("user"))) {
    throw new ApiError(403, "PAYMENT_RECORDING_FORBIDDEN", "Only authorized financial users can record vendor payments.");
  }
  const walletMode = await operationalWalletMode(context.env.DB, context.env, context.get("user"));
  if (!(await getActivePlan(context)).features.includes("money_management") || !walletMode.common) {
    throw new ApiError(409, "COMPANY_WALLET_UNAVAILABLE", "Vendor-wide settlement requires the Common Company Wallet. Individual bills can still be paid in Purchase.");
  }
  await next();
});

vendorRoutes.get("/api/vendors/:vendorId/settlement", async (context) => {
  const date = vendorSettlementDate.safeParse(context.req.query("paymentDate") ?? getKolkataTodayIso());
  if (!date.success) throw new ApiError(422, "INVALID_DATE", "Enter a valid payment date through today.");
  const { wallet, ...summary } = await getVendorSettlement(context.env.DB, context.get("user"), context.req.param("vendorId"), date.data);
  return context.json({ ...summary, availablePaise: wallet?.availablePaise ?? 0 });
});

vendorRoutes.post("/api/vendors/:vendorId/settlement", async (context) => {
  const input = await parseJson(context, vendorSettlementSchema);
  const result = await settleVendorPurchases(context.env.DB, context.get("user"), context.req.param("vendorId"), input);
  return context.json(result, result.idempotent ? 200 : 201);
});

// ==========================================
// VENDOR & VENDOR TYPE DELETION HANDLERS
// ==========================================

// Delete Vendor
vendorRoutes.delete("/api/vendors/:id", requireRole("SUPER_ADMIN"), async (context) => {
  const id = context.req.param("id");
  const vendor = await context.env.DB.prepare("SELECT id, name FROM vendors WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!vendor) throw new ApiError(404, "VENDOR_NOT_FOUND", "Vendor not found");

  const [payments, expenses, projects] = await Promise.all([
    context.env.DB.prepare("SELECT count(*) as c FROM vendor_payments WHERE vendor_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM expenses WHERE vendor_id = ?").bind(id).first<{ c: number }>(),
    context.env.DB.prepare("SELECT count(*) as c FROM projects WHERE vendor_id = ?").bind(id).first<{ c: number }>(),
  ]);

  const hasDeps = (payments?.c ?? 0) > 0 || (expenses?.c ?? 0) > 0 || (projects?.c ?? 0) > 0;
  if (hasDeps) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", `Cannot delete vendor "${vendor.name}": Vendor has associated purchase records, payments, or project assignments. Deactivate the vendor instead.`);
  }

  await context.env.DB.prepare("DELETE FROM vendors WHERE id = ?").bind(id).run();

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "VENDOR_DELETED",
    targetType: "VENDOR",
    targetId: id,
    context: { name: vendor.name },
  });

  return context.json({ success: true, message: `Vendor "${vendor.name}" deleted successfully` });
});

// Delete Vendor Type
vendorRoutes.delete("/api/admin/vendor-types/:id", requireRole("SUPER_ADMIN", "ADMIN", "OWNER"), requirePermission("settings.manage"), async (context) => {
  const id = context.req.param("id");
  const vendorType = await context.env.DB.prepare("SELECT id, name FROM vendor_types WHERE id = ?").bind(id).first<{ id: string; name: string }>();
  if (!vendorType) throw new ApiError(404, "VENDOR_TYPE_NOT_FOUND", "Vendor type not found");

  const result = await context.env.DB.prepare(`
    DELETE FROM vendor_types AS vt WHERE id = ?
      AND NOT EXISTS (SELECT 1 FROM vendors v WHERE ${vendorTypeReferences})
  `).bind(id).run();
  if (!result.meta.changes) {
    throw new ApiError(400, "CANNOT_DELETE_REFERENCED", "This vendor type is currently in use. Please deactivate it instead.");
  }

  await writeSecurityAudit(context, {
    actorId: context.get("user").id,
    action: "VENDOR_TYPE_DELETED",
    targetType: "VENDOR_TYPE",
    targetId: id,
    context: { name: vendorType.name },
  });

  return context.json({ success: true, message: `Vendor type "${vendorType.name}" deleted successfully` });
});
