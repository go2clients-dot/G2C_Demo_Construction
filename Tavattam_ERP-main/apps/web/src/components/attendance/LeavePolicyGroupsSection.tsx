import { MasterIconButton as IconAction, masterActionsClass, masterAddClass, masterToolbarClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { getKolkataTodayIso } from "@tavattam/shared";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { EmployeeGroupAssignments, type GroupEmployee } from "./EmployeeGroupAssignments";

type Frequency = "MONTHLY" | "YEARLY";
type LeaveEntry = { id: string; name: string; days: number; allowsHalfDay: boolean };
type LeaveGroup = {
  id: string; name: string; frequency: Frequency; effectiveOn: string; employeeCount: number; entries: LeaveEntry[];
  deletionBlockReason?: string | null;
};
type Draft = {
  id?: string; sourceGroupId?: string; name: string; frequency: Frequency;
  allowHalfDayLeave?: boolean;
  existingHalfDay?: boolean | "mixed";
  entries: { id?: string; name: string; days: string }[];
};

const route = "/employee-attendance/leave/policy-groups";
const frequencies = [{ value: "MONTHLY", label: "Monthly" }, { value: "YEARLY", label: "Yearly" }];
const defaultDays = { MONTHLY: "1", YEARLY: "12" };

function createDraft(group?: LeaveGroup, duplicate = false): Draft {
  if (!group) return {
    name: "", frequency: "MONTHLY", allowHalfDayLeave: false,
    entries: [{ name: "Sick Leave", days: defaultDays.MONTHLY }, { name: "Casual Leave", days: defaultDays.MONTHLY }],
  };
  const allowsHalfDay = group.entries[0]?.allowsHalfDay ?? true;
  return {
    ...(duplicate ? { sourceGroupId: group.id } : { id: group.id }),
    name: duplicate ? `${group.name.slice(0, 115)} copy` : group.name,
    frequency: group.frequency,
    existingHalfDay: group.entries.every((entry) => entry.allowsHalfDay === allowsHalfDay) ? allowsHalfDay : "mixed",
    entries: group.entries.map(({ id, name, days }) => ({ id, name, days: String(days) })),
  };
}

export function LeavePolicyGroupsSection({ canManage, refresh }: { canManage: boolean; refresh: number }) {
  const [data, setData] = useState<{ groups: LeaveGroup[]; employees: GroupEmployee[] } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LeaveGroup | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [draftError, setDraftError] = useState("");
  const today = getKolkataTodayIso();

  async function reload() {
    setError("");
    try {
      setData(await api<typeof data>(route));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load leave policies.");
    }
  }

  useEffect(() => { void reload(); }, [refresh]);

  function open(group?: LeaveGroup, duplicate = false) {
    setDraft(createDraft(group, duplicate));
    setDraftError("");
  }

  function updateRow(index: number, change: Partial<Draft["entries"][number]>) {
    setDraft((current) => current && ({
      ...current, entries: current.entries.map((row, i) => i === index ? { ...row, ...change } : row),
    }));
  }

  function changeFrequency(frequency: Frequency) {
    setDraft((current) => {
      if (!current || current.frequency === frequency) return current;
      if (current.id) return { ...current, frequency };
      const entries = current.entries.map((row) => {
        if (!row.days) return row;
        const days = frequency === "MONTHLY" ? Number(row.days) / 12 : Number(row.days) * 12;
        return { ...row, days: String(Number(days.toPrecision(15))) };
      });
      return { ...current, frequency, entries };
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !canManage || saving) return;
    if (!draft.entries.length) {
      setDraftError("Add at least one leave type.");
      return;
    }
    setSaving(true);
    setDraftError("");
    try {
      const { id, sourceGroupId, name, frequency, allowHalfDayLeave, entries } = draft;
      await api(route, { method: "POST", body: JSON.stringify({
        id, sourceGroupId, name, frequency, allowHalfDayLeave,
        entries: entries.map((row) => ({ ...row, days: Number(row.days) })),
      }) });
      setDraft(null);
      await reload();
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "Could not save the leave policy.");
    } finally {
      setSaving(false);
    }
  }

  async function deletePolicy(event: FormEvent) {
    event.preventDefault();
    if (!deleteTarget || deleteTarget.deletionBlockReason || !canManage || saving) return;
    setSaving(true);
    setDraftError("");
    try {
      await api(`${route}/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setData((current) => current && ({
        ...current, groups: current.groups.filter((group) => group.id !== deleteTarget.id),
      }));
      await reload();
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "Could not delete the leave policy.");
    } finally {
      setSaving(false);
    }
  }

  const period = draft?.frequency === "MONTHLY" ? "Month" : "Year";

  return (
    <div className="space-y-4">
      {error && <ErrorNotice message={error} />}
      {!data && !error && <p role="status" className="text-sm text-slate-600">Loading leave policies…</p>}
      {data && (
        <>
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button type="button" className={masterAddClass} disabled={!canManage || saving} onClick={() => open()}><Plus size={16} /> Create Leave Policy</Button>
            </div>
            {!data.groups.length && <p className="text-sm text-slate-600">No leave policy groups yet.</p>}
            <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
              {data.groups.map((group) => (
                <Card key={group.id} className="flex flex-col gap-2 border border-slate-200 bg-white p-3">
                  <div className={masterToolbarClass}>
                    <div className="min-w-0">
                      <h3 className="break-words text-sm font-bold text-slate-900">{group.name}</h3>
                      <p className="text-xs text-slate-600">{group.frequency === "MONTHLY" ? "Monthly" : "Yearly"}
                        {group.effectiveOn > today && ` · Effective ${group.effectiveOn}`}
                      </p>
                    </div>
                    <div className={masterActionsClass}>
                      <IconAction label={`Duplicate ${group.name}`} disabled={!canManage || saving} onClick={() => open(group, true)}>
                        <Copy size={15} aria-hidden="true" />
                      </IconAction>
                      <IconAction label={`Edit ${group.name}`} disabled={!canManage || saving} onClick={() => open(group)}>
                        <Pencil size={15} aria-hidden="true" />
                      </IconAction>
                      <IconAction tone="danger" label={`Delete ${group.name}`} disabled={!canManage || saving} onClick={() => {
                        setDraftError("");
                        setDeleteTarget(group);
                      }}>
                        <Trash2 size={15} aria-hidden="true" />
                      </IconAction>
                    </div>
                  </div>
                  <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50 text-sm">
                    {group.entries.map((entry) => (
                      <li key={entry.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                        <span>{entry.name}</span><span className="shrink-0 font-medium">{entry.days} {entry.days === 1 ? "day" : "days"}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </div>
          </div>
          <EmployeeGroupAssignments replaceAssignments data={data} canManage={canManage && !saving} reload={reload}
            route={route} title="Employee Leave Assignments" emptyMessage="Create a leave policy to assign employees."
            savedMessage="Leave assignments saved." />
        </>
      )}
      <Dialog open={draft !== null || deleteTarget !== null} onClose={() => {
        if (!saving) {
          setDraft(null);
          setDeleteTarget(null);
        }
      }} title={deleteTarget ? "Delete Leave Policy" : draft?.id ? "Edit Leave Policy" : "Create Leave Policy"}>
        {draft && (
          <form onSubmit={save} className="space-y-4">
            {draftError && <ErrorNotice message={draftError} />}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="leave-policy-name" className="label">Policy Name</label>
                <Input id="leave-policy-name" value={draft.name} minLength={2} maxLength={120} required
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </div>
              <div>
                <label htmlFor="leave-policy-frequency" className="label">Allocation</label>
                <ModernSelect id="leave-policy-frequency" value={draft.frequency} options={frequencies} placeholder="Allocation"
                  onChange={(value) => changeFrequency(value === "MONTHLY" ? "MONTHLY" : "YEARLY")} />
              </div>
            </div>
            <div className="space-y-2">
              {draft.entries.map((row, index) => (
                <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(6rem,8rem)_auto] items-end gap-2">
                  <div>
                    <label htmlFor={`leave-entry-name-${index}`} className="label">Leave Name</label>
                    <Input id={`leave-entry-name-${index}`} value={row.name} minLength={2} maxLength={120} required
                      onChange={(event) => updateRow(index, { name: event.target.value })} />
                  </div>
                  <div>
                    <label htmlFor={`leave-entry-days-${index}`} className="label">Days / {period}</label>
                    <Input id={`leave-entry-days-${index}`} type="number" value={row.days} min={0} max={366} step="any" required
                      onChange={(event) => updateRow(index, { days: event.target.value })} />
                  </div>
                  <div className="pb-1">
                    <IconAction tone="danger" label={`Delete leave row ${index + 1}`} disabled={saving}
                      onClick={() => setDraft({ ...draft, entries: draft.entries.filter((_, i) => i !== index) })}>
                      <Trash2 size={15} aria-hidden="true" />
                    </IconAction>
                  </div>
                </div>
              ))}
              <div className={masterToolbarClass}>
                <Button type="button" variant="secondary" className="h-8 text-xs" disabled={saving || draft.entries.length >= 50}
                  onClick={() => setDraft({ ...draft, entries: [...draft.entries, { name: "", days: defaultDays[draft.frequency] }] })}>
                  <Plus size={14} /> Add Leave
                </Button>
              </div>
            </div>
            <VerificationToggleSwitch id="leave-policy-half-day" label="Allow Half-Day Leave" disabled={saving}
              checked={draft.allowHalfDayLeave ?? (draft.existingHalfDay !== false)}
              onChange={(allowHalfDayLeave) => setDraft({ ...draft, allowHalfDayLeave })} />
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
              <Button type="submit" disabled={!canManage || saving}>{saving ? "Saving…" : "Save Policy"}</Button>
            </div>
          </form>
        )}
        {deleteTarget && (
          <form onSubmit={deletePolicy} className="space-y-3">
            <p className="text-sm text-slate-700">{deleteTarget.deletionBlockReason ? deleteTarget.name : `Delete ${deleteTarget.name}?`}</p>
            {(deleteTarget.deletionBlockReason || draftError) && (
              <ErrorNotice message={deleteTarget.deletionBlockReason || draftError} />
            )}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button type="submit" variant="danger" disabled={!canManage || saving || Boolean(deleteTarget.deletionBlockReason)}>
                {saving ? "Deleting…" : "Delete"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
