import { useEffect, useId, useState } from "react";
import type {
  AttendanceAssignmentField, EmployeeAttendanceConfiguration, EmployeeAttendanceConfigurationForm,
} from "@tavattam/shared";
import { api } from "../../lib/api";
import { ModernSelect } from "../../pages/NewProjectPage";
import { cn } from "../../lib/utils";
import { ErrorNotice, selectionPillClassName } from "../ui";
import { VerificationToggleSwitch } from "./AttendanceSettingsControls";
import { PolicyInfo } from "./EmployeeLatePolicySettings";

const fields: { key: AttendanceAssignmentField; label: string }[] = [
  { key: "shiftId", label: "Shift" },
  { key: "breakPolicyId", label: "Break Policy" },
  { key: "holidayGroupId", label: "Holiday Group" },
  { key: "leavePolicyId", label: "Leave Policy" },
  { key: "latePolicyId", label: "Late Policy" },
  { key: "earlyDeparturePolicyId", label: "Early Departure Policy" },
  { key: "overtimePolicyId", label: "Overtime Policy" },
];

const verificationToggles = [
  { key: "selfieAttendance", label: "Selfie Attendance", help: "Require a selfie at check-in and checkout." },
  { key: "ipAttendance", label: "IP Attendance", help: "Use the company’s approved networks for attendance verification." },
  { key: "liveGpsTracking", label: "Live GPS Tracking", help: "Allow punches from any location and require GPS evidence at check-in and checkout." },
] as const;

function sameValue(a: unknown, b: unknown) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((id) => b.includes(id));
  return a === b;
}

export type EmployeeAttendanceValidation = { shiftMissing: boolean; workplaceMissing: boolean };

export function EmployeeAttendanceConfigurationSection({ employeeId, enabled, initialChanges, verificationDefaultsOff, onChange, onValidationChange, shiftError, workplaceError }: {
  employeeId?: string;
  enabled: boolean;
  initialChanges?: EmployeeAttendanceConfiguration;
  verificationDefaultsOff?: boolean;
  onChange: (changes: EmployeeAttendanceConfiguration) => void;
  onValidationChange: (validation: EmployeeAttendanceValidation) => void;
  shiftError?: string;
  workplaceError?: string;
}) {
  const id = useId();
  const [config, setConfig] = useState<EmployeeAttendanceConfigurationForm>();
  const [changes, setChanges] = useState<EmployeeAttendanceConfiguration>(() => initialChanges ?? {});
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled || config) return;
    let current = true;
    const query = employeeId ? `?employeeId=${encodeURIComponent(employeeId)}` : "";
    api<EmployeeAttendanceConfigurationForm>(`/admin/attendance-configuration${query}`).then((data) => {
      if (current) setConfig(data);
    }).catch((err) => {
      if (current) setError(err instanceof Error ? err.message : "Could not load attendance assignments.");
    });
    return () => { current = false; };
  }, [employeeId, enabled, config]);

  function setField<K extends keyof EmployeeAttendanceConfiguration>(key: K, value: EmployeeAttendanceConfiguration[K]) {
    const next = { ...changes };
    const setChange = <T extends keyof EmployeeAttendanceConfiguration>(field: T, fieldValue: EmployeeAttendanceConfiguration[T]) => {
      if (sameValue(fieldValue, saved?.[field])) delete next[field];
      else next[field] = fieldValue;
    };
    setChange(key, value);
    if (key === "gpsAttendance" && value === true) setChange("liveGpsTracking", false);
    if (key === "liveGpsTracking" && value === true) setChange("gpsAttendance", false);
    setChanges(next);
    onChange(next);
  }

  const saved = config && { ...config.values };
  if (saved && verificationDefaultsOff) {
    for (const key of ["gpsAttendance", ...verificationToggles.map(({ key }) => key)] as const) {
      if (saved[key] !== undefined) saved[key] = false;
    }
    if (saved.geofenceExempt !== undefined) saved.geofenceExempt = true;
  }
  const gpsAttendance = changes.gpsAttendance ?? saved?.gpsAttendance;
  const workplaces = Object.hasOwn(changes, "workplaceIds") ? changes.workplaceIds : saved?.workplaceIds;
  const workplaceOptions = config?.workplaceLocations ?? [];
  const selectedWorkplaces = workplaces ?? (employeeId ? workplaceOptions.map(({ id }) => id) : []);
  const storedWorkplaces = new Set(workplaces ? [...(saved?.workplaceIds ?? []), ...workplaces] : []);
  const displayedWorkplaces = [...workplaceOptions,
    ...Array.from(storedWorkplaces).filter((key) => !workplaceOptions.some((option) => option.id === key))
      .map((key) => ({ id: key, name: "Unavailable workplace" })),
  ];

  const shiftId = changes.shiftId === undefined ? saved?.shiftId : changes.shiftId;
  const shiftMissing = config?.options.shiftId !== undefined && !config.options.shiftId.some(({ id }) => id === shiftId);
  const anywhereGps = changes.liveGpsTracking ?? saved?.liveGpsTracking;
  const workplacesRequired = saved?.gpsAttendance !== undefined && Boolean(gpsAttendance) && !anywhereGps;
  const eligibleWorkplaces = config?.eligibleWorkplaceIds ?? workplaceOptions.map(({ id }) => id);
  const workplaceMissing = workplacesRequired && !config?.hasEligibleProjectLocation &&
    !selectedWorkplaces.some((id) => eligibleWorkplaces.includes(id));

  useEffect(() => {
    onValidationChange({ shiftMissing: enabled && shiftMissing, workplaceMissing: enabled && workplaceMissing });
  }, [enabled, shiftMissing, workplaceMissing, onValidationChange]);

  const showPolicies = fields.some(({ key }) => config?.options[key] !== undefined);
  const showVerification = saved?.gpsAttendance !== undefined ||
    saved?.geofenceExempt !== undefined ||
    verificationToggles.some(({ key }) => saved?.[key] !== undefined);

  return (
    <section aria-label="Attendance configuration">
      {error && <ErrorNotice message={error} />}
      {!config && !error && <p role="status" className="text-xs text-stone-600">Loading attendance assignments…</p>}
      {config && (
        <div className="space-y-5">
          {showPolicies && (
            <section aria-labelledby={`${id}-policies`}>
              <h3 id={`${id}-policies`} className="mb-3 text-sm font-semibold text-slate-900">Attendance Policies</h3>
              <div className="grid items-start gap-x-4 gap-y-3 sm:grid-cols-2">
                {fields.map(({ key, label }) => {
                  const catalog = config.options[key];
                  if (!catalog) return null;
                  const value = Object.hasOwn(changes, key) ? changes[key] : saved?.[key];
                  const placeholder = `Select ${label}`;
                  return (
                    <div key={key} className="min-w-0">
                      <label htmlFor={`${id}-${key}`} className="label">
                        {label}{key === "shiftId" && <span aria-hidden="true" className="ml-1 text-red-600">*</span>}
                      </label>
                      <ModernSelect id={`${id}-${key}`} value={value ?? ""} placeholder={placeholder}
                        invalid={key === "shiftId" && Boolean(shiftError)} disabled={!catalog.length && !value} options={[
                        ...(value ? [{ value: "", label: placeholder }] : []),
                        ...catalog.map(({ id, name }) => ({ value: id, label: name })),
                        ...(value && !catalog.some((item) => item.id === value) ? [{ value, label: "Unavailable assignment" }] : []),
                      ]} onChange={(next) => setField(key, next || null)} />
                      {key === "shiftId" && shiftError && (
                        <p className="mt-1 text-xs text-red-700">{shiftError}</p>
                      )}
                      {key === "leavePolicyId" && config.leaveEffectiveOn && !Object.hasOwn(changes, key) && (
                        <p className="mt-1 text-xs text-stone-500">Effective {config.leaveEffectiveOn}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
          {showVerification && (
            <section aria-labelledby={`${id}-verification`}>
              <h3 id={`${id}-verification`} className="mb-1 text-sm font-semibold text-slate-900">Attendance Verification</h3>
              <div className="divide-y divide-slate-100">
                {saved?.gpsAttendance !== undefined && (
                  <VerificationToggleSwitch id={`${id}-gpsAttendance`} label="GPS Location Attendance"
                    className="py-2" checked={gpsAttendance ?? false}
                    onChange={(value) => setField("gpsAttendance", value)}
                    modalHelp={<PolicyInfo label="GPS Location Attendance help" text="Check attendance against the employee’s approved locations." />} />
                )}
                {workplacesRequired && (
                  <div role="group" aria-labelledby={`${id}-workplaces`} className="space-y-1.5 py-2">
                    <div className="flex items-center">
                      <span id={`${id}-workplaces`} className="label mb-0">
                        Workplace Locations<span aria-hidden="true" className="ml-1 text-red-600">*</span>
                      </span>
                      <PolicyInfo label="Workplace access help" text="Select the offices this employee can use. Assigned project sites remain available." />
                    </div>
                    {workplaceError && <p role="status" className="text-xs text-red-700">{workplaceError}</p>}
                    {displayedWorkplaces.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {displayedWorkplaces.map((option) => {
                          const selected = selectedWorkplaces.includes(option.id);
                          return (
                            <button key={option.id} type="button" aria-pressed={selected}
                              className={cn(selectionPillClassName, "min-h-8 px-3 py-1")}
                              onClick={() => setField("workplaceIds", selected
                                ? selectedWorkplaces.filter((key) => key !== option.id)
                                : [...selectedWorkplaces, option.id])}>
                              {option.name}
                            </button>
                          );
                        })}
                      </div>
                    ) : <p className="text-xs text-stone-500">No company workplaces available.</p>}
                    {Boolean(config.inheritedProjects?.length) && (
                      <ul aria-label="Inherited project locations" className="flex flex-wrap gap-1 text-xs text-stone-700">
                        {config.inheritedProjects?.map((site) => <li key={site.id} className="rounded-md bg-stone-100 px-2 py-1">{site.name} · Inherited project</li>)}
                      </ul>
                    )}
                  </div>
                )}
                {verificationToggles.map(({ key, label, help }) => saved?.[key] !== undefined && (
                  <VerificationToggleSwitch key={key} id={`${id}-${key}`} label={label}
                    className="py-2" checked={changes[key] ?? saved[key]}
                    onChange={(value) => setField(key, value)}
                    modalHelp={<PolicyInfo label={`${label} help`} text={help} />} />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}
