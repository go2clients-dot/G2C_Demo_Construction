import { formatCurrencyInr } from "@tavattam/shared";
import { sha256 } from "./crypto";

export interface CreateNotificationInput {
  userId: string;
  projectId?: string | null;
  type: string;
  title: string;
  message: string;
  targetPath?: string | null;
  dedupeKey?: string | null;
}

/**
 * Creates a single notification in the notifications table.
 * If dedupeKey is provided, generates a deterministic ID to avoid duplicate notifications on retries.
 */
export async function createNotification(
  db: any,
  input: CreateNotificationInput,
): Promise<string | null> {
  if (!input.userId) return null;

  try {
    let id: string;
    if (input.dedupeKey) {
      const hash = await sha256(`${input.userId}:${input.dedupeKey}`);
      id = `notif_${hash.slice(0, 24)}`;
    } else {
      id = `notif_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    }

    await db
      .prepare(
        `INSERT OR IGNORE INTO notifications (
          id, user_id, project_id, type, title, message, target_path, read_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP)`,
      )
      .bind(
        id,
        input.userId,
        input.projectId ?? null,
        input.type,
        input.title.trim(),
        input.message.trim(),
        input.targetPath ?? null,
      )
      .run();

    return id;
  } catch (err: any) {
    console.warn("Failed to create notification:", err?.message || err);
    return null;
  }
}

/**
 * Creates multiple notifications in a single batch.
 */
export async function createNotifications(
  db: any,
  inputs: CreateNotificationInput[],
): Promise<number> {
  if (!inputs || inputs.length === 0) return 0;

  try {
    const validInputs = inputs.filter((i) => Boolean(i.userId));
    if (validInputs.length === 0) return 0;

    const statements: any[] = [];
    for (const input of validInputs) {
      let id: string;
      if (input.dedupeKey) {
        const hash = await sha256(`${input.userId}:${input.dedupeKey}`);
        id = `notif_${hash.slice(0, 24)}`;
      } else {
        id = `notif_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
      }

      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO notifications (
              id, user_id, project_id, type, title, message, target_path, read_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, CURRENT_TIMESTAMP)`,
          )
          .bind(
            id,
            input.userId,
            input.projectId ?? null,
            input.type,
            input.title.trim(),
            input.message.trim(),
            input.targetPath ?? null,
          ),
      );
    }

    if (statements.length > 0) {
      await db.batch(statements);
    }
    return statements.length;
  } catch (err: any) {
    console.warn("Failed to batch create notifications:", err?.message || err);
    return 0;
  }
}

/**
 * Helper to resolve user IDs of all clients assigned to a project.
 */
export async function getProjectClientUserIds(
  db: any,
  projectId: string,
): Promise<string[]> {
  try {
    const rows: any = await db
      .prepare(
        `SELECT DISTINCT u.id as userId
         FROM project_clients pc
         JOIN clients c ON c.id = pc.client_id
         JOIN users u ON u.id = c.user_id
         WHERE pc.project_id = ? AND u.id IS NOT NULL AND u.is_active = 1`,
      )
      .bind(projectId)
      .all();

    return (rows.results ?? []).map((r: any) => r.userId as string);
  } catch (err) {
    return [];
  }
}

/**
 * Helper to resolve user IDs of administrative users (SUPER_ADMIN, ADMIN).
 */
export async function getAdminUserIds(db: any): Promise<string[]> {
  try {
    const rows: any = await db
      .prepare(
        `SELECT id as userId
         FROM users
         WHERE role IN ('SUPER_ADMIN', 'ADMIN') AND is_active = 1`,
      )
      .all();

    return (rows.results ?? []).map((r: any) => r.userId as string);
  } catch (err) {
    return [];
  }
}

/**
 * Helper to resolve user IDs of employees assigned to a project (excluding actor if provided).
 */
export async function getProjectAssignedUserIds(
  db: any,
  projectId: string,
  filterRoles?: string[],
): Promise<string[]> {
  try {
    let query = `
      SELECT DISTINCT e.user_id as userId
      FROM project_employee_assignments pea
      JOIN employees e ON e.id = pea.employee_id
      WHERE pea.project_id = ? AND pea.removed_at IS NULL AND e.user_id IS NOT NULL
    `;
    const bindings: any[] = [projectId];

    if (filterRoles && filterRoles.length > 0) {
      query += ` AND pea.role IN (${filterRoles.map(() => "?").join(",")})`;
      bindings.push(...filterRoles);
    }

    const rows: any = await db.prepare(query).bind(...bindings).all();
    return (rows.results ?? []).map((r: any) => r.userId as string);
  } catch (err) {
    return [];
  }
}

/**
 * Helper to resolve user ID for an employee.
 */
export async function getEmployeeUserId(
  db: any,
  employeeId: string,
): Promise<string | null> {
  try {
    const row: any = await db
      .prepare("SELECT user_id as userId FROM employees WHERE id = ?")
      .bind(employeeId)
      .first();
    return row?.userId ?? null;
  } catch {
    return null;
  }
}

/**
 * Helper to resolve user IDs for a list of employee IDs.
 */
export async function getEmployeeUserIds(
  db: any,
  employeeIds: string[],
): Promise<string[]> {
  if (!employeeIds || employeeIds.length === 0) return [];
  try {
    const placeholders = employeeIds.map(() => "?").join(",");
    const rows: any = await db
      .prepare(
        `SELECT DISTINCT user_id as userId
         FROM employees
         WHERE id IN (${placeholders}) AND user_id IS NOT NULL`,
      )
      .bind(...employeeIds)
      .all();

    return (rows.results ?? []).map((r: any) => r.userId as string);
  } catch {
    return [];
  }
}
