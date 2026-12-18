export const API_URL = import.meta.env.VITE_API_URL || "";
let csrfToken: string | null = sessionStorage.getItem("csrfToken");
const inFlightGets = new Map<string, Promise<unknown>>();

export const sessionInvalidatedEvent = "tavattam:session-invalidated";

export class ApiClientError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: string, public readonly details?: unknown) { super(message); }
}

export function setCsrfToken(token: string | null) {
  csrfToken = token;
  // A pending read belongs to the session that started it. Never let a new
  // login or a cleared session join an older user's request.
  inFlightGets.clear();
  if (token) sessionStorage.setItem("csrfToken", token); else sessionStorage.removeItem("csrfToken");
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const requestCsrfToken = csrfToken;
  const headers = new Headers(init.headers);
  const isUpload = init.body instanceof FormData && Array.from(init.body.values()).some((value) => value instanceof File && value.size > 0);
  const uploadId = isUpload ? crypto.randomUUID() : undefined;
  const body = init.body instanceof FormData ? await prepareFormDataForUpload(init.body, uploadId) : init.body;
  if (isUpload) window.dispatchEvent(new CustomEvent("tavattam:upload-preparation-progress", { detail: { uploadId, phase: "uploading", completed: 1, total: 1 } }));
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (csrfToken && !["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase())) headers.set("X-CSRF-Token", csrfToken);
  const normalizedPath = path.startsWith("/api") ? path : `/api${path}`;
  const method = (init.method ?? "GET").toUpperCase();
  const canDeduplicate = ["GET", "HEAD"].includes(method) && !init.signal;
  const requestKey = canDeduplicate
    ? `${method}:${API_URL}${normalizedPath}:${Array.from(headers.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join("&")}`
    : undefined;
  const existing = requestKey ? inFlightGets.get(requestKey) : undefined;
  if (existing) return existing as Promise<T>;

  const request = (async () => {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${normalizedPath}`, { ...init, body, headers, credentials: "include" });
  } catch (error) {
    if (isUpload) window.dispatchEvent(new CustomEvent("tavattam:upload-preparation-progress", { detail: { uploadId, phase: "error", completed: 1, total: 1 } }));
    throw error;
  }
  if (isUpload) window.dispatchEvent(new CustomEvent("tavattam:upload-preparation-progress", { detail: { uploadId, phase: response.ok ? "complete" : "error", completed: 1, total: 1 } }));
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: { message: "Request failed", code: "REQUEST_FAILED" } })) as { error?: { message?: string; code?: string; details?: unknown } };
    const code = body.error?.code ?? "REQUEST_FAILED";
    if (response.status === 401 && normalizedPath !== "/api/auth/me" &&
        !init.signal?.aborted && requestCsrfToken === csrfToken && (code === "SESSION_EXPIRED" || code === "AUTH_REQUIRED")) {
      window.dispatchEvent(new Event(sessionInvalidatedEvent));
    }
    throw new ApiClientError(body.error?.message ?? "Request failed", response.status, code, body.error?.details);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
  })();
  if (!requestKey) return request;
  inFlightGets.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (inFlightGets.get(requestKey) === request) inFlightGets.delete(requestKey);
  }
}
import { prepareFormDataForUpload } from "./imageOptimization";

