import { useRef, useState, type FormEvent } from "react";
import { formatCurrencyInr, getKolkataTodayIso, rupeesToPaise, type EmployeeFundRequestItem } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Dialog, Dropdown, ErrorNotice, Input } from "../ui";

export type FundRequestAction = "approve" | "reject" | "disburse" | "cancel";
const actionLabels = {approve:"Approve",reject:"Reject",disburse:"Disburse",cancel:"Cancel request"};
const methods = [
  {value:"BANK_TRANSFER",label:"Bank Transfer"},{value:"UPI",label:"UPI"},{value:"CASH",label:"Cash"},
  {value:"CHEQUE",label:"Cheque"},{value:"OTHER",label:"Other"},
];

export function FundRequestDialog({request, action, onClose, onSaved}: {
  request: EmployeeFundRequestItem;
  action: FundRequestAction;
  onClose(): void;
  onSaved(): void;
}) {
  const [amount,setAmount] = useState((request.requestedAmountPaise/100).toFixed(2));
  const [reason,setReason] = useState("");
  const [date,setDate] = useState(getKolkataTodayIso);
  const [method,setMethod] = useState("BANK_TRANSFER");
  const [reference,setReference] = useState("");
  const [notes,setNotes] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const saving = useRef(false);
  const retry = useRef<{payload:string;key:string}>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    setError("");
    let approvedAmountPaise: number | undefined;
    try {
      if (action==="approve") approvedAmountPaise = rupeesToPaise(amount);
    } catch {
      setError("Enter a valid approved amount in INR.");
      return;
    }
    if (approvedAmountPaise !== undefined && (approvedAmountPaise <= 0 || approvedAmountPaise > request.requestedAmountPaise)) {
      setError("Enter an approved amount up to the requested amount.");
      return;
    }
    if (action==="approve" && approvedAmountPaise!==request.requestedAmountPaise && !reason.trim()) {
      setError("Enter a reason for changing the requested amount.");
      return;
    }
    const endpoint = action==="approve" || action==="reject" ? "review" : action;
    const payload = action==="disburse" ? {transferDate:date,paymentMode:method,reference:reference.trim(),notes:notes.trim()}
      : {decision:action==="approve" ? "APPROVE" : "REJECT",approvedAmountPaise,reason:reason.trim()};
    const fingerprint = JSON.stringify(payload);
    if (retry.current?.payload!==fingerprint) retry.current = {payload:fingerprint,key:crypto.randomUUID()};
    saving.current = true;
    setBusy(true);
    try {
      await api(`/employee-money-management/requests/${request.id}/${endpoint}`, {
        method:"POST",body:JSON.stringify({...payload,idempotencyKey:retry.current.key}),
      });
      onSaved();
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "Unable to update the fund request.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <Dialog open title={action==="cancel" ? "Cancel Fund Request" : `${actionLabels[action]} Fund Request`}
    onClose={() => { if (!saving.current) onClose(); }} className="max-w-lg">
    <form className="space-y-4" onSubmit={event=>void submit(event)}>
      <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-sm">
        <p className="font-semibold">{request.requesterName || "Employee"} · {formatCurrencyInr(action==="disburse" ? request.approvedAmountPaise ?? request.requestedAmountPaise : request.requestedAmountPaise)}</p>
        <p className="text-xs text-slate-600">{request.purpose}</p>
      </div>
      {action==="approve" && <label className="block space-y-1 text-xs font-semibold">
        <span>Approved amount</span><Input type="number" min="0.01" step="0.01" required value={amount} onChange={event=>setAmount(event.target.value)}/>
      </label>}
      {action==="disburse" ? <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-semibold"><span>Payment Date</span>
          <Input type="date" required value={date} onChange={event=>setDate(event.target.value)}/></label>
        <div className="space-y-1"><p className="text-xs font-semibold">Payment Method</p>
          <Dropdown ariaLabel="Payment Method" value={method} onChange={setMethod} options={methods}/></div>
        <label className="sm:col-span-2 space-y-1 text-xs font-semibold"><span>Reference (optional)</span>
          <Input maxLength={120} value={reference} onChange={event=>setReference(event.target.value)}/></label>
        <label className="sm:col-span-2 space-y-1 text-xs font-semibold"><span>Notes (optional)</span>
          <Input maxLength={1000} value={notes} onChange={event=>setNotes(event.target.value)}/></label>
      </div> : <label className="block space-y-1 text-xs font-semibold">
        <span>Reason{action==="cancel" ? " (optional)" : ""}</span>
        <textarea className="w-full rounded-xl border border-slate-200 p-2 text-sm font-normal" rows={2} maxLength={1000}
          required={action==="reject"} value={reason} onChange={event=>setReason(event.target.value)}/>
      </label>}
      {error && <ErrorNotice message={error}/>}
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Back</Button>
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : actionLabels[action]}</Button>
      </div>
    </form>
  </Dialog>;
}
