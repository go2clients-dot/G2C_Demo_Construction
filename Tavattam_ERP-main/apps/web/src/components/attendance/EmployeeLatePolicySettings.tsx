import { getKolkataTodayIso } from "@tavattam/shared";
import { MasterIconButton as IconAction, masterActionsClass, masterAddClass, masterToolbarClass, masterHeadingClass } from "../configuration/MasterTable";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, Info, Pencil, Plus, Trash2 } from "lucide-react";
import { earlyDepartureDeductionLabels, employeeLateConditionSchema, employeeLatePolicySchema, formatInr, lateDeductionLabels, type EmployeeLateCondition, type EmployeeLatePolicy } from "@tavattam/shared";
import { z } from "zod";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { EmployeeGroupAssignments, type GroupEmployee } from "./EmployeeGroupAssignments";

type PolicyGroup = EmployeeLatePolicy & { id: string; employeeCount: number; deletionBlockReason?: string | null };
type ConditionDraft = { comparison: EmployeeLateCondition["comparison"]; minutes: string; deduction: EmployeeLateCondition["deduction"]; amount: string };
type Draft = { id?: string; effectiveOn: string; name: string; allowedOccurrences: string; conditions: ConditionDraft[] };

export const comparisonLabels: Record<EmployeeLateCondition["comparison"], string> = {
  LT: "Less than", LTE: "Less than or equal to", GT: "Greater than", GTE: "Greater than or equal to",
};
export const comparisons = Object.entries(comparisonLabels).map(([value, label]) => ({ value, label }));
const policyFormSchema = employeeLatePolicySchema.safeExtend({
  conditions: z.array(employeeLateConditionSchema).min(1, "Add at least one deduction condition.").max(20),
});

export function PolicyInfo({ label, text }: { label: string; text: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const dialog = open ? trigger.current?.closest("dialog") : null;

  useLayoutEffect(() => {
    const button = trigger.current;
    const bubble = tooltip.current;
    if (!dialog || !button || !bubble) return;
    const content = button.closest("[data-employee-scroll]") ?? button.closest("form")?.parentElement;
    function position() {
      if (!dialog || !button || !bubble) return;
      const anchor = button.getBoundingClientRect();
      const surface = dialog.getBoundingClientRect();
      const scrollArea = content?.getBoundingClientRect();
      const width = bubble.offsetWidth;
      const height = bubble.offsetHeight;
      const left = Math.max(8, Math.min(anchor.left + (anchor.width - width) / 2, window.innerWidth - width - 8));
      const top = anchor.top - height - 6 >= 8 ? anchor.top - height - 6 : anchor.bottom + 6;
      bubble.style.left = `${left - surface.left - dialog.clientLeft}px`;
      bubble.style.top = `${Math.min(top, window.innerHeight - height - 8) - surface.top - dialog.clientTop}px`;
      bubble.style.visibility = scrollArea && (anchor.bottom <= scrollArea.top || anchor.top >= scrollArea.bottom) ? "hidden" : "visible";
    }
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [dialog]);

  return (
    <>
      <button ref={trigger} type="button" aria-label={label} aria-describedby={open ? id : undefined}
        className="grid size-6 shrink-0 place-items-center rounded-full text-slate-500 hover:bg-slate-100 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600"
        onMouseEnter={() => setOpen(true)} onMouseLeave={(event) => {
          if (document.activeElement !== event.currentTarget) setOpen(false);
        }} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          }
        }}>
        <Info size={14} aria-hidden="true" />
      </button>
      {dialog && createPortal(
        <span ref={tooltip} id={id} role="tooltip"
          className="invisible pointer-events-none absolute z-[5100] w-52 max-w-[calc(100vw-1rem)] rounded-lg bg-slate-900 px-2.5 py-2 text-left text-xs font-normal text-white shadow-md">
          {text}
        </span>, dialog,
      )}
    </>
  );
}

function createDraft(group?: PolicyGroup, duplicate = false): Draft {
  return {
    id: duplicate ? undefined : group?.id,
      effectiveOn: getKolkataTodayIso(),
    name: group ? duplicate ? `${group.name.slice(0, 115)} copy` : group.name : "",
    allowedOccurrences: String(group?.allowedOccurrences ?? 2),
    conditions: group?.conditions.map((row) => ({
      comparison: row.comparison, minutes: String(row.minutes), deduction: row.deduction,
      amount: row.leaveDays !== undefined ? String(row.leaveDays) : row.fixedAmountPaise !== undefined ? String(row.fixedAmountPaise / 100) : "",
    })) ?? [{ comparison: "LTE", minutes: "30", deduction: "NONE", amount: "" }],
  };
}

export function EmployeePunctualityPolicySettings({ canManage, kind }: { canManage: boolean; kind: "late" | "early" }) {
  const early = kind === "early";
  const policy = early ? "Early Departure Policy" : "Late Policy";
  const title = early ? "Early Departure Policies" : "Late Policies";
  const deductionLabels = early ? earlyDepartureDeductionLabels : lateDeductionLabels;
  const deductions = Object.entries(deductionLabels).map(([value, label]) => ({ value, label }));
  const occurrence = early ? "Early Departures" : "Late Arrivals";
  const url = early ? "/employee-attendance/early-departure-policies" : "/employee-attendance/late-policies";
  const [data, setData] = useState<{ groups: PolicyGroup[]; employees: GroupEmployee[] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PolicyGroup | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const modalTitle = `${deleteTarget ? "Delete" : draft?.id ? "Edit" : "Create"} ${policy}`;

  async function reload() {
    setError("");
    try { setData(await api<typeof data>(url)); }
    catch (err) { setError(err instanceof Error ? err.message : `Could not load ${title.toLowerCase()}.`); }
  }

  useEffect(() => { void reload(); }, [url]);

  function open(group?: PolicyGroup, duplicate = false) {
    setDraft(createDraft(group, duplicate));
    setModalError("");
  }

  function updateCondition(index: number, changes: Partial<ConditionDraft>) {
    setDraft((current) => current && ({
      ...current, conditions: current.conditions.map((row, i) => i === index ? { ...row, ...changes } : row),
    }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving || (!draft && !deleteTarget) || deleteTarget?.deletionBlockReason) return;
    setModalError("");
    const result = draft ? policyFormSchema.safeParse({
      name: draft.name, allowedOccurrences: draft.allowedOccurrences.trim() ? Number(draft.allowedOccurrences) : undefined,
      conditions: draft.conditions.map(({ comparison, deduction, minutes, amount }) => ({
        comparison, deduction, minutes: Number(minutes),
        ...(deduction === "LEAVE" ? { leaveDays: Number(amount) } : {}),
        ...(deduction === "FIXED" ? {
          fixedAmountPaise: /^\d+(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : undefined,
        } : {}),
      })),
    }) : null;
    if (result && !result.success) {
      const issue = result.error.issues[0];
      const [field, index, input] = issue?.path ?? [];
      const conditionMessage = input === "minutes" ? "Enter 1–1440 whole minutes."
        : input === "leaveDays" ? "Enter 0.5–31 leave days in half-day increments."
          : typeof index === "number" && draft?.conditions[index]?.deduction === "FIXED" ? "Enter a valid amount with up to two decimal places."
            : issue?.message;
      setModalError(field === "name" ? "Enter a policy name (2–120 characters)."
        : field === "allowedOccurrences" ? `Enter 0–31 allowed ${occurrence.toLowerCase()}.`
          : typeof index === "number" ? `Condition ${index + 1}. ${conditionMessage}`
            : issue?.message ?? "Check the policy settings.");
      return;
    }
    setSaving(true);
    try {
      if (deleteTarget) await api(`${url}/${deleteTarget.id}`, { method: "DELETE" });
      else await api(url, { method: "POST", body: JSON.stringify({ id: draft?.id, ...result?.data, effectiveOn: draft?.id ? undefined : draft?.effectiveOn }) });
      setDraft(null);
      setDeleteTarget(null);
      await reload();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Could not save changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby={`${kind}-policy-heading`} className="space-y-4">
      <Card className="space-y-3 border border-[#E5EAF2] bg-white p-3 sm:p-4">
        <div className={masterToolbarClass}>
          <h2 id={`${kind}-policy-heading`} className={masterHeadingClass}>{title}</h2>
          <Button type="button" className={masterAddClass} onClick={() => open()} disabled={!canManage || saving || !data}><Plus size={16} /> Create {policy}</Button>
        </div>
        {error && <ErrorNotice message={error} />}
        {!data && !error && <p role="status" className="text-sm text-slate-600">Loading {title.toLowerCase()}…</p>}
        {data && !data.groups.length && <p className="text-sm text-slate-600">No {title.toLowerCase()} yet.</p>}
        <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
          {data?.groups.map((group) => (
            <div key={group.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-bold text-slate-900">{group.name}</h3>
                  <p className="text-xs text-slate-600">{group.allowedOccurrences} allowed / month</p>
                </div>
                <div className={masterActionsClass}>
                  <IconAction label={`Duplicate ${group.name}`} disabled={!canManage || saving} onClick={() => open(group, true)}><Copy size={15} aria-hidden="true" /></IconAction>
                  <IconAction label={`Edit ${group.name}`} disabled={!canManage || saving} onClick={() => open(group)}><Pencil size={15} aria-hidden="true" /></IconAction>
                  <IconAction tone="danger" label={`Delete ${group.name}`} disabled={!canManage || saving} onClick={() => { setModalError(""); setDeleteTarget(group); }}><Trash2 size={15} aria-hidden="true" /></IconAction>
                </div>
              </div>
              {group.conditions.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded-lg bg-slate-50 text-xs text-slate-700">
                  {group.conditions.map((row, index) => (
                    <li key={index} className="flex flex-wrap justify-between gap-1 px-2.5 py-1.5">
                      <span>{comparisonLabels[row.comparison]} {row.minutes} min</span>
                      <span className="font-medium">{deductionLabels[row.deduction]}
                        {row.leaveDays !== undefined && ` · ${row.leaveDays} days`}
                        {row.fixedAmountPaise !== undefined && ` · ${formatInr(row.fixedAmountPaise)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </Card>
      {data && <EmployeeGroupAssignments data={data} route={url} canManage={canManage && !saving} reload={reload}
        title={`Employee ${policy} Assignments`} emptyMessage={`Create a ${policy.toLowerCase()} to assign employees.`} savedMessage={`${policy} assignments saved.`} />}
      <Dialog open={Boolean(draft || deleteTarget)} aria-labelledby={undefined}
        aria-label={modalTitle}
        className="[&_[role=option]_.truncate]:whitespace-normal max-sm:[&_[role=listbox]]:left-1/2! max-sm:[&_[role=listbox]]:w-[min(16rem,calc(100%-1rem))]! max-sm:[&_[role=listbox]]:-translate-x-1/2"
        onClose={() => {
        if (!saving) { setDraft(null); setDeleteTarget(null); }
      }} title={modalTitle}>
        <form onSubmit={submit} noValidate className="space-y-4">
          {draft && !draft.id && <label className="block space-y-1 text-sm font-medium text-slate-700">
            Effective Date
            <Input type="date" required min={getKolkataTodayIso()} value={draft.effectiveOn}
              onChange={(event) => setDraft({ ...draft, effectiveOn: event.target.value })} />
          </label>}
          {modalError && <p role="alert" className="rounded-md bg-red-50 px-2.5 py-1.5 text-xs text-red-800">{modalError}</p>}
          {deleteTarget && (
            <>
              <p className="text-sm text-slate-700">{deleteTarget.deletionBlockReason ? deleteTarget.name : `Delete ${deleteTarget.name}?`}</p>
              {deleteTarget.deletionBlockReason && <ErrorNotice message={deleteTarget.deletionBlockReason} />}
            </>
          )}
          {draft && (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <div className="flex min-h-6 items-center">
                    <label htmlFor={`${kind}-policy-name`} className="label mb-0">Policy Name</label>
                  </div>
                  <Input id={`${kind}-policy-name`} value={draft.name} required minLength={2} maxLength={120}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                </div>
                <div>
                  <div className="flex items-center">
                    <label htmlFor={`${kind}-policy-limit`} className="label mb-0 whitespace-nowrap max-sm:text-[11px]">Allowed {occurrence} / Month</label>
                    <PolicyInfo label="Monthly allowance help" text={`Permitted ${occurrence.toLowerCase()} have no deduction. The allowance resets each calendar month.`} />
                  </div>
                  <Input id={`${kind}-policy-limit`} type="number" min={0} max={31} required value={draft.allowedOccurrences}
                    onChange={(event) => setDraft({ ...draft, allowedOccurrences: event.target.value })} />
                </div>
              </div>
              <fieldset className="space-y-2" disabled={saving}>
                <legend className="label">
                  <span className="inline-flex items-center">Deduction Conditions
                    <PolicyInfo label="Deduction conditions help" text="Conditions apply after the monthly allowance. Matching deductions appear in payroll for review." />
                  </span>
                </legend>
                {draft.conditions.map((row, index) => (
                  <div key={index} className={`grid grid-cols-[minmax(0,1fr)_4.25rem_minmax(0,1fr)_2rem] items-end gap-x-1.5 gap-y-2 rounded-lg border border-slate-200 p-2 sm:gap-x-2 ${early
                    ? "sm:grid-cols-[minmax(0,1fr)_11rem_minmax(0,1fr)_2rem]"
                    : "sm:grid-cols-[minmax(0,1fr)_7.5rem_minmax(0,1fr)_2rem]"}`}>
                    <div className="min-w-0">
                      <label htmlFor={`${kind}-comparison-${index}`} className="label whitespace-nowrap max-sm:text-[10px]">Condition</label>
                      <ModernSelect id={`${kind}-comparison-${index}`} value={row.comparison} options={comparisons} placeholder="Condition"
                        onChange={(value) => updateCondition(index, { comparison: value as ConditionDraft["comparison"] })} />
                    </div>
                    <div>
                      <label htmlFor={`${kind}-minutes-${index}`} className="label whitespace-nowrap max-sm:text-[10px]">
                        <span className="hidden sm:inline">{early ? "Early Departure " : "Late "}</span>Duration <span className="sr-only sm:not-sr-only">(min)</span>
                      </label>
                      <Input id={`${kind}-minutes-${index}`} className="h-10 max-sm:px-2" type="number" required min={1} max={1440} value={row.minutes}
                        onChange={(event) => updateCondition(index, { minutes: event.target.value })} />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor={`${kind}-deduction-${index}`} className="label whitespace-nowrap max-sm:text-[10px]">Deduction<span className="sr-only sm:not-sr-only"> Type</span></label>
                      <ModernSelect id={`${kind}-deduction-${index}`} value={row.deduction} options={deductions} placeholder="Deduction"
                        onChange={(value) => updateCondition(index, { deduction: value as ConditionDraft["deduction"], amount: "" })} />
                    </div>
                    <div className="grid h-10 place-items-center">
                      <IconAction tone="danger" label={`Delete condition ${index + 1}`} disabled={saving}
                        onClick={() => setDraft({ ...draft, conditions: draft.conditions.filter((_, i) => i !== index) })}><Trash2 size={15} aria-hidden="true" /></IconAction>
                    </div>
                    {(row.deduction === "FIXED" || row.deduction === "LEAVE") && (
                      <div className="col-span-2 sm:col-span-1">
                        <label htmlFor={`${kind}-amount-${index}`} className="label whitespace-nowrap max-sm:text-[10px]">{row.deduction === "FIXED" ? "Amount (₹)" : "Leave Days"}</label>
                        <Input id={`${kind}-amount-${index}`} className="h-10" type="number" required value={row.amount}
                          min={row.deduction === "FIXED" ? 0.01 : 0.5}
                          max={row.deduction === "FIXED" ? 10_000_000 : 31}
                          step={row.deduction === "FIXED" ? 0.01 : 0.5}
                          onChange={(event) => updateCondition(index, { amount: event.target.value })} />
                      </div>
                    )}
                  </div>
                ))}
                <Button type="button" variant="secondary" className="h-8 text-xs" disabled={saving || draft.conditions.length >= 20}
                  onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, {
                    comparison: draft.conditions.length ? "GT" : "LTE", minutes: "30", deduction: "NONE", amount: "",
                  }] })}><Plus size={14} /> Add Condition</Button>
              </fieldset>
            </>
          )}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => { setDraft(null); setDeleteTarget(null); }}>Cancel</Button>
            <Button type="submit" variant={deleteTarget ? "danger" : "primary"} disabled={saving || !canManage || Boolean(deleteTarget?.deletionBlockReason)}>
              {saving ? "Saving…" : deleteTarget ? "Delete" : "Save Policy"}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
