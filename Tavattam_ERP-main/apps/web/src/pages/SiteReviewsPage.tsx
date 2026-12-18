import { formatCurrencyInr, rupeesToPaise } from "@tavattam/shared";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate } from "../lib/dates";
import { FileText, X } from "lucide-react";

type ReviewAction = {
  kind: "stage" | "claim" | "payment" | "report";
  id: string;
  decision?:
    "APPROVE" | "RETURN" | "APPROVED" | "REJECTED" | "REVIEWED" | "RETURNED";
  title: string;
  payerAccountId?: string;
  maxAmountPaise?: number;
  onBehalfOfClient?: boolean;
};

export function SiteReviewsPage() {
  const { user } = useAuth();
  const canApproveStages = Boolean(
    (user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") &&
    user?.permissions.includes("project_stages.approve"),
  );
  const canApproveClaims = Boolean(
    user?.permissions.includes("site_reimbursements.approve"),
  );
  const canPayClaims = Boolean(
    user?.permissions.includes("site_reimbursements.pay"),
  );
  const canReviewReports = Boolean(
    user?.permissions.includes("site_reports.review"),
  );
  const [stages, setStages] = useState<any[]>([]),
    [claims, setClaims] = useState<any[]>([]),
    [reports, setReports] = useState<any[]>([]),
    [error, setError] = useState(""),
    [action, setAction] = useState<ReviewAction | null>(null),
    [remarks, setRemarks] = useState(""),
    [paymentReference, setPaymentReference] = useState(""),
    [paymentAmount, setPaymentAmount] = useState(""),
    [submitting, setSubmitting] = useState(false);
  const [previewFile, setPreviewFile] = useState<any | null>(null);
  const paymentKey = useRef("");
  const load = async () => {
    try {
      const [stageResult, claimResult, reportResult] = await Promise.all([
        canApproveStages
          ? api<{ items: any[] }>("/site/reviews/stages")
          : Promise.resolve({ items: [] }),
        canApproveClaims || canPayClaims
          ? api<{ items: any[] }>("/site/reviews/reimbursements")
          : Promise.resolve({ items: [] }),
        canReviewReports
          ? api<{ items: any[] }>("/site/reports")
          : Promise.resolve({ items: [] }),
      ]);
      setStages(stageResult.items);
      setClaims(claimResult.items);
      setReports(
        reportResult.items.filter((item) => item.status === "SUBMITTED"),
      );
    } catch (cause: any) {
      setError(cause.message);
    }
  };
  useEffect(() => {
    void load();
  }, [canApproveStages, canApproveClaims, canPayClaims, canReviewReports]);

  const decide = async (path: string, payload: object) => {
    try {
      await api(path, { method: "POST", body: JSON.stringify(payload) });
      await load();
    } catch (cause: any) {
      setError(cause.message);
      throw cause;
    }
  };
  const openAction = (nextAction: ReviewAction) => {
    setRemarks("");
    setPaymentReference("");
    setPaymentAmount("");
    setAction(nextAction);
  };
  const payClaim = (claim: any) => {
    if (!claim.expenseOnly && !claim.payerAccountId) {
      setError("The reimbursement funding account is unavailable.");
      return;
    }
    const remainingPaise = Math.max(
      0,
      claim.amountPaise - (claim.amountReimbursedPaise || 0),
    );
    paymentKey.current = crypto.randomUUID();
    openAction({
      kind: "payment",
      id: claim.id,
      title: "Initiate Reimbursement",
      payerAccountId: claim.payerAccountId,
      maxAmountPaise: remainingPaise,
    });
    setPaymentAmount((remainingPaise / 100).toFixed(2));
  };
  const submitAction = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!action || !remarks.trim() || submitting) return;
    setSubmitting(true);
    try {
      if (action.kind === "stage") {
        await decide(`/site/reviews/stages/${action.id}`, {
          decision: action.decision,
          remarks: remarks.trim(),
          idempotencyKey: crypto.randomUUID(),
          onBehalfOfClient: Boolean(action.onBehalfOfClient),
        });
      } else if (action.kind === "claim") {
        await decide(`/site/reviews/reimbursements/${action.id}`, {
          decision: action.decision,
          remarks: remarks.trim(),
          idempotencyKey: crypto.randomUUID(),
        });
      } else if (action.kind === "payment") {
        const amountPaise = paymentAmount
          ? rupeesToPaise(paymentAmount)
          : undefined;
        await decide(`/site/reviews/reimbursements/${action.id}/pay`, {
          sourceAccountId: action.payerAccountId,
          amountPaise,
          transferDate: localIsoDate(),
          paymentMode: "BANK_TRANSFER",
          reference: paymentReference.trim(),
          remarks: remarks.trim(),
          idempotencyKey: paymentKey.current,
        });
        window.dispatchEvent(new Event("tavattam:balance-updated"));
      } else {
        await decide(`/site/reports/${action.id}/review`, {
          decision: action.decision,
          comments: remarks.trim(),
        });
      }
      setAction(null);
    } catch {
      // The request helper keeps the dialog open and exposes the API error above.
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl text-balance">
          Site Reviews
        </h1>
      </header>
      {error && <ErrorNotice message={error} />}
      {canApproveStages && (
        <Queue
          title="Pending Stage Approvals"
          empty="No stage completions are waiting for approval."
        >
          {stages.map((item) => (
            <article key={item.id} className="p-5">
              <div className="flex flex-wrap justify-between gap-3">
                <div>
                  <h3 className="font-medium">
                    {item.projectName} · {item.stageName}
                    {item.subStageName ? ` → ${item.subStageName}` : ""}
                  </h3>
                  <p className="mt-1 text-xs text-stone-500">
                    Submitted by {item.submittedBy} on{" "}
                    {formatDateTime(item.submittedAt)}
                  </p>
                </div>
                <Badge value="AWAITING_APPROVAL" />
              </div>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <Info
                  label="Actual Completion"
                  value={formatDate(item.actualCompletionDate)}
                />
                <Info label="Remarks" value={item.remarks} />
              </dl>
              {item.evidence?.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {item.evidence.map((file: any) => (
                    <button
                      key={file.id}
                      type="button"
                      onClick={() => setPreviewFile({ ...file, url: `${API_URL}/api/site/stage-evidence/${file.id}` })}
                      className="rounded-md border border-stone-300 px-3 py-2 text-xs font-medium hover:bg-stone-50"
                    >
                      <span className="inline-flex items-center gap-1.5"><FileText className="h-3.5 w-3.5 text-[#345CF4]" />{file.fileName || "Attachment"}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  onClick={() =>
                    openAction({
                      kind: "stage",
                      id: item.id,
                      decision: "APPROVE",
                      title: "Approve Stage Completion",
                    })
                  }
                >
                  Approve
                </Button>
                <Button
                  variant="danger"
                  onClick={() =>
                    openAction({
                      kind: "stage",
                      id: item.id,
                      decision: "RETURN",
                      title: "Return Stage for Correction",
                    })
                  }
                >
                  Return for Correction
                </Button>
                <Button
                  variant="secondary"
                  onClick={() =>
                    openAction({
                      kind: "stage",
                      id: item.id,
                      decision: "APPROVE",
                      title: "Approve Stage on Behalf of Client",
                      onBehalfOfClient: true,
                    })
                  }
                >
                  Approve on Behalf of Client
                </Button>
              </div>
            </article>
          ))}
        </Queue>
      )}
      {(canApproveClaims || canPayClaims) && (
        <Queue
          title="Reimbursement Reviews"
          empty="No reimbursement claims are waiting."
        >
          {claims.map((item) => (
            <article key={item.id} className="p-5">
              <div className="flex flex-wrap justify-between gap-3">
                <div>
                  <h3 className="font-medium">
                    {item.projectName} · {item.description}
                  </h3>
                  <p className="mt-1 text-xs text-stone-500">
                    {item.requestedBy} · {formatDate(item.expenseDate)}
                  </p>
                  <a
                    href={`${API_URL}/api/site/files/reimbursement/${item.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-block text-xs font-medium text-[#765c31] hover:underline"
                  >
                    View Receipt
                  </a>
                </div>
                <div className="text-right">
                  <p className="font-semibold tabular-nums">
                    {formatCurrencyInr(item.amountPaise)}
                  </p>
                  {item.amountReimbursedPaise > 0 && (
                    <p className="text-xs text-emerald-800">
                      Paid: {formatCurrencyInr(item.amountReimbursedPaise)}
                    </p>
                  )}
                  <Badge value={item.reimbursementStatus || item.status} />
                </div>
              </div>
              <div className="mt-4 flex gap-2">
                {item.status === "PENDING" && canApproveClaims && (
                  <>
                    <Button
                      onClick={() =>
                        openAction({
                          kind: "claim",
                          id: item.id,
                          decision: "APPROVED",
                          title: "Approve Reimbursement",
                        })
                      }
                    >
                      Approve
                    </Button>
                    <Button
                      variant="danger"
                      onClick={() =>
                        openAction({
                          kind: "claim",
                          id: item.id,
                          decision: "REJECTED",
                          title: "Reject Reimbursement",
                        })
                      }
                    >
                      Reject
                    </Button>
                  </>
                )}
                {item.status === "APPROVED" &&
                  (item.amountReimbursedPaise || 0) < item.amountPaise &&
                  canPayClaims && (
                    <Button onClick={() => payClaim(item)}>
                      {item.amountReimbursedPaise > 0
                        ? "Disburse Remaining Reimbursement"
                        : "Initiate Reimbursement"}
                    </Button>
                  )}
              </div>
            </article>
          ))}
        </Queue>
      )}
      {canReviewReports && (
        <Queue
          title="Daily Site Reports"
          empty="No daily reports are waiting for review."
        >
          {reports.map((item) => (
            <article key={item.id} className="p-5">
              <div className="flex flex-wrap justify-between gap-3">
                <div>
                  <h3 className="font-medium">{item.projectName}</h3>
                  <p className="mt-1 text-xs text-stone-500">
                    {item.createdBy} · {formatDate(item.reportDate)}
                  </p>
                </div>
                <Badge value={item.status} />
              </div>
              <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <Info label="Work Completed" value={item.workCompleted} />
                <Info label="In Progress" value={item.workInProgress} />
                <Info
                  label="Issues / Delays"
                  value={item.issuesDelays || "None reported"}
                />
                <Info label="Next-Day Plan" value={item.nextDayPlan} />
              </div>
              {item.photos?.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {item.photos.map((photo: any) => (
                    <a
                      key={photo.id}
                      href={`${API_URL}/api/site/files/report/${photo.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-md border border-stone-300 px-3 py-2 text-xs font-medium hover:bg-stone-50"
                    >
                      {photo.fileName}
                    </a>
                  ))}
                </div>
              )}
              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  onClick={() =>
                    openAction({
                      kind: "report",
                      id: item.id,
                      decision: "REVIEWED",
                      title: "Review Daily Report",
                    })
                  }
                >
                  Mark Reviewed
                </Button>
                <Button
                  variant="danger"
                  onClick={() =>
                    openAction({
                      kind: "report",
                      id: item.id,
                      decision: "RETURNED",
                      title: "Return Daily Report",
                    })
                  }
                >
                  Return
                </Button>
              </div>
            </article>
          ))}
        </Queue>
      )}
      <Dialog
        open={Boolean(action)}
        title={action?.title ?? "Review Submission"}
        onClose={() => !submitting && setAction(null)}
      >
        <form className="space-y-4" onSubmit={submitAction}>
          <label className="block text-sm font-medium text-stone-700">
            {action?.decision === "RETURN" ||
            action?.decision === "REJECTED" ||
            action?.decision === "RETURNED"
              ? "Reason"
              : "Remarks"}
            <textarea
              required
              autoFocus
              rows={4}
              value={remarks}
              onChange={(event) => setRemarks(event.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm focus:border-stone-500 focus:outline-none focus:ring-2 focus:ring-stone-300"
            />
          </label>
          {action?.kind === "payment" && (
            <>
              <label className="block text-sm font-medium text-stone-700">
                Disbursement Amount (₹)
                <Input
                  type="number"
                  step="0.01"
                  required
                  className="mt-1"
                  value={paymentAmount}
                  onChange={(event) => setPaymentAmount(event.target.value)}
                />
                <span className="text-xs text-stone-500 mt-1 block">
                  Remaining claim balance:{" "}
                  {formatCurrencyInr(action.maxAmountPaise ?? 0)}
                </span>
              </label>
              <label className="block text-sm font-medium text-stone-700">
                Payment Reference (optional)
                <Input
                  className="mt-1"
                  value={paymentReference}
                  onChange={(event) => setPaymentReference(event.target.value)}
                />
              </label>
            </>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setAction(null)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || !remarks.trim()}>
              {submitting ? "Saving..." : "Confirm"}
            </Button>
          </div>
        </form>
      </Dialog>
      {previewFile && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" onClick={() => setPreviewFile(null)}>
          <div className="flex h-[min(88vh,760px)] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{previewFile.fileName || "Attachment"}</p><p className="text-[11px] text-stone-500">Stage completion attachment</p></div><div className="flex items-center gap-2"><a href={previewFile.url} download={previewFile.fileName} className="rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-semibold">Download</a><button type="button" onClick={() => setPreviewFile(null)} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-stone-100" aria-label="Close preview"><X className="h-4 w-4" /></button></div></div>
            <div className="min-h-0 flex-1 bg-stone-100 p-3">{previewFile.contentType === "application/pdf" || /\.pdf$/i.test(previewFile.fileName || "") ? <iframe title={previewFile.fileName || "PDF preview"} src={previewFile.url} className="h-full w-full rounded-lg bg-white" /> : /\.(docx?)$/i.test(previewFile.fileName || "") || /wordprocessingml|msword/i.test(previewFile.contentType || "") ? <div className="flex h-full flex-col items-center justify-center gap-3 text-stone-600"><FileText className="h-14 w-14 text-[#345CF4]" /><span className="text-sm font-semibold">Word document</span><span className="text-xs">Use Download to open this file.</span></div> : <img src={previewFile.url} alt={previewFile.fileName || "Attachment preview"} className="h-full w-full object-contain" />}</div>
          </div>
        </div>
      )}
    </section>
  );
}
function Queue({
  title,
  empty,
  children,
}: {
  title: string;
  empty: string;
  children: React.ReactNode;
}) {
  const hasItems = Array.isArray(children)
    ? children.length > 0
    : Boolean(children);
  return (
    <Card>
      <div className="border-b border-stone-200 p-5">
        <h2 className="font-semibold">{title}</h2>
      </div>
      {hasItems ? (
        <div className="divide-y divide-stone-200">{children}</div>
      ) : (
        <EmptyState title={empty} />
      )}
    </Card>
  );
}
function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-medium text-stone-500">{label}</dt>
      <dd className="mt-1 break-words">{value}</dd>
    </div>
  );
}
