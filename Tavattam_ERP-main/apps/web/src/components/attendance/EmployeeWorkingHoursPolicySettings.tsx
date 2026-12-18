import { getKolkataTodayIso } from "@tavattam/shared";
import { MasterIconButton as IconAction, masterActionsClass, masterAddClass, masterToolbarClass, masterHeadingClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import {
  employeeWorkingHoursPolicySchema, excludedWorkingMinutes, type EmployeeWorkingHoursPolicy, type WorkingHoursInterval,
} from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { EmployeeGroupAssignments, type GroupEmployee } from "./EmployeeGroupAssignments";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { PolicyInfo } from "./EmployeeLatePolicySettings";

type Group = EmployeeWorkingHoursPolicy & { id: string; employeeCount: number; deletionBlockReason?: string | null };
type Draft = EmployeeWorkingHoursPolicy & { id?: string; effectiveOn: string };
const url = "/employee-attendance/working-hours-policies";

function displayTime(time: string) {
  const hours = Number(time.slice(0, 2));
  return `${hours % 12 || 12}:${time.slice(3)} ${hours < 12 ? "AM" : "PM"}`;
}

function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return [hours ? `${hours}h` : "", remaining || !hours ? `${remaining}m` : ""].filter(Boolean).join(" ");
}

function totalBreakMinutes(intervals: WorkingHoursInterval[]) {
  return intervals.reduce((total, interval) =>
    total + (interval.from && interval.to ? excludedWorkingMinutes(interval) : 0), 0);
}

export function EmployeeWorkingHoursPolicySettings({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<{ groups: Group[]; employees: GroupEmployee[] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Group | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const title = `${deleteTarget ? "Delete" : draft?.id ? "Edit" : "Create"} Break Policy`;

  async function reload() {
    setError("");
    try { setData(await api<typeof data>(url)); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not load break policies."); }
  }

  useEffect(() => { void reload(); }, []);

  function open(group?: Group, duplicate = false) {
    setModalError("");
    setDraft({
      id: duplicate ? undefined : group?.id,
      effectiveOn: getKolkataTodayIso(),
      name: duplicate && group ? `${group.name.slice(0, 115)} copy` : group?.name ?? "",
      intervals: group?.intervals ?? [{ name: "Lunch", from: "13:00", to: "14:00", paid: false }],
    });
  }

  function close() {
    if (saving) return;
    setDraft(null);
    setDeleteTarget(null);
  }

  function update(index: number, changes: Partial<WorkingHoursInterval>) {
    setDraft((current) => current && {
      ...current, intervals: current.intervals.map((row, i) => i === index ? { ...row, ...changes } : row),
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canManage || saving || (!draft && !deleteTarget) || deleteTarget?.deletionBlockReason) return;
    setModalError("");
    const result = draft ? employeeWorkingHoursPolicySchema.safeParse(draft) : null;
    if (result && !result.success) {
      const issue = result.error.issues[0]!;
      const [field, index] = issue.path;
      setModalError(field === "intervals" && typeof index === "number"
        ? `Interval ${index + 1}. ${issue.message}` : issue.message);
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
    <section aria-labelledby="working-hours-heading" className="space-y-4">
      <Card className="space-y-3 border border-[#E5EAF2] bg-white p-3 sm:p-4">
        <div className={masterToolbarClass}>
          <h2 id="working-hours-heading" className={masterHeadingClass}>Break Policies</h2>
          <Button type="button" className={masterAddClass} onClick={() => open()} disabled={!canManage || saving || !data}>
            <Plus size={16} /> Create Break Policy
          </Button>
        </div>
        {error && <ErrorNotice message={error} />}
        {!data && !error && <p role="status" className="text-sm text-slate-600">Loading break policies…</p>}
        {data && !data.groups.length && <p className="text-sm text-slate-600">No break policies yet.</p>}
        <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
          {data?.groups.map((group) => (
            <div key={group.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="min-w-0 break-words text-sm font-bold text-slate-900">{group.name}</h3>
                <div className={masterActionsClass}>
                  <IconAction label={`Duplicate ${group.name}`} disabled={!canManage || saving} onClick={() => open(group, true)}><Copy size={15} aria-hidden="true" /></IconAction>
                  <IconAction label={`Edit ${group.name}`} disabled={!canManage || saving} onClick={() => open(group)}><Pencil size={15} aria-hidden="true" /></IconAction>
                  <IconAction tone="danger" label={`Delete ${group.name}`} disabled={!canManage || saving}
                    onClick={() => { setModalError(""); setDeleteTarget(group); }}><Trash2 size={15} aria-hidden="true" /></IconAction>
                </div>
              </div>
              <ul className="divide-y divide-slate-100 rounded-lg bg-slate-50 text-xs text-slate-700">
                {group.intervals.map((interval, index) => (
                  <li key={index} className="flex flex-wrap justify-between gap-x-2 px-2.5 py-1.5">
                    <span className="font-medium">{interval.name}</span>
                    <span>{displayTime(interval.from)} – {displayTime(interval.to)}{interval.to < interval.from ? " (next day)" : ""} · {interval.paid ? "Paid" : "Unpaid"}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs font-semibold text-slate-700">Total Break Duration · {formatDuration(totalBreakMinutes(group.intervals))}</p>
            </div>
          ))}
        </div>
      </Card>
      {data && <EmployeeGroupAssignments data={data} route={url} canManage={canManage && !saving} reload={reload}
        title="Employee Break Policy Assignments" emptyMessage="Create a break policy to assign employees."
        savedMessage="Break policy assignments saved." />}
      <Dialog open={Boolean(draft || deleteTarget)} aria-labelledby={undefined} aria-label={title} title={title} onClose={close}>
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
                <label htmlFor="working-hours-name" className="label">Policy Name</label>
                <Input id="working-hours-name" value={draft.name} required minLength={2} maxLength={120}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </div>
              <fieldset className="space-y-2" disabled={saving}>
                <legend className="label">
                  <span className="inline-flex items-center">Break Timings
                    <PolicyInfo label="Break timings help"
                      text="Only unpaid breaks reduce payable time where they overlap a shift or recorded punch. An earlier To time ends the following day." />
                  </span>
                </legend>
                {draft.intervals.map((interval, index) => (
                  <div key={index} className="grid grid-cols-[2rem_minmax(0,1fr)_minmax(0,1fr)_2rem] items-end gap-2 rounded-lg border border-slate-200 p-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_3rem_2rem]">
                    <div className="col-span-2 col-start-1 row-start-1 min-w-0 sm:col-span-1">
                      <label htmlFor={`wh-name-${index}`} className="label">Name</label>
                      <Input id={`wh-name-${index}`} className="h-10" required maxLength={80} value={interval.name}
                        onChange={(event) => update(index, { name: event.target.value })} />
                    </div>
                    <div className="col-span-2 col-start-1 row-start-2 min-w-0 sm:col-span-1 sm:col-start-2 sm:row-start-1">
                      <label htmlFor={`wh-from-${index}`} className="label whitespace-nowrap">From Time</label>
                      <Input id={`wh-from-${index}`} className="h-10 w-full min-w-0 max-sm:px-2" type="time" required value={interval.from}
                        onChange={(event) => update(index, { from: event.target.value })} />
                    </div>
                    <div className="col-span-2 col-start-3 row-start-2 min-w-0 sm:col-span-1 sm:row-start-1">
                      <label htmlFor={`wh-to-${index}`} className="label whitespace-nowrap">To Time</label>
                      <Input id={`wh-to-${index}`} className="h-10 w-full min-w-0 max-sm:px-2" type="time" required value={interval.to}
                        onChange={(event) => update(index, { to: event.target.value })} />
                    </div>
                    <div className="col-start-3 row-start-1 sm:col-start-4 [&>div]:grid [&>div]:grid-rows-[1rem_2.5rem] [&>div]:justify-center [&>div]:justify-items-center [&>div]:gap-1.5 [&_h4]:text-xs [&_h4]:font-normal [&_h4]:text-slate-700">
                      <VerificationToggleSwitch id={`wh-paid-${index}`} label="Paid" checked={interval.paid} disabled={saving}
                        onChange={(paid) => update(index, { paid })} />
                    </div>
                    <div className="col-start-4 row-start-1 grid h-10 place-items-center sm:col-start-5">
                      <IconAction tone="danger" label={`Delete break ${index + 1}`} disabled={saving}
                        onClick={() => setDraft({ ...draft, intervals: draft.intervals.filter((_, i) => i !== index) })}>
                        <Trash2 size={15} aria-hidden="true" />
                      </IconAction>
                    </div>
                    {interval.from && interval.to && (
                      <output className="col-span-full row-start-3 text-xs font-medium text-slate-600 tabular-nums sm:row-start-2">
                        {formatDuration(excludedWorkingMinutes(interval))}
                      </output>
                    )}
                  </div>
                ))}
                <Button type="button" variant="secondary" className="h-8 whitespace-nowrap text-xs" disabled={saving || draft.intervals.length >= 20}
                  onClick={() => setDraft({ ...draft, intervals: [...draft.intervals, { name: "", from: "", to: "", paid: false }] })}>
                  <Plus size={14} /> Add Break
                </Button>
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
