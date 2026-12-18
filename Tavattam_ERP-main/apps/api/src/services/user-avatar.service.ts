import type { Context } from "hono";
import type { UserRole } from "@tavattam/shared";
import type { AppBindings } from "../types";
import { ApiError } from "../lib/http";
import { canManageAccount, isAdministrativeRole } from "../lib/permissions";
import { writeSecurityAudit } from "../lib/security-audit";
import { convertImageToWebP, WEBP_CONTENT_TYPE } from "../lib/image-processing";

export async function getUserAvatarResponse(
  context: Context<AppBindings>,
  userId: string
): Promise<Response> {
  const user = await context.env.DB.prepare(
    "SELECT id, role, avatar_url, avatar_r2_key FROM users WHERE id = ?"
  ).bind(userId).first<{ id: string; role: string; avatar_url: string | null; avatar_r2_key: string | null }>();

  if (!user || ((user.role === "SUPER_ADMIN" || user.role === "OWNER") && !canManageAccount(context.get("user").role, user.role) && user.id !== context.get("user").id) ||
    (!user.avatar_url && !user.avatar_r2_key)) {
    throw new ApiError(404, "AVATAR_NOT_FOUND", "User has no profile photo");
  }

  // Fallback for environments without R2 (or base64 stored in mock)
  if (user.avatar_r2_key && user.avatar_r2_key.startsWith("base64:")) {
    const parts = user.avatar_r2_key.split(":");
    const contentType = parts[1] || "image/webp";
    const base64Data = parts.slice(2).join(":");
    const binaryString = atob(base64Data);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return new Response(bytes, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  // Retrieve from Cloudflare R2
  if (user.avatar_r2_key && context.env.DOCUMENTS?.get) {
    const object = await context.env.DOCUMENTS.get(user.avatar_r2_key);
    if (object) {
      return new Response(object.body, {
        headers: {
          "Content-Type": object.httpMetadata?.contentType || "image/webp",
          "Cache-Control": "private, max-age=3600",
        },
      });
    }
  }

  throw new ApiError(404, "AVATAR_NOT_FOUND", "Profile photo file not found");
}

export async function saveUserAvatar(
  context: Context<AppBindings>,
  targetUserId: string,
  file: File | Blob
): Promise<{ success: boolean; avatarUrl: string }> {
  const actor = context.get("user");
  const isSelf = actor.id === targetUserId;
  const isAdmin = isAdministrativeRole(actor.role) || actor.permissions?.includes("users.update");

  if (!isSelf && !isAdmin) {
    throw new ApiError(403, "FORBIDDEN", "You are not authorized to update another user's profile photo");
  }

  const user = await context.env.DB.prepare(
    "SELECT id, role, avatar_r2_key FROM users WHERE id = ?"
  ).bind(targetUserId).first<{ id: string; role: string; avatar_r2_key: string | null }>();

  if (!user || (user.role === "SUPER_ADMIN" && actor.role !== "SUPER_ADMIN")) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  }
  if (!isSelf && !canManageAccount(actor.role, user.role as UserRole)) {
    throw new ApiError(403, "FORBIDDEN", "Only a Super Admin can manage another Admin's profile photo.");
  }

  const upload = file instanceof File ? file : new File([file], "avatar", { type: file.type });
  const converted = await convertImageToWebP(context.env.IMAGES, upload);
  const buffer = converted.body;
  const format = "webp";
  const contentType = WEBP_CONTENT_TYPE;

  // Clean up previous avatar from R2 if one existed
  if (user.avatar_r2_key && !user.avatar_r2_key.startsWith("base64:") && context.env.DOCUMENTS?.delete) {
    await context.env.DOCUMENTS.delete(user.avatar_r2_key).catch(() => {});
  }

  const r2Key = `avatars/${targetUserId}_${Date.now()}.${format}`;
  let storageKey = r2Key;

  if (context.env.DOCUMENTS?.put) {
    await context.env.DOCUMENTS.put(r2Key, buffer, {
      httpMetadata: { contentType },
      customMetadata: {
        userId: targetUserId,
        uploadedBy: actor.id,
        uploadedAt: new Date().toISOString(),
      },
    });
  } else {
    // Fallback when R2 is not bound (e.g. testing)
    const uint8 = new Uint8Array(buffer);
    let binary = "";
    for (let i = 0; i < uint8.byteLength; i++) {
      binary += String.fromCharCode(uint8[i] ?? 0);
    }
    const b64 = btoa(binary);
    storageKey = `base64:${contentType}:${b64}`;
  }

  const avatarUrl = `/api/users/${targetUserId}/avatar?v=${Date.now()}`;

  await context.env.DB.prepare(
    "UPDATE users SET avatar_url = ?, avatar_r2_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).bind(avatarUrl, storageKey, targetUserId).run();

  await writeSecurityAudit(context, {
    actorId: actor.id,
    action: "USER_AVATAR_UPDATED",
    targetType: "USER",
    targetId: targetUserId,
    context: { isSelf, format },
  });

  return { success: true, avatarUrl };
}

export async function deleteUserAvatar(
  context: Context<AppBindings>,
  targetUserId: string
): Promise<{ success: boolean }> {
  const actor = context.get("user");
  const isSelf = actor.id === targetUserId;
  const isAdmin = isAdministrativeRole(actor.role) || actor.permissions?.includes("users.update");

  if (!isSelf && !isAdmin) {
    throw new ApiError(403, "FORBIDDEN", "You are not authorized to remove another user's profile photo");
  }

  const user = await context.env.DB.prepare(
    "SELECT id, role, avatar_r2_key FROM users WHERE id = ?"
  ).bind(targetUserId).first<{ id: string; role: string; avatar_r2_key: string | null }>();

  if (!user || (user.role === "SUPER_ADMIN" && actor.role !== "SUPER_ADMIN")) {
    throw new ApiError(404, "USER_NOT_FOUND", "User not found");
  }
  if (!isSelf && !canManageAccount(actor.role, user.role as UserRole)) {
    throw new ApiError(403, "FORBIDDEN", "Only a Super Admin can manage another Admin's profile photo.");
  }

  if (user.avatar_r2_key && !user.avatar_r2_key.startsWith("base64:") && context.env.DOCUMENTS?.delete) {
    await context.env.DOCUMENTS.delete(user.avatar_r2_key).catch(() => {});
  }

  await context.env.DB.prepare(
    "UPDATE users SET avatar_url = NULL, avatar_r2_key = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).bind(targetUserId).run();

  await writeSecurityAudit(context, {
    actorId: actor.id,
    action: "USER_AVATAR_REMOVED",
    targetType: "USER",
    targetId: targetUserId,
    context: { isSelf },
  });

  return { success: true };
}
