import { useEffect, useState } from "react";
import { Eye, RefreshCw } from "lucide-react";
import { useAuth } from "../../auth";
import { canAccessLeaveApprovals } from "../../config/planSidebarConfig";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, Dialog, ErrorNotice } from "../ui";
import { LeaveAttachments, type LeaveAttachment } from "./LeaveAttachments";

interface LeaveRequestItem {
  id: string;
  employeeName: string;
  employeeCode: string;
  departmentName?: string | null;
  leaveTypeId: string;
  leaveTypeName: string;
  requestedLeaveTypeId?: string;
  requestedLeaveTypeName?: string;
  attachments?: LeaveAttachment[];
  startDate: string;
  endDate: string;
  totalDays: number;
  isHalfDay: boolean;
  halfDayPeriod?: string | null;
  reason?: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  reviewRemarks?: string | null;
}

const filters = ["All", "Pending", "Approved", "Rejected"] as const;
const statusColors = {
  PENDING: "bg-amber-50 text-amber-800",
  APPROVED: "bg-emerald-50 text-emerald-800",
  REJECTED: "bg-red-50 text-red-800",
  CANCELLED: "bg-stone-100 text-stone-700",
};

function leaveDates(request: LeaveRequestItem) {
  return request.startDate === request.endDate ? request.startDate : `${request.startDate} – ${request.endDate}`;
}

function leaveDuration(request: LeaveRequestItem) {
  if (!request.isHalfDay) return `${request.totalDays} ${request.totalDays === 1 ? "day" : "days"}`;
  if (request.halfDayPeriod === "FIRST_HALF") return "Half Day · First Half";
  if (request.halfDayPeriod === "SECOND_HALF") return "Half Day · Second Half";
  return "Half Day";
}

export function EmployeeLeaveApprovalsSection() {
  const { user, plan, loading: authLoading } = useAuth();
  const hasAccess = canAccessLeaveApprovals(user, plan);
  const canManage = user?.role === "SUPER_ADMIN" || Boolean(user?.permissions?.includes("settings.manage"));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [requests, setRequests] = useState<LeaveRequestItem[]>([]);
  const [filter, setFilter] = useState<(typeof filters)[number]>("All");
  const [selected, setSelected] = useState<LeaveRequestItem | null>(null);
  const [approvedType, setApprovedType] = useState("");
  const [types, setTypes] = useState<{ value: string; label: string }[]>([]);
  const [typesError, setTypesError] = useState("");
  const [note, setNote] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const pendingReview = selected?.status === "PENDING" && canManage;

  const loadData = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api<{ items: LeaveRequestItem[] }>("/employee-attendance/leave/requests");
      setRequests(response.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load leave requests.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (hasAccess) void loadData();
  }, [hasAccess]);

  useEffect(() => {
    if (!selected || !pendingReview) return;
    const controller = new AbortController();
    const original = selected.requestedLeaveTypeId ?? selected.leaveTypeId;
    void api<{ items: { id: string; name: string }[] }>(`/employee-attendance/leave/requests/${selected.id}/approval-types`, {
      signal: controller.signal,
    }).then(({ items }) => {
      if (controller.signal.aborted) return;
      setTypes(items.map(({ id, name }) => ({ value: id, label: name })));
      setApprovedType(items.some(({ id }) => id === original) ? original : "");
    }).catch(() => {
      if (!controller.signal.aborted) setTypesError("Could not load alternate leave types.");
    });
    return () => controller.abort();
  }, [selected, pendingReview]);

  function openDetails(request: LeaveRequestItem) {
    setSelected(request);
    setApprovedType("");
    setTypes([]);
    setTypesError("");
    setNote("");
    setReviewError("");
  }

  async function review(status: "APPROVED" | "REJECTED") {
    if (!selected || !pendingReview || reviewing) return;
    setReviewing(true);
    setReviewError("");
    setSuccess("");
    try {
      await api(`/employee-attendance/leave/requests/${selected.id}/review`, {
        method: "POST",
        body: JSON.stringify({
          status,
          reviewRemarks: note.trim() || undefined,
          approvedLeaveTypeId: status === "APPROVED" ? approvedType : undefined,
        }),
      });
      window.dispatchEvent(new Event("action-required-updated"));
      setSuccess(`${selected.employeeName}’s leave request was ${status.toLowerCase()}.`);
      setSelected(null);
      await loadData();
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : "Failed to review leave request.");
    } finally {
      setReviewing(false);
    }
  }

  if (authLoading) return null;
  if (!hasAccess) return <p className="p-6 text-center text-sm text-stone-500">You do not have permission to view leave approvals.</p>;
  const filtered = requests.filter((request) => filter === "All" || request.status === filter.toUpperCase());

  return (
    <Card className="space-y-4 border border-slate-200 bg-white p-3 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" aria-label="Filter by status">
          {filters.map((option) => (
            <button type="button" key={option} aria-pressed={option === filter} onClick={() => setFilter(option)}
              className={cn("rounded-lg px-3 py-1.5 text-xs font-semibold",
                option === filter ? "bg-blue-600 text-white" : "bg-slate-50 text-slate-700 hover:bg-slate-100")}>
              {option}
            </button>
          ))}
        </div>
        <Button variant="secondary" className="h-8 px-3 text-xs" onClick={loadData} disabled={loading}>
          <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", loading && "animate-spin")} /> Refresh
        </Button>
      </div>
      {error && <ErrorNotice message={error} />}
      {success && <p role="status" className="rounded-lg bg-emerald-50 p-2.5 text-xs text-emerald-800">{success}</p>}
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-left text-xs text-slate-700">
          <thead className="bg-slate-50 font-semibold">
            <tr>{["Employee", "Leave Type", "Date", "Duration", "Status", "Actions"].map((label) => (
              <th scope="col" className="whitespace-nowrap px-3 py-2.5 last:text-right" key={label}>{label}</th>
            ))}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length ? filtered.map((request) => (
              <tr key={request.id} className="hover:bg-slate-50">
                <td className="px-3 py-2">
                  <p className="font-semibold text-slate-900">{request.employeeName}</p>
                  <p className="text-slate-500">{request.departmentName || request.employeeCode}</p>
                </td>
                <td className="px-3 py-2">{request.leaveTypeName}</td>
                <td className="whitespace-nowrap px-3 py-2">{leaveDates(request)}</td>
                <td className="px-3 py-2">{leaveDuration(request)}</td>
                <td className="px-3 py-2"><span className={cn("rounded-full px-2 py-1 font-semibold capitalize", statusColors[request.status])}>{request.status.toLowerCase()}</span></td>
                <td className="px-3 py-2 text-right">
                  <button type="button" title="View leave request" aria-label={`View leave request for ${request.employeeName}`}
                    onClick={() => openDetails(request)} className="inline-grid h-8 w-8 place-items-center rounded-lg text-blue-700 hover:bg-blue-50">
                    <Eye size={16} />
                  </button>
                </td>
              </tr>
            )) : <tr><td colSpan={6} className="p-6 text-center text-slate-500">{loading ? "Loading leave requests…" : "No leave requests."}</td></tr>}
          </tbody>
        </table>
      </div>

      <Dialog open={Boolean(selected)} title={selected?.employeeName ?? "Leave Request"} className="max-w-lg"
        onClose={() => { if (!reviewing) setSelected(null); }}>
        {selected && (
          <div className="space-y-3.5">
            {reviewError && <ErrorNotice message={reviewError} />}
            <dl className="grid grid-cols-1 gap-2.5 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-2">
              <div><dt className="text-slate-500">Requested type</dt><dd className="font-medium">{selected.requestedLeaveTypeName ?? selected.leaveTypeName}</dd></div>
              {selected.status === "APPROVED" && <div><dt className="text-slate-500">Approved type</dt><dd className="font-medium">{selected.leaveTypeName}</dd></div>}
              <div><dt className="text-slate-500">Date</dt><dd>{leaveDates(selected)}</dd></div>
              <div><dt className="text-slate-500">Duration</dt><dd>{leaveDuration(selected)}</dd></div>
              <div><dt className="text-slate-500">Status</dt><dd className="capitalize">{selected.status.toLowerCase()}</dd></div>
            </dl>
            <div><p className="text-xs font-semibold text-slate-700">Employee reason</p><p className="mt-1 whitespace-pre-wrap break-words text-sm">{selected.reason || "—"}</p></div>
            {selected.attachments && selected.attachments.length > 0 && (
              <div><p className="text-xs font-semibold text-slate-700">Supporting documents</p><LeaveAttachments requestId={selected.id} attachments={selected.attachments} /></div>
            )}
            {pendingReview ? (
              <>
                <div className="space-y-1">
                  <label htmlFor="approved-leave-type" className="text-xs font-semibold text-slate-700">Approve as</label>
                  <ModernSelect id="approved-leave-type" options={types} value={approvedType} onChange={setApprovedType} placeholder="Select leave type" disabled={reviewing || !types.length} />
                  {typesError && <p className="text-xs text-slate-600">{typesError}</p>}
                </div>
                <label className="block space-y-1 text-xs font-semibold text-slate-700">
                  Admin note (optional)
                  <textarea rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)}
                    className="w-full rounded-lg border border-slate-300 p-2 text-sm font-normal focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500" />
                </label>
                <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
                  <Button type="button" variant="secondary" disabled={reviewing} onClick={() => void review("REJECTED")}>Reject</Button>
                  <Button type="button" disabled={reviewing || !approvedType} onClick={() => void review("APPROVED")}>Approve</Button>
                </div>
              </>
            ) : selected.reviewRemarks && <div><p className="text-xs font-semibold text-slate-700">Admin note</p><p className="mt-1 whitespace-pre-wrap break-words text-sm">{selected.reviewRemarks}</p></div>}
          </div>
        )}
      </Dialog>
    </Card>
  );
}
