import {
  Bell,
  Check,
  ChevronRight,
  Clock,
  ExternalLink,
  FolderKanban,
  HardHat,
  IndianRupee,
  ListTodo,
  ShieldAlert,
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { useWorkspaceNotifications } from "../workspace-notifications";
import { formatDateTime } from "../lib/dates";
import { Card } from "./ui";

export interface NotificationItem {
  id: string;
  userId: string;
  projectId?: string | null;
  projectName?: string | null;
  type: string;
  title: string;
  message: string;
  targetPath?: string | null;
  readAt?: string | null;
  createdAt: string;
}

function getNotificationIcon(type: string) {
  if (type.includes("MONEY") || type.includes("PAYMENT") || type.includes("PAYROLL")) {
    return <IndianRupee size={15} className="text-stone-700" />;
  }
  if (type.includes("TASK")) {
    return <ListTodo size={15} className="text-stone-700" />;
  }
  if (type.includes("STAGE")) {
    return <HardHat size={15} className="text-stone-700" />;
  }
  if (type.includes("PROJECT")) {
    return <FolderKanban size={15} className="text-stone-700" />;
  }
  return <Bell size={15} className="text-stone-700" />;
}

export function formatRelativeTime(dateStr?: string | null): string {
  if (!dateStr || dateStr === "CURRENT_TIMESTAMP") return "Recently";
  try {
    const raw = dateStr.endsWith("Z") ? dateStr : `${dateStr.replace(" ", "T")}Z`;
    const date = new Date(raw);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    if (diffMs < 0 || diffMs < 45000) return "Just now";
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return `${diffDays}d ago`;
    return formatDateTime(dateStr);
  } catch {
    return dateStr;
  }
}

export function DashboardNotificationsCard({ className }: { className?: string }) {
  const { items: recent, unreadCount, loading, markRead } = useWorkspaceNotifications();
  const items = recent.slice(0, 5);
  const navigate = useNavigate();
  const { user } = useAuth();

  const handleItemClick = async (item: NotificationItem) => {
    if (!item.readAt) {
      try { await markRead(item.id); } catch { /* Continue navigation. */ }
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

  const handleMarkRead = async (e: React.MouseEvent, item: NotificationItem) => {
    e.stopPropagation();
    if (item.readAt) return;
    try { await markRead(item.id); } catch { /* Keep the existing unread status. */ }
  };

  return (
    <Card className={`overflow-hidden rounded-2xl border border-[#E5EAF2] bg-white shadow-xs ${className ?? ""}`}>
      <div className="flex items-center justify-between border-b border-[#E5EAF2] px-5 py-4 bg-white">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-[#345CF4]/10 text-[#345CF4] border border-[#345CF4]/20">
            <Bell size={17} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-bold text-[#17243B]">
                Recent Notifications
              </h2>
              {unreadCount > 0 && (
                <span className="inline-flex items-center rounded-full bg-[#345CF4]/10 px-2.5 py-0.5 text-[11px] font-bold text-[#345CF4]">
                  {unreadCount} new
                </span>
              )}
            </div>
            <p className="text-xs text-[#69768B]">
              Latest ERP activities and assigned updates
            </p>
          </div>
        </div>
        <Link
          to="/notifications"
          className="inline-flex items-center gap-1 text-xs font-semibold text-[#345CF4] hover:text-[#2347D6] transition-colors"
        >
          View All
          <ChevronRight size={14} />
        </Link>
      </div>

      <div className="divide-y divide-[#E5EAF2]">
        {loading ? (
          <div className="px-5 py-8 text-center text-xs text-[#69768B]">
            Loading notifications…
          </div>
        ) : items.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-[#69768B]">
            No notifications yet.
          </div>
        ) : (
          items.map((item) => {
            const isUnread = !item.readAt;
            return (
              <div
                key={item.id}
                onClick={() => void handleItemClick(item)}
                className={`group flex items-start justify-between gap-3 px-5 py-3.5 transition-colors cursor-pointer hover:bg-[#F5F7FB] ${isUnread ? "bg-[#F5F7FB]/70" : ""
                  }`}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#F5F7FB] border border-[#E5EAF2] text-[#17243B]">
                    {getNotificationIcon(item.type)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      {isUnread && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[#345CF4]" />
                      )}
                      <p
                        className={`text-xs truncate ${isUnread
                            ? "font-bold text-[#17243B]"
                            : "font-semibold text-[#69768B]"
                          }`}
                      >
                        {item.title}
                      </p>
                      {item.projectName && (
                        <span className="inline-block max-w-[140px] truncate rounded-md border border-[#E5EAF2] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#69768B]">
                          {item.projectName}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-xs text-[#69768B]">
                      {item.message}
                    </p>
                    <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-[#8F9CAE]">
                      <Clock size={11} />
                      {formatRelativeTime(item.createdAt)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0 pt-0.5">
                  {isUnread && (
                    <button
                      type="button"
                      onClick={(e) => void handleMarkRead(e, item)}
                      title="Mark as read"
                      className="rounded-lg p-1 text-[#8F9CAE] hover:bg-[#E5EAF2] hover:text-[#17243B] transition-colors"
                    >
                      <Check size={14} />
                    </button>
                  )}
                  {item.targetPath && (
                    <span className="p-1 text-[#8F9CAE] group-hover:text-[#345CF4] transition-colors">
                      <ChevronRight size={14} />
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </Card>
  );
}

