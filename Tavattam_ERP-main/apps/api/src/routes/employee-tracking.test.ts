import { requestFixtureLogin, requireFixtureStatus } from "./auth-test-fixtures";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import app from "../index";
import { hashPassword, sha256 } from "../lib/crypto";
import { cleanupEmployeeTracking } from "../services/employee-tracking.service";
import { getLiveEmployeeTracking } from "../services/employee-live-tracking.service";
import { PLAN_TOKENS } from "../services/plan-validator.service";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function createMockD1() {
  const db = new DatabaseSync(":memory:");
  const directory = resolve(process.cwd(), "packages/database/migrations");
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(resolve(directory, file), "utf8").split("--> statement-breakpoint")) {
      // The existing chain contains compatibility DDL for several earlier schema variants.
      if (statement.trim()) try { db.exec(statement); } catch (error) {
        if (/^006[23]/.test(file)) throw error;
      }
    }
  }

  return {
    raw: db,
    prepare(query: string) {
      return {
        _query: query,
        _bindings: [] as any[],
        bind(...values: any[]) {
          const s = Object.create(this);
          s._bindings = values.map((v: any) =>
            typeof v === "boolean" ? (v ? 1 : 0) : v,
          );
          return s;
        },
        async first<T = any>(colName?: string): Promise<T | null> {
          const stmt = db.prepare(this._query);
          const row = stmt.get(...this._bindings) as any;
          if (!row) return null;
          if (colName) return row[colName] ?? null;
          return row as T;
        },
        async all<T = any>(): Promise<{ results: T[] }> {
          const stmt = db.prepare(this._query);
          const results = stmt.all(...this._bindings) as T[];
          return { results };
        },
        async run(): Promise<{ success: boolean; meta: { changes: number } }> {
          const stmt = db.prepare(this._query);
          const res = stmt.run(...this._bindings);
          return { success: true, meta: { changes: Number(res.changes ?? 0) } };
        },
      };
    },
    async batch(statements: any[]) {
      db.exec("BEGIN TRANSACTION;");
      try {
        const results = [];
        for (const s of statements) {
          const stmt = db.prepare(s._query);
          if (s._query === "SELECT changes() AS stored") {
            results.push({ success: true, results: stmt.all(...s._bindings), meta: { changes: 0 } });
            continue;
          }
          const res = stmt.run(...s._bindings);
          results.push({
            success: true,
            meta: { changes: Number(res.changes ?? 0) },
          });
        }
        db.exec("COMMIT;");
        return results;
      } catch (err) {
        db.exec("ROLLBACK;");
        throw err;
      }
    },
    async exec(query: string) {
      db.exec(query);
      return { count: 1, duration: 0 };
    },
  };
}

function createTestEnv() {
  const mockDb = createMockD1();
  return {
    DB: mockDb as unknown as D1Database & { raw: DatabaseSync },
    SESSION_PEPPER: "unit-test-session-pepper",
    ENVIRONMENT: "development",
    WEB_ORIGIN: "http://localhost:5173",
    BOOTSTRAP_ADMIN_EMAIL: "admin@local.test",
    BOOTSTRAP_ADMIN_PASSWORD: "Admin-Bootstrap-2026!",
  };
}

function parseCookie(cookieHeader: string | null): string {
  if (!cookieHeader) return "";
  const match = cookieHeader.match(/tavattam_session=([^;]+)/);
  return match ? match[1]! : "";
}

async function loginAdmin(env: any) {
  await requireFixtureStatus(await app.request(
    "http://localhost/api/auth/bootstrap",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      }),
    },
    env,
  ), 201, "bootstrap");

  env.DB.raw.exec(
    "UPDATE users SET must_change_password = 0 WHERE email = 'admin@local.test'",
  );

  const res = await requestFixtureLogin(app, env, {
        email: "admin@local.test",
        password: "Admin-Bootstrap-2026!",
      });

  const cookie = parseCookie(res.headers.get("Set-Cookie"));
  const json = (await res.json()) as { csrfToken: string };
  return { cookie, csrfToken: json.csrfToken };
}

async function seedUserAndEmployee(
  env: any,
  empId: string,
  userId: string,
  email: string,
  role: string,
  fullName: string,
  code: string,
) {
  const hash = await sha256("password123");
  env.DB.raw.exec(`
    INSERT INTO users (id, email, password_hash, role, display_name, is_active, must_change_password)
    VALUES ('${userId}', '${email}', '${hash}', '${role}', '${fullName}', 1, 0);
    INSERT INTO employees (id, employee_code, user_id, full_name, email, contact_number, designation, salary_paise, joining_date, employment_status)
    VALUES ('${empId}', '${code}', '${userId}', '${fullName}', '${email}', '9876543210', 'Site Staff', 3000000, '2025-01-01', 'ACTIVE');
  `);

  const token = `tok_${userId}`;
  const csrf = `csrf_${userId}`;
  const sessionHash = await sha256(`${token}:${env.SESSION_PEPPER}`);
  env.DB.raw.exec(`
    INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
    VALUES ('sess_${userId}', '${userId}', '${sessionHash}', '${csrf}', CURRENT_TIMESTAMP, '2099-01-01 00:00:00');
  `);

  return {
    token,
    csrf,
    headers: {
      Cookie: `tavattam_session=${token}`,
      "X-CSRF-Token": csrf,
      "Content-Type": "application/json",
    },
  };
}

const attendance = "/api/employee-attendance";
const tracking = "/api/employee-tracking";
const sync = "/api/mobile/employee-tracking/sync";
const shiftStart = Date.parse("2026-10-31T16:30:00.000Z");
const day = "2026-10-31";
const punchGps = { latitude: 13.08, longitude: 80.27, accuracy: 18 };
const point = (capturedAt: number) => ({ capturedAt, latitude: 13.08, longitude: 80.27, accuracyMeters: 18 });

type Grant = { sessionId: string; attendanceId: string; permit: string; allowedFrom: number; expiresAt: number };
const data = async <T = any>(response: Promise<Response> | Response) => (await response).json() as Promise<T>;

async function setup(plan: "BUSINESS" | "STANDARD" | "BASIC" = "BUSINESS") {
  vi.useFakeTimers();
  vi.setSystemTime(shiftStart);
  const env = createTestEnv();
  env.DB.raw.exec(`DELETE FROM "Plan"; INSERT INTO "Plan"(plan_token) VALUES ('${PLAN_TOKENS[plan]}');
    INSERT INTO shifts(id, name, code, start_time, end_time, is_overnight)
      VALUES ('track-night', 'Night', 'TRACK-NIGHT', '22:00', '06:00', 1);`);
  const admin = await loginAdmin(env);
  const employee = await seedUserAndEmployee(env, "employee", "test-user", "work@example.test", "EMPLOYEE", "Field Worker", "EMP01");
  const other = await seedUserAndEmployee(env, "other", "other-user", "other@example.test", "EMPLOYEE", "Other Worker", "EMP02");
  env.DB.raw.exec("UPDATE employees SET assigned_shift_id = 'track-night'");
  const adminHeaders = { Cookie: `tavattam_session=${admin.cookie}`, "X-CSRF-Token": admin.csrfToken, "Content-Type": "application/json" };
  function request(path: string, headers: HeadersInit, payload?: object, method = "POST") {
    return app.request(`http://localhost${path}`, {
      headers, method: payload ? method : "GET", body: payload ? JSON.stringify(payload) : undefined,
    }, env);
  }
  const settings = (values: object = {}) => request(`${attendance}/settings`, adminHeaders, {
    backgroundTracking: { enabled: true, employeeIds: ["employee"], intervalSeconds: 60, retentionDays: 7, ...values },
  }, "PUT");
  const verification = (attendanceMode = "AUTOMATED") =>
    request(`${attendance}/settings`, adminHeaders, { attendanceMode, verificationMode: "ANYWHERE" }, "PUT");
  const authorize = (headers: HeadersInit = employee.headers) =>
    request(`${tracking}/mobile/authorize`, headers, {});
  const submit = (permit: string, points: ReturnType<typeof point>[] = [], interruption?: string, heartbeatAt?: number) =>
    request(sync, { Authorization: `Bearer ${permit}`, "Content-Type": "application/json" }, { points, interruption, heartbeatAt });
  async function checkIn(headers: HeadersInit = employee.headers) {
    const response = await request(`${attendance}/check-in`, headers, punchGps);
    expect(response.status).toBe(200);
    return (await data(response)).attendance.id as string;
  }
  return { env, request, adminHeaders, employee, other, settings, verification, authorize, submit, checkIn };
}

describe("Business mobile employee tracking", () => {
  it("matches consecutive recorded points before the active tail and falls back when Roads is unavailable", async () => {
    const s = await setup();
    expect((await s.settings()).status).toBe(200);
    expect((await s.verification()).status).toBe(200);
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    const fixes = [0, 1, 2, 3].map((i) => ({ ...point(shiftStart + (i + 1) * 10_000), latitude: 13.08 + i * 0.001, accuracyMeters: 8 }));
    vi.setSystemTime(shiftStart + 45_000);
    expect(await data(s.submit(grant.permit, fixes))).toMatchObject({ stored: 4 });
    const recordedAt = fixes.map((fix) => new Date(fix.capturedAt).toISOString());
    const path = `${tracking}/sessions/${grant.sessionId}/roads`;
    const key = "fixture-roads-server-credential";
    Object.assign(s.env, { GOOGLE_ROADS_API_KEY: key });
    const match = { snappedPoints: fixes.map(({ latitude, longitude }, originalIndex) => ({ originalIndex, location: { latitude, longitude }, placeId: "discard" })) };
    const upstream = vi.fn(async () => Response.json(match));
    vi.stubGlobal("fetch", upstream);
    expect(await data(s.request(path, s.adminHeaders, { recordedAt }))).toEqual({ available: true, result: null });
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({ snappedPoints: match.snappedPoints.slice(0, 3) }));
    expect(await data(s.request(path, s.adminHeaders, { recordedAt: recordedAt.slice(0, 3) })))
      .toMatchObject({ available: true, result: { snappedPoints: match.snappedPoints.slice(0, 3).map(({ originalIndex, location }) => ({ originalIndex, location })) } });
    upstream.mockClear();
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    expect((await s.request(`${path}?scope=self`, s.other.headers, { recordedAt })).status).toBe(404);
    expect((await s.request(path, s.employee.headers, { recordedAt })).status).toBe(403);
    expect((await s.request(path, { ...s.adminHeaders, "X-CSRF-Token": "invalid" }, { recordedAt })).status).toBe(403);
    expect(await data(s.request(path, s.adminHeaders, { recordedAt: [recordedAt[0], recordedAt[2], recordedAt[3]] })))
      .toEqual({ available: true, result: null });
    expect(upstream).not.toHaveBeenCalled();

    const first = await data(s.request(`${path}?scope=self`, s.employee.headers, { recordedAt }));
    expect(first).toEqual({ available: true, result: { snappedPoints: match.snappedPoints.map(({ originalIndex, location }) => ({ originalIndex, location })) } });
    expect(await data(s.request(path, s.adminHeaders, { recordedAt }))).toEqual(first);
    expect(upstream).toHaveBeenCalledTimes(1);
    const [upstreamUrl, upstreamOptions] = upstream.mock.calls[0] as unknown as [URL, RequestInit];
    expect(upstreamUrl.hostname).toBe("roads.googleapis.com");
    expect(upstreamUrl.searchParams.get("key")).toBe(key);
    expect(upstreamOptions).toMatchObject({ redirect: "manual" });
    expect(new Headers(upstreamOptions.headers).has("X-Goog-Api-Key")).toBe(false);
    expect(JSON.stringify(first)).not.toContain(key);

    Object.assign(s.env, { GOOGLE_ROADS_API_KEY: "fixture-roads-denied" });
    upstream.mockResolvedValueOnce(Response.json({ error: { status: "PERMISSION_DENIED" } }, { status: 403 }));
    expect(await data(s.request(path, s.adminHeaders, { recordedAt }))).toEqual({ available: true, result: null });
    expect(await data(s.request(path, s.adminHeaders, { recordedAt: recordedAt.slice(0, 3) }))).toEqual({ available: true, result: null });
    expect(upstream).toHaveBeenCalledTimes(2);

    s.env.DB.raw.prepare("UPDATE employee_tracking_points SET is_gap_start=1 WHERE session_id=? AND recorded_at=?")
      .run(grant.sessionId, recordedAt[1]!);
    expect(await data(s.request(path, s.adminHeaders, { recordedAt }))).toEqual({ available: true, result: null });
    expect(upstream).toHaveBeenCalledTimes(2);
  });
  it("authorizes an eligible punch with the normal login response and stores exactly one route per work session", async () => {
    const s = await setup();
    expect((await s.settings()).status).toBe(200);
    expect((await s.verification()).status).toBe(200);
    s.env.DB.raw.prepare("UPDATE users SET password_hash=? WHERE id='test-user'").run(await hashPassword("fixture-password-123"));
    const login = await requestFixtureLogin(app, s.env, { email: "work@example.test", password: "fixture-password-123", portal: "EMPLOYEE" });
    const { csrfToken, user } = await data(login);
    expect(user.role).toBe("EMPLOYEE");
    const headers = { Cookie: `tavattam_session=${parseCookie(login.headers.get("Set-Cookie"))}`,
      "X-CSRF-Token": csrfToken, "Content-Type": "application/json" };
    const punch = await data(s.request(`${attendance}/check-in`, headers, punchGps));
    expect(punch.trackingEligible).toBe(true);
    const authorize = (resume = false) => data<{ grant: Grant | null }>(s.request(`${tracking}/mobile/authorize`, headers,
      { attendanceId: punch.attendance.id, adaptive: true, resume }));
    expect(await authorize(true)).toEqual({ grant: null });
    const [first, second] = await Promise.all([authorize(), authorize()]);
    expect(first.grant).toMatchObject({ attendanceId: punch.attendance.id });
    expect(second.grant?.sessionId).toBe(first.grant?.sessionId);
    expect((await authorize(true)).grant?.sessionId).toBe(first.grant?.sessionId);
    vi.setSystemTime(shiftStart + 20_000);
    const captured = [point(shiftStart + 10_000)];
    expect(await data(s.submit(first.grant!.permit, captured))).toMatchObject({ active: true, stored: 1 });
    expect(await data(s.submit(second.grant!.permit, captured))).toMatchObject({ active: true, stored: 0 });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS count FROM employee_tracking_sessions").get()).toMatchObject({ count: 1 });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS count FROM employee_tracking_points").get()).toMatchObject({ count: 1 });
  });
  it("defaults to disabled even with previous browser tracking settings and blocks alternative capture paths", async () => {
    const s = await setup();
    s.env.DB.raw.exec("INSERT INTO employee_tracking_settings(id, is_enabled) VALUES ('default', 1)");
    expect(await data(s.request(`${attendance}/settings`, s.adminHeaders))).toMatchObject({ backgroundTracking: { enabled: false, employeeIds: [] } });
    expect(await data(s.request(`${attendance}/settings`, s.employee.headers))).not.toHaveProperty("backgroundTracking");
    expect((await s.request(`${attendance}/settings`, s.employee.headers, { backgroundTracking: {} }, "PUT")).status).toBe(403);
    expect((await s.settings({ intervalSeconds: 1 })).status).toBe(422);
    expect((await s.settings({ employeeIds: ["unknown"] })).status).toBe(422);
    expect((await s.verification()).status).toBe(200);
    await s.checkIn();
    expect(await data(s.authorize())).toEqual({ grant: null });
    expect((await s.request(`${tracking}/points`, s.employee.headers, { points: [point(shiftStart)] })).status).toBe(403);
    expect(await data(s.request(`${tracking}/sessions/active`, s.employee.headers))).toMatchObject({ hasActiveSession: false });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_sessions").get()).toMatchObject({ n: 0 });
  });

  it.each(["STANDARD", "BASIC"] as const)("denies settings and mobile authorization on %s", async (plan) => {
    const s = await setup(plan);
    expect((await s.settings()).status).toBe(403);
    expect((await s.authorize()).status).toBe(403);
  });

  it("requires an eligible open Automated self punch", async () => {
    const s = await setup();
    expect((await s.settings()).status).toBe(200);
    await s.checkIn();
    s.env.DB.raw.exec("UPDATE employee_attendance_records SET check_in_mode = 'MANUAL'");
    expect(await data(s.authorize())).toEqual({ grant: null });
    expect((await s.verification()).status).toBe(200);
    expect(await data(s.authorize())).toEqual({ grant: null });
    await s.checkIn(s.other.headers);
    expect(await data(s.authorize(s.other.headers))).toEqual({ grant: null });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_sessions").get()).toMatchObject({ n: 0 });
  });

  it("syncs distinct points inside the original capture window after checkout and protects ownership", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    expect(await data(s.authorize())).toEqual({ grant: null });
    const attendanceId = await s.checkIn();
    const [{ grant }, replay] = await Promise.all([data<{ grant: Grant }>(s.authorize()), data(s.authorize())]);
    expect(grant).toMatchObject({ attendanceId, allowedFrom: shiftStart, expiresAt: shiftStart + 180_000 });
    expect(replay).toMatchObject({ grant: { sessionId: grant.sessionId } });
    expect((await s.submit(grant.permit + "invalid")).status).toBe(401);
    expect((await s.request("/api/auth/me", { Authorization: `Bearer ${grant.permit}` })).status).toBe(401);

    vi.setSystemTime(shiftStart + 90_000);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    vi.setSystemTime(shiftStart + 240_000);
    const samples = [point(shiftStart - 1_000), point(shiftStart + 10_000), { ...point(shiftStart + 70_000), latitude: 13.081 },
      point(shiftStart + 91_000), point(shiftStart + 240_001)];
    const attempts = await Promise.all([data(s.submit(grant.permit, samples)), data(s.submit(grant.permit, samples))]);
    expect(attempts.map((result) => result.stored).sort()).toEqual([0, 2]);
    expect(attempts[0].active).toBe(false);
    expect(attempts[0].grant).toBeNull();
    const result = await data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders));
    expect(result.points).toHaveLength(2);
    expect(result.points[0]).toMatchObject({
      latitude: 13.08, longitude: 80.27, accuracyMeters: 18,
      recordedAt: new Date(shiftStart + 10_000).toISOString(), receivedAt: new Date(shiftStart + 240_000).toISOString(),
    });
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}`, s.employee.headers)).status).toBe(403);
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.other.headers)).status).toBe(403);
  });

  it("keeps stationary tracking fresh, records reliable movement and exposes the final fix after checkout", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    const update = (values: object) => s.request(`${attendance}/settings`, s.adminHeaders, { backgroundTracking: values }, "PUT");
    expect((await update({ enabled: true, trackingDistanceMeters: 24 })).status).toBe(422);
    expect(await data(update({ enabled: true, trackingDistanceMeters: 50, retentionDays: 30 }))).toMatchObject({
      backgroundTracking: { employeeIds: ["employee"], intervalSeconds: 60, trackingDistanceMeters: 50, retentionDays: 30 },
    });
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    const live = () => data(s.request(`${tracking}/live`, s.adminHeaders));
    const history = () => data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders));
    vi.setSystemTime(shiftStart + 20_000);
    const start = point(shiftStart + 10_000);
    expect(await data(s.submit(grant.permit, [start]))).toMatchObject({ stored: 1 });

    vi.setSystemTime(shiftStart + 165_000);
    const stationary = await data(s.submit(grant.permit, [{ ...point(shiftStart + 150_000), latitude: 13.08004 }], undefined, shiftStart + 164_000));
    expect(stationary).toMatchObject({ stored: 0, active: true });
    expect(await live()).toMatchObject({ items: [{ status: "ACTIVE", latestFix: { latitude: 13.08004 },
      lastHeartbeatAt: new Date(shiftStart + 164_000).toISOString() }] });
    expect(await history()).toMatchObject({ points: [expect.any(Object)], latestFix: { latitude: 13.08004 } });

    vi.setSystemTime(shiftStart + 210_000);
    const renewed = stationary.grant as Grant;
    const moved = { ...point(shiftStart + 180_000), latitude: 13.08065, accuracyMeters: 10 };
    const final = { ...point(shiftStart + 205_000), latitude: 13.08092, accuracyMeters: 10 };
    expect(await data(s.submit(renewed.permit, [moved, { ...point(shiftStart + 185_000), latitude: 14 },
      { ...point(shiftStart + 195_000), accuracyMeters: 140 }, final]))).toMatchObject({ stored: 1 });
    expect((await history()).points.map((fix: { latitude: number }) => fix.latitude)).toEqual([start.latitude, moved.latitude]);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    expect((await history()).points.map((fix: { latitude: number }) => fix.latitude)).toEqual([start.latitude, moved.latitude]);
    expect(await history()).toMatchObject({ latestFix: { latitude: final.latitude } });
    expect(await data(update({ enabled: false }))).toMatchObject({ backgroundTracking: { enabled: false, employeeIds: ["employee"], retentionDays: 30 } });
  });

  it("retains adaptive turns and measured stops within the signed window, preserving recovery gaps", async () => {
    const s = await setup();
    await s.verification();
    await s.settings({ intervalSeconds: 300, trackingDistanceMeters: 100 });
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.request(`${tracking}/mobile/authorize`, s.employee.headers, { attendanceId, adaptive: true }));
    expect(grant).toMatchObject({ adaptive: true, intervalSeconds: 60, captureIntervalSeconds: 1 });
    const from = shiftStart;
    const first = { ...point(from + 5_000), accuracyMeters: 6 };
    const move = { ...first, latitude: 13.0803, capturedAt: from + 10_000, vehicleEvidence: true };
    const turn = { ...move, longitude: 80.2703, capturedAt: from + 15_000 };
    const drift = { ...turn, latitude: 13.08033, capturedAt: from + 20_000 };
    const jump = { ...turn, latitude: 13.2, capturedAt: from + 25_000 };
    const inaccurate = { ...turn, accuracyMeters: 60, latitude: 13.081, capturedAt: from + 30_000 };
    const stop = { ...turn, capturedAt: from + 60_000, stationaryEvidence: true };
    const sameBucket = { ...stop, capturedAt: from + 65_000 };
    vi.setSystemTime(from + 100_000);
    const synced = await data(s.submit(grant.permit, [first, move, turn, drift, jump, inaccurate, stop, sameBucket]));
    expect(synced).toMatchObject({ active: true, stored: 4, grant: { adaptive: true } });
    expect(await data(s.submit(grant.permit, [first, move, turn, stop]))).toMatchObject({ stored: 0 });
    const live = () => data(s.request(`${tracking}/live`, s.adminHeaders));
    expect(await live()).toMatchObject({ items: [{ reportingIntervalSeconds: 60, status: "ACTIVE" }] });
    expect(await data(s.request(`${tracking}/sessions?employeeId=employee&date=${day}`, s.adminHeaders)))
      .toMatchObject({ intervalSeconds: 300, sessions: [{ id: grant.sessionId, adaptiveSampling: true, reportingIntervalSeconds: 60 }] });

    vi.setSystemTime(from + 230_000);
    expect(await live()).toMatchObject({ items: [{ status: "STALE" }] });
    const recovered = { ...turn, capturedAt: from + 230_000 };
    expect(await data(s.submit(synced.grant.permit, [recovered]))).toMatchObject({ active: true, stored: 1 });
    const { points } = await data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders));
    expect(points.map((fix: { locationSource: string; isGapStart: number }) => [fix.locationSource, fix.isGapStart])).toEqual([
      ["MOBILE_BACKGROUND", 0], ["MOBILE_BACKGROUND_VEHICLE", 0], ["MOBILE_BACKGROUND_VEHICLE", 0],
      ["MOBILE_STATIONARY", 0], ["MOBILE_BACKGROUND", 1],
    ]);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    vi.setSystemTime(from + 235_000);
    expect(await data(s.submit(synced.grant.permit, [{ ...turn, capturedAt: from + 235_000 }]))).toMatchObject({ active: false, stored: 0 });
  });

  it("renews after midnight, reports stale and permission status, and caps offline points at eligibility loss", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    vi.setSystemTime(Date.parse("2026-10-31T18:28:00.000Z"));
    await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(Date.parse("2026-10-31T18:30:00.000Z"));
    const resumed = await data(s.submit(grant.permit, [], "PERMISSION_DENIED"));
    expect(resumed).toMatchObject({ active: true, grant: { sessionId: grant.sessionId } });
    const renewed = resumed.grant as Grant;
    vi.setSystemTime(Date.parse("2026-10-31T18:30:31.000Z"));
    expect(await data(s.request(`${tracking}/sessions/${grant.sessionId}`, s.adminHeaders))).toMatchObject({
      session: { stale: true, lastInterruption: "PERMISSION_DENIED" },
    });
    expect((await s.settings({ employeeIds: [] })).status).toBe(200);
    vi.setSystemTime(Date.parse("2026-10-31T18:31:00.000Z"));
    expect(await data(s.submit(renewed.permit, [point(renewed.allowedFrom + 20_000), point(renewed.allowedFrom + 40_000)])))
      .toMatchObject({ stored: 1, active: false, grant: null });
    expect(await data(s.authorize())).toEqual({ grant: null });
    expect(s.env.DB.raw.prepare("SELECT status FROM employee_attendance_records").get()).toMatchObject({ status: "ON_WORKING" });
  });

  it.each(["mobile", "browser"])("isolates regular and overtime %s route segments and ends capture during off-duty gaps", async (provider) => {
    const s = await setup();
    expect((await s.settings({ dailyCutoffTime: "00:00" })).status).toBe(200);
    expect((await s.verification()).status).toBe(200);
    const rate = [{ comparison: "GT", minutes: 0, payment: "X2" }];
    const policy = await s.request(`${attendance}/overtime-policies`, s.adminHeaders, {
      name: "Tracked overtime sessions", includeEarlyArrival: true, requiresApproval: false,
      conditions: { WORKDAY: rate, WEEKLY_OFF: rate, HOLIDAY: rate },
    });
    expect(policy.status, await policy.clone().text()).toBe(201);
    const { id } = await data<{ id: string }>(policy);
    expect((await s.request(`${attendance}/overtime-policies/${id}/assign`, s.adminHeaders,
      { employeeIds: ["employee"], unassignEmployeeIds: [] })).status).toBe(200);
    const employee = s.employee.headers;
    const authorize = (attendanceId?: string, headers = employee) => provider === "mobile"
      ? s.authorize(headers) : s.request(`${tracking}/browser/authorize`, headers, { attendanceId: attendanceId ?? "closed", consent: true });
    const submit = (permit: string, points: ReturnType<typeof point>[]) => provider === "mobile"
      ? s.submit(permit, points) : s.request(`${tracking}/browser/sync`, { ...employee, Authorization: `Bearer ${permit}` }, { points });
    const regularId = await s.checkIn();
    const regular = (await data<{ grant: Grant }>(authorize(regularId))).grant;
    expect(regular.attendanceId).toBe(regularId);
    vi.setSystemTime(shiftStart + 20_000);
    expect(await data(submit(regular.permit, [point(shiftStart + 10_000)]))).toMatchObject({ active: true, stored: 1 });
    const shiftEnd = shiftStart + 8 * 3_600_000;
    vi.setSystemTime(shiftEnd);
    expect((await s.request(`${attendance}/check-out`, employee, { ...punchGps, attendanceId: regularId })).status).toBe(200);
    expect(await data(authorize())).toEqual({ grant: null });

    vi.setSystemTime(shiftEnd + 60_000);
    const start = () => s.request(`${attendance}/overtime-sessions/start`, employee, punchGps);
    const created = await start();
    expect(created.status, await created.clone().text()).toBe(200);
    const { activeOvertimeId, trackingEligible } = await data<{ activeOvertimeId: string; trackingEligible: boolean }>(created);
    expect(trackingEligible).toBe(true);
    const overtime = (await data<{ grant: Grant }>(authorize(activeOvertimeId))).grant;
    expect(overtime.attendanceId).toBe(activeOvertimeId);
    expect(overtime.sessionId).not.toBe(regular.sessionId);
    expect(await data(authorize(activeOvertimeId, s.other.headers))).toEqual({ grant: null });
    vi.setSystemTime(shiftEnd + 90_000);
    expect((await s.request(`${tracking}/live`, s.adminHeaders)).status).toBe(200);
    expect(await data(submit(overtime.permit, [point(shiftEnd + 50_000), point(shiftEnd + 70_000)])))
      .toMatchObject({ active: true, stored: 1 });
    const stopped = await s.request(`${attendance}/overtime-sessions/stop`, employee, { ...punchGps, attendanceId: activeOvertimeId });
    expect(stopped.status, await stopped.clone().text()).toBe(200);
    vi.setSystemTime(shiftEnd + 130_000);
    expect(await data(submit(overtime.permit, [point(shiftEnd + 120_000)]))).toMatchObject({ active: false, stored: 0 });
    expect(await data(authorize())).toEqual({ grant: null });
    const history = await data(s.request(`${tracking}/sessions?date=2026-10-31&employeeId=employee&scope=self`, employee));
    expect(history.sessions).toHaveLength(2);
    expect(history.sessions.map(({ id }: { id: string }) => id)).toEqual([overtime.sessionId, regular.sessionId]);
    expect(history.sessions.every(({ points }: { points: unknown[] }) => points.length === 1)).toBe(true);
    vi.setSystemTime(shiftStart + 2 * 86_400_000);
    const calendarDay = await data(s.request(`${tracking}/live?date=2026-11-01`, s.adminHeaders));
    expect(calendarDay.items).toHaveLength(1);
    expect(calendarDay.items[0]).toMatchObject({ sessionId: overtime.sessionId,
      latestFix: { recordedAt: new Date(shiftEnd + 70_000).toISOString() } });
    const previousDay = await data(s.request(`${tracking}/live?date=2026-10-31`, s.adminHeaders));
    expect(previousDay.items[0]).toMatchObject({ sessionId: regular.sessionId,
      latestFix: { recordedAt: new Date(shiftStart + 10_000).toISOString() } });
  });

  it("7D keeps overnight overtime trackable until actual checkout with a bounded permit", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings({ dailyCutoffTime: "08:00" })).status).toBe(200);
    expect((await s.request(`${attendance}/settings`, s.adminHeaders, {
      overtimeRules: { enabled: true, method: "SHIFT_END", minimumMinutes: 15, payableLimitMinutes: 120,
        includeEarlyArrival: false, requiresApproval: false, eligibility: "ALL_EMPLOYEES", employeeIds: [] },
    }, "PUT")).status).toBe(200);
    const attendanceId = await s.checkIn();
    const shiftEnd = Date.parse("2026-11-01T00:30:00Z");
    vi.setSystemTime(shiftEnd - 60_000);
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    expect(grant.expiresAt).toBe(shiftEnd + 120_000);
    vi.setSystemTime(shiftEnd + 30_000);
    const sync = await data(s.submit(grant.permit, [point(shiftEnd + 15_000)]));
    expect(sync).toMatchObject({ active: true, stored: 1 });
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({ items: [{ status: "ACTIVE" }] });
    vi.setSystemTime(shiftEnd + 90 * 60_000);
    const refreshed = (await data<{ grant: Grant }>(s.authorize())).grant;
    expect(refreshed.expiresAt - refreshed.allowedFrom).toBe(180_000);
    vi.setSystemTime(shiftEnd + 91 * 60_000);
    expect(await data(s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps }))).toMatchObject({
      overtime: { actualMinutes: 91, approvedMinutes: 0, status: "PENDING", statutoryReview: true },
    });
    vi.setSystemTime(shiftEnd + 92 * 60_000);
    expect(await data(s.submit(refreshed.permit, [
      { ...point(shiftEnd + 90 * 60_000 + 30_000), latitude: 13.081 }, point(shiftEnd + 91 * 60_000 + 30_000),
    ]))).toMatchObject({ active: false, stored: 1, grant: null });
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({ items: [{ status: "ENDED" }] });
  });

  it("7D ends tracking at the configured overnight cutoff without closing attendance", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings({ dailyCutoffTime: "06:00" })).status).toBe(200);
    const attendanceId = await s.checkIn();
    const cutoff = Date.parse("2026-11-01T00:30:00Z");
    vi.setSystemTime(cutoff - 60_000);
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    // Existing active sessions may still have their original attendance-window cutoff.
    s.env.DB.raw.prepare("UPDATE employee_tracking_sessions SET configured_cutoff_at = ? WHERE id = ?")
      .run(new Date(cutoff + 3600_000).toISOString(), grant.sessionId);
    vi.setSystemTime(cutoff);
    expect(s.env.DB.raw.prepare("SELECT check_out_time FROM employee_attendance_records WHERE id = ?")
      .get(attendanceId)).toMatchObject({ check_out_time: null });
    vi.setSystemTime(cutoff + 30_000);
    expect(await data(s.submit(grant.permit, [point(cutoff - 1_000), point(cutoff + 5_000)])))
      .toMatchObject({ active: false, stored: 1, grant: null });
    expect(await data(s.request(`${tracking}/sessions/${grant.sessionId}`, s.adminHeaders))).toMatchObject({ session: {
      sessionStatus: "COMPLETED", actualEndTime: new Date(cutoff).toISOString(), stopReason: "ATTENDANCE_WINDOW_ENDED",
    } });
    await cleanupEmployeeTracking(s.env.DB);
    expect(s.env.DB.raw.prepare("SELECT session_status, actual_end_time FROM employee_tracking_sessions WHERE id = ?")
      .get(grant.sessionId)).toMatchObject({ session_status: "COMPLETED", actual_end_time: new Date(cutoff).toISOString() });
    expect(await data(s.authorize())).toEqual({ grant: null });
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({ items: [{ status: "ENDED", locationStatus: "CUTOFF_REACHED" }] });
  });

  it("revokes the device grant after logout and prevents collection on a downgraded plan", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    s.env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await s.submit(grant.permit)).status).toBe(403);
    expect(s.env.DB.raw.prepare("SELECT stop_reason FROM employee_tracking_sessions WHERE id = ?").get(grant.sessionId))
      .toMatchObject({ stop_reason: "MODE_CHANGED" });

    const logout = await setup();
    expect((await logout.verification()).status).toBe(200);
    expect((await logout.settings()).status).toBe(200);
    await logout.checkIn();
    const { grant: logoutGrant } = await data<{ grant: Grant }>(logout.authorize());
    expect((await logout.request("/api/auth/logout", logout.employee.headers, {})).status).toBe(204);
    expect((await logout.submit(logoutGrant.permit, [point(shiftStart)])).status).toBe(401);
    expect(logout.env.DB.raw.prepare("SELECT stop_reason FROM employee_tracking_sessions WHERE id = ?").get(logoutGrant.sessionId))
      .toMatchObject({ stop_reason: "LOGOUT" });
  });

  it("recovers the same consented attendance on a new login and rejects old permits", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings({ intervalSeconds: 180, dailyCutoffTime: "08:00" })).status).toBe(200);
    expect(await data(s.request(`${tracking}/settings`, s.employee.headers))).toMatchObject({
      settings: { reportingIntervalSeconds: 180, dailyCutoffTime: "08:00" },
    });
    const attendanceId = await s.checkIn();
    const authorize = (headers: HeadersInit, payload: object) =>
      data<{ grant: Grant | null }>(s.request(`${tracking}/mobile/authorize`, headers, payload));
    expect(await authorize(s.employee.headers, { attendanceId, resume: true })).toEqual({ grant: null });
    const { grant } = await data<{ grant: Grant }>(s.authorize());

    const token = "tracking-new-login";
    const hash = await sha256(`${token}:${s.env.SESSION_PEPPER}`);
    s.env.DB.raw.prepare(`INSERT INTO sessions (id, user_id, token_hash, csrf_token, last_seen_at, expires_at)
      VALUES ('tracking-new-session', 'test-user', ?, 'new-csrf', CURRENT_TIMESTAMP, '2099-01-01 00:00:00')`).run(hash);
    const headers = { ...s.employee.headers, Cookie: `tavattam_session=${token}`, "X-CSRF-Token": "new-csrf" };
    expect(await authorize(headers, { attendanceId, resume: true, sessionId: "different-session" })).toEqual({ grant: null });
    const resume = { attendanceId, sessionId: grant.sessionId, resume: true };
    expect(await authorize(s.other.headers, resume)).toEqual({ grant: null });
    const recovered = await authorize(headers, resume);
    expect(recovered.grant).toMatchObject({ attendanceId, sessionId: grant.sessionId, intervalSeconds: 180 });
    expect((await s.submit(grant.permit)).status).toBe(401);
    expect(s.env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_sessions").get()).toMatchObject({ n: 1 });
    expect(await data(s.request(`${attendance}/settings`, s.adminHeaders, {
      backgroundTracking: { enabled: true, employeeIds: [] },
    }, "PUT"))).toMatchObject({ backgroundTracking: { employeeIds: [], dailyCutoffTime: "08:00", intervalSeconds: 180 } });
    expect(await authorize(headers, resume)).toEqual({ grant: null });
  });

  it("scopes route history to the session project and purges overdue GPS without touching attendance", async () => {
    const s = await setup();
    const manager = await seedUserAndEmployee(s.env, "mgr", "mgr-user", "mgr@example.test", "PROJECT_MANAGER", "Manager", "MGR");
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    const attendanceId = await s.checkIn();
    s.env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by)
      VALUES ('tracking-site', 'SP-1', 'Site', 'RESIDENTIAL', 'Test Site', 0, 'ACTIVE', 'test-user');
      UPDATE employee_attendance_records SET authorized_location_type = 'PROJECT', authorized_project_id = 'tracking-site';
      INSERT INTO project_employee_assignments(id, project_id, employee_id, role, assigned_by)
      VALUES ('employee-site', 'tracking-site', 'employee', 'EMPLOYEE', 'test-user');
    `);
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 20_000);
    expect(await data(s.submit(grant.permit, [point(shiftStart + 10_000)]))).toMatchObject({ stored: 1 });
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}/points`, manager.headers)).status).toBe(404);
    s.env.DB.raw.exec(`INSERT INTO project_employee_assignments(id, project_id, employee_id, role, assigned_by)
      VALUES ('manager-site', 'tracking-site', 'mgr', 'PROJECT_MANAGER', 'test-user')`);
    expect(await data(s.request(`${tracking}/sessions?date=${day}`, manager.headers))).toMatchObject({
      sessions: [expect.objectContaining({ projectId: "tracking-site", points: [expect.objectContaining({ latitude: 13.08 })] })],
    });
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    vi.setSystemTime(shiftStart + 8 * 86_400_000);
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}`, s.adminHeaders)).status).toBe(404);
    await cleanupEmployeeTracking(s.env.DB);
    expect(s.env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_points").get()).toMatchObject({ n: 0 });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS n FROM employee_tracking_sessions").get()).toMatchObject({ n: 0 });
    expect(s.env.DB.raw.prepare("SELECT check_out_time FROM employee_attendance_records WHERE id = ?").get(attendanceId))
      .toMatchObject({ check_out_time: new Date(shiftStart + 20_000).toISOString() });
  });
});

describe("Live employee tracking dashboard", () => {
  it("returns the latest retained capture and transitions between active, stale, unavailable, and ended", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings({ employeeIds: ["employee", "other"] })).status).toBe(200);
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    const live = () => s.request(`${tracking}/live`, s.adminHeaders);
    vi.setSystemTime(shiftStart + 30_000);
    await s.submit(grant.permit, [point(shiftStart + 20_000)]);
    vi.setSystemTime(shiftStart + 40_000);
    await s.submit(grant.permit, [point(shiftStart + 10_000)]);
    const response = await live();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const latest = await data(response);
    expect(latest).toMatchObject({ intervalSeconds: 60, items: [
      { employeeId: "employee", checkInTime: new Date(shiftStart).toISOString(), sessionId: grant.sessionId, status: "ACTIVE",
        latestFix: { recordedAt: new Date(shiftStart + 20_000).toISOString(), receivedAt: new Date(shiftStart + 30_000).toISOString(), accuracyMeters: 18 } },
      { employeeId: "other", sessionId: null, status: "UNAVAILABLE", locationStatus: "NOT_STARTED", latestFix: null },
    ] });
    expect(latest.items[0]).not.toHaveProperty("points");
    vi.setSystemTime(shiftStart + 171_000);
    expect(await data(live())).toMatchObject({ items: [{ status: "STALE", locationStatus: "INTERRUPTED" }, { status: "UNAVAILABLE" }] });
    expect((await s.settings({ employeeIds: ["employee", "other"], intervalSeconds: 180 })).status).toBe(200);
    expect(await data(live())).toMatchObject({ items: [{ status: "ACTIVE" }, { status: "UNAVAILABLE" }] });
    await s.submit(grant.permit, [], "LOCATION_DISABLED");
    expect(await data(live())).toMatchObject({ items: [{ status: "UNAVAILABLE", lastInterruption: "LOCATION_DISABLED" }, { status: "UNAVAILABLE" }] });
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    expect(await data(live())).toMatchObject({ items: [{ status: "ENDED", locationStatus: "CHECKED_OUT", sessionId: grant.sessionId }, { status: "UNAVAILABLE" }] });
    const points = await data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders));
    expect(points.points).toHaveLength(1);
  });

  it("retains accurate stationary evidence once per reporting interval inside the signed window", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 135_000);
    const evidence = (offset: number, accuracyMeters = 12) => ({
      ...point(shiftStart + offset), accuracyMeters, stationaryEvidence: true,
    });
    expect(await data(s.submit(grant.permit, [
      evidence(10_000), evidence(60_000, 40), evidence(65_000), evidence(75_000), evidence(125_000),
    ]))).toMatchObject({ stored: 3 });
    const response = await data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders));
    expect(response.points.map((fix: { locationSource: string }) => fix.locationSource))
      .toEqual(["MOBILE_BACKGROUND", "MOBILE_STATIONARY", "MOBILE_STATIONARY"]);
    expect(await data(s.submit(grant.permit, [evidence(125_000)]))).toMatchObject({ stored: 0 });
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    vi.setSystemTime(shiftStart + 160_000);
    expect(await data(s.submit(grant.permit, [evidence(145_000)]))).toMatchObject({ active: false, stored: 0 });
  });

  it("marks the first movement after an interruption as a route break", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 25_000);
    expect(await data(s.submit(grant.permit, [point(shiftStart + 20_000)]))).toMatchObject({ stored: 1 });
    vi.setSystemTime(shiftStart + 30_000);
    await s.submit(grant.permit, [], "PROVIDER_INTERRUPTED");
    vi.setSystemTime(shiftStart + 65_000);
    expect(await data(s.submit(grant.permit, [{ ...point(shiftStart + 60_000), latitude: 13.081 }])))
      .toMatchObject({ stored: 1 });
    expect(await data(s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders))).toMatchObject({
      points: [{ isGapStart: 0 }, { isGapStart: 1 }],
    });
  });

  it("returns original punches and session history only to the employee or a scoped manager", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 60_000);
    await s.submit(grant.permit, [point(shiftStart + 30_000)]);
    vi.setSystemTime(shiftStart + 90_000);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, {
      attendanceId, ...punchGps, latitude: 13.085,
    })).status).toBe(200);
    s.env.DB.raw.prepare(`UPDATE employee_attendance_records SET
      shift_snapshot = json_set(shift_snapshot, '$.originalPunches', json(?)), check_out_time = ?
      WHERE id = ?`).run(JSON.stringify({
        checkIn: new Date(shiftStart).toISOString(), checkOut: new Date(shiftStart + 90_000).toISOString(),
      }), new Date(shiftStart + 110_000).toISOString(), attendanceId);
    const history = `${tracking}/sessions?date=${day}&scope=self`;
    expect(await data(s.request(history, s.employee.headers))).toMatchObject({
      sessions: [{ id: grant.sessionId, points: [expect.objectContaining({ latitude: 13.08 })] }],
      punches: [
        { kind: "IN", latitude: 13.08, recordedAt: new Date(shiftStart).toISOString() },
        { kind: "OUT", latitude: 13.085, recordedAt: new Date(shiftStart + 90_000).toISOString() },
      ],
    });
    expect(await data(s.request(history, s.other.headers))).toEqual({ sessions: [], punches: [], intervalSeconds: 60 });
    expect((await s.request(`${history}&employeeId=employee`, s.other.headers)).status).toBe(403);
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}/points?scope=self`, s.other.headers)).status).toBe(404);
  });

  it("loads retained, date-specific map markers through the same authorization scope", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    s.env.DB.raw.exec("UPDATE users SET avatar_url = '/api/users/test-user/avatar?v=1' WHERE id = 'test-user'");
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 60_000);
    await s.submit(grant.permit, [point(shiftStart + 30_000)]);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps, latitude: 13.085 })).status).toBe(200);
    vi.setSystemTime(shiftStart + 2 * 86_400_000);
    const historic = `${tracking}/live?date=${day}`;
    expect(await data(s.request(historic, s.adminHeaders))).toMatchObject({ items: [{
      employeeId: "employee", avatarUrl: "/api/users/test-user/avatar?v=1", locationStatus: "CHECKED_OUT",
      attendanceDate: day, attendanceLocation: { kind: "OUT", latitude: 13.085 },
      latestFix: { latitude: 13.08, recordedAt: new Date(shiftStart + 30_000).toISOString() },
    }] });
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({
      items: [{ locationStatus: "NOT_STARTED", latestFix: null, attendanceLocation: null }],
    });
    expect((await s.request(historic, s.employee.headers)).status).toBe(403);
    const manager = await seedUserAndEmployee(s.env, "date-mgr", "date-mgr-user", "date-mgr@example.test", "PROJECT_MANAGER", "Date Manager", "DMGR");
    expect(await data(s.request(historic, manager.headers))).toMatchObject({ items: [] });
    expect((await s.request(`${tracking}/live?date=2099-01-01`, s.adminHeaders)).status).toBe(422);
    expect((await s.settings({ employeeIds: [] })).status).toBe(200);
    expect(await data(s.request(historic, s.adminHeaders))).toMatchObject({ items: [{ employeeId: "employee", latestFix: { latitude: 13.08 } }] });
  });

  it("bounds overnight historical fixes, samples and punches to the IST calendar day without writes", async () => {
    const s = await setup();
    await s.verification();
    await s.settings({ dailyCutoffTime: "00:00" });
    const attendanceId = await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    const midnight = Date.parse("2026-10-31T18:30:00.000Z");
    const before = new Date(midnight - 1).toISOString();
    const at = new Date(midnight).toISOString();
    const insert = s.env.DB.raw.prepare(`INSERT INTO employee_tracking_points
      (id, session_id, employee_id, latitude, longitude, accuracy_meters, recorded_at, received_at, location_source)
      VALUES (?, ?, 'employee', 13.08, 80.27, 10, ?, ?, 'MOBILE_BACKGROUND')`);
    insert.run("before-midnight", grant.sessionId, before, before);
    insert.run("at-midnight", grant.sessionId, at, at);
    s.env.DB.raw.prepare("UPDATE employee_tracking_sessions SET last_location_sample = ? WHERE id = ?")
      .run(JSON.stringify({ ...punchGps, latitude: 13.09, accuracyMeters: 10, capturedAt: midnight, receivedAt: at }), grant.sessionId);
    vi.setSystemTime(midnight + 60_000);
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { attendanceId, ...punchGps })).status).toBe(200);
    vi.setSystemTime(shiftStart + 2 * 86_400_000);

    const detail = (date: string) => `${tracking}/sessions?employeeId=employee&date=${date}&calendarDay=1`;
    expect(await data(s.request(detail(day), s.adminHeaders))).toMatchObject({
      sessions: [{ points: [{ recordedAt: before }], latestFix: { recordedAt: before }, actualEndTime: null }],
      punches: [{ kind: "IN" }],
    });
    expect(await data(s.request(detail("2026-11-01"), s.adminHeaders))).toMatchObject({
      sessions: [{ points: [{ recordedAt: at }], latestFix: { recordedAt: at, latitude: 13.09 }, startedAt: null }],
      punches: [{ kind: "OUT" }],
    });
    expect((await s.request(detail(day), s.other.headers)).status).toBe(403);
    const manager = await seedUserAndEmployee(s.env, "night-mgr", "night-user", "night@example.test", "PROJECT_MANAGER", "Manager", "NMGR");
    expect(await data(s.request(detail("2026-11-01"), manager.headers))).toMatchObject({ sessions: [], punches: [] });
    expect(await data(s.request(`${tracking}/sessions?employeeId=employee&date=${day}`, s.adminHeaders))).toMatchObject({
      sessions: [{ points: [{ recordedAt: before }, { recordedAt: at }] }], punches: [{ kind: "IN" }, { kind: "OUT" }],
    });

    // SQLite itself rejects writes, including any accidental cleanup/session updates.
    s.env.DB.raw.exec("PRAGMA query_only = ON");
    const previous = await getLiveEmployeeTracking(s.env.DB, null, day);
    expect(previous.items[0]).toMatchObject({ latestFix: { recordedAt: before },
      attendanceLocation: { kind: "IN", recordedAt: new Date(shiftStart).toISOString() } });
    const next = await getLiveEmployeeTracking(s.env.DB, null, "2026-11-01");
    expect(next.items[0]).toMatchObject({ latestFix: { latitude: 13.09, recordedAt: at },
      attendanceLocation: { kind: "OUT", recordedAt: new Date(midnight + 60_000).toISOString() } });
    expect(next.items[0]!.locationStatus).not.toBe("LIVE");
    const empty = await getLiveEmployeeTracking(s.env.DB, null, "2026-10-30");
    expect(empty.items.every((item) => !item.latestFix && !item.attendanceLocation)).toBe(true);
    vi.setSystemTime(shiftStart + 9 * 86_400_000);
    const expired = await getLiveEmployeeTracking(s.env.DB, null, day);
    expect(expired.items.every((item) => !item.latestFix && !item.attendanceLocation)).toBe(true);
  });

  it("validates calendar dates and defaults to today at the IST midnight boundary", async () => {
    const s = await setup();
    await s.verification();
    await s.settings({ dailyCutoffTime: "00:00" });
    await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    vi.setSystemTime(shiftStart + 60_000);
    await s.submit(grant.permit, [point(shiftStart + 30_000)]);
    const read = (suffix = "") => s.request(`${tracking}/live${suffix}`, s.adminHeaders);
    for (const invalid of ["", "2026-02-30", "2026-13-01", "2026-1-01", "tomorrow", "2026-11-01"]) {
      expect((await read(`?date=${invalid}`)).status).toBe(422);
    }
    expect(await data(read(`?date=${day}`))).toEqual(await data(read()));
    vi.setSystemTime(Date.parse("2026-10-31T18:30:00.000Z"));
    expect((await read("?date=2026-11-01")).status).toBe(200);
    expect(await data(read("?date=2026-11-01"))).toEqual(await data(read()));
    expect((await s.request(`${tracking}/live?date=${day}`, {})).status).toBe(401);
  });

  it("scopes employee records and permitted project boundaries, and keeps office boundaries company-only", async () => {
    const s = await setup();
    const manager = await seedUserAndEmployee(s.env, "mgr", "mgr-user", "mgr@example.test", "PROJECT_MANAGER", "Manager", "MGR");
    const settings = await s.verification();
    expect(settings.status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    const attendanceId = await s.checkIn();
    await s.checkIn(s.other.headers);
    s.env.DB.raw.exec(`
      INSERT INTO projects (id, project_code, name, project_type, address, agreed_value_paise, status, created_by, site_latitude, site_longitude)
      VALUES ('tracked-site', 'ST1', 'Tracked Site', 'RESIDENTIAL', 'Test Site', 0, 'ACTIVE', 'test-user', 13.08, 80.27),
             ('other-site', 'ST2', 'Other Site', 'RESIDENTIAL', 'Other Site', 0, 'ACTIVE', 'test-user', 12.91, 80.11);
      INSERT INTO workplace_locations (id, name, latitude, longitude, radius_meters, is_active)
      VALUES ('office-allowed', 'Permitted Office', 13.10, 80.15, 150, 1),
             ('office-denied', 'Restricted Office', 13.12, 80.15, 175, 1);
      UPDATE employee_attendance_records SET authorized_location_type = 'PROJECT',
        authorized_project_id = CASE employee_id WHEN 'employee' THEN 'tracked-site' ELSE 'other-site' END;
      INSERT INTO project_employee_assignments (id, project_id, employee_id, role, assigned_by)
      VALUES ('tracked-emp-site', 'tracked-site', 'employee', 'EMPLOYEE', 'test-user'),
             ('other-emp-site', 'other-site', 'other', 'EMPLOYEE', 'test-user'),
             ('manager-tracked-site', 'tracked-site', 'mgr', 'PROJECT_MANAGER', 'test-user');
    `);
    expect((await s.request(`${attendance}/settings`, s.adminHeaders, {
      geofenceRules: {
        enabled: true, officeLocationIds: ["office-allowed"], radiusMeters: 205, validateCheckIn: true, validateCheckOut: true,
        allowOfficeLocations: true, allowAssignedProjects: true, outsideAction: "WARN", exemptEmployeeIds: [],
      },
    }, "PUT")).status).toBe(200);
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    s.env.DB.raw.prepare(`UPDATE employee_attendance_records SET shift_snapshot = json_set(shift_snapshot, '$.geofence', json(?))
      WHERE id = ?`).run(JSON.stringify({ exempt: false, locations: [
      { type: "OFFICE", officeLocationId: "office-allowed", name: "Permitted Office", projectId: null, latitude: 13.1, longitude: 80.15, radiusMeters: 100 },
      { type: "PROJECT", name: "Tracked Site", projectId: "tracked-site", latitude: 13.08, longitude: 80.27, radiusMeters: 185 },
      { type: "PROJECT", name: "Other Site", projectId: "other-site", latitude: 12.91, longitude: 80.11, radiusMeters: 180 },
    ] }), attendanceId);

    const company = await data(s.request(`${tracking}/live`, s.adminHeaders));
    expect(company.geofences.map((fence: { id: string }) => fence.id).sort()).toEqual(["office-allowed", "other-site", "tracked-site"]);
    const scoped = await data(s.request(`${tracking}/live`, manager.headers));
    expect(scoped).toMatchObject({ items: [{
      employeeId: "employee", projectId: "tracked-site", sessionId: grant.sessionId,
      geofences: [{ projectId: "tracked-site", radiusMeters: 185 }],
    }], geofences: [{ projectId: "tracked-site", radiusMeters: 205 }] });
    vi.setSystemTime(shiftStart + 2 * 86_400_000);
    const historicalPath = `${tracking}/live?date=${day}`;
    expect(await data(s.request(historicalPath, manager.headers))).toMatchObject({ items: [{
      employeeId: "employee", projectId: "tracked-site", sessionId: grant.sessionId,
    }], geofences: [] });
    expect((await s.request(historicalPath, s.employee.headers)).status).toBe(403);
    expect((await s.request(`${tracking}/live`, s.employee.headers)).status).toBe(403);
    s.env.DB.raw.exec("INSERT INTO user_module_permissions (id, user_id, module_id) VALUES ('mgr-dashboard', 'mgr-user', 'dashboard')");
    expect((await s.request(`${tracking}/live`, manager.headers)).status).toBe(403);
    expect((await s.request(historicalPath, manager.headers)).status).toBe(403);
    s.env.DB.raw.exec("DELETE FROM user_module_permissions WHERE user_id = 'mgr-user'");
    s.env.DB.raw.exec("UPDATE project_employee_assignments SET removed_at = CURRENT_TIMESTAMP WHERE id = 'manager-tracked-site'");
    expect(await data(s.request(`${tracking}/live`, manager.headers))).toMatchObject({ items: [], geofences: [] });
    expect(await data(s.request(historicalPath, manager.headers))).toMatchObject({ items: [], geofences: [] });
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}/points`, manager.headers)).status).toBe(404);
  });

  it("enforces the Business plan on the live endpoint and ignores expired sessions and future readings", async () => {
    const s = await setup();
    expect((await s.verification()).status).toBe(200);
    expect((await s.settings()).status).toBe(200);
    await s.checkIn();
    const { grant } = await data<{ grant: Grant }>(s.authorize());
    s.env.DB.raw.prepare(`INSERT INTO employee_tracking_points (id, session_id, employee_id, latitude, longitude, accuracy_meters,
      recorded_at, received_at, location_source) VALUES ('future', ?, 'employee', 13, 80, 12, ?, ?, 'MOBILE_BACKGROUND')`)
      .run(grant.sessionId, new Date(shiftStart + 60_000).toISOString(), new Date(shiftStart).toISOString());
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({
      items: [{ latestFix: null, status: "UNAVAILABLE" }],
    });
    s.env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.STANDARD);
    expect((await s.request(`${tracking}/live`, s.adminHeaders)).status).toBe(403);
    expect((await s.request(`${tracking}/live?date=2026-10-30`, s.adminHeaders)).status).toBe(403);
    s.env.DB.raw.prepare('UPDATE "Plan" SET plan_token = ?').run(PLAN_TOKENS.BUSINESS);
    vi.setSystemTime(shiftStart + 9 * 86_400_000);
    expect(await data(s.request(`${tracking}/live`, s.adminHeaders))).toMatchObject({ items: [{ locationStatus: "NOT_STARTED", latestFix: null }] });
    expect((await s.request(`${tracking}/sessions/${grant.sessionId}/points`, s.adminHeaders)).status).toBe(404);
  });

  it("isolates live and detail reads to the authenticated company's database", async () => {
    const first = await setup();
    expect((await first.verification()).status).toBe(200);
    expect((await first.settings()).status).toBe(200);
    await first.checkIn();
    const { grant } = await data<{ grant: Grant }>(first.authorize());
    const second = await setup();
    expect(await data(first.request(`${tracking}/live`, first.adminHeaders))).toMatchObject({
      items: [{ sessionId: grant.sessionId }],
    });
    expect(await data(second.request(`${tracking}/live?sessionId=${grant.sessionId}`, second.adminHeaders))).toMatchObject({ items: [] });
    expect((await second.request(`${tracking}/sessions/${grant.sessionId}/points`, second.adminHeaders)).status).toBe(404);
    vi.setSystemTime(shiftStart + 2 * 86_400_000);
    expect(await data(first.request(`${tracking}/live?date=${day}`, first.adminHeaders))).toMatchObject({
      items: [{ sessionId: grant.sessionId }],
    });
    expect(await data(second.request(`${tracking}/live?date=${day}`, second.adminHeaders))).toMatchObject({ items: [] });
  });
});

describe("Business browser employee tracking", () => {
  it("discovers an existing eligible check-in without consent, a permit or a tracking write", async () => {
    const s = await setup();
    await s.settings();
    await s.verification();
    const context = (headers: HeadersInit = s.employee.headers) => s.request(`${tracking}/browser/context`, headers);
    expect((await context({})).status).toBe(401);
    expect(await data(context())).toEqual({ work: null });
    const id = await s.checkIn();
    vi.setSystemTime(shiftStart + 90_000);
    expect(await data(context(s.other.headers))).toEqual({ work: null });
    expect(await data(context())).toEqual({ work: { attendanceId: id, state: "READY" } });
    expect(s.env.DB.raw.prepare("SELECT count(*) AS count FROM employee_tracking_sessions").get()).toEqual({ count: 0 });
    const authorize = (resume = false) => s.request(`${tracking}/browser/authorize`, s.employee.headers,
      { attendanceId: id, consent: true, resume });
    const { grant } = await data<{ grant: Grant }>(authorize());
    expect(grant).toMatchObject({ attendanceId: id, allowedFrom: shiftStart + 90_000 });
    expect(await data(context())).toEqual({ work: { attendanceId: id, state: "READY", resume: true } });
    expect((await data<{ grant: Grant }>(authorize(true))).grant.sessionId).toBe(grant.sessionId);
    await s.request(`${tracking}/browser/withdraw`, s.employee.headers, { sessionId: grant.sessionId });
    expect(await data(context())).toEqual({ work: { attendanceId: id, state: "STOPPED" } });
    expect(await data(authorize(true))).toEqual({ grant: null });
    expect((await s.request(`${attendance}/check-out`, s.employee.headers, { ...punchGps, attendanceId: id })).status).toBe(200);
    expect(await data(context())).toEqual({ work: null });
  });

  it("requires browser consent, CSRF and a matching session and exposes browser points in live and historical views", async () => {
    const s = await setup();
    await s.settings();
    await s.verification();
    const authorize = (attendanceId: string, consent: boolean, resume = false) =>
      s.request(`${tracking}/browser/authorize`, s.employee.headers, { attendanceId, consent, resume });
    expect(await data(authorize("missing", true))).toEqual({ grant: null });
    const id = await s.checkIn();
    expect((await authorize(id, false)).status).toBe(422);
    expect(await data(authorize(id, true, true))).toEqual({ grant: null });
    const { grant } = await data<{ grant: Grant }>(authorize(id, true));
    expect(grant.sessionId).toMatch(/^browser:/);
    expect((await data<{ grant: Grant }>(authorize(id, true, true))).grant.sessionId).toBe(grant.sessionId);
    expect(await data(s.authorize())).toEqual({ grant: null });
    expect(await data(s.request(`${tracking}/mobile/authorize`, s.employee.headers, { resume: true, sessionId: grant.sessionId })))
      .toEqual({ grant: null });

    const fixes = [10_000, 25_000].map((offset, index) =>
      ({ ...point(shiftStart + offset), latitude: 13.08 + 0.001 * index, accuracyMeters: 8 }));
    vi.setSystemTime(shiftStart + 30_000);
    const send = (headers: HeadersInit, points = fixes) => s.request(`${tracking}/browser/sync`, headers, { points });
    const token = { Authorization: `Bearer ${grant.permit}` };
    expect((await s.submit(grant.permit, fixes)).status).toBe(401);
    expect((await send({ ...s.other.headers, ...token })).status).toBe(401);
    expect((await send({ ...s.employee.headers, ...token, "X-CSRF-Token": "invalid" })).status).toBe(403);
    const headers = { ...s.employee.headers, ...token };
    expect(await data(send(headers))).toMatchObject({ active: true, stored: 2 });
    expect(await data(send(headers))).toMatchObject({ active: true, stored: 0 });
    expect(s.env.DB.raw.prepare("SELECT DISTINCT location_source FROM employee_tracking_points").all())
      .toEqual([{ location_source: "BROWSER_FOREGROUND" }]);

    const live = await data(s.request(`${tracking}/live?date=${day}`, s.adminHeaders));
    expect(JSON.stringify(live)).toContain(new Date(fixes[1]!.capturedAt).toISOString());
    const history = await data(s.request(`${tracking}/sessions?date=${day}&employeeId=employee&scope=self`, s.employee.headers));
    expect(history.sessions[0].points).toHaveLength(2);
    expect(history.sessions[0].points[1]).toMatchObject({
      latitude: fixes[1]!.latitude, recordedAt: new Date(fixes[1]!.capturedAt).toISOString(), locationSource: "BROWSER_FOREGROUND",
    });

    await s.request(`${tracking}/browser/withdraw`, s.other.headers, { sessionId: grant.sessionId });
    expect(await data(send(headers, []))).toMatchObject({ active: true });
    await s.request(`${tracking}/browser/withdraw`, s.employee.headers, { sessionId: grant.sessionId });
    expect(await data(send(headers, []))).toMatchObject({ active: false });
    expect(await data(authorize(id, true, true))).toEqual({ grant: null });
  });

  it("does not start a competing browser provider when Expo already owns the work session", async () => {
    const s = await setup();
    await s.settings();
    await s.verification();
    const id = await s.checkIn();
    const native = (await data<{ grant: Grant }>(s.authorize())).grant;
    expect(await data(s.request(`${tracking}/browser/context`, s.employee.headers)))
      .toEqual({ work: { attendanceId: id, state: "EXPO_OWNED" } });
    expect(await data(s.request(`${tracking}/browser/authorize`, s.employee.headers, { attendanceId: id, consent: true })))
      .toEqual({ grant: null });
    expect((await s.request(`${tracking}/browser/sync`, { ...s.employee.headers, Authorization: `Bearer ${native.permit}` }, { points: [] })).status)
      .toBe(401);
    expect(await data(s.submit(native.permit, []))).toMatchObject({ active: true });
  });
});
