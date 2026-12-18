import type { Env } from "../types";
import { ApiError } from "../lib/http";
import { hashPassword, sha256 } from "../lib/crypto";

export async function ensurePasswordResetTable(db: D1Database): Promise<void> {
  await db.prepare(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_by TEXT
    )
  `).run();
}

export function generateSecureToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashResetToken(token: string, pepper: string): Promise<string> {
  return sha256(`${token}:${pepper}`);
}

export async function createPasswordResetToken(
  env: Env,
  userId: string,
  actorId: string,
): Promise<{ token: string; expiresAt: string }> {
  await ensurePasswordResetTable(env.DB);

  // Rate limiting: check recent tokens for this user in the last hour
  const recentRes = await env.DB.prepare(
    "SELECT count(*) as count FROM password_reset_tokens WHERE user_id = ? AND created_at > datetime('now', '-1 hour')"
  ).bind(userId).first<{ count: number }>();

  if (Number(recentRes?.count || 0) >= 5) {
    throw new ApiError(429, "RESET_RATE_LIMITED", "Too many password reset requests for this user. Please try again later.");
  }

  const rawToken = generateSecureToken();
  const tokenHash = await hashResetToken(rawToken, env.SESSION_PEPPER);
  const tokenId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  await env.DB.prepare(
    "INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_by) VALUES (?, ?, ?, ?, ?)"
  ).bind(tokenId, userId, tokenHash, expiresAt, actorId).run();

  return { token: rawToken, expiresAt };
}

export async function validatePasswordResetToken(
  env: Env,
  token: string,
): Promise<{ tokenRecord: any; user: any }> {
  await ensurePasswordResetTable(env.DB);

  if (!token || typeof token !== "string" || token.trim().length === 0) {
    throw new ApiError(400, "INVALID_TOKEN", "Password reset token is required");
  }

  const tokenHash = await hashResetToken(token.trim(), env.SESSION_PEPPER);
  const tokenRecord = await env.DB.prepare(
    "SELECT id, user_id, token_hash, expires_at, used_at, created_at, created_by FROM password_reset_tokens WHERE token_hash = ?"
  ).bind(tokenHash).first<any>();

  if (!tokenRecord) {
    throw new ApiError(400, "INVALID_TOKEN", "Invalid or expired password reset link");
  }

  if (tokenRecord.used_at) {
    throw new ApiError(400, "TOKEN_ALREADY_USED", "This password reset link has already been used. Please request a new one.");
  }

  const expiresDate = new Date(tokenRecord.expires_at);
  if (isNaN(expiresDate.getTime()) || expiresDate.getTime() < Date.now()) {
    throw new ApiError(400, "TOKEN_EXPIRED", "This password reset link has expired. Please request a new one.");
  }

  const user = await env.DB.prepare(
    "SELECT id, email, display_name, role, is_active FROM users WHERE id = ?"
  ).bind(tokenRecord.user_id).first<any>();

  if (!user) {
    throw new ApiError(404, "USER_NOT_FOUND", "User account associated with this reset link was not found");
  }

  if (!user.is_active) {
    throw new ApiError(403, "ACCOUNT_DISABLED", "This account is inactive. Please contact an administrator.");
  }

  return { tokenRecord, user };
}

export async function completePasswordReset(
  env: Env,
  token: string,
  newPassword: string,
): Promise<{ user: any }> {
  const { tokenRecord, user } = await validatePasswordResetToken(env, token);

  const cleanPassword = newPassword?.trim() ?? "";
  if (cleanPassword.length < 8) {
    throw new ApiError(422, "PASSWORD_TOO_SHORT", "Password must be at least 8 characters long");
  }

  if (cleanPassword.length > 128) {
    throw new ApiError(422, "PASSWORD_TOO_LONG", "Password must not exceed 128 characters");
  }

  if (user.email && cleanPassword.toLowerCase() === user.email.toLowerCase()) {
    throw new ApiError(422, "PASSWORD_CANNOT_BE_EMAIL", "Password cannot be identical to your email address");
  }

  const passwordHash = await hashPassword(cleanPassword);

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET password_hash = ?, password_changed_at = CURRENT_TIMESTAMP, password_version = password_version + 1, must_change_password = 0 WHERE id = ?"
    ).bind(passwordHash, user.id),
    env.DB.prepare(
      "UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).bind(tokenRecord.id),
    env.DB.prepare(
      "DELETE FROM sessions WHERE user_id = ?"
    ).bind(user.id),
  ]);

  return { user };
}

