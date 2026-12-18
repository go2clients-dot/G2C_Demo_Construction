import { getKolkataTodayIso } from "@tavattam/shared";
import { MasterIconButton as IconAction, masterActionsClass, masterAddClass, masterToolbarClass, masterHeadingClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { ChevronDown, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import {
  employeeOvertimeGroupSchema, formatInr, overtimeGroupPaymentLabels, payrollOvertimeDayTypes,
  type EmployeeOvertimeGroup, type EmployeeOvertimeGroupCondition, type PayrollOvertimeDayType,
} from "@tavattam/shared";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { EmployeeGroupAssignments, type GroupEmployee } from "./EmployeeGroupAssignments";
import { comparisonLabels, comparisons, PolicyInfo } from "./EmployeeLatePolicySettings";

type Group = EmployeeOvertimeGroup & { id: string; employeeCount: number; deletionBlockReason?: string | null };
type ConditionDraft = Omit<EmployeeOvertimeGroupCondition, "minutes" | "hourlyPaise"> & { minutes: string; amount: string };
type Draft = Omit<EmployeeOvertimeGroup, "conditions"> & { id?: string; effectiveOn: string; conditions: Record<PayrollOvertimeDayType, ConditionDraft[]> };

const url = "/employee-attendance/overtime-policies";
const dayLabels: Record<PayrollOvertimeDayType, string> = {
  WORKDAY: "Regular Working Days", WEEKLY_OFF: "Weekly Offs", HOLIDAY: "Holidays",
};
const payments = Object.entries(overtimeGroupPaymentLabels).map(([value, label]) => ({ value, label }));

function createDraft(group?: Group, duplicate = false): Draft {
  function conditions(day: PayrollOvertimeDayType): ConditionDraft[] {
    return group ? group.conditions[day].map(({ comparison, minutes, payment, hourlyPaise }) => ({
      comparison, payment, minutes: String(minutes), amount: hourlyPaise === undefined ? "" : String(hourlyPaise / 100),
    })) : [{ comparison: "GT", minutes: "0", payment: "X2", amount: "" }];
  }
  return {
    id: duplicate ? undefined : group?.id,
      effectiveOn: getKolkataTodayIso(),
    name: duplicate && group ? `${group.name.slice(0, 115)} copy` : group?.name ?? "",
    includeEarlyArrival: group?.includeEarlyArrival ?? false,
    requiresApproval: group?.requiresApproval ?? false,
    conditions: { WORKDAY: conditions("WORKDAY"), WEEKLY_OFF: conditions("WEEKLY_OFF"), HOLIDAY: conditions("HOLIDAY") },
  };
}

export function EmployeeOvertimePolicySettings({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<{ groups: Group[]; employees: GroupEmployee[] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [expanded, setExpanded] = useState<PayrollOvertimeDayType | null>("WORKDAY");
  const [deleteTarget, setDeleteTarget] = useState<Group | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const title = `${deleteTarget ? "Delete" : draft?.id ? "Edit" : "Create"} Overtime Policy`;

  async function reload() {
    setError("");
    try { setData(await api<typeof data>(url)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load overtime policies."); }
  }

  useEffect(() => { void reload(); }, []);

  function open(group?: Group, duplicate = false) {
    setExpanded("WORKDAY");
    setModalError("");
    setDraft(createDraft(group, duplicate));
  }

  function close() {
    if (saving) return;
    setDraft(null);
    setDeleteTarget(null);
  }

  function changeRows(day: PayrollOvertimeDayType, change: (rows: ConditionDraft[]) => ConditionDraft[]) {
    setDraft((current) => current && ({
      ...current, conditions: { ...current.conditions, [day]: change(current.conditions[day]) },
    }));
  }

  function updateRow(day: PayrollOvertimeDayType, index: number, changes: Partial<ConditionDraft>) {
    changeRows(day, (rows) => rows.map((row, i) => i === index ? { ...row, ...changes } : row));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving || (!draft && !deleteTarget) || deleteTarget?.deletionBlockReason) return;
    setModalError("");
    const result = draft ? employeeOvertimeGroupSchema.safeParse({
      ...draft,
      conditions: Object.fromEntries(payrollOvertimeDayTypes.map((day) => [day, draft.conditions[day].map(
        ({ comparison, minutes, payment, amount }) => ({
          comparison, minutes: /^\d+$/.test(minutes) ? Number(minutes) : undefined, payment,
          hourlyPaise: payment === "FIXED" && /^\d+(?:\.\d{1,2})?$/.test(amount) ? Math.round(Number(amount) * 100) : undefined,
        }),
      )])),
    }) : null;
    if (result && !result.success) {
      const issue = result.error.issues[0]!;
      const [field, day, index, input] = issue.path;
      if (field === "conditions" && typeof day === "string" && day in dayLabels) {
        const section = day as PayrollOvertimeDayType;
        setExpanded(section);
        const message = input === "minutes" ? "Enter 0–1440 whole minutes."
          : input === "hourlyPaise" || (issue.code === "custom" && typeof index === "number")
            ? "Enter a valid hourly amount with up to two decimal places."
            : issue.message;
        setModalError(`${dayLabels[section]}${typeof index === "number" ? ` · Condition ${index + 1}` : ""}. ${message}`);
      } else {
        setModalError(field === "name" ? "Enter a policy name (2–120 characters)." : issue.message);
      }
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
    <section aria-labelledby="overtime-policy-heading" className="space-y-4">
      <Card className="space-y-3 border border-[#E5EAF2] bg-white p-3 sm:p-4">
        <div className={masterToolbarClass}>
          <h2 id="overtime-policy-heading" className={masterHeadingClass}>Overtime Policies</h2>
          <Button type="button" className={masterAddClass} onClick={() => open()} disabled={!canManage || saving || !data}><Plus size={16} /> Create Overtime Policy</Button>
        </div>
        {error && <ErrorNotice message={error} />}
        {!data && !error && <p role="status" className="text-sm text-slate-600">Loading overtime policies…</p>}
        {data && !data.groups.length && <p className="text-sm text-slate-600">No overtime policies yet.</p>}
        <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
          {data?.groups.map((group) => (
            <div key={group.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 break-words text-sm font-bold text-slate-900">{group.name}</h3>
                <div className={masterActionsClass}>
                  <IconAction label={`Duplicate ${group.name}`} disabled={!canManage || saving} onClick={() => open(group, true)}><Copy size={15} aria-hidden="true" /></IconAction>
                  <IconAction label={`Edit ${group.name}`} disabled={!canManage || saving} onClick={() => open(group)}><Pencil size={15} aria-hidden="true" /></IconAction>
                  <IconAction tone="danger" label={`Delete ${group.name}`} disabled={!canManage || saving} onClick={() => { setModalError(""); setDeleteTarget(group); }}><Trash2 size={15} aria-hidden="true" /></IconAction>
                </div>
              </div>
              <div className="divide-y divide-slate-100 rounded-lg bg-slate-50 text-xs text-slate-700">
                {payrollOvertimeDayTypes.map((day) => (
                  <div key={day} className="px-2.5 py-1.5">
                    <h4 className="font-bold">{dayLabels[day]}</h4>
                    <ul>{group.conditions[day].map((row, i) => (
                      <li key={i} className="flex flex-wrap justify-between gap-x-2">
                        <span>{comparisonLabels[row.comparison]} {row.minutes} min</span>
                        <span className="font-medium">{row.hourlyPaise !== undefined ? `${formatInr(row.hourlyPaise)}/hr` : overtimeGroupPaymentLabels[row.payment]}</span>
                      </li>
                    ))}</ul>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Card>
      {data && <EmployeeGroupAssignments data={data} route={url} canManage={canManage && !saving} reload={reload}
        title="Employee Overtime Policy Assignments" emptyMessage="Create an overtime policy to assign employees."
        savedMessage="Overtime policy assignments saved." />}
      <Dialog open={Boolean(draft || deleteTarget)} aria-labelledby={undefined} aria-label={title} title={title} onClose={close}
        className="[&_[role=option]_.truncate]:whitespace-normal max-sm:[&_[role=listbox]]:left-1/2! max-sm:[&_[role=listbox]]:w-[min(16rem,calc(100%-1rem))]! max-sm:[&_[role=listbox]]:-translate-x-1/2">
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
              <div>
                <label htmlFor="overtime-policy-name" className="label">Policy Name</label>
                <Input id="overtime-policy-name" required minLength={2} maxLength={120} value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </div>
              <div className="grid items-center gap-3 sm:grid-cols-2 [&>div]:justify-start [&>div]:gap-1">
                <VerificationToggleSwitch id="overtime-early" label="Include Early Check-in" checked={draft.includeEarlyArrival} disabled={saving}
                  onChange={(includeEarlyArrival) => setDraft({ ...draft, includeEarlyArrival })}
                  modalHelp={<PolicyInfo label="Early check-in help" text="Count work before the scheduled start in the policy. Excluded time can still qualify for statutory overtime." />} />
                <VerificationToggleSwitch id="overtime-approval" label="Require OT Approval" checked={draft.requiresApproval} disabled={saving}
                  onChange={(requiresApproval) => setDraft({ ...draft, requiresApproval })}
                  modalHelp={<PolicyInfo label="OT approval help" text="Send overtime to an attendance manager for approval. Uncertain statutory entitlement is always reviewed." />} />
              </div>
              <fieldset className="space-y-2" disabled={saving}>
                <legend className="label">
                  <span className="inline-flex items-center">Payment Conditions
                    <PolicyInfo label="Payment conditions help" text="The matching rate applies to the full eligible duration. Statutory minimums still apply." />
                  </span>
                </legend>
                {payrollOvertimeDayTypes.map((day) => (
                  <div key={day} className="rounded-lg border border-slate-200">
                    <button type="button" aria-expanded={expanded === day} aria-controls={`overtime-panel-${day}`}
                      className="flex w-full items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-left text-sm font-semibold text-slate-900 hover:bg-slate-100"
                      onClick={() => setExpanded(expanded === day ? null : day)}>
                      {dayLabels[day]} <ChevronDown size={16} aria-hidden="true" className={expanded === day ? "rotate-180" : undefined} />
                    </button>
                    <div id={`overtime-panel-${day}`} hidden={expanded !== day} className="space-y-2 p-2">
                      {expanded === day && draft.conditions[day].map((row, index) => {
                        const id = `ot-${day}-${index}`;
                        return (
                          <div key={index} className="grid grid-cols-[minmax(0,1fr)_4.25rem_minmax(0,1fr)_1.75rem] items-end gap-x-1.5 gap-y-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)_2rem] sm:gap-x-2">
                            <div className="min-w-0">
                              <label htmlFor={`${id}-condition`} className="label whitespace-nowrap max-sm:text-[10px]">Condition</label>
                              <ModernSelect id={`${id}-condition`} value={row.comparison} options={comparisons} placeholder="Condition"
                                disabled={saving} onChange={(value) => updateRow(day, index, { comparison: value as ConditionDraft["comparison"] })} />
                            </div>
                            <div className="min-w-0">
                              <label htmlFor={`${id}-minutes`} className="label whitespace-nowrap max-sm:text-[10px]">
                                <span className="hidden sm:inline">OT </span>Duration <span className="sr-only sm:not-sr-only">(Min)</span>
                              </label>
                              <Input id={`${id}-minutes`} className="h-10 max-sm:px-2" type="number" min={0} max={1440} required value={row.minutes}
                                onChange={(event) => updateRow(day, index, { minutes: event.target.value })} />
                            </div>
                            <div className="min-w-0">
                              <label htmlFor={`${id}-payment`} className="label whitespace-nowrap max-sm:text-[10px]">Payment Type</label>
                              <ModernSelect id={`${id}-payment`} value={row.payment} options={payments} placeholder="Payment"
                                disabled={saving} onChange={(value) => updateRow(day, index, { payment: value as ConditionDraft["payment"], amount: "" })} />
                            </div>
                            <div className="grid h-10 place-items-center">
                              <IconAction tone="danger" label={`Delete condition ${index + 1}`} disabled={saving}
                                onClick={() => changeRows(day, (rows) => rows.filter((_, i) => i !== index))}><Trash2 size={15} aria-hidden="true" /></IconAction>
                            </div>
                            {row.payment === "FIXED" && (
                              <div className="col-span-2 sm:col-span-1">
                                <label htmlFor={`${id}-amount`} className="label whitespace-nowrap max-sm:text-[10px]">Hourly Amount (₹)</label>
                                <Input id={`${id}-amount`} className="h-10" type="number" min={0.01} max={1_000_000} step={0.01} required value={row.amount}
                                  onChange={(event) => updateRow(day, index, { amount: event.target.value })} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <Button type="button" variant="secondary" className="h-8 text-xs" disabled={saving || draft.conditions[day].length >= 20}
                        onClick={() => changeRows(day, (rows) => [...rows, { comparison: "GT", minutes: "", payment: "X2", amount: "" }])}>
                        <Plus size={14} /> Add Condition
                      </Button>
                    </div>
                  </div>
                ))}
              </fieldset>
            </>
          )}
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button type="button" variant="secondary" disabled={saving} onClick={close}>Cancel</Button>
            <Button type="submit" variant={deleteTarget ? "danger" : "primary"} disabled={saving || !canManage || Boolean(deleteTarget?.deletionBlockReason)}>
              {saving ? "Saving…" : deleteTarget ? "Delete" : "Save Policy"}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
