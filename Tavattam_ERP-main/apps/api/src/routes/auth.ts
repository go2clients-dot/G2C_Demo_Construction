import { activeReset } from "../services/erp-reset.service";
import { closeMobileTrackingSessions } from "../services/employee-tracking.service";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { bootstrapLoginSchema, loginSchema, superAdminLoginSchema, passwordChangeSchema, passwordResetConfirmSchema, profileUpdateSchema } from "@tavattam/shared";
import { hashPassword, randomToken, sha256, verifyPassword } from "../lib/crypto";
import { ApiError, parseJson } from "../lib/http";
import { isAdministrativeRole } from "../lib/permissions";
import { privateSecurityAuditScope, writeSecurityAudit } from "../lib/security-audit";
import { checkUserMustChangePassword, readAuthenticatedSession, requireAuth, requireCsrf, sessionCookieName } from "../middleware/auth";
import { getActivePlan } from "../services/plan-validator.service";
import { completePasswordReset, validatePasswordResetToken } from "../services/password-reset.service";
import { getUserAvatarResponse, saveUserAvatar, deleteUserAvatar } from "../services/user-avatar.service";
import { safeStorageSegment } from "../lib/file-upload";
import type { AppBindings } from "../types";

export const authRoutes = new Hono<AppBindings>();
const DUMMY_PASSWORD_HASH = "pbkdf2-sha256-v1$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
authRoutes.post("/bootstrap", async (context) => {
  if (!context.env.BOOTSTRAP_ADMIN_EMAIL || !context.env.BOOTSTRAP_ADMIN_PASSWORD) throw new ApiError(404, "NOT_AVAILABLE", "Bootstrap is not configured");
  const count = await context.env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role IN ('SUPER_ADMIN','OWNER','ADMIN')").first<{ count: number }>();
  if (Number(count?.count) > 0) throw new ApiError(409, "ALREADY_BOOTSTRAPPED", "An administrator already exists");
  const credentials = await parseJson(context, bootstrapLoginSchema);
  if (credentials.email.toLowerCase() !== context.env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase() || credentials.password !== context.env.BOOTSTRAP_ADMIN_PASSWORD) {
    await writeSecurityAudit(context, { action: "AUTH_BOOTSTRAP", targetType: "USER", outcome: "FAILURE" });
    throw new ApiError(403, "BOOTSTRAP_DENIED", "Bootstrap credentials are invalid");
  }
  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(credentials.password);
  await context.env.DB.prepare("INSERT INTO users (id, email, password_hash, password_changed_at, role, display_name, must_change_password) VALUES (?, ?, ?, CURRENT_TIMESTAMP, 'SUPER_ADMIN', 'Administrator', 1)")
    .bind(userId, credentials.email.toLowerCase(), passwordHash).run();
  await writeSecurityAudit(context, { actorId: userId, action: "AUTH_BOOTSTRAP", targetType: "USER", targetId: userId });
  return context.json({ created: true }, 201);
});

async function handleLogin(context: Context<AppBindings>, entry: "CUSTOMER" | "SUPER_ADMIN") {
  const isSuperAdminEntry = entry === "SUPER_ADMIN";
  const input = isSuperAdminEntry
    ? await parseJson(context, superAdminLoginSchema).catch(async error => {
      await writeSecurityAudit(context, { action: "AUTH_LOGIN", targetType: "USER", outcome: "FAILURE",
        context: { portal: "SUPER_ADMIN", reason: "INVALID_INPUT" } });
      throw error;
    })
    : await parseJson(context, loginSchema);
  const rawIdentifier = (("identifier" in input ? input.identifier : undefined) ?? input.email ?? "").trim();
  const identifier = rawIdentifier.toLowerCase();
  const portal = "portal" in input ? input.portal : undefined;
  const auditPortal = isSuperAdminEntry ? "SUPER_ADMIN" : portal ?? "UNSPECIFIED";
  const reset = await activeReset(context.env);
  if (reset) {
    // Reset revokes all sessions during its database phase and the final
    // verification requires sessions/login attempts to remain empty. Do not
    // recreate either table while the recovery Workflow is active.
    throw new ApiError(503, "RESET_IN_PROGRESS", "Data reset is in progress. Sign in again after the reset completes.");
  }
  // Validate email punctuation if input appears to be an email address
  if (rawIdentifier.includes("@")) {
    if (rawIdentifier.endsWith(".") || rawIdentifier.endsWith(",") || rawIdentifier.endsWith(";") || rawIdentifier.endsWith(":")) {
      throw new ApiError(400, "INVALID_EMAIL_FORMAT", "Email address contains invalid trailing punctuation");
    }
    const atIndex = rawIdentifier.indexOf("@");
    const domain = rawIdentifier.slice(atIndex + 1);
    if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) {
      throw new ApiError(400, "INVALID_EMAIL_FORMAT", "Please enter a valid email address");
    }
  }

  const ipHash = await sha256(context.req.header("CF-Connecting-IP") ?? "local");
  const recent = await context.env.DB.prepare(
    "SELECT COUNT(*) AS count, CAST(MAX(60, 900 - (strftime('%s', 'now') - strftime('%s', MIN(attempted_at)))) AS INTEGER) AS retry_after_seconds FROM login_attempts WHERE email = ? AND ip_hash = ? AND succeeded = 0 AND attempted_at > datetime('now', '-15 minutes')"
  ).bind(identifier, ipHash).first<{ count: number; retry_after_seconds: number | null }>();

  if (Number(recent?.count) >= 8) {
    const retryAfterSeconds = Math.max(Number(recent?.retry_after_seconds) || 900, 60);
    const retryMinutes = Math.max(Math.ceil(retryAfterSeconds / 60), 1);
    context.header("Retry-After", String(retryAfterSeconds));
    await writeSecurityAudit(context, { action: "AUTH_LOGIN_RATE_LIMITED", targetType: "USER", outcome: "FAILURE", context: { portal: auditPortal } });
    throw new ApiError(
      429,
      "LOGIN_RATE_LIMITED",
      `Too many sign-in attempts. Please try again in ${retryMinutes} minute${retryMinutes === 1 ? "" : "s"}.`,
      { retryAfterSeconds }
    );
  }

  type LoginUserRow = {
    id: string;
    email: string;
    password_hash: string;
    is_active: number;
    role: AppBindings["Variables"]["user"]["role"];
    must_change_password: number;
    password_version?: number | null;
    password_changed_at?: string | null;
    created_at?: string | null;
    last_successful_login_at?: string | null;
    is_employee: number;
    is_client: number;
  };

  const user = isSuperAdminEntry
    ? await context.env.DB.prepare(`
        SELECT id,email,password_hash,is_active,role,must_change_password,password_version,password_changed_at,
          created_at,last_successful_login_at,0 AS is_employee,0 AS is_client
        FROM users WHERE lower(email)=? AND role='SUPER_ADMIN' LIMIT 1
      `).bind(identifier).first<LoginUserRow>()
    : identifier.includes("@")
    ? await context.env.DB.prepare(`
        SELECT u.id, u.email, u.password_hash, u.is_active, u.role, u.must_change_password,
          u.password_version, u.password_changed_at, u.created_at, u.last_successful_login_at,
          EXISTS(SELECT 1 FROM employees e WHERE e.user_id = u.id) AS is_employee,
          EXISTS(SELECT 1 FROM clients c WHERE c.user_id = u.id) AS is_client
        FROM users u
        WHERE lower(u.email) = ?
           OR u.id IN (SELECT user_id FROM employees WHERE lower(email) = ?)
           OR u.id IN (SELECT user_id FROM clients WHERE lower(email) = ?)
        LIMIT 1
      `).bind(identifier, identifier, identifier).first<LoginUserRow>()
    : await context.env.DB.prepare(`
        SELECT u.id, u.email, u.password_hash, u.is_active, u.role, u.must_change_password,
          u.password_version, u.password_changed_at, u.created_at, u.last_successful_login_at,
          EXISTS(SELECT 1 FROM employees e WHERE e.user_id = u.id) AS is_employee,
          EXISTS(SELECT 1 FROM clients c WHERE c.user_id = u.id) AS is_client
        FROM users u
        WHERE lower(u.email) = ?
           OR u.id IN (
             SELECT user_id FROM employees WHERE lower(employee_code) = ? OR lower(id) = ? OR lower(email) = ?
             UNION
             SELECT user_id FROM clients WHERE lower(client_code) = ? OR lower(id) = ? OR lower(email) = ?
           )
           OR lower(u.id) = ?
        LIMIT 1
      `).bind(identifier, identifier, identifier, identifier, identifier, identifier, identifier, identifier).first<LoginUserRow>();

  const entryAllowed = Boolean(user && (isSuperAdminEntry ? user.role === "SUPER_ADMIN" : user.role !== "SUPER_ADMIN") &&
    (user.role !== "ADMIN" || user.is_employee));
  const verifiedPassword = await verifyPassword(input.password, entryAllowed && user ? user.password_hash : DUMMY_PASSWORD_HASH);
  let passwordValid = entryAllowed && verifiedPassword;
  let matchedEmailAsPassword = false;
  // Keep temporary customer credential compatibility confined to the customer entry point.
  if (!isSuperAdminEntry && entryAllowed && !passwordValid && user && !isAdministrativeRole(user.role) && (user.password_version ?? 1) <= 1 && (user.role === "CLIENT" || user.is_client || user.role === "EMPLOYEE" || user.is_employee)) {
    const inputPass = input.password.trim().toLowerCase();
    const userEmail = (user.email ?? "").trim().toLowerCase();
    const ident = identifier.trim().toLowerCase();
    if (userEmail && (inputPass === userEmail || inputPass === ident)) {
      passwordValid = true;
      matchedEmailAsPassword = true;
    }
  }

  if (passwordValid && user?.is_active && Boolean(user.must_change_password) && (user.password_version ?? 1) <= 1) {
    const credTimestamp = user.password_changed_at || user.created_at;
    if (credTimestamp) {
      const credTime = new Date(credTimestamp).getTime();
      const ageMs = Date.now() - credTime;
      const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
      if (!Number.isNaN(credTime) && ageMs > SEVEN_DAYS_MS) {
        await context.env.DB.prepare("INSERT INTO login_attempts (id, email, ip_hash, succeeded) VALUES (?, ?, ?, 0)").bind(crypto.randomUUID(), identifier, ipHash).run();
        await writeSecurityAudit(context, { actorId: user.id, action: "AUTH_LOGIN", targetType: "USER", targetId: user.id, outcome: "FAILURE", context: { portal: auditPortal, reason: "TEMPORARY_CREDENTIALS_EXPIRED" } });
        throw new ApiError(401, "TEMPORARY_CREDENTIALS_EXPIRED", "Your temporary credentials have expired after 7 days. Please contact your administrator to reset your credentials.");
      }
    }
  }

  const portalValid = isSuperAdminEntry || !portal
    || (portal === "ADMIN" && Boolean(user && isAdministrativeRole(user.role)))
    || (portal === "EMPLOYEE" && Boolean(user && (user.is_employee || (!isAdministrativeRole(user.role) && user.role !== "CLIENT"))))
    || (portal === "CLIENT" && Boolean(user && (user.is_client || user.role === "CLIENT")));

  if (Boolean(user?.is_active) && passwordValid && !portalValid) {
    await context.env.DB.prepare("INSERT INTO login_attempts (id, email, ip_hash, succeeded) VALUES (?, ?, ?, 0)").bind(crypto.randomUUID(), identifier, ipHash).run();
    await writeSecurityAudit(context, { actorId: user?.id, action: "AUTH_LOGIN", targetType: "USER", targetId: user?.id, outcome: "FAILURE", context: { portal: auditPortal, reason: "PORTAL_MISMATCH" } });
    if (user?.role === "CLIENT" || user?.is_client) {
      throw new ApiError(401, "PORTAL_MISMATCH", "This account is registered for Client Portal access. Please select the Client tab to sign in.", { portal: "CLIENT" });
    } else if (user?.is_employee || !isAdministrativeRole(user?.role ?? "EMPLOYEE")) {
      throw new ApiError(401, "PORTAL_MISMATCH", "This account is registered for Employee access. Please select the Employee tab to sign in.", { portal: "EMPLOYEE" });
    } else {
      throw new ApiError(401, "PORTAL_MISMATCH", "This account is registered for Administrator access. Please select the Admin tab to sign in.", { portal: "ADMIN" });
    }
  }

  const valid = Boolean(user?.is_active) && passwordValid && Boolean(portalValid);
  await context.env.DB.prepare("INSERT INTO login_attempts (id, email, ip_hash, succeeded) VALUES (?, ?, ?, ?)").bind(crypto.randomUUID(), identifier, ipHash, valid ? 1 : 0).run();
  if (!valid || !user) {
    await writeSecurityAudit(context, { actorId: user?.id, action: "AUTH_LOGIN", targetType: "USER", targetId: user?.id, outcome: "FAILURE", context: { portal: auditPortal } });
    throw new ApiError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
  }

  let mustChangeCleared = false;
  if (user.must_change_password) {
    const check = await checkUserMustChangePassword(context.env.DB, {
      id: user.id,
      role: user.role,
      must_change_password: user.must_change_password,
      password_version: user.password_version,
      password_changed_at: user.password_changed_at,
      created_at: user.created_at,
      last_successful_login_at: user.last_successful_login_at,
    });
    if (!check.mustChange) {
      user.must_change_password = 0;
      mustChangeCleared = true;
    }
  }

  const token = randomToken();
  const csrfToken = randomToken(24);
  const tokenHash = await sha256(`${token}:${context.env.SESSION_PEPPER}`);
  const ttl = Math.min(Math.max(Number(context.env.SESSION_TTL_HOURS) || 12, 1), 24);
  const idleMinutes = Math.min(Math.max(Number(context.env.SESSION_IDLE_MINUTES) || 60, 5), ttl * 60);
  const retentionDays = Math.min(Math.max(Number(context.env.SECURITY_RETENTION_DAYS) || 90, 30), 365);
  const statements: D1PreparedStatement[] = [
    // Web idle expiry is still enforced by requireAuth. Keep its row until absolute expiry
    // so a scoped mobile tracking permit can continue during a shift with the screen locked.
    context.env.DB.prepare("DELETE FROM sessions WHERE expires_at <= CURRENT_TIMESTAMP"),
    context.env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < datetime('now', ?)").bind(`-${retentionDays} days`),
    context.env.DB.prepare("DELETE FROM login_attempts WHERE (email = ? OR email = ?) AND ip_hash = ? AND succeeded = 0").bind(identifier, user.email.toLowerCase(), ipHash),
    context.env.DB.prepare(`DELETE FROM security_audit_logs AS a WHERE created_at < datetime('now', ?) AND NOT COALESCE(${privateSecurityAuditScope}, 0)`).bind(`-${retentionDays} days`),
    context.env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, idle_expires_at, last_seen_at) VALUES (?, ?, ?, ?, datetime('now', ?), datetime('now', ?), CURRENT_TIMESTAMP)")
      .bind(crypto.randomUUID(), user.id, tokenHash, csrfToken, `+${ttl} hours`, `+${idleMinutes} minutes`),
    mustChangeCleared
      ? context.env.DB.prepare("UPDATE users SET last_successful_login_at=CURRENT_TIMESTAMP, must_change_password=0, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(user.id)
      : context.env.DB.prepare("UPDATE users SET last_successful_login_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(user.id),
    ...(matchedEmailAsPassword
      ? [context.env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await hashPassword(input.password.trim().toLowerCase()), user.id)]
      : []),
  ];
  const priorToken = getCookie(context, sessionCookieName);
  if (priorToken) statements.unshift(context.env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(`${priorToken}:${context.env.SESSION_PEPPER}`)));
  await context.env.DB.batch(statements);
  await writeSecurityAudit(context, { actorId: user.id, actorRole:user.role, action: "AUTH_LOGIN", targetType: "USER", targetId: user.id, context: { portal: auditPortal } });
  const session = await readAuthenticatedSession(context, tokenHash);
  const response = await sessionResponse(context, session.user, csrfToken);
  context.header("Cache-Control", "private, no-store");
  setCookie(context, sessionCookieName, token, { httpOnly: true, secure: context.env.ENVIRONMENT !== "development", sameSite: "Strict", path: "/", maxAge: ttl * 3600 });
  return context.json(response);
}

authRoutes.post("/login", context => handleLogin(context, "CUSTOMER"));
authRoutes.post("/super-admin/login", context => {
  context.header("Cache-Control", "private, no-store");
  return handleLogin(context, "SUPER_ADMIN");
});

authRoutes.use("/me", async (context, next) => {
  if (await activeReset(context.env)) context.set("observePlanChanges", false);
  return next();
}, requireAuth);
async function sessionResponse(context: Context<AppBindings>, user: AppBindings["Variables"]["user"], csrfToken: string) {
  const planInfo = await getActivePlan(context);
  return {
    user,
    csrfToken,
    plan: {
      name: planInfo.plan,
      features: planInfo.features,
      valid: planInfo.valid,
      developmentAttendanceMode: planInfo.developmentAttendanceMode,
    },
  };
}

authRoutes.get("/me", async (context) =>
  context.json(await sessionResponse(context, context.get("user"), context.get("csrfToken"))),
);

authRoutes.use("/logout", requireAuth, requireCsrf);
authRoutes.post("/logout", async (context) => {
  const user = context.get("user");
  await context.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(context.get("sessionId")).run();
  // Cookie revocation already blocks collection even on databases awaiting the tracking migration.
  await closeMobileTrackingSessions(context.env.DB, "LOGOUT", context.get("sessionId")).run().catch(() => undefined);
  await writeSecurityAudit(context, { actorId: user.id, action: "AUTH_LOGOUT", targetType: "USER", targetId: user.id,
    context: { portal: user.role === "SUPER_ADMIN" ? "SUPER_ADMIN" : "CUSTOMER" } });
  deleteCookie(context, sessionCookieName, { path: "/" });
  return context.body(null, 204);
});

async function changePassword(context: Context<AppBindings>) {
  const input = await parseJson(context, passwordChangeSchema);
  const user = context.get("user");
  if (input.newPassword.toLowerCase() === user.email.toLowerCase()) {
    throw new ApiError(422, "PASSWORD_CANNOT_BE_EMAIL", "New password cannot be identical to your registered email address");
  }
  const dbUser = await context.env.DB.prepare("SELECT password_hash, email, must_change_password FROM users WHERE id=? AND is_active=1").bind(user.id).first<{ password_hash: string; email: string; must_change_password: number }>();
  if (!dbUser) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  }
  if (!dbUser.must_change_password) {
    if (!input.currentPassword) {
      throw new ApiError(400, "CURRENT_PASSWORD_REQUIRED", "Current password is required");
    }
    const currentMatches = await verifyPassword(input.currentPassword, dbUser.password_hash);
    if (!currentMatches) {
      await writeSecurityAudit(context, { actorId: user.id, action: "AUTH_PASSWORD_CHANGE", targetType: "USER", targetId: user.id, outcome: "FAILURE" });
      throw new ApiError(401, "PASSWORD_INCORRECT", "Current password is incorrect");
    }
  } else if (input.currentPassword) {
    const currentMatches = (await verifyPassword(input.currentPassword, dbUser.password_hash)) || (!isAdministrativeRole(user.role) && input.currentPassword.trim().toLowerCase() === dbUser.email.toLowerCase());
    if (!currentMatches) {
      await writeSecurityAudit(context, { actorId: user.id, action: "AUTH_PASSWORD_CHANGE", targetType: "USER", targetId: user.id, outcome: "FAILURE" });
      throw new ApiError(401, "PASSWORD_INCORRECT", "Current password is incorrect");
    }
  }
  const replacement = await hashPassword(input.newPassword);
  const token = randomToken();
  const csrfToken = randomToken(24);
  const tokenHash = await sha256(`${token}:${context.env.SESSION_PEPPER}`);
  const ttl = Math.min(Math.max(Number(context.env.SESSION_TTL_HOURS) || 12, 1), 24);
  const idleMinutes = Math.min(Math.max(Number(context.env.SESSION_IDLE_MINUTES) || 60, 5), ttl * 60);

  await context.env.DB.batch([
    context.env.DB.prepare("UPDATE users SET password_hash=?, password_version=password_version+1, password_changed_at=CURRENT_TIMESTAMP, must_change_password=0, updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(replacement, user.id),
    context.env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(user.id),
    context.env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, idle_expires_at, last_seen_at) VALUES (?, ?, ?, ?, datetime('now', ?), datetime('now', ?), CURRENT_TIMESTAMP)")
      .bind(crypto.randomUUID(), user.id, tokenHash, csrfToken, `+${ttl} hours`, `+${idleMinutes} minutes`),
  ]);
  await writeSecurityAudit(context, { actorId: user.id, action: "AUTH_PASSWORD_CHANGE", targetType: "USER", targetId: user.id, outcome: "SUCCESS" });
  setCookie(context, sessionCookieName, token, { httpOnly: true, secure: context.env.ENVIRONMENT !== "development", sameSite: "Strict", path: "/", maxAge: ttl * 3600 });
  return context.json({ success: true, csrfToken });
}

authRoutes.use("/password", requireAuth, requireCsrf);
authRoutes.post("/password", changePassword);
authRoutes.use("/change-password", requireAuth, requireCsrf);
authRoutes.post("/change-password", changePassword);

authRoutes.use("/profile", requireAuth, requireCsrf);
function maskAccountNumber(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length <= 4 ? trimmed : `${"*".repeat(trimmed.length - 4)}${trimmed.slice(-4)}`;
}

function maskIfscCode(value: string | null | undefined) {
  if (!value) return null;
  return "*".repeat(value.trim().length);
}

authRoutes.get("/profile", async (context) => {
  const user = context.get("user");
  const profile = await context.env.DB.prepare(`SELECT u.id, u.email, u.display_name displayName, u.role,
      COALESCE(d.name, u.department) department, u.department_id departmentId, u.address,
      u.emergency_contact_number emergencyContactNumber, u.bank_account_number bankAccountNumber,
      u.bank_name bankName, u.bank_ifsc_code bankIfscCode, u.bank_branch_name bankBranchName,
      e.employee_code employeeCode, e.designation, e.salary_paise salaryPaise, e.joining_date joiningDate,
      e.contact_number contactNumber
    FROM users u
    LEFT JOIN departments d ON d.id=u.department_id
    LEFT JOIN employees e ON e.user_id=u.id
    WHERE u.id=? LIMIT 1`).bind(user.id).first<any>();
  if (!profile) throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  const documents = await context.env.DB.prepare(`SELECT id, file_name fileName, content_type contentType,
      size_bytes sizeBytes, created_at createdAt
    FROM user_documents WHERE user_id=? ORDER BY created_at DESC`).bind(user.id).all();
  return context.json({
    profile: {
      id: profile.id,
      email: profile.email,
      displayName: profile.displayName,
      role: profile.role,
      department: profile.department,
      departmentId: profile.departmentId,
      address: profile.address,
      emergencyContactNumber: profile.emergencyContactNumber,
      contactNumber: profile.contactNumber,
      designation: profile.designation,
      salaryPaise: profile.salaryPaise,
      joiningDate: profile.joiningDate,
      bankName: profile.bankName,
      bankBranchName: profile.bankBranchName,
      bankAccountNumberMasked: maskAccountNumber(profile.bankAccountNumber),
      bankIfscCodeMasked: maskIfscCode(profile.bankIfscCode),
    },
    documents: documents.results ?? [],
  });
});

authRoutes.get("/profile/documents/:documentId/download", async (context) => {
  const user = context.get("user");
  const documentId = context.req.param("documentId");
  const document = await context.env.DB.prepare("SELECT r2_key r2Key, file_name fileName, content_type contentType FROM user_documents WHERE id=? AND user_id=?")
    .bind(documentId, user.id).first<{ r2Key: string; fileName: string; contentType: string }>();
  if (!document) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found");
  const object = await context.env.DOCUMENTS.get(document.r2Key);
  if (!object) throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document file not found");
  return new Response(object.body, { headers: { "Content-Type": document.contentType, "Content-Disposition": `attachment; filename="${safeStorageSegment(document.fileName)}"` } });
});

authRoutes.patch("/profile", async (context) => {
  const user = context.get("user");
  const input = await parseJson(context, profileUpdateSchema);
  const targetEmail = input.email ? input.email.trim().toLowerCase() : user.email.toLowerCase();
  const emailChanged = targetEmail !== user.email.toLowerCase();

  if (emailChanged) {
    if (!input.currentPassword || input.currentPassword.trim().length === 0) {
      throw new ApiError(400, "CURRENT_PASSWORD_REQUIRED", "Current password is required to change your email address");
    }

    const dbUser = await context.env.DB.prepare(
      "SELECT password_hash FROM users WHERE id = ?"
    ).bind(user.id).first<{ password_hash: string }>();

    if (!dbUser || !(await verifyPassword(input.currentPassword, dbUser.password_hash))) {
      throw new ApiError(401, "PASSWORD_INCORRECT", "The current password provided is incorrect");
    }

    const existingUser = await context.env.DB.prepare(
      "SELECT id FROM users WHERE LOWER(email) = ? AND id != ?"
    ).bind(targetEmail, user.id).first();
    if (existingUser) {
      throw new ApiError(409, "EMAIL_ALREADY_EXISTS", "This email address is already in use by another account.");
    }

    const existingEmp = await context.env.DB.prepare(
      "SELECT id FROM employees WHERE LOWER(email) = ? AND (user_id IS NULL OR user_id != ?)"
    ).bind(targetEmail, user.id).first();
    if (existingEmp) {
      throw new ApiError(409, "EMAIL_ALREADY_EXISTS", "This email address is already in use by another account.");
    }

    const existingClient = await context.env.DB.prepare(
      "SELECT id FROM clients WHERE LOWER(email) = ? AND (user_id IS NULL OR user_id != ?)"
    ).bind(targetEmail, user.id).first();
    if (existingClient) {
      throw new ApiError(409, "EMAIL_ALREADY_EXISTS", "This email address is already in use by another account.");
    }
  }

  const statements = [
    context.env.DB.prepare("UPDATE users SET display_name=?, email=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
      .bind(input.displayName, targetEmail, user.id),
  ];
  if (user.role === "CLIENT" && user.clientId) {
    statements.push(
      context.env.DB.prepare("UPDATE clients SET full_name=?, email=?, contact_number=COALESCE(?, contact_number), updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(input.displayName, targetEmail, input.contactNumber ?? null, user.clientId)
    );
  } else if (user.employeeId) {
    statements.push(
      context.env.DB.prepare("UPDATE employees SET full_name=?, email=?, contact_number=COALESCE(?, contact_number), updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(input.displayName, targetEmail, input.contactNumber ?? null, user.employeeId)
    );
  }
  if (emailChanged) {
    const currentSessionId = context.get("sessionId");
    statements.push(
      context.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?")
        .bind(user.id, currentSessionId)
    );
  }
  await context.env.DB.batch(statements);
  await writeSecurityAudit(context, {
    actorId: user.id,
    action: "USER_PROFILE_UPDATED",
    targetType: "USER",
    targetId: user.id,
    context: {
      displayName: input.displayName,
      contactNumber: input.contactNumber ?? null,
      emailChanged,
      newEmail: emailChanged ? targetEmail : null,
      oldEmail: emailChanged ? user.email : null,
    },
  });
  return context.json({
    success: true,
    displayName: input.displayName,
    email: targetEmail,
    contactNumber: input.contactNumber ?? user.contactNumber,
  });
});

authRoutes.use("/profile/photo", requireAuth);
authRoutes.get("/profile/photo", async (context) => {
  const user = context.get("user");
  return getUserAvatarResponse(context, user.id);
});

authRoutes.use("/profile/photo", requireAuth, requireCsrf);
authRoutes.post("/profile/photo", async (context) => {
  const user = context.get("user");
  const formData = await context.req.formData().catch(() => {
    throw new ApiError(400, "BAD_REQUEST", "Expected multipart/form-data upload");
  });
  const file = formData.get("file") || formData.get("avatar") || formData.get("photo") || formData.get("image");
  if (!file || typeof file === "string") {
    throw new ApiError(422, "MISSING_FILE", "Please provide an image file in the 'file' or 'photo' field");
  }
  const result = await saveUserAvatar(context, user.id, file);
  return context.json(result);
});

authRoutes.delete("/profile/photo", async (context) => {
  const user = context.get("user");
  const result = await deleteUserAvatar(context, user.id);
  return context.json(result);
});

authRoutes.get("/reset-password/validate", async (context) => {
  const token = context.req.query("token") || "";
  const { user } = await validatePasswordResetToken(context.env, token);
  return context.json({
    valid: true,
    email: user.email,
    displayName: user.display_name,
  });
});

authRoutes.post("/reset-password/confirm", async (context) => {
  const input = await parseJson(context, passwordResetConfirmSchema);
  const { user } = await completePasswordReset(context.env, input.token, input.password);
  await writeSecurityAudit(context, {
    actorId: user.id,
    action: "USER_PASSWORD_RESET_COMPLETED",
    targetType: "USER",
    targetId: user.id,
    context: { email: user.email },
  });
  return context.json({
    success: true,
    message: "Password has been successfully updated. You can now log in with your new permanent password.",
  });
});
