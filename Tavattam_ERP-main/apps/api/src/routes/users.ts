import { Hono } from "hono";
import type { AppBindings } from "../types";
import { getUserAvatarResponse, saveUserAvatar, deleteUserAvatar } from "../services/user-avatar.service";
import { ApiError } from "../lib/http";

export const userRoutes = new Hono<AppBindings>();

// GET /api/users/:userId/avatar
userRoutes.get("/:userId/avatar", async (context) => {
  const userId = context.req.param("userId");
  return getUserAvatarResponse(context, userId);
});

// POST /api/users/:userId/avatar
userRoutes.post("/:userId/avatar", async (context) => {
  const userId = context.req.param("userId");
  const formData = await context.req.formData().catch(() => {
    throw new ApiError(400, "BAD_REQUEST", "Expected multipart/form-data upload");
  });

  const file =
    formData.get("file") ||
    formData.get("avatar") ||
    formData.get("photo") ||
    formData.get("image");

  if (!file || typeof file === "string") {
    throw new ApiError(422, "MISSING_FILE", "Please provide an image file in the 'file' or 'avatar' field");
  }

  const result = await saveUserAvatar(context, userId, file);
  return context.json(result);
});

// DELETE /api/users/:userId/avatar
userRoutes.delete("/:userId/avatar", async (context) => {
  const userId = context.req.param("userId");
  const result = await deleteUserAvatar(context, userId);
  return context.json(result);
});
