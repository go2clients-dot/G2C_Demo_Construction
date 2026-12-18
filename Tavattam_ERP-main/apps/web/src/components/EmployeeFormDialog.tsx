import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { EMPLOYEE_GPS_WORKPLACE_REQUIRED_MESSAGE, EMPLOYEE_SHIFT_REQUIRED_MESSAGE, rupeesToPaise } from "@tavattam/shared";
import { AlertCircle, ChevronLeft, ChevronRight } from "lucide-react";
import { ApiClientError } from "../lib/api";
import { cn } from "../lib/utils";
import { Button, Dialog, ErrorNotice } from "./ui";

const tabs = [
  { id: "basic", label: "Basic Details" },
  { id: "salary", label: "Salary & Bank" },
  { id: "attendance", label: "Attendance" },
  { id: "access", label: "Access" },
] as const;
export type EmployeeFormTab = (typeof tabs)[number]["id"];

const fieldTabs: Record<string, EmployeeFormTab> = {
  fullName: "basic", displayName: "basic", email: "basic", contactNumber: "basic", emergencyContactNumber: "basic",
  designation: "basic", joiningDate: "basic", address: "basic", department: "basic", departmentId: "basic",
  departmentIds: "basic", stageTemplateIds: "basic", subStageTemplateIds: "basic",
  salaryPaise: "salary", bankAccountHolderName: "salary", bankName: "salary", bankAccountNumber: "salary",
  bankIfscCode: "salary", bankBranchName: "salary",
  attendanceConfiguration: "attendance", role: "access", moduleIds: "access",
};
const errorTabs: Record<string, EmployeeFormTab> = {
  USER_ALREADY_EXISTS: "basic", INVALID_STAGE_ASSIGNMENT: "basic", DEPARTMENT_NOT_FOUND: "basic", DEPARTMENT_INACTIVE: "basic",
  INVALID_MONTHLY_SALARY: "salary",
  MULTIPLE_EMPLOYEE_DEPARTMENTS: "basic", EMPLOYEE_DEPARTMENT_SELECTION_REQUIRED: "basic",
  INVALID_ATTENDANCE_POLICY: "attendance", INVALID_WORKPLACE: "attendance", GPS_WORKPLACE_REQUIRED: "attendance", EMPLOYEE_SHIFT_REQUIRED: "attendance", ATTENDANCE_SETTING_UNAVAILABLE: "attendance",
  EMPLOYEE_REQUIRED: "attendance", ROLE_ASSIGNMENT_FORBIDDEN: "access", MODULE_PERMISSION_DENIED: "access",
};

type SavedEmployeeForm = { userId: string; skipDocumentUpload?: boolean; complete: () => Promise<void> };
export type EmployeeFieldErrors = Record<string, { tab: EmployeeFormTab; message: string }>;

export function readMonthlySalary(data: FormData): number {
  return parseMonthlySalary(String(data.get("salary") ?? ""));
}

function parseMonthlySalary(value: string): number {
  let salaryPaise: number;
  try {
    salaryPaise = rupeesToPaise(value);
  } catch {
    throw new ApiClientError("Enter a valid monthly salary with up to two decimal places.", 422, "INVALID_MONTHLY_SALARY");
  }
  if (!Number.isSafeInteger(salaryPaise) || salaryPaise <= 0) {
    throw new ApiClientError("Enter a monthly salary greater than zero.", 422, "INVALID_MONTHLY_SALARY");
  }
  return salaryPaise;
}

export function EmployeeFormDialog({
  title, submitLabel, showAttendance, administrator, departmentMissing, shiftMissing, workplaceMissing,
  onClose, onSave, onSaveDraft, uploadDocuments, hasDocuments, renderPanel, documents,
}: {
  title: string;
  submitLabel: string;
  showAttendance: boolean;
  administrator: boolean;
  departmentMissing: boolean;
  shiftMissing: boolean;
  workplaceMissing: boolean;
  onClose: (profileSaved: boolean) => void;
  onSave: (data: FormData) => Promise<SavedEmployeeForm>;
  onSaveDraft?: (data: FormData) => Promise<void>;
  uploadDocuments: (userId: string) => Promise<void>;
  hasDocuments: boolean;
  renderPanel: (tab: EmployeeFormTab, markDirty: () => void, confirmDiscard: () => boolean, errors: EmployeeFieldErrors) => ReactNode;
  documents: (markDirty: () => void) => ReactNode;
}) {
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const [activeTab, setActiveTab] = useState<EmployeeFormTab>("basic");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [serverErrorTabs, setServerErrorTabs] = useState<EmployeeFormTab[]>([]);
  const [fieldErrors, setFieldErrors] = useState<EmployeeFieldErrors>({});
  const [profile, setProfile] = useState<SavedEmployeeForm>();
  const [invalidField, setInvalidField] = useState<HTMLElement>();
  const visibleTabs = tabs.filter(({ id }) => id !== "attendance" || showAttendance);
  const invalidTabs = [...serverErrorTabs, ...Object.values(fieldErrors).map(({ tab }) => tab)];
  const index = visibleTabs.findIndex(({ id }) => id === activeTab);
  const confirmDiscard = () => !dirty || window.confirm(profile
    ? "Discard the remaining document uploads? The employee details have already been saved."
    : "Discard unsaved employee changes?");
  const close = () => {
    if (!saving.current && confirmDiscard()) onClose(Boolean(profile));
  };

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  useEffect(() => {
    if (!invalidField) return;
    invalidField.focus();
    setInvalidField(undefined);
  }, [invalidField]);

  const readErrors = useCallback(() => {
    const errors: EmployeeFieldErrors = {};
    for (const element of Array.from(form.current?.elements ?? [])) {
      if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || !element.name || !element.willValidate) continue;
      const tab = tabs.find(({ id }) => element.closest(`[data-employee-panel="${id}"]`))?.id;
      if (!tab) continue;
      let message = element.validationMessage;
      if (element.name === "salary" && element.required && element.value && !element.validity.badInput) {
        try {
          parseMonthlySalary(element.value);
        } catch (reason) {
          if (reason instanceof ApiClientError) message = reason.message;
        }
      }
      if (message) errors[element.name] = { tab, message };
    }
    if (departmentMissing) errors.departmentId = { tab: "basic", message: "Select one department before saving." };
    if (showAttendance && shiftMissing) errors.shiftId = { tab: "attendance", message: EMPLOYEE_SHIFT_REQUIRED_MESSAGE };
    if (showAttendance && workplaceMissing) errors.workplaceIds = { tab: "attendance", message: EMPLOYEE_GPS_WORKPLACE_REQUIRED_MESSAGE };
    return errors;
  }, [departmentMissing, showAttendance, shiftMissing, workplaceMissing]);

  const clearCorrectedErrors = useCallback(() => {
    const latest = readErrors();
    setFieldErrors((current) => {
      const entries = Object.entries(current);
      if (entries.every(([name, field]) => latest[name]?.message === field.message)) return current;
      return Object.fromEntries(entries.flatMap(([name]) => latest[name] ? [[name, latest[name]]] : []));
    });
  }, [readErrors]);

  useEffect(() => {
    if (!busy) clearCorrectedErrors();
  }, [administrator, busy, clearCorrectedErrors]);

  const markDirty = (tab?: EmployeeFormTab) => {
    setDirty(true);
    if (tab && serverErrorTabs.includes(tab)) {
      setServerErrorTabs([]);
      setError("");
    }
  };

  function validate(tab?: EmployeeFormTab) {
    const errors = Object.fromEntries(Object.entries(readErrors()).filter(([, field]) => !tab || field.tab === tab));
    setFieldErrors((current) => tab
      ? { ...Object.fromEntries(Object.entries(current).filter(([, field]) => field.tab !== tab)), ...errors }
      : errors);
    const first = visibleTabs.find(({ id }) => Object.values(errors).some((field) => field.tab === id));
    if (!first) return true;
    setActiveTab(first.id);
    const input = Array.from(form.current?.elements ?? []).find((element): element is HTMLElement =>
      element instanceof HTMLElement && Object.hasOwn(errors, element.getAttribute("name") ?? "") &&
      Boolean(element.closest(`[data-employee-panel="${first.id}"]`)));
    setInvalidField(input);
    return false;
  }

  async function saveDraft() {
    if (saving.current || !onSaveDraft || !form.current) return;
    const data = new FormData(form.current);
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      await onSaveDraft(data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save the employee draft.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    if (!profile && index < visibleTabs.length - 1) {
      const next = visibleTabs[index + 1];
      if (next && validate(activeTab)) setActiveTab(next.id);
      return;
    }
    if (!profile && !validate()) return;
    const data = new FormData(event.currentTarget);
    saving.current = true;
    setBusy(true);
    setError("");
    let saved = profile;
    try {
      saved ??= await onSave(data);
      if (hasDocuments && !saved.skipDocumentUpload) await uploadDocuments(saved.userId);
      await saved.complete();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Unable to save employee details.";
      if (saved) {
        setProfile(saved);
        setError(`Employee details saved. Document upload failed. ${message}`);
      } else {
        setError(message);
        if (reason instanceof ApiClientError) {
          const details = reason.details as Record<string, string[]> | undefined;
          const fields = Object.keys(details ?? {}).flatMap((field) => fieldTabs[field] ? [fieldTabs[field]] : []);
          const affected = visibleTabs.filter(({ id }) => fields.includes(id) || errorTabs[reason.code] === id);
          setServerErrorTabs(affected.map(({ id }) => id));
          if (affected[0]) setActiveTab(affected[0].id);
        }
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open title={title} onClose={close} className="w-[min(52rem,calc(100%-1rem))]" contentClassName="overflow-visible p-0 sm:p-0">
      <form ref={form} noValidate onChange={() => { markDirty(activeTab); clearCorrectedErrors(); }} onSubmit={submit} aria-busy={busy}
        className="flex h-[min(39rem,calc(85dvh-5rem))] min-h-0 flex-col">
        {!profile && (
          <div role="tablist" aria-label="Employee details" className="grid shrink-0 grid-flow-col auto-cols-fr border-b border-slate-200 px-2 sm:px-6">
            {visibleTabs.map(({ id: tabId, label }, tabIndex) => (
              <button key={tabId} id={`${id}-${tabId}`} type="button" role="tab" aria-selected={activeTab === tabId}
                aria-controls={`${id}-${tabId}-panel`} tabIndex={activeTab === tabId ? 0 : -1} disabled={busy}
                aria-label={invalidTabs.includes(tabId) ? `${label} (has errors)` : undefined}
                onClick={() => setActiveTab(tabId)}
                onKeyDown={(event) => {
                  const next = { ArrowLeft: tabIndex - 1, ArrowRight: tabIndex + 1, Home: 0, End: visibleTabs.length - 1 }[event.key];
                  if (next === undefined) return;
                  event.preventDefault();
                  const target = visibleTabs[(next + visibleTabs.length) % visibleTabs.length]?.id;
                  if (!target) return;
                  setActiveTab(target);
                  document.getElementById(`${id}-${target}`)?.focus();
                }}
                className={cn("relative flex min-h-11 items-center justify-center gap-1 border-b-2 px-1 py-2 text-center text-xs font-semibold sm:text-sm",
                  activeTab === tabId ? "border-blue-600 text-blue-700" : "border-transparent text-slate-600 hover:text-blue-700")}>
                {label}
                {invalidTabs.includes(tabId) && <AlertCircle size={13} className="shrink-0 text-red-600" aria-hidden="true" />}
              </button>
            ))}
          </div>
        )}
        {error && <div className="shrink-0 px-4 pt-3 sm:px-6"><ErrorNotice message={error} /></div>}
        <div ref={body} data-employee-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          <fieldset disabled={busy} className="min-w-0">
            {profile ? documents(() => markDirty()) : tabs.map(({ id: tabId }) => (
              <section key={tabId} id={`${id}-${tabId}-panel`} role="tabpanel" aria-labelledby={`${id}-${tabId}`}
                data-employee-panel={tabId} hidden={tabId !== activeTab}>
                <div className="grid items-start gap-4 sm:grid-cols-2">
                  {renderPanel(tabId, () => markDirty(tabId), confirmDiscard, fieldErrors)}
                  {tabId === "basic" && documents(() => markDirty())}
                </div>
              </section>
            ))}
          </fieldset>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-b-[24px] border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
          {!profile && onSaveDraft && (
            <Button type="button" variant="secondary" onClick={() => void saveDraft()} disabled={busy}>Save Draft</Button>
          )}
          <div className="ml-auto flex items-center gap-2">
            {!profile && index > 0 && (
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setActiveTab(visibleTabs[index - 1]?.id ?? "basic")}>
                <ChevronLeft size={15} /> Back
              </Button>
            )}
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : profile ? (hasDocuments ? "Retry Upload" : "Done") : index < visibleTabs.length - 1
                ? <>Next <ChevronRight size={15} /></>
                : submitLabel}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
