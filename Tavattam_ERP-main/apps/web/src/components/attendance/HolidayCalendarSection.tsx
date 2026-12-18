import { MasterIconButton as IconAction, masterActionsClass, masterAddClass, masterToolbarClass, masterHeadingClass, MasterTable, masterRowClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import { Calendar, Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { getKolkataTodayIso } from "@tavattam/shared";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { EmployeeGroupAssignments, RoundCheckbox, type GroupEmployee } from "./EmployeeGroupAssignments";

interface Holiday {
  id: string;
  name: string;
  holidayDate: string;
  groupEffectiveOn: string | null;
}

interface HolidayGroup {
  id: string;
  name: string;
  holidayIds: string[];
  isDefault: boolean;
  effectiveOn: string;
  employeeCount: number;
}

interface CalendarData {
  holidays: Holiday[];
  groups: HolidayGroup[];
  employees: GroupEmployee[];
}

type CalendarDialog =
  | { kind: "holiday"; id?: string; name: string; holidayDate: string; migrateToGroup: boolean }
  | { kind: "group"; id?: string; name: string; holidayIds: string[]; isDefault: boolean; effectiveOn: string }
  | { kind: "delete"; id: string; name: string; holiday: boolean };

const url = "/employee-attendance/leave/holiday-groups";

export function HolidayCalendarSection({ canManage }: { canManage: boolean }) {
  const [data, setData] = useState<CalendarData | null>(null);
  const [modal, setModal] = useState<CalendarDialog | null>(null);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const [saving, setSaving] = useState(false);
  const today = getKolkataTodayIso();
  const [year, setYear] = useState(today.slice(0, 4));

  async function reload() {
    setError("");
    try {
      setData(await api<CalendarData>(url));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the holiday calendar.");
    }
  }

  useEffect(() => { void reload(); }, []);
  const holidays = data?.holidays ?? [];
  const years = [...new Set([year, today.slice(0, 4), ...holidays.map(({ holidayDate }) => holidayDate.slice(0, 4))])].sort().reverse();
  const holiday = modal?.kind === "holiday" ? holidays.find(({ id }) => id === modal.id) : undefined;

  function open(dialog: CalendarDialog) {
    setModalError("");
    setModal(dialog);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!modal || !canManage || saving) return;
    setSaving(true);
    setModalError("");
    try {
      if (modal.kind === "delete") {
        await api(`${url}${modal.holiday ? "/calendar" : ""}/${modal.id}`, { method: "DELETE" });
      } else if (modal.kind === "holiday") {
        const { id, name, holidayDate, migrateToGroup } = modal;
        await api(`${url}/calendar`, { method: "POST", body: JSON.stringify({ id, name, holidayDate, migrateToGroup }) });
        setYear(holidayDate.slice(0, 4));
      } else {
        const { id, name, holidayIds, isDefault, effectiveOn } = modal;
        await api(url, { method: "POST", body: JSON.stringify({ id, name, holidayIds, isDefault, effectiveOn: id ? undefined : effectiveOn }) });
      }
      setModal(null);
      await reload();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : "Could not save changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {error && <ErrorNotice message={error} />}
      {!data && !error && <p role="status" className="text-sm text-slate-600">Loading holiday calendar…</p>}
      {data && (
        <>
          <Card className="space-y-3 border border-stone-200 bg-white p-4 sm:p-6">
            <div className={masterToolbarClass}>
              <h2 className={`${masterHeadingClass} flex items-center gap-2`}><Calendar size={18} aria-hidden="true" /> Holiday Calendar</h2>
              <div className="flex items-center gap-2">
                <div className="w-24">
                  <ModernSelect id="holiday-calendar-year" value={year} placeholder="Year"
                    options={years.map((value) => ({ value, label: value }))} onChange={setYear} />
                </div>
                <Button type="button" className={masterAddClass} disabled={!canManage || saving}
                  onClick={() => open({ kind: "holiday", name: "", holidayDate: "", migrateToGroup: false })}>
                  <Plus size={16} /> Add Holiday
                </Button>
              </div>
            </div>
            <MasterTable>
              <thead><tr><th scope="col">Holiday</th><th scope="col">Date</th><th scope="col" className="text-right">Actions</th></tr></thead>
              <tbody>
                {!holidays.some(({ holidayDate }) => holidayDate.startsWith(year)) && <tr><td colSpan={3} className="text-slate-600">No holidays for {year}.</td></tr>}
                {holidays.filter(({ holidayDate }) => holidayDate.startsWith(year)).map((item) => (
                  <tr key={item.id} className={masterRowClass}>
                    <td className="break-words font-semibold">{item.name}</td>
                    <td className="whitespace-nowrap text-slate-600"><time dateTime={item.holidayDate}>{item.holidayDate}</time></td>
                    <td className="text-right">
                      <div className={masterActionsClass}>
                        <IconAction label={`Edit ${item.name}`} disabled={!canManage || saving}
                          onClick={() => open({ kind: "holiday", id: item.id, name: item.name, holidayDate: item.holidayDate, migrateToGroup: false })}>
                          <Pencil size={14} aria-hidden="true" />
                        </IconAction>
                        <IconAction tone="danger" label={item.holidayDate < today ? "Past holidays are retained" : `Delete ${item.name}`}
                          disabled={!canManage || saving || item.holidayDate < today}
                          onClick={() => open({ kind: "delete", id: item.id, name: item.name, holiday: true })}>
                          <Trash2 size={14} aria-hidden="true" />
                        </IconAction>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </MasterTable>
          </Card>

          <Card className="space-y-3 border border-stone-200 bg-white p-4 sm:p-6">
            <div className={masterToolbarClass}>
              <h3 className="text-base font-bold text-slate-900">Holiday Groups</h3>
              <Button type="button" className={masterAddClass} disabled={!canManage || saving}
                onClick={() => open({ kind: "group", name: "", holidayIds: [], isDefault: false, effectiveOn: today })}>
                <Plus size={16} /> Create Group
              </Button>
            </div>
            {!data.groups.length && <p className="text-sm text-slate-600">No holiday groups yet.</p>}
            <div className="grid auto-rows-fr gap-2 sm:grid-cols-2">
              {data.groups.map((group) => (
                <article key={group.id} className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="min-w-0 break-words text-sm font-semibold text-slate-900">{group.name}</h4>
                    {group.isDefault && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">Default</span>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <p className="text-xs text-slate-600">{group.holidayIds.length} {group.holidayIds.length === 1 ? "holiday" : "holidays"} · {group.employeeCount} assigned{group.effectiveOn > today && ` · Effective ${group.effectiveOn}`}</p>
                    <div className={masterActionsClass}>
                      <IconAction label={`Duplicate ${group.name}`} disabled={!canManage || saving}
                        onClick={() => open({ kind: "group", name: `${group.name.slice(0, 115)} copy`, holidayIds: group.holidayIds, isDefault: false, effectiveOn: today })}>
                        <Copy size={15} aria-hidden="true" />
                      </IconAction>
                      <IconAction label={`Edit ${group.name}`} disabled={!canManage || saving}
                        onClick={() => open({ kind: "group", id: group.id, name: group.name, holidayIds: group.holidayIds, isDefault: group.isDefault, effectiveOn: group.effectiveOn })}>
                        <Pencil size={15} aria-hidden="true" />
                      </IconAction>
                      <IconAction tone="danger" label={group.employeeCount ? "Clear employee assignments before deleting" : `Delete ${group.name}`}
                        disabled={!canManage || saving || group.employeeCount > 0}
                        onClick={() => open({ kind: "delete", id: group.id, name: group.name, holiday: false })}>
                        <Trash2 size={15} aria-hidden="true" />
                      </IconAction>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </Card>
          <EmployeeGroupAssignments data={data} canManage={canManage && !saving} reload={reload}
            route={url} title="Employee Holiday Assignments" emptyMessage="Create a holiday group to assign employees."
            savedMessage="Holiday assignments saved." />
        </>
      )}
      <Dialog open={modal !== null} onClose={() => { if (!saving) setModal(null); }}
        title={modal?.kind === "group" ? (modal.id ? "Edit Holiday Group" : "Create Holiday Group")
          : modal?.kind === "delete" ? (modal.holiday ? "Delete Holiday" : "Delete Holiday Group")
            : modal?.id ? "Edit Holiday" : "Add Holiday"}>
        {modal && (
          <form onSubmit={submit} className="space-y-3">
            {modalError && <ErrorNotice message={modalError} />}
            {modal.kind === "delete" ? <p className="text-sm text-slate-700">Delete {modal.name}?</p> : (
              <div>
                <label htmlFor="holiday-editor-name" className="label">{modal.kind === "group" ? "Group Name" : "Holiday Name"}</label>
                <Input id="holiday-editor-name" value={modal.name} minLength={2} maxLength={120} required
                  onChange={(event) => setModal({ ...modal, name: event.target.value })} />
              </div>
            )}
            {modal.kind === "holiday" && (
              <>
                <div>
                  <label htmlFor="holiday-editor-date" className="label">Date</label>
                  <Input id="holiday-editor-date" type="date" value={modal.holidayDate} min={holiday?.holidayDate && holiday.holidayDate < today ? undefined : today}
                    readOnly={Boolean(holiday && holiday.holidayDate < today)} required
                    onChange={(event) => setModal({ ...modal, holidayDate: event.target.value })} />
                </div>
                {holiday && !holiday.groupEffectiveOn && (holiday.holidayDate < today
                  ? <p className="text-xs text-slate-600">This past holiday retains its original eligibility.</p>
                  : <VerificationToggleSwitch id="migrate-holiday-to-group" label="Use holiday group eligibility"
                    description="Add this holiday to the groups that should receive it before switching eligibility."
                    checked={modal.migrateToGroup} disabled={saving}
                    onChange={(migrateToGroup) => setModal({ ...modal, migrateToGroup })} />)}
              </>
            )}
            {modal.kind === "group" && (
              <>
                {!modal.id && <div>
                  <label className="label" htmlFor="holiday-group-effective-date">Effective Date</label>
                  <Input id="holiday-group-effective-date" type="date" value={modal.effectiveOn} min={today} required
                    onChange={(event) => {
                      const effectiveOn = event.target.value;
                      setModal({ ...modal, effectiveOn, isDefault: effectiveOn <= today && modal.isDefault });
                    }} />
                </div>}
                <VerificationToggleSwitch id="default-holiday-group" label="Default company group"
                  description="Applies to employees without an explicit holiday group."
                  checked={modal.isDefault} disabled={modal.effectiveOn > today || saving} onChange={(isDefault) => setModal({ ...modal, isDefault })} />
                <fieldset>
                  <legend className="label">Holidays</legend>
                  <div className="max-h-64 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200">
                    {!holidays.length && <p className="p-3 text-sm text-slate-600">Add holidays to the master list first.</p>}
                    {holidays.map((item) => (
                      <label key={item.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                        <RoundCheckbox checked={modal.holidayIds.includes(item.id)} disabled={saving}
                          onChange={(checked) => setModal({ ...modal, holidayIds: checked
                            ? [...modal.holidayIds, item.id] : modal.holidayIds.filter((id) => id !== item.id) })} />
                        <span className="min-w-0 flex-1">{item.name}
                          {!item.groupEffectiveOn && <span className="ml-2 text-xs text-slate-500">Legacy eligibility</span>}
                        </span>
                        <span className="text-xs text-slate-600">{item.holidayDate}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </>
            )}
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setModal(null)}>Cancel</Button>
              <Button type="submit" variant={modal.kind === "delete" ? "danger" : "primary"} disabled={!canManage || saving}>
                {saving ? "Saving…" : modal.kind === "delete" ? "Delete" : modal.kind === "group" ? "Save Group" : "Save Holiday"}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}
