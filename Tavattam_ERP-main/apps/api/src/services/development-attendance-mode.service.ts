import { employeeAttendanceModes, type EmployeeAttendanceMode, type PlanFeature } from "@tavattam/shared";
import { z } from "zod";
import type { Env } from "../types";

// Store the override separately from company verification settings and historical mode.
const settingId = "development-attendance-mode";
const automatedFeatures: readonly PlanFeature[] = ["employee_attendance_automation", "my_attendance", "employee_tracking", "payroll_management"];
export const developmentAttendanceModeSchema = z.object({ mode: z.enum(employeeAttendanceModes) });

export function allowsDevelopmentAttendanceMode(env: Pick<Partial<Env>, "ENVIRONMENT" | "DEV_EMPLOYEE_ATTENDANCE_OVERRIDE">) {
  return env.ENVIRONMENT === "development" && env.DEV_EMPLOYEE_ATTENDANCE_OVERRIDE === "true";
}

export async function readDevelopmentAttendanceMode(db: D1Database): Promise<EmployeeAttendanceMode> {
  const saved = await db.prepare("SELECT attendance_mode FROM attendance_settings WHERE id = ?")
    .bind(settingId).first<EmployeeAttendanceMode>("attendance_mode").catch((error) => {
      if (/no such (?:table: attendance_settings|column: attendance_mode)/i.test(String(error))) return null;
      throw error;
    });
  return saved ?? "AUTOMATED";
}

export async function saveDevelopmentAttendanceMode(db: D1Database, mode: EmployeeAttendanceMode, userId: string) {
  await db.prepare(`INSERT INTO attendance_settings (id, attendance_mode, updated_by) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET attendance_mode = excluded.attendance_mode,
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP`).bind(settingId, mode, userId).run();
}

export function developmentAttendanceFeatures(features: readonly PlanFeature[], mode: EmployeeAttendanceMode) {
  return [...new Set([
    ...features.filter((feature) => !automatedFeatures.includes(feature)),
    "employee_attendance" as const,
    ...(mode === "AUTOMATED" ? automatedFeatures : []),
  ])];
}
