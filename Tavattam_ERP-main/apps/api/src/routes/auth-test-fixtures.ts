import type app from "../index";
import type { Env } from "../types";

type Credentials = {
  email?: string;
  identifier?: string;
  password: string;
  portal?: "ADMIN" | "EMPLOYEE" | "CLIENT";
};

export async function attemptFixtureLogin(server: typeof app, bindings: object, credentials: Credentials) {
  const env = bindings as Env;
  const identifier = credentials.identifier ?? credentials.email;
  // Only fixture helpers opt into role-based routing. Tests of the public login
  // contract continue to call the exact endpoint they are testing.
  const user = identifier?.includes("@")
    ? await env.DB.prepare("SELECT role FROM users WHERE LOWER(email)=LOWER(?)")
      .bind(identifier).first<{ role: string }>()
    : null;
  const superAdmin = user?.role === "SUPER_ADMIN";
  return server.request(superAdmin ? "/api/auth/super-admin/login" : "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(superAdmin ? { email: identifier, password: credentials.password } : credentials),
  }, env);
}

export async function requireFixtureStatus(response: Response, status: number, operation: string) {
  if (response.status !== status) {
    const payload = await response.clone().json<{ error?: { code?: string } }>().catch(() => null);
    throw new Error(`Fixture ${operation} expected HTTP ${status}, received ${response.status} (${payload?.error?.code ?? "unknown error"})`);
  }
  return response;
}

export async function requestFixtureLogin(server: typeof app, bindings: object, credentials: Credentials) {
  const response = await attemptFixtureLogin(server, bindings, credentials);
  await requireFixtureStatus(response, 200, "login");
  const payload = await response.clone().json<{ csrfToken?: string }>();
  if (!response.headers.get("Set-Cookie")?.includes("tavattam_session=") || !payload.csrfToken) {
    throw new Error("Fixture login returned no session cookie or CSRF token");
  }
  return response;
}
