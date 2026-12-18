import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type PropsWithChildren } from "react";
import { useAuth } from "./auth";
import type { NotificationItem } from "./components/DashboardNotificationsCard";
import { useWorkspaceResource } from "./hooks/useWorkspaceResource";
import { api } from "./lib/api";

const notificationEvents = ["notifications-updated", "action-required-updated"];
const emptyNotifications: NotificationItem[] = [];

interface WorkspaceNotifications {
  items: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
}

const NotificationContext = createContext<WorkspaceNotifications | null>(null);

export function WorkspaceNotificationsProvider({ children }: PropsWithChildren) {
  const { user } = useAuth();
  const userId = user?.id;
  const role = user?.role;
  const load = useCallback(async () => {
    const result = await api<{ items: NotificationItem[]; unreadCount: number }>("/notifications?limit=15");
    const items = result.items ?? emptyNotifications;
    return { items, unreadCount: result.unreadCount ?? items.filter((item) => !item.readAt).length };
  }, [userId, role]);
  const { data, loading, update } = useWorkspaceResource(userId ? load : null, notificationEvents);

  const lastPaymentNotice = useRef<{ userId: string; id?: string }>();
  useEffect(() => {
    if (!userId || !data) return;
    const newest = data.items.find(item => /^(PAYMENT_|INCOMING_FUNDS|FUND_)/.test(item.type));
    if (newest && lastPaymentNotice.current?.userId === userId && lastPaymentNotice.current.id !== newest.id) {
      window.dispatchEvent(new Event("tavattam:payment-notification"));
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    }
    lastPaymentNotice.current = { userId, id: newest?.id };
  }, [data, userId]);

  const markRead = useCallback(async (id: string) => {
    await api(`/notifications/${id}/read`, { method: "POST" });
    update((current) => {
      if (!current) return current;
      const item = current.items.find((entry) => entry.id === id);
      if (!item || item.readAt) return current;
      const readAt = new Date().toISOString();
      return {
        items: current.items.map((entry) => entry.id === id ? { ...entry, readAt } : entry),
        unreadCount: Math.max(0, current.unreadCount - 1),
      };
    });
    window.dispatchEvent(new Event("notifications-updated"));
  }, [update]);
  const markAllRead = useCallback(async () => {
    await api("/notifications/read-all", { method: "POST" });
    update((current) => {
      if (!current) return current;
      const readAt = new Date().toISOString();
      return { items: current.items.map((item) => item.readAt ? item : { ...item, readAt }), unreadCount: 0 };
    });
    window.dispatchEvent(new Event("notifications-updated"));
  }, [update]);

  const value = useMemo(() => ({
    items: data?.items ?? emptyNotifications, unreadCount: data?.unreadCount ?? 0, loading, markRead, markAllRead,
  }), [data, loading, markRead, markAllRead]);
  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useWorkspaceNotifications() {
  const value = useContext(NotificationContext);
  if (!value) throw new Error("WorkspaceNotificationsProvider is missing");
  return value;
}
