import { MasterIconButton, masterAddClass, masterHeadingClass } from "../configuration/MasterTable";
import { useEffect, useState, type FormEvent } from "react";
import {
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useAuth } from "../../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../ui";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import {
  directShiftRotationSchema, getKolkataTodayIso, getShiftDurationMinutes, MAX_SHIFT_ROTATION_WEEKS, shiftDays,
  type ShiftDay, type ShiftInput, type ShiftRotationFrequency, type ShiftRotationPeriod,
} from "@tavattam/shared";
import { ModernSelect } from "../../pages/NewProjectPage";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { ShiftAssignmentSection } from "./ShiftAssignmentSection";

interface ShiftData extends Omit<ShiftInput, "id" | "code"> {
  id: string;
  code: string;
  departmentName?: string | null;
}

const shiftTypes = [
  { value: "fixed", label: "Fixed Shift" },
  { value: "rotational", label: "Rotational Shift" },
];
const rotationFrequencies = [
  { value: "WEEKLY", label: "Weekly" },
  { value: "MONTHLY", label: "Monthly" },
];
const defaultPeriod: ShiftRotationPeriod = {
  startTime: "09:00", endTime: "18:00", workingDays: shiftDays.slice(0, 6),
};

export function formatTime12(time24?: string): string {
  if (!time24) return "";
  const [hStr = "0", mStr = "00"] = time24.split(":");
  let h = parseInt(hStr, 10);
  const m = mStr || "00";
  if (isNaN(h)) return time24;
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12;
  if (h === 0) h = 12;
  return `${h}:${m} ${ampm}`;
}

const ALL_DAYS: { key: ShiftDay; label: string }[] = [
  { key: "MON", label: "Monday" },
  { key: "TUE", label: "Tuesday" },
  { key: "WED", label: "Wednesday" },
  { key: "THU", label: "Thursday" },
  { key: "FRI", label: "Friday" },
  { key: "SAT", label: "Saturday" },
  { key: "SUN", label: "Sunday" },
];

function rotationDraft(shift: ShiftData | null, shifts: ShiftData[]) {
  const rotation = shift?.rotation;
  const period = shift
    ? { startTime: shift.startTime, endTime: shift.endTime, workingDays: shift.workingDays }
    : defaultPeriod;
  const periods = rotation && "periods" in rotation ? rotation.periods
    : rotation && "shiftIds" in rotation ? rotation.shiftIds.map((id) => {
      const fixed = shifts.find((candidate) => candidate.id === id);
      return {
        startTime: fixed?.startTime ?? period.startTime,
        endTime: fixed?.endTime ?? period.endTime,
        workingDays: shiftDays.filter((day) => period.workingDays.includes(day)),
      };
    }) : [period, period];
  return {
    startDate: rotation?.startDate ?? getKolkataTodayIso(),
    frequency: rotation && "frequency" in rotation ? rotation.frequency : "WEEKLY" as const,
    periods,
  };
}

function weeklyOffLabel(workingDays: ShiftDay[]) {
  return ALL_DAYS.filter((day) => !workingDays.includes(day.key)).map((day) => day.label).join(", ") || "No weekly offs";
}

function ShiftCard({ shift, fixedShifts, canManage, onToggle, onEdit }: {
  shift: ShiftData;
  fixedShifts: ShiftData[];
  canManage: boolean;
  onToggle: () => void;
  onEdit: () => void;
}) {
  const [selectedPeriod, setSelectedPeriod] = useState(0);
  const rotation = shift.rotation ? rotationDraft(shift, fixedShifts) : null;
  const monthly = rotation?.frequency === "MONTHLY";
  const periodIndex = rotation?.periods[selectedPeriod] ? selectedPeriod : 0;
  const schedule = rotation?.periods[periodIndex] ?? shift;
  const duration = getShiftDurationMinutes(schedule.startTime, schedule.endTime);
  const offDays = ALL_DAYS.filter((day) => !schedule.workingDays.includes(day.key));
  const titleId = `shift-card-title-${shift.id}`;

  return (
    <article aria-labelledby={titleId} className="flex min-w-0 flex-col rounded-xl border border-stone-200 bg-white p-3 shadow-xs hover:border-blue-300">
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <h3 id={titleId} className="min-w-0 break-words text-sm font-bold text-stone-900">{shift.name}</h3>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold",
          rotation ? "bg-blue-50 text-blue-700" : "bg-stone-100 text-stone-700")}>
          {rotation ? "Rotational Shift" : "Fixed Shift"}
        </span>
      </div>
      {shift.departmentName && <p className="mt-1 text-xs font-medium text-indigo-600">{shift.departmentName}</p>}

      {rotation && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-700">
          <p className="font-semibold">{rotation.periods.length}-{monthly ? "month" : "week"} cycle</p>
          <div className="relative w-28">
            <select aria-label={`Rotation period for ${shift.name}`} value={periodIndex}
              onChange={(event) => setSelectedPeriod(Number(event.target.value))}
              className="h-9 w-full cursor-pointer appearance-none rounded-lg border border-slate-200 bg-white pl-3 pr-7 text-sm text-slate-900 shadow-sm hover:border-slate-300 focus-visible:ring-2 focus-visible:ring-blue-500">
              {rotation.periods.map((_, index) => (
                <option key={index} value={index}>{monthly ? "Month" : "Week"} {index + 1}</option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-2 top-2.5 h-4 w-4 text-slate-500" />
          </div>
        </div>
      )}

      <div className="mt-auto pt-2">
        <div className="mb-2 rounded-lg border border-stone-100 bg-stone-50 px-2.5 py-2 text-xs text-stone-700" aria-live="polite">
          <p className="font-semibold">{formatTime12(schedule.startTime)} – {formatTime12(schedule.endTime)}{schedule.endTime < schedule.startTime && " (next day)"}</p>
          <p className="mt-0.5">{Math.floor(duration / 60)} h{duration % 60 ? ` ${duration % 60} min` : ""}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1">
            {offDays.length ? (
              <>
                <span className="mr-0.5 font-medium">Weekly offs</span>
                {offDays.map((day) => (
                  <span key={day.key} title={day.label} aria-label={day.label}
                    className="rounded bg-blue-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                    {day.label.slice(0, 3)}
                  </span>
                ))}
              </>
            ) : <span className="text-stone-600">No weekly offs</span>}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-stone-100 pt-2">
        <VerificationToggleSwitch id={`shift-card-status-${shift.id}`} label="Active" checked={shift.isActive}
          disabled={!canManage} onChange={onToggle} />
        <MasterIconButton label={`Edit ${shift.name}`} disabled={!canManage} onClick={onEdit}>
          <Pencil size={14} aria-hidden="true" />
        </MasterIconButton>
      </div>
    </article>
  );
}

function WeeklyOffDays({ workingDays, onChange }: {
  workingDays: ShiftDay[];
  onChange: (days: ShiftDay[]) => void;
}) {
  return (
    <fieldset>
      <legend className="label">Weekly Offs</legend>
      <div className="flex flex-wrap gap-1.5">
        {ALL_DAYS.map((day) => {
          const selected = !workingDays.includes(day.key);
          return (
            <Button key={day.key} type="button" aria-label={day.label} aria-pressed={selected}
              variant={selected ? "primary" : "secondary"} className="h-8 px-2 text-xs"
              onClick={() => onChange(shiftDays.filter((key) => key === day.key ? selected : workingDays.includes(key)))}>
              {selected && <Check size={12} />} {day.label.slice(0, 3)}
            </Button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ShiftManagementSection() {
  const { user } = useAuth();
  const isAdmin = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const canManage = user?.role === "SUPER_ADMIN" || Boolean(user?.permissions?.includes("settings.manage"));

  const [shifts, setShifts] = useState<ShiftData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingShift, setEditingShift] = useState<ShiftData | null>(null);
  const [modalError, setModalError] = useState("");
  const [saving, setSaving] = useState(false);

  // Form State
  const [name, setName] = useState("");
  const [rotational, setRotational] = useState(false);
  const [cycleStart, setCycleStart] = useState("");
  const [cycleFrequency, setCycleFrequency] = useState<ShiftRotationFrequency>("WEEKLY");
  const [cyclePeriods, setCyclePeriods] = useState<ShiftRotationPeriod[]>([defaultPeriod, defaultPeriod]);
  const [expandedPeriod, setExpandedPeriod] = useState<number | null>(0);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("18:00");
  const [workingDays, setWorkingDays] = useState<ShiftDay[]>(defaultPeriod.workingDays);
  const [isActive, setIsActive] = useState(true);

  const loadData = async () => {
    setLoading(true);
    setError("");
    try {
      const response = await api<{ items?: ShiftData[]; shifts?: ShiftData[] }>("/employee-attendance/shifts");
      setShifts(response.shifts || response.items || []);
    } catch (err: any) {
      setError(err?.message || "Failed to load shifts");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openCreateModal = () => {
    setEditingShift(null);
    setName("");
    setRotational(false);
    setCycleStart(getKolkataTodayIso());
    setCycleFrequency("WEEKLY");
    setCyclePeriods([defaultPeriod, defaultPeriod]);
    setExpandedPeriod(0);
    setStartTime("09:00");
    setEndTime("18:00");
    setWorkingDays(defaultPeriod.workingDays);
    setIsActive(true);
    setModalError("");
    setModalOpen(true);
  };

  const openEditModal = (shift: ShiftData) => {
    setEditingShift(shift);
    setName(shift.name);
    setRotational(Boolean(shift.rotation));
    const draft = rotationDraft(shift, shifts);
    setCycleStart(draft.startDate);
    setCycleFrequency(draft.frequency);
    setCyclePeriods(draft.periods);
    setExpandedPeriod(0);
    setStartTime(shift.startTime);
    setEndTime(shift.endTime);
    setWorkingDays(shift.workingDays);
    setIsActive(shift.isActive);
    setModalError("");
    setModalOpen(true);
  };

  const handleSaveShift = async (event: FormEvent) => {
    event.preventDefault();
    if (!canManage || saving) return;

    const draft = { startDate: cycleStart, frequency: cycleFrequency, periods: cyclePeriods };
    const legacyRotation = editingShift?.rotation && "shiftIds" in editingShift.rotation &&
      JSON.stringify(draft) === JSON.stringify(rotationDraft(editingShift, shifts));
    const rotation = rotational && !legacyRotation ? directShiftRotationSchema.safeParse(draft) : null;
    if (rotation && !rotation.success) {
      const issue = rotation.error.issues[0];
      if (issue?.path[0] === "periods" && typeof issue.path[1] === "number") {
        setExpandedPeriod(issue.path[1]);
      }
      setModalError(issue?.message ?? "Check the rotation cycle.");
      return;
    }
    if (!rotational && startTime === endTime) {
      setModalError("Start and end times must differ.");
      return;
    }
    if (!rotational && !workingDays.length) {
      setModalError("Leave at least one working day.");
      return;
    }
    const payload = {
      name: name.trim(),
      isActive,
      ...(rotational ? (rotation?.success ? { rotation: rotation.data } : {})
        : { rotation: null, startTime, endTime, workingDays }),
      ...(!editingShift && { overtimeEnabled: true, minOvertimeMinutes: 60 }),
    };

    setSaving(true);
    setModalError("");
    try {
      const path = "/employee-attendance/shifts";
      await api(editingShift ? `${path}/${editingShift.id}` : path, {
        method: editingShift ? "PUT" : "POST",
        body: JSON.stringify(payload),
      });
      setSuccessMsg(`Shift "${name.trim()}" ${editingShift ? "updated" : "created"} successfully.`);
      setModalOpen(false);
      setTimeout(() => setSuccessMsg(""), 4000);
      void loadData();
    } catch (error) {
      setModalError(error instanceof Error ? error.message : "Failed to save shift.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (shift: ShiftData) => {
    if (!canManage) return;
    try {
      await api(`/employee-attendance/shifts/${shift.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !shift.isActive }),
      });
      setSuccessMsg(`Shift "${shift.name}" ${!shift.isActive ? "activated" : "deactivated"} successfully.`);
      setTimeout(() => setSuccessMsg(""), 3000);
      void loadData();
    } catch (err: any) {
      setError(err?.message || "Failed to update shift status");
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-6 text-center text-sm text-stone-500">
        You do not have administrative privileges to manage shifts.
      </div>
    );
  }

  const activeFixedShifts = shifts.filter((shift) => shift.isActive && !shift.rotation);
  const periodLabel = cycleFrequency === "MONTHLY" ? "Month" : "Week";
  const updatePeriod = (index: number, changes: Partial<ShiftRotationPeriod>) =>
    setCyclePeriods((periods) => periods.map((period, i) => i === index ? { ...period, ...changes } : period));
  const shiftDuration = startTime && endTime ? getShiftDurationMinutes(startTime, endTime) : 0;
  const notices = (
    <>
      {error && (
        <div className="mb-4">
          <ErrorNotice message={error} />
        </div>
      )}
      {successMsg && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-800 mb-4">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      <h2 className={masterHeadingClass}>Shift Management</h2>
      <Card className="rounded-xl border-[#E5EAF2] bg-white p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-100 pb-4 mb-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 border border-indigo-100">
              <Clock className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-base font-bold text-stone-900">Shifts</h3>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" className="h-8 px-3 text-xs" onClick={loadData} disabled={loading}>
              <RefreshCw className={cn("h-3.5 w-3.5 mr-1.5", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button className={masterAddClass} onClick={openCreateModal} disabled={!canManage}>
              <Plus className="h-4 w-4 mr-1.5" />
              Create Shift
            </Button>
          </div>
        </div>

        {notices}

        <div className="grid auto-rows-fr grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {shifts.length === 0 ? (
            <div className="col-span-full py-12 text-center text-stone-400 italic">
              No shifts created yet. Click &ldquo;Create Shift&rdquo; to set up your standard or departmental shifts.
            </div>
          ) : (
            shifts.map((shift) => (
              <ShiftCard key={shift.id} shift={shift} fixedShifts={activeFixedShifts} canManage={canManage}
                onToggle={() => void handleToggleStatus(shift)} onEdit={() => openEditModal(shift)} />
            ))
          )}
        </div>
      </Card>

      <ShiftAssignmentSection shifts={shifts} canManage={canManage} />

      <Dialog
        open={modalOpen}
        onClose={() => { if (!saving) setModalOpen(false); }}
        title={editingShift ? "Edit Shift" : "Create Shift"}
      >
        <form onSubmit={handleSaveShift} className="space-y-4">
          <VerificationToggleSwitch id="active-shift" label="Active Shift" checked={isActive}
            onChange={setIsActive} disabled={saving} />
          {modalError && <ErrorNotice message={modalError} />}

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="shift-name" className="label">Shift Name</label>
              <Input id="shift-name" type="text" placeholder="e.g. Morning Shift" value={name}
                onChange={(event) => setName(event.target.value)} required />
            </div>
            <div>
              <label htmlFor="shift-type" className="label">Shift Type</label>
              <ModernSelect id="shift-type" options={shiftTypes}
                value={rotational ? "rotational" : "fixed"} placeholder="Select shift type"
                disabled={saving} onChange={(value) => setRotational(value === "rotational")} />
            </div>
          </div>

          {rotational ? (
            <fieldset className="space-y-3 rounded-xl border border-slate-200 p-3" disabled={saving}>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="shift-cycle-frequency" className="label">Rotation Frequency</label>
                  <ModernSelect id="shift-cycle-frequency" options={rotationFrequencies}
                    value={cycleFrequency} placeholder="Select frequency" disabled={saving}
                    onChange={(value) => setCycleFrequency(value === "MONTHLY" ? "MONTHLY" : "WEEKLY")} />
                </div>
                <div>
                  <label htmlFor="shift-cycle-start" className="label">Rotation Start Date</label>
                  <Input id="shift-cycle-start" type="date" value={cycleStart}
                    onChange={(event) => setCycleStart(event.target.value)} required />
                </div>
              </div>
              <p className="text-xs text-stone-500">
                {cycleFrequency === "MONTHLY"
                  ? "The cycle repeats on monthly anniversaries. Shorter months use their last day."
                  : "Each week lasts seven days from the start date. The cycle repeats automatically."}
              </p>
              {editingShift?.rotation && "shiftIds" in editingShift.rotation &&
                <p className="text-xs text-stone-600">Editing the cycle saves these times and days directly on this shift.</p>}
              <div className="space-y-2">
                {cyclePeriods.map((period, index) => {
                  const isExpanded = expandedPeriod === index;
                  const title = `${periodLabel} ${index + 1}`;
                  const panelId = `shift-period-panel-${index}`;
                  return (
                    <div key={index} className="rounded-lg border border-slate-200 bg-white">
                      <div className="flex items-start gap-1 rounded-t-lg bg-slate-50 px-2 py-1">
                        <button
                          id={`shift-period-trigger-${index}`}
                          type="button"
                          aria-label={title}
                          aria-expanded={isExpanded}
                          aria-controls={panelId}
                          aria-describedby={isExpanded ? undefined : `shift-period-summary-${index}`}
                          onClick={() => setExpandedPeriod(isExpanded ? null : index)}
                          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-1 py-1.5 text-left hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500"
                        >
                          <ChevronDown aria-hidden="true" className={cn("mt-0.5 h-4 w-4 shrink-0 text-slate-500 transition-transform", isExpanded && "rotate-180")} />
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-slate-800">{title}</span>
                            {!isExpanded && (
                              <span id={`shift-period-summary-${index}`} className="mt-0.5 block text-xs text-slate-600">
                                {formatTime12(period.startTime) || "—"} – {formatTime12(period.endTime) || "—"}
                                {period.startTime && period.endTime && period.endTime < period.startTime && " (overnight)"}
                                <span className="block">Weekly offs: {weeklyOffLabel(period.workingDays)}</span>
                              </span>
                            )}
                          </span>
                        </button>
                        {cyclePeriods.length > 1 && (
                          <Button type="button" variant="ghost" aria-label={`Delete ${title}`}
                            className="h-8 w-8 shrink-0 p-0 hover:bg-red-50 hover:text-red-700"
                            onClick={() => {
                              setCyclePeriods((periods) => periods.filter((_, i) => i !== index));
                              setExpandedPeriod((current) => {
                                if (current === index) return Math.min(index, cyclePeriods.length - 2);
                                return current !== null && current > index ? current - 1 : current;
                              });
                            }}>
                            <Trash2 size={15} aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                      <div id={panelId} role="group" aria-labelledby={`shift-period-trigger-${index}`}
                        hidden={!isExpanded} className="space-y-2 border-t border-slate-200 px-3 py-2">
                        {isExpanded && (
                          <>
                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label htmlFor={`shift-period-start-${index}`} className="label">Start Time</label>
                                <Input id={`shift-period-start-${index}`} type="time" value={period.startTime}
                                  onChange={(event) => updatePeriod(index, { startTime: event.target.value })} required />
                              </div>
                              <div>
                                <label htmlFor={`shift-period-end-${index}`} className="label">End Time</label>
                                <Input id={`shift-period-end-${index}`} type="time" value={period.endTime}
                                  onChange={(event) => updatePeriod(index, { endTime: event.target.value })} required />
                              </div>
                            </div>
                            {period.endTime && period.endTime < period.startTime &&
                              <p className="text-xs text-stone-500">Ends the next day</p>}
                            <WeeklyOffDays workingDays={period.workingDays} onChange={(days) => updatePeriod(index, { workingDays: days })} />
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <Button type="button" variant="secondary" className="h-8 px-3 text-xs"
                disabled={cyclePeriods.length >= MAX_SHIFT_ROTATION_WEEKS}
                onClick={() => {
                  setExpandedPeriod(cyclePeriods.length);
                  setCyclePeriods((periods) => [...periods, periods[periods.length - 1]!]);
                }}>
                <Plus size={14} /> Add {periodLabel}
              </Button>
            </fieldset>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="shift-start-time" className="label">Start Time</label>
                  <Input id="shift-start-time" type="time" value={startTime}
                    onChange={(event) => setStartTime(event.target.value)} required />
                </div>
                <div>
                  <label htmlFor="shift-end-time" className="label">End Time</label>
                  <Input id="shift-end-time" type="time" value={endTime}
                    onChange={(event) => setEndTime(event.target.value)} required />
                </div>
              </div>
              {shiftDuration > 0 && (
                <p className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-stone-700">
                  <strong>Shift duration</strong> · {Math.floor(shiftDuration / 60)} h {shiftDuration % 60} min
                  {endTime < startTime && " · Ends the next day"}
                </p>
              )}
              <WeeklyOffDays workingDays={workingDays} onChange={setWorkingDays} />
            </>
          )}

          <div className="flex justify-end gap-2 border-t border-stone-100 pt-3">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || !canManage}>
              {saving ? "Saving…" : editingShift ? "Save Changes" : "Create Shift"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
