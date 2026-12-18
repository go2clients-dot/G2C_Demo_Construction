import { applyD1Migrations, env, type D1Migration } from "cloudflare:test";
import { expect, it } from "vitest";
import app from "../index";
import { hashPassword } from "../lib/crypto";
import { PLAN_TOKENS } from "../services/plan-validator.service";
import type { Env } from "../types";

it("stores an eligible mobile route once in D1 using cookies and CSRF from normal login", async () => {
  const bindings = env as unknown as Env & { RESET_FIXTURE_MIGRATIONS: D1Migration[] };
  const db = bindings.DB;
  await applyD1Migrations(db, bindings.RESET_FIXTURE_MIGRATIONS);
  const localEnv = { ...bindings, ENVIRONMENT: "development", SESSION_PEPPER: "local-tracking-worker-fixture", GOOGLE_ROADS_API_KEY: undefined };
  const password = "Disposable-tracking-fixture!";
  const employeeId = "tracked-employee";
  const loginEmail = "tracking-worker@example.invalid";
  await db.batch([
    db.prepare('INSERT INTO "Plan"(plan_token) VALUES (?)').bind(PLAN_TOKENS.BUSINESS),
    db.prepare("INSERT INTO users(id,email,password_hash,role,display_name,must_change_password) VALUES ('tracking-user',?,?,'EMPLOYEE','Tracking fixture',0)")
      .bind(loginEmail, await hashPassword(password)),
    db.prepare(`INSERT INTO employees(id,user_id,employee_code,full_name,email,contact_number,designation,joining_date)
      VALUES (?,'tracking-user','TRACK','Tracking fixture',?,'','Engineer','2025-01-01')`).bind(employeeId, loginEmail),
    db.prepare(`INSERT INTO employee_tracking_settings(id,mobile_enabled,eligible_employee_ids,daily_cutoff_time)
      VALUES ('default',1,?,'00:00') ON CONFLICT(id) DO UPDATE SET mobile_enabled=1,
      eligible_employee_ids=excluded.eligible_employee_ids, daily_cutoff_time=excluded.daily_cutoff_time`).bind(JSON.stringify([employeeId])),
    db.prepare(`INSERT INTO attendance_settings(id,attendance_mode,verification_mode) VALUES ('default','AUTOMATED','ANYWHERE')
      ON CONFLICT(id) DO UPDATE SET attendance_mode=excluded.attendance_mode, verification_mode=excluded.verification_mode`),
  ]);
  const post = (path: string, payload: object, headers?: Record<string, string>) => app.request(`/api${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload),
  }, localEnv);
  const login = await post("/auth/login", { email: loginEmail, password, portal: "EMPLOYEE" });
  expect(login.status).toBe(200);
  const { csrfToken } = await login.json<{ csrfToken: string }>();
  const headers = { Cookie: login.headers.get("Set-Cookie")!.split(";")[0]!, "X-CSRF-Token": csrfToken };
  const punch = await post("/employee-attendance/check-in", { latitude: 13.08, longitude: 80.27, accuracy: 10 }, headers);
  expect(punch.status, punch.status === 200 ? undefined : await punch.clone().text()).toBe(200);
  const { attendance, trackingEligible } = await punch.json<{ attendance: { id: string }; trackingEligible: boolean }>();
  expect(trackingEligible).toBe(true);
  async function authorize() {
    const response = await post("/employee-tracking/mobile/authorize", { attendanceId: attendance.id, adaptive: true }, headers);
    expect(response.status).toBe(200);
    return (await response.json<{ grant: { sessionId: string; permit: string; allowedFrom: number } }>()).grant;
  }
  const grant = await authorize();
  const retry = await authorize();
  expect(retry.sessionId).toBe(grant.sessionId);
  const payload = { points: [{ latitude: 13.08, longitude: 80.27, accuracyMeters: 10, capturedAt: grant.allowedFrom }] };
  const sync = () => post("/mobile/employee-tracking/sync", payload, { Authorization: `Bearer ${grant.permit}` });
  expect(await (await sync()).json()).toMatchObject({ active: true, stored: 1 });
  expect(await (await sync()).json()).toMatchObject({ active: true, stored: 0 });
  expect(await db.prepare("SELECT COUNT(*) AS total FROM employee_tracking_sessions WHERE employee_id=?").bind(employeeId).first("total")).toBe(1);
  expect(await db.prepare("SELECT COUNT(*) AS total FROM employee_tracking_points WHERE session_id=?").bind(grant.sessionId).first("total")).toBe(1);
  const roads = await post(`/employee-tracking/sessions/${grant.sessionId}/roads?scope=self`,
    { recordedAt: [0, 1, 2].map((i) => new Date(grant.allowedFrom + i * 1000).toISOString()) }, headers);
  expect(roads.status).toBe(200);
  expect(await roads.json()).toEqual({ available: false, result: null });
  expect((await post("/auth/logout", {}, headers)).status).toBe(204);
  expect((await sync()).status).toBe(401);
}, 15_000);
