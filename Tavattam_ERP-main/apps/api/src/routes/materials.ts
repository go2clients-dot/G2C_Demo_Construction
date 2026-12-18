import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  materialInputSchema,
  materialUpdateSchema,
  materialStatusSchema,
  type MaterialItem,
} from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings, AuthUser } from "../types";

export const materialRoutes = new Hono<AppBindings>();

export async function ensureMaterialsTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS materials (
           id text PRIMARY KEY NOT NULL,
           name text NOT NULL,
           unit text NOT NULL,
           description text DEFAULT '' NOT NULL,
           status text DEFAULT 'ACTIVE' NOT NULL,
           created_by text REFERENCES users(id),
           created_at text DEFAULT CURRENT_TIMESTAMP NOT NULL,
           updated_at text DEFAULT CURRENT_TIMESTAMP NOT NULL
         )`,
      )
      .run();
    await db
      .prepare(
        "CREATE UNIQUE INDEX IF NOT EXISTS materials_name_unique ON materials (LOWER(TRIM(name)))",
      )
      .run()
      .catch(() => {});
  } catch {
    // Table/index may already exist
  }
}

// 1. GET materials
const handleGetMaterials = async (context: Context<AppBindings>) => {
  const user = context.get("user") as AuthUser;
  if (user?.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients do not have access to the materials catalog");
  }

  await ensureMaterialsTable(context.env.DB);

  const activeOnly = context.req.query("activeOnly") === "true";

  let query = `
    SELECT id, name, unit, description, status,
           created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
    FROM materials
  `;

  if (activeOnly) {
    query += " WHERE status = 'ACTIVE'";
  }

  query += " ORDER BY name COLLATE NOCASE ASC";

  const rows = await context.env.DB.prepare(query).all<any>();

  const items: MaterialItem[] = (rows.results ?? []).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    unit: String(r.unit),
    description: String(r.description ?? ""),
    status: (r.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    createdBy: r.createdBy ? String(r.createdBy) : null,
    createdAt: String(r.createdAt),
    updatedAt: String(r.updatedAt),
  }));

  return context.json({ items });
};

// 2. POST create material
const handleCreateMaterial = async (context: Context<AppBindings>) => {
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("expenses.create") ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to add materials");
  }

  await ensureMaterialsTable(context.env.DB);

  const input = await parseJson(context, materialInputSchema);
  const name = input.name.trim();
  const unit = input.unit.trim();
  const description = (input.description ?? "").trim();

  // Duplicate name check (case-insensitive & trimmed)
  const existing = await context.env.DB.prepare(
    "SELECT id, name FROM materials WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
  )
    .bind(name)
    .first<any>();

  if (existing) {
    throw new ApiError(
      409,
      "MATERIAL_ALREADY_EXISTS",
      `A material named "${existing.name}" already exists`,
    );
  }

  const id = crypto.randomUUID();

  await context.env.DB.prepare(
    `INSERT INTO materials (id, name, unit, description, status, created_by)
     VALUES (?, ?, ?, ?, 'ACTIVE', ?)`,
  )
    .bind(id, name, unit, description, user.id)
    .run();

  const created: MaterialItem = {
    id,
    name,
    unit,
    description,
    status: "ACTIVE",
    createdBy: user.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  return context.json(created, 201);
};

// 3. PATCH update material
const handleUpdateMaterial = async (context: Context<AppBindings>) => {
  const materialId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to edit materials");
  }

  await ensureMaterialsTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name, unit, description, status FROM materials WHERE id = ? LIMIT 1",
  )
    .bind(materialId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "MATERIAL_NOT_FOUND", "Material not found");
  }

  const input = await parseJson(context, materialUpdateSchema);
  const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
  const bindings: any[] = [];

  if (input.name !== undefined) {
    const newName = input.name.trim();
    if (newName.toLowerCase() !== String(existing.name).toLowerCase()) {
      const duplicate = await context.env.DB.prepare(
        "SELECT id, name FROM materials WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1",
      )
        .bind(newName, materialId)
        .first<any>();

      if (duplicate) {
        throw new ApiError(
          409,
          "MATERIAL_ALREADY_EXISTS",
          `A material named "${duplicate.name}" already exists`,
        );
      }
    }
    updates.push("name = ?");
    bindings.push(newName);
  }

  if (input.unit !== undefined) {
    updates.push("unit = ?");
    bindings.push(input.unit.trim());
  }

  if (input.description !== undefined) {
    updates.push("description = ?");
    bindings.push(input.description.trim());
  }

  if (input.status !== undefined) {
    updates.push("status = ?");
    bindings.push(input.status);
  }

  bindings.push(materialId);

  await context.env.DB.prepare(
    `UPDATE materials SET ${updates.join(", ")} WHERE id = ?`,
  )
    .bind(...bindings)
    .run();

  const updated = await context.env.DB.prepare(
    `SELECT id, name, unit, description, status,
            created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
     FROM materials WHERE id = ?`,
  )
    .bind(materialId)
    .first<any>();

  return context.json({
    id: String(updated.id),
    name: String(updated.name),
    unit: String(updated.unit),
    description: String(updated.description ?? ""),
    status: (updated.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    createdBy: updated.createdBy ? String(updated.createdBy) : null,
    createdAt: String(updated.createdAt),
    updatedAt: String(updated.updatedAt),
  });
};

// 4. PATCH toggle status
const handleToggleStatus = async (context: Context<AppBindings>) => {
  const materialId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to change material status");
  }

  await ensureMaterialsTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name, status FROM materials WHERE id = ? LIMIT 1",
  )
    .bind(materialId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "MATERIAL_NOT_FOUND", "Material not found");
  }

  const body = await parseJson(
    context,
    z.object({
      status: materialStatusSchema.optional(),
      isActive: z.boolean().optional(),
    }),
  );

  let newStatus: "ACTIVE" | "INACTIVE";
  if (body.status !== undefined) {
    newStatus = body.status;
  } else if (body.isActive !== undefined) {
    newStatus = body.isActive ? "ACTIVE" : "INACTIVE";
  } else {
    newStatus = existing.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
  }

  await context.env.DB.prepare(
    "UPDATE materials SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(newStatus, materialId)
    .run();

  const updated = await context.env.DB.prepare(
    `SELECT id, name, unit, description, status,
            created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
     FROM materials WHERE id = ?`,
  )
    .bind(materialId)
    .first<any>();

  return context.json({
    id: String(updated.id),
    name: String(updated.name),
    unit: String(updated.unit),
    description: String(updated.description ?? ""),
    status: (updated.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    createdBy: updated.createdBy ? String(updated.createdBy) : null,
    createdAt: String(updated.createdAt),
    updatedAt: String(updated.updatedAt),
  });
};

// 5. DELETE material when it has never been used by a purchase.
const handleDeleteMaterial = async (context: Context<AppBindings>) => {
  const materialId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete materials");
  }

  await ensureMaterialsTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name FROM materials WHERE id = ? LIMIT 1",
  ).bind(materialId).first<{ id: string; name: string }>();

  if (!existing) {
    throw new ApiError(404, "MATERIAL_NOT_FOUND", "Material not found");
  }

  const linkedPurchase = await context.env.DB.prepare(
    "SELECT 1 FROM employee_purchase_items WHERE material_id = ? LIMIT 1",
  ).bind(materialId).first();

  if (linkedPurchase) {
    throw new ApiError(
      409,
      "MATERIAL_IN_USE",
      "This material cannot be deleted because it is linked to an existing purchase",
    );
  }

  await context.env.DB.prepare("DELETE FROM materials WHERE id = ?").bind(materialId).run();
  return context.json({ success: true, message: `Material "${existing.name}" deleted successfully` });
};

// Register route handlers under /api/materials and alias /api/api/materials
for (const basePath of ["/api/materials", "/api/api/materials"]) {
  materialRoutes.get(basePath, handleGetMaterials);
  materialRoutes.post(basePath, handleCreateMaterial);
  materialRoutes.patch(`${basePath}/:id`, handleUpdateMaterial);
  materialRoutes.put(`${basePath}/:id`, handleUpdateMaterial);
  materialRoutes.patch(`${basePath}/:id/status`, handleToggleStatus);
  materialRoutes.delete(`${basePath}/:id`, handleDeleteMaterial);
}
