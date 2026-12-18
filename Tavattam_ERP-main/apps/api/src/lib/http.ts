import type { Context } from "hono";
import type { ZodType } from "zod";
import type { AppBindings } from "../types";

export class ApiError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 502 | 503,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export async function parseJson<T>(context: Context<AppBindings>, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try { body = await context.req.json(); } catch { throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON"); }
  const result = schema.safeParse(body);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const message = firstIssue?.message ?? "One or more fields are invalid";
    const details = result.error.flatten().fieldErrors;
    throw new ApiError(422, "VALIDATION_ERROR", message, details);
  }
  return result.data;
}

export async function parseJsonOptional<T>(context: Context<AppBindings>, schema: ZodType<T>, defaultValue: T): Promise<T> {
  let body: unknown;
  try {
    const text = await context.req.text();
    if (!text || text.trim() === "") return defaultValue;
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const message = firstIssue?.message ?? "One or more fields are invalid";
    const details = result.error.flatten().fieldErrors;
    throw new ApiError(422, "VALIDATION_ERROR", message, details);
  }
  return result.data;
}

export function jsonObject(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}
