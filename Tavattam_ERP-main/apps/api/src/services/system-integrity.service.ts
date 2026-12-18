/** Installation capability checks. These do not gate ordinary requests. */
export async function hasResetSchema(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='erp_reset_jobs'").first());
}
export async function hasPlanChangeSchema(db: D1Database) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='erp_plan_change_jobs'").first());
}
