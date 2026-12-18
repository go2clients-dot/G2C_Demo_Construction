import { Hono } from "hono";
import { ApiError } from "../lib/http";
import type { AppBindings, AuthUser } from "../types";

export const notificationRoutes = new Hono<AppBindings>();

// Require authentication for all notification routes
notificationRoutes.use("*", async (context, next) => {
  const user = context.get("user") as AuthUser | undefined;
  if (!user) {
    throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
  }
  await next();
});

// GET /api/notifications
// Retrieves notifications belonging to the logged-in user
notificationRoutes.get("/", async (context) => {
  const user = context.get("user") as AuthUser;
  const status = context.req.query("status") || "all";
  const limitParam = parseInt(context.req.query("limit") || "50", 10);
  const offsetParam = parseInt(context.req.query("offset") || "0", 10);
  const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 100) : 50;
  const offset = Number.isFinite(offsetParam) && offsetParam >= 0 ? offsetParam : 0;

  const visibleTypes = user.role === "CLIENT" ? " AND n.type <> 'DOCUMENT_CLIENT_APPROVAL_REQUIRED'" : "";
  let whereClause = "WHERE n.user_id = ?" + visibleTypes;
  const bindings: any[] = [user.id];

  if (status === "unread") {
    whereClause += " AND n.read_at IS NULL";
  } else if (status === "read") {
    whereClause += " AND n.read_at IS NOT NULL";
  }

  const [itemsRes, unreadRes, totalRes] = await Promise.all([
    context.env.DB.prepare(
      `SELECT
        n.id,
        n.user_id as userId,
        n.project_id as projectId,
        p.name as projectName,
        p.project_code as projectCode,
        n.type,
        n.title,
        n.message,
        n.target_path as targetPath,
        n.read_at as readAt,
        n.created_at as createdAt
       FROM notifications n
       LEFT JOIN projects p ON p.id = n.project_id
       ${whereClause}
       ORDER BY n.created_at DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<any>(),
    context.env.DB.prepare(
      `SELECT COUNT(*) as c
       FROM notifications n
       WHERE n.user_id = ? AND n.read_at IS NULL${visibleTypes}`,
    )
      .bind(user.id)
      .first<{ c: number }>(),
    context.env.DB.prepare(
      `SELECT COUNT(*) as c
       FROM notifications n
       WHERE n.user_id = ?${visibleTypes}`,
    )
      .bind(user.id)
      .first<{ c: number }>(),
  ]);

  return context.json({
    items: itemsRes.results ?? [],
    unreadCount: unreadRes?.c ?? 0,
    totalCount: totalRes?.c ?? 0,
  });
});

// POST /api/notifications/read-all
// Marks all unread notifications for the logged-in user as read
notificationRoutes.post("/read-all", async (context) => {
  const user = context.get("user") as AuthUser;

  const result = await context.env.DB.prepare(
    `UPDATE notifications
     SET read_at = CURRENT_TIMESTAMP
     WHERE user_id = ? AND read_at IS NULL`,
  )
    .bind(user.id)
    .run();

  return context.json({
    success: true,
    markedCount: result.meta?.changes ?? 0,
  });
});

// POST /api/notifications/:notificationId/read
// Marks a single notification as read (owned by the logged-in user)
notificationRoutes.post("/:notificationId/read", async (context) => {
  const user = context.get("user") as AuthUser;
  const notificationId = context.req.param("notificationId");

  await context.env.DB.prepare(
    `UPDATE notifications
     SET read_at = CURRENT_TIMESTAMP
     WHERE id = ? AND user_id = ? AND read_at IS NULL`,
  )
    .bind(notificationId, user.id)
    .run();

  return context.json({ success: true }, 200);
});

