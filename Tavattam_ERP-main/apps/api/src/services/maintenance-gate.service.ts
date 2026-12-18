export type MobileReleaseApproval = {
  id: string; tokenHash: string; environment: "preview" | "production"; sourceCommit: string;
  versionCode: number; versionName: string; checksum: string; approverId: string; approverEmail: string;
  physicalTestNotes?: string; approvedAt: string; expiresAt: string; status: "active" | "reserved" | "consumed";
  reservationId?: string; reservationExpiresAt?: string; consumedAt?: string;
};
const approvalKey = (id: string) => `mobile-release-approval:${id}`;
const promotionLockKey = (environment: MobileReleaseApproval["environment"]) => `mobile-release-promotion-lock:${environment}`;
type PromotionLock = { approvalId: string; reservationId: string; expiresAt: string };

/** Durable approval state only. It is not an application-wide maintenance gate. */
export class MaintenanceGate {
  constructor(private readonly state: DurableObjectState) {}
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mobile-release-approval/create" && request.method === "POST") {
      const approval = await request.json<MobileReleaseApproval>();
      if (!approval.id || !approval.tokenHash || !approval.approverId || !approval.approverEmail || !approval.sourceCommit || !approval.checksum || !Number.isInteger(approval.versionCode) || !["preview", "production"].includes(approval.environment) || approval.status !== "active" || Date.parse(approval.expiresAt) <= Date.now()) return Response.json({ error: "INVALID_RELEASE_APPROVAL" }, { status: 422 });
      if (await this.state.storage.get(approvalKey(approval.id))) return Response.json({ error: "RELEASE_APPROVAL_EXISTS" }, { status: 409 });
      await this.state.storage.put(approvalKey(approval.id), approval);
      return Response.json({ ok: true, approvalId: approval.id, expiresAt: approval.expiresAt });
    }
    if (url.pathname === "/mobile-release-approval/reserve" && request.method === "POST") {
      const input = await request.json<{ id?: string; tokenHash?: string; reservationId?: string; now?: string }>();
      const approval = input.id ? await this.state.storage.get<MobileReleaseApproval>(approvalKey(input.id)) : undefined;
      const now = Date.parse(input.now || new Date().toISOString());
      if (!approval || approval.tokenHash !== input.tokenHash || approval.status === "consumed" || Number.isNaN(now) || Date.parse(approval.expiresAt) <= now) return Response.json({ error: "INVALID_RELEASE_APPROVAL" }, { status: 403 });
      if (approval.status === "reserved" && Date.parse(approval.reservationExpiresAt || "") > now) return Response.json({ error: "RELEASE_APPROVAL_IN_USE" }, { status: 409 });
      const lockKey = promotionLockKey(approval.environment); const lock = await this.state.storage.get<PromotionLock>(lockKey);
      if (lock && lock.approvalId !== approval.id && Date.parse(lock.expiresAt) > now) return Response.json({ error: "RELEASE_PROMOTION_IN_USE" }, { status: 409 });
      const reservationExpiresAt = new Date(now + 30_000).toISOString();
      const next = { ...approval, status: "reserved" as const, reservationId: input.reservationId, reservationExpiresAt };
      await this.state.storage.put(approvalKey(approval.id), next); await this.state.storage.put(lockKey, { approvalId: approval.id, reservationId: input.reservationId, expiresAt: reservationExpiresAt });
      return Response.json({ ok: true, approval: next });
    }
    if (url.pathname === "/mobile-release-approval/complete" && request.method === "POST") {
      const input = await request.json<{ id?: string; reservationId?: string; now?: string }>(); const approval = input.id ? await this.state.storage.get<MobileReleaseApproval>(approvalKey(input.id)) : undefined;
      if (!approval || approval.status !== "reserved" || approval.reservationId !== input.reservationId) return Response.json({ error: "INVALID_RELEASE_RESERVATION" }, { status: 409 });
      const now = Date.parse(input.now || new Date().toISOString()); if (Number.isNaN(now) || Date.parse(approval.expiresAt) <= now || Date.parse(approval.reservationExpiresAt || "") <= now) return Response.json({ error: "INVALID_RELEASE_RESERVATION" }, { status: 409 });
      await this.state.storage.put(approvalKey(approval.id), { ...approval, status: "consumed" as const, consumedAt: input.now || new Date().toISOString() });
      const lock = await this.state.storage.get<PromotionLock>(promotionLockKey(approval.environment)); if (lock?.approvalId === approval.id && lock.reservationId === approval.reservationId) await this.state.storage.delete(promotionLockKey(approval.environment));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/mobile-release-approval/release" && request.method === "POST") {
      const input = await request.json<{ id?: string; reservationId?: string }>(); const approval = input.id ? await this.state.storage.get<MobileReleaseApproval>(approvalKey(input.id)) : undefined;
      if (approval?.status === "reserved" && approval.reservationId === input.reservationId) {
        await this.state.storage.put(approvalKey(approval.id), { ...approval, status: "active" as const, reservationId: undefined, reservationExpiresAt: undefined });
        const lock = await this.state.storage.get<PromotionLock>(promotionLockKey(approval.environment)); if (lock?.approvalId === approval.id && lock.reservationId === input.reservationId) await this.state.storage.delete(promotionLockKey(approval.environment));
      }
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }
}
