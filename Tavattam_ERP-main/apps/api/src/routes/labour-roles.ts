import { Hono, type Context } from "hono";
import { z } from "zod";
import {
  labourRoleInputSchema,
  labourRoleUpdateSchema,
  labourRoleStatusSchema,
  type LabourRoleItem,
} from "@tavattam/shared";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import type { AppBindings, AuthUser } from "../types";

export const labourRoleRoutes = new Hono<AppBindings>();

export async function ensureLabourRolesTable(db: D1Database): Promise<void> {
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS labour_roles (
           id text PRIMARY KEY NOT NULL,
           name text NOT NULL,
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
        "CREATE UNIQUE INDEX IF NOT EXISTS labour_roles_name_unique ON labour_roles (LOWER(TRIM(name)))",
      )
      .run()
      .catch(() => {});
    await db
      .prepare("CREATE INDEX IF NOT EXISTS labour_roles_status_idx ON labour_roles (status)")
      .run()
      .catch(() => {});
    await db
      .prepare("ALTER TABLE labours ADD COLUMN role_id text REFERENCES labour_roles(id)")
      .run()
      .catch(() => {});
    await db
      .prepare("CREATE INDEX IF NOT EXISTS labours_role_idx ON labours (role_id)")
      .run()
      .catch(() => {});
  } catch {
    // Non-blocking if table or column already exists
  }
}

// 1. GET /api/labour-roles - List all labour roles
const handleGetLabourRoles = async (context: Context<AppBindings>) => {
  const user = context.get("user") as AuthUser;
  if (user?.role === "CLIENT") {
    throw new ApiError(403, "FORBIDDEN", "Clients do not have access to labour roles");
  }

  await ensureLabourRolesTable(context.env.DB);

  const activeOnly = context.req.query("activeOnly") === "true";
  const search = context.req.query("search")?.trim().toLowerCase();

  let query = `
    SELECT lr.id, lr.name, lr.description, lr.status,
           lr.created_by AS createdBy, lr.created_at AS createdAt, lr.updated_at AS updatedAt,
           COUNT(l.id) AS labourerCount
    FROM labour_roles lr
    LEFT JOIN labours l ON l.role_id = lr.id
  `;

  const whereClauses: string[] = [];
  const bindings: any[] = [];

  if (activeOnly) {
    whereClauses.push("lr.status = 'ACTIVE'");
  }

  if (search) {
    whereClauses.push("(LOWER(lr.name) LIKE ? OR LOWER(lr.description) LIKE ?)");
    bindings.push(`%${search}%`, `%${search}%`);
  }

  if (whereClauses.length > 0) {
    query += " WHERE " + whereClauses.join(" AND ");
  }

  query += " GROUP BY lr.id ORDER BY lr.name COLLATE NOCASE ASC";

  const rows = await context.env.DB.prepare(query).bind(...bindings).all<any>();

  const items: LabourRoleItem[] = (rows.results ?? []).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ""),
    status: (r.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    labourerCount: Number(r.labourerCount ?? 0),
    createdBy: r.createdBy ? String(r.createdBy) : null,
    createdAt: String(r.createdAt),
    updatedAt: String(r.updatedAt),
  }));

  return context.json({ items });
};

// 2. POST /api/labour-roles - Create labour role
const handleCreateLabourRole = async (context: Context<AppBindings>) => {
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.role === "SITE_SUPERVISOR" ||
    user.permissions.includes("labours.manage") ||
    user.permissions.includes("labours.read") ||
    user.permissions.includes("attendance.manage") ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to create labour roles");
  }

  await ensureLabourRolesTable(context.env.DB);

  const input = await parseJson(context, labourRoleInputSchema);
  const name = input.name.trim();
  const description = (input.description ?? "").trim();

  // Case-insensitive duplicate verification
  const duplicate = await context.env.DB.prepare(
    "SELECT id, name FROM labour_roles WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1",
  )
    .bind(name)
    .first<any>();

  if (duplicate) {
    throw new ApiError(409, "ROLE_EXISTS", `A labour role with the name "${duplicate.name}" already exists.`);
  }

  const roleId = crypto.randomUUID();

  await context.env.DB.prepare(
    `INSERT INTO labour_roles (id, name, description, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 'ACTIVE', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
  )
    .bind(roleId, name, description, user.id)
    .run();

  const created: LabourRoleItem = {
    id: roleId,
    name,
    description,
    status: "ACTIVE",
    labourerCount: 0,
    createdBy: user.id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  return context.json({ item: created, role: created }, 201);
};

// 3. PATCH /api/labour-roles/:id - Update labour role
const handleUpdateLabourRole = async (context: Context<AppBindings>) => {
  const roleId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("labours.manage") ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to update labour roles");
  }

  await ensureLabourRolesTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name, description, status FROM labour_roles WHERE id = ? LIMIT 1",
  )
    .bind(roleId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "ROLE_NOT_FOUND", "Labour role not found");
  }

  const input = await parseJson(context, labourRoleUpdateSchema);

  const updates: string[] = ["updated_at = CURRENT_TIMESTAMP"];
  const bindings: any[] = [];

  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (trimmed.toLowerCase() !== existing.name.trim().toLowerCase()) {
      const duplicate = await context.env.DB.prepare(
        "SELECT id, name FROM labour_roles WHERE LOWER(TRIM(name)) = LOWER(TRIM(?)) AND id != ? LIMIT 1",
      )
        .bind(trimmed, roleId)
        .first<any>();

      if (duplicate) {
        throw new ApiError(409, "ROLE_EXISTS", `A labour role with the name "${duplicate.name}" already exists.`);
      }
    }
    updates.push("name = ?");
    bindings.push(trimmed);
  }

  if (input.description !== undefined) {
    updates.push("description = ?");
    bindings.push(input.description.trim());
  }

  if (input.status !== undefined) {
    updates.push("status = ?");
    bindings.push(input.status);
  }

  bindings.push(roleId);

  await context.env.DB.prepare(
    `UPDATE labour_roles SET ${updates.join(", ")} WHERE id = ?`,
  )
    .bind(...bindings)
    .run();

  const updated = await context.env.DB.prepare(
    `SELECT lr.id, lr.name, lr.description, lr.status,
            lr.created_by AS createdBy, lr.created_at AS createdAt, lr.updated_at AS updatedAt,
            COUNT(l.id) AS labourerCount
     FROM labour_roles lr
     LEFT JOIN labours l ON l.role_id = lr.id
     WHERE lr.id = ?
     GROUP BY lr.id`,
  )
    .bind(roleId)
    .first<any>();

  const item: LabourRoleItem = {
    id: String(updated.id),
    name: String(updated.name),
    description: String(updated.description ?? ""),
    status: (updated.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    labourerCount: Number(updated.labourerCount ?? 0),
    createdBy: updated.createdBy ? String(updated.createdBy) : null,
    createdAt: String(updated.createdAt),
    updatedAt: String(updated.updatedAt),
  };

  return context.json({ item, role: item });
};

// 4. PATCH /api/labour-roles/:id/status - Toggle or set role status
const handleToggleStatus = async (context: Context<AppBindings>) => {
  const roleId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("labours.manage") ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to change labour role status");
  }

  await ensureLabourRolesTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name, status FROM labour_roles WHERE id = ? LIMIT 1",
  )
    .bind(roleId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "ROLE_NOT_FOUND", "Labour role not found");
  }

  const body = await parseJson(
    context,
    z.object({
      status: labourRoleStatusSchema.optional(),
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
    "UPDATE labour_roles SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  )
    .bind(newStatus, roleId)
    .run();

  const updated = await context.env.DB.prepare(
    `SELECT lr.id, lr.name, lr.description, lr.status,
            lr.created_by AS createdBy, lr.created_at AS createdAt, lr.updated_at AS updatedAt,
            COUNT(l.id) AS labourerCount
     FROM labour_roles lr
     LEFT JOIN labours l ON l.role_id = lr.id
     WHERE lr.id = ?
     GROUP BY lr.id`,
  )
    .bind(roleId)
    .first<any>();

  const item: LabourRoleItem = {
    id: String(updated.id),
    name: String(updated.name),
    description: String(updated.description ?? ""),
    status: (updated.status as "ACTIVE" | "INACTIVE") || "ACTIVE",
    labourerCount: Number(updated.labourerCount ?? 0),
    createdBy: updated.createdBy ? String(updated.createdBy) : null,
    createdAt: String(updated.createdAt),
    updatedAt: String(updated.updatedAt),
  };

  return context.json({ item, role: item });
};

// 5. DELETE /api/labour-roles/:id - Delete labour role (prevented if assigned to labourers)
const handleDeleteLabourRole = async (context: Context<AppBindings>) => {
  const roleId = context.req.param("id");
  const user = context.get("user") as AuthUser;

  const canManage =
    isAdministrativeRole(user.role) ||
    user.permissions.includes("labours.manage") ||
    user.permissions.includes("settings.manage");

  if (!canManage) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete labour roles");
  }

  await ensureLabourRolesTable(context.env.DB);

  const existing = await context.env.DB.prepare(
    "SELECT id, name FROM labour_roles WHERE id = ? LIMIT 1",
  )
    .bind(roleId)
    .first<any>();

  if (!existing) {
    throw new ApiError(404, "ROLE_NOT_FOUND", "Labour role not found");
  }

  // Prevent permanent deletion if assigned to existing labourers
  const inUse = await context.env.DB.prepare(
    "SELECT COUNT(*) AS c FROM labours WHERE role_id = ?",
  )
    .bind(roleId)
    .first<{ c: number }>();

  if (inUse && inUse.c > 0) {
    throw new ApiError(
      400,
      "CANNOT_DELETE_REFERENCED",
      `Cannot delete labour role "${existing.name}": Currently assigned to ${inUse.c} labourer(s). Deactivate the role instead.`,
    );
  }

  await context.env.DB.prepare("DELETE FROM labour_roles WHERE id = ?")
    .bind(roleId)
    .run();

  return context.json({ success: true, message: `Labour role "${existing.name}" deleted successfully` });
};

// Register routes under /api/labour-roles and alias /api/api/labour-roles
for (const basePath of ["/api/labour-roles", "/api/api/labour-roles"]) {
  labourRoleRoutes.get(basePath, handleGetLabourRoles);
  labourRoleRoutes.post(basePath, handleCreateLabourRole);
  labourRoleRoutes.patch(`${basePath}/:id`, handleUpdateLabourRole);
  labourRoleRoutes.put(`${basePath}/:id`, handleUpdateLabourRole);
  labourRoleRoutes.patch(`${basePath}/:id/status`, handleToggleStatus);
  labourRoleRoutes.delete(`${basePath}/:id`, handleDeleteLabourRole);
}
