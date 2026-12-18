import { z } from "zod";
import { sha256 } from "../lib/crypto";

const reply = z.object({
  snappedPoints: z.array(z.object({
    originalIndex: z.number().int().min(0).max(99).optional(),
    location: z.object({ latitude: z.number(), longitude: z.number() }).optional().catch(undefined),
  })).min(3).max(2000),
  warningMessage: z.string().optional(),
});
type RoadsResult = z.infer<typeof reply>;
const recent = new Map<string, { result: RoadsResult | null; expiresAt: number }>();
const unavailable = new Map<string, number>();
const providerCooldown = new Map<string, number>();
const pending = new Set<string>();
const userLimits = new Map<string, { count: number; expiresAt: number }>();
const CACHE_LIMIT = 128;

// The caller has already authorized the session and verified the stored fixes.
export async function matchEmployeeRoads(key: string, userId: string, fixes: { latitude: number; longitude: number }[]):
  Promise<{ result: RoadsResult | null; retryAfterMs?: number }> {
  const path = fixes.map(({ latitude, longitude }) => `${latitude},${longitude}`).join("|");
  const credentialId = await sha256(key);
  const cacheId = await sha256(`${credentialId}:${path}`);
  const now = Date.now();
  const cached = recent.get(cacheId);
  if (cached && cached.expiresAt > now) return { result: cached.result };
  if ((unavailable.get(credentialId) ?? 0) > now) return { result: null };
  const coolingUntil = providerCooldown.get(credentialId) ?? 0;
  if (coolingUntil > now) return { result: null, retryAfterMs: coolingUntil - now };
  if (pending.has(cacheId) || pending.size >= 16) return { result: null, retryAfterMs: 5_000 };
  const userKey = `${credentialId}:${userId}`;
  const current = userLimits.get(userKey);
  if (!current || current.expiresAt <= now) {
    for (const [id, window] of userLimits) if (window.expiresAt <= now) userLimits.delete(id);
    if (userLimits.size >= CACHE_LIMIT) return { result: null, retryAfterMs: 60_000 };
    userLimits.set(userKey, { count: 1, expiresAt: now + 60_000 });
  } else {
    if (current.count >= 32) return { result: null, retryAfterMs: current.expiresAt - now };
    current.count++;
  }

  let result: RoadsResult | null = null;
  pending.add(cacheId);
  try {
    const url = new URL("https://roads.googleapis.com/v1/snapToRoads");
    url.search = new URLSearchParams({ path, interpolate: "true", key }).toString();
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5000), redirect: "manual",
    });
    if (response.ok) {
      const parsed = reply.safeParse(await response.json());
      if (parsed.success && !parsed.data.warningMessage) result = parsed.data;
    } else if (response.status === 429) {
      if (providerCooldown.size >= CACHE_LIMIT) providerCooldown.clear();
      providerCooldown.set(credentialId, now + 60_000);
      return { result: null, retryAfterMs: 60_000 };
    } else if ([401, 403].includes(response.status)) {
      if (unavailable.size >= CACHE_LIMIT) unavailable.clear();
      unavailable.set(credentialId, now + 60_000);
    }
  } catch { /* The map keeps drawing the recorded route. */ }
  finally { pending.delete(cacheId); }

  if (recent.size >= CACHE_LIMIT) recent.delete(recent.keys().next().value!);
  recent.set(cacheId, { result, expiresAt: now + (result ? 5 * 60_000 : 30_000) });
  return { result };
}
