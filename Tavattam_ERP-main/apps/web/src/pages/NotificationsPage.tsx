import {
  Bell,
  Check,
  CheckCheck,
  ChevronRight,
  Clock,
  FolderKanban,
  HardHat,
  IndianRupee,
  ListTodo,
  RefreshCw,
  Search,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { api } from "../lib/api";
import { useWorkspaceNotifications } from "../workspace-notifications";
import { formatDateTime } from "../lib/dates";
import { Button, Card, Input } from "../components/ui";
import {
  formatRelativeTime,
  type NotificationItem,
} from "../components/DashboardNotificationsCard";

function getNotificationIcon(type: string) {
  if (type.includes("MONEY") || type.includes("PAYMENT") || type.includes("PAYROLL")) {
    return <IndianRupee size={16} className="text-emerald-600" />;
  }
  if (type.includes("TASK")) {
    return <ListTodo size={16} className="text-violet-600" />;
  }
  if (type.includes("STAGE")) {
    return <HardHat size={16} className="text-amber-600" />;
  }
  if (type.includes("PROJECT")) {
    return <FolderKanban size={16} className="text-blue-600" />;
  }
  return <Bell size={16} className="text-slate-500" />;
}

export function NotificationsPage() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"all" | "unread" | "read">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedProject, setSelectedProject] = useState<string>("ALL");
  const [markingAll, setMarkingAll] = useState(false);
  const navigate = useNavigate();
  const { user } = useAuth();
  const { markRead, markAllRead } = useWorkspaceNotifications();

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{
        items: NotificationItem[];
        unreadCount: number;
        totalCount: number;
      }>(`/notifications?status=${activeTab}&limit=100`);
      setItems(res.items || []);
      setUnreadCount(typeof res.unreadCount === "number" ? res.unreadCount : 0);
      setTotalCount(typeof res.totalCount === "number" ? res.totalCount : (res.items || []).length);
    } catch {
      // silently handle
    } finally {
      setLoading(false);
    }
  }, [activeTab]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const handleMarkAsRead = async (item: NotificationItem) => {
    if (item.readAt) return;
    try {
      await markRead(item.id);
      setItems((current) =>
        current.map((x) =>
          x.id === item.id ? { ...x, readAt: new Date().toISOString() } : x,
        ),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
      if (activeTab === "unread") {
        setItems((current) => current.filter((x) => x.id !== item.id));
      }
    } catch {
      // ignore
    }
  };

  const handleMarkAllRead = async () => {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await markAllRead();
      const nowIso = new Date().toISOString();
      setItems((current) =>
        current.map((x) => ({ ...x, readAt: x.readAt || nowIso })),
      );
      setUnreadCount(0);
      if (activeTab === "unread") {
        setItems([]);
      }
    } catch {
      // ignore
    } finally {
      setMarkingAll(false);
    }
  };

  const handleItemClick = async (item: NotificationItem) => {
    if (!item.readAt) {
      await handleMarkAsRead(item);
    }

    const isPaymentSubmitted =
      item.type === "PAYMENT_SUBMITTED" ||
      (typeof item.title === "string" && item.title.startsWith("Payment Submitted"));

    if (isPaymentSubmitted) {
      const canReviewPayment =
        user?.role === "SUPER_ADMIN" ||
        user?.role === "ADMIN" ||
        user?.role === "ACCOUNTS" ||
        user?.role === "CIVIL_ENGINEER" ||
        user?.permissions?.includes("payments.approve") ||
        user?.permissions?.includes("payments.read");

      if (!canReviewPayment) return;

      if (item.projectId) {
        const paymentIdMatch = item.targetPath?.match(/[?&]paymentId=([^&]+)/);
        const paymentId = paymentIdMatch ? paymentIdMatch[1] : "";
        navigate(`/projects/${item.projectId}?tab=payments${paymentId ? `&paymentId=${paymentId}` : ""}`);
        return;
      }
    }

    if (item.targetPath) {
      navigate(item.targetPath);
    }
  };

  // Unique project names for filter dropdown
  const projectOptions = useMemo(() => {
    const map = new Map<string, string>();
    items.forEach((it) => {
      if (it.projectId && it.projectName) {
        map.set(it.projectId, it.projectName);
      }
    });
    return Array.from(map.entries());
  }, [items]);

  // Client-side filtering by search query & project
  const filteredItems = useMemo(() => {
    return items.filter((it) => {
      if (selectedProject !== "ALL" && it.projectId !== selectedProject) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        it.title.toLowerCase().includes(q) ||
        it.message.toLowerCase().includes(q) ||
        (it.projectName && it.projectName.toLowerCase().includes(q))
      );
    });
  }, [items, searchQuery, selectedProject]);

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#101C32]">Notifications</h1>
            {unreadCount > 0 && (
              <span className="rounded-full bg-[#345CF4]/10 px-2.5 py-0.5 text-xs font-semibold text-[#345CF4]">
                {unreadCount} unread
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-stone-500">
            Updates for your projects, approvals and transactions.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={loadNotifications}
            disabled={loading}
            className="flex items-center gap-1.5"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            Refresh
          </Button>
          {unreadCount > 0 && (
            <Button
              onClick={handleMarkAllRead}
              disabled={markingAll}
              className="flex items-center gap-1.5 bg-[#345CF4] text-white hover:bg-[#2448cf]"
            >
              <CheckCheck size={15} />
              Mark All as Read
            </Button>
          )}
        </div>
      </div>

      {/* Tabs and Filters */}
      <Card className="p-3 sm:p-4 space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-stone-100 pb-3">
          {/* Tabs */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("all")}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${activeTab === "all"
                  ? "bg-[#345CF4] text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("unread")}
              className={`flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${activeTab === "unread"
                  ? "bg-[#345CF4] text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
            >
              <span>Unread</span>
              {unreadCount > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${activeTab === "unread"
                      ? "bg-white text-[#345CF4]"
                      : "bg-[#345CF4] text-white"
                    }`}
                >
                  {unreadCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("read")}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors ${activeTab === "read"
                  ? "bg-[#345CF4] text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
            >
              Read
            </button>
          </div>

          {/* Search & Project Filter */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative min-w-[200px]">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search notifications…"
                className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs text-slate-900 placeholder-slate-400 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/20"
              />
            </div>

            {projectOptions.length > 0 && (
              <select
                value={selectedProject}
                onChange={(e) => setSelectedProject(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]/20"
              >
                <option value="ALL">All Projects</option>
                {projectOptions.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Notifications List */}
        <div className="divide-y divide-stone-100">
          {loading ? (
            <div className="py-12 text-center text-xs text-stone-400">
              Loading notifications…
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-16 text-center">
              <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-stone-100 text-stone-400">
                <Bell size={24} />
              </div>
              <p className="mt-3 text-sm font-medium text-stone-700">
                No notifications found
              </p>
              <p className="mt-1 text-xs text-stone-400">
                {activeTab === "unread"
                  ? "You have caught up with all updates!"
                  : "Notifications for assignments, tasks, and project events will appear here."}
              </p>
            </div>
          ) : (
            filteredItems.map((item) => {
              const isUnread = !item.readAt;
              return (
                <div
                  key={item.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => void handleItemClick(item)}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void handleItemClick(item); } }}
                  className={`group flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-3 transition-colors hover:bg-blue-50/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/40 ${isUnread ? "bg-blue-50/60" : "bg-white"}`}
                >
                  <div className="flex items-start gap-3 flex-1 cursor-pointer min-w-0">
                    <div className="mt-0.5 grid h-8 w-8 flex-shrink-0 place-items-center rounded-lg bg-slate-100">
                      {getNotificationIcon(item.type)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {isUnread && (
                          <span className="h-2 w-2 rounded-full bg-[#345CF4]" />
                        )}
                        <h3
                          className={`text-sm ${isUnread
                              ? "font-semibold text-[#101C32]"
                              : "font-medium text-slate-700"
                            }`}
                        >
                          {item.title}
                        </h3>
                        {item.projectName && (
                          <span className="rounded border border-stone-200 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-600">
                            {item.projectName}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        {item.message}
                      </p>
                      <div className="mt-1.5 flex items-center gap-3 text-[11px] text-slate-400">
                        <span className="flex items-center gap-1">
                          <Clock size={11} />
                          {formatRelativeTime(item.createdAt)}
                        </span>
                        <span>•</span>
                        <span>{formatDateTime(item.createdAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0 sm:self-center">
                    {isUnread && (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); void handleMarkAsRead(item); }}
                        title="Mark as read"
                        aria-label="Mark as read"
                        className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-[#345CF4]"
                      >
                        <Check size={13} />
                      </button>
                    )}
                    {item.targetPath && <ChevronRight size={16} className="text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-[#345CF4]" aria-hidden="true" />}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}
export default NotificationsPage;
