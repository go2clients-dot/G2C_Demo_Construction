import { Eye, FileText, Wallet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatCurrencyInr, formatDateIso, getKolkataDateParts, standardEmployeeAttendanceStatuses } from "@tavattam/shared";
import { Button, Card, Input } from "../components/ui";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { api } from "../lib/api";
import { ModernSelect } from "./NewProjectPage";
import {
  AppliedFineTooltip, applySavedManualAttendance, ManualAttendanceAdjustment, ManualAttendanceAdjustmentButtons, manualAttendanceLabels,
  ManualAttendanceStatusButtons, saveManualAttendance, type ManualAttendanceChanges, type ManualAttendanceDay,
  type ManualAttendanceEmployee, type ManualAdjustmentKind,
} from "../components/attendance/ManualAttendanceControls";
import { ManualEmployeeAttendanceHistory, type ManualEmployeeTab } from "../components/attendance/ManualEmployeeAttendanceHistory";

type EmployeeRecord = Pick<ManualAttendanceEmployee, "id" | "name" | "department">;
type PaymentEmployee = EmployeeRecord & { paidPaise: number; advancePaidPaise: number; outstandingAdvancePaise: number; settlementOwner: string | null };
const employeeActions = [
  { tab: "Attendance", label: "View Attendance", Icon: Eye },
  { tab: "Payment", label: "Payment", Icon: Wallet },
  { tab: "Salary Statement", label: "Salary Statement", Icon: FileText },
] as const;

const statusOptions = [
  { value: "", label: "All" },
  ...standardEmployeeAttendanceStatuses.map((status) => ({ value: status, label: manualAttendanceLabels[status] })),
  { value: "UNMARKED", label: "Unmarked" },
];
const pageSize = 40;
const firstAttendanceDate = "2000-01-01";

export function StandardEmployeeAttendancePage({ canManageAttendance }: { canManageAttendance: boolean }) {
  const today = getKolkataDateParts();
  const todayIso = formatDateIso(today.year, today.month, today.day);
  const [date, setDate] = useState(todayIso);
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<{ employees: ManualAttendanceEmployee[] } | null>(null);
  const [paymentEmployees, setPaymentEmployees] = useState<{ month: string; employees: PaymentEmployee[] }>();
  const [pendingChanges, setPendingChanges] = useState<Record<string, ManualAttendanceChanges>>({});
  const savingEmployees = useRef(new Set<string>());
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [dialog, setDialog] = useState<{ employee: ManualAttendanceEmployee; kind: ManualAdjustmentKind } | null>(null);
  const [history, setHistory] = useState<{ employee: EmployeeRecord; tab: ManualEmployeeTab; canViewAttendance: boolean } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const saving = Object.keys(pendingChanges).length > 0;
  const salaryMonth = date.slice(0, 7);

  useEffect(() => {
    if (!canManageAttendance) return;
    let active = true;
    api<{ employees: ManualAttendanceEmployee[] }>(`/standard-employee-attendance?date=${date}`)
      .then((response) => { if (active) setData(response); })
      .catch((caught) => { if (active) setError(caught.message); });
    return () => { active = false; };
  }, [canManageAttendance, date, revision]);

  useEffect(() => {
    const controller = new AbortController();
    const [year, month] = salaryMonth.split("-");
    api<{ employees: PaymentEmployee[] }>(`/employee-payments?balancesOnly=1&salaryYear=${year}&salaryMonth=${month}`,
      { signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) setPaymentEmployees({ month: salaryMonth, employees: response.employees });
    }).catch(caught => {
      if (!controller.signal.aborted && !canManageAttendance) setError(caught instanceof Error ? caught.message : "Unable to load employees.");
    });
    return () => controller.abort();
  }, [canManageAttendance, salaryMonth, revision]);

  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener("tavattam:employee-salary-settled", refresh);
    return () => window.removeEventListener("tavattam:employee-salary-settled", refresh);
  }, []);

  useEffect(() => {
    if (!saving) return;
    function preventLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", preventLeaving);
    return () => window.removeEventListener("beforeunload", preventLeaving);
  }, [saving]);

  function switchDate(value: string) {
    if (value === date || savingEmployees.current.size) return;
    setData(null);
    setPage(0);
    setDate(value);
    setDialog(null);
    setError("");
    setNotice("");
  }

  async function saveChange(employee: ManualAttendanceEmployee, change: ManualAttendanceChanges) {
    if (employee.periodLocked || employee.settledPaise || savingEmployees.current.has(employee.id)) return;
    savingEmployees.current.add(employee.id);
    setPendingChanges((current) => ({ ...current, [employee.id]: change }));
    setError("");
    setNotice("");
    try {
      const savedFine = await saveManualAttendance(date, employee.id, employee.revision, change);
      if (change.fine && !savedFine?.fineApplied) {
        setNotice("Fine recorded. No salary deduction was applied.");
      }
      setData((current) => current && ({
        employees: current.employees.map((row) => row.id === employee.id
          ? applySavedManualAttendance(row, change, savedFine)
          : row),
      }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save attendance.");
    } finally {
      savingEmployees.current.delete(employee.id);
      setPendingChanges((current) => {
        const { [employee.id]: completed, ...remaining } = current;
        return remaining;
      });
    }
  }

  const attendance = canManageAttendance ? data?.employees ?? [] : [];
  const attendanceById = new Map(attendance.map(employee => [employee.id, employee]));
  const payees = paymentEmployees?.month === salaryMonth ? paymentEmployees.employees : undefined;
  const roster: EmployeeRecord[] = [
    ...attendance,
    ...(payees ?? []).filter(employee => !attendanceById.has(employee.id) && (
      !canManageAttendance || employee.settlementOwner === "STANDARD" || employee.paidPaise > 0
      || employee.advancePaidPaise > 0 || employee.outstandingAdvancePaise > 0
    )),
  ];
  const rosterReady = canManageAttendance ? Boolean(data) : Boolean(payees);
  const recordedFines = attendance.reduce((total, employee) => total + employee.recordedFinePaise, 0);
  const appliedFines = attendance.reduce((total, employee) => total + employee.finePaise, 0);
  const departments = new Set(roster.flatMap(({ department }) => department ? [department] : []));
  if (departmentFilter) departments.add(departmentFilter);
  const departmentOptions = [
    { value: "", label: "All Departments" },
    ...[...departments].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
  ];
  const query = search.trim().toLowerCase();
  const employees = roster.filter(({ id, name, department }) =>
    `${name} ${department ?? ""}`.toLowerCase().includes(query) &&
    (!departmentFilter || department === departmentFilter) &&
    (!statusFilter || (attendanceById.has(id) && (attendanceById.get(id)?.status ?? "UNMARKED") === statusFilter)),
  );
  const lastPage = Math.max(0, Math.ceil(employees.length / pageSize) - 1);
  const visiblePage = Math.min(page, lastPage);
  const visibleEmployees = employees.slice(visiblePage * pageSize, (visiblePage + 1) * pageSize);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="text-lg font-semibold text-stone-900">Employee Attendance</h1>
          {data && <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <span>Total Fines</span>
            <span className="font-semibold tabular-nums text-slate-900">{formatCurrencyInr(recordedFines)}</span>
            <AppliedFineTooltip amount={appliedFines} />
          </div>}
        </div>
        <TaskDateRangeControls idPrefix="manual-attendance" fromDate={date} toDate={date}
          maxDate={todayIso} minDate={firstAttendanceDate} todayDate={todayIso}
          singleDate disabled={saving} onChangeRange={switchDate} />
      </div>
      {error && <p className="text-xs font-medium text-red-700" role="alert">{error}</p>}
      {notice && <p className="text-xs text-slate-600" role="status">{notice}</p>}
      {saving && <p className="sr-only" role="status">Saving attendance…</p>}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Input type="search" aria-label="Search Employee" placeholder="Search Employee" value={search}
          className="h-10 rounded-[11px] sm:col-span-2 lg:col-span-1"
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(0);
          }} />
        <div className="min-w-0">
          <label htmlFor="manual-attendance-department" className="sr-only">Department</label>
          <ModernSelect id="manual-attendance-department" value={departmentFilter} options={departmentOptions}
            placeholder="All Departments" onChange={(value) => {
              setDepartmentFilter(value);
              setPage(0);
            }} />
        </div>
        {canManageAttendance && <div className="min-w-0">
          <label htmlFor="manual-attendance-status" className="sr-only">Attendance Status</label>
          <ModernSelect id="manual-attendance-status" value={statusFilter} options={statusOptions}
            placeholder="All" onChange={(value) => {
              setStatusFilter(value);
              setPage(0);
            }} />
        </div>}
      </div>
      {rosterReady ? (
        <Card className="overflow-x-auto">
          <table className={`w-full table-fixed text-left text-sm ${canManageAttendance ? "min-w-[690px]" : "min-w-[260px]"}`}>
            <colgroup>
              <col className={canManageAttendance ? "w-40 lg:w-44" : undefined} />
              {canManageAttendance && <><col /><col className="w-28" /></>}
              <col className="w-28" />
            </colgroup>
            <thead className="border-b border-stone-200 bg-stone-50 text-xs text-stone-600">
              <tr>
                <th scope="col" className="px-3 py-2">Employee</th>
                {canManageAttendance && <>
                  <th scope="col" className="px-2 py-2">Attendance</th>
                  <th scope="col" className="px-2 py-2">Adjustments</th>
                </>}
                <th scope="col" className="px-2 py-2 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {visibleEmployees.map((employee) => {
                const edit = pendingChanges[employee.id];
                const disabled = Boolean(edit);
                const day = attendanceById.get(employee.id);
                const status = edit?.status === undefined ? day?.status : edit.status;
                const open = (tab: ManualEmployeeTab) => setHistory({ employee, tab, canViewAttendance: Boolean(day) });
                return (
                  <tr key={employee.id} className={day && status === null ? "bg-amber-50" : undefined}>
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      <button type="button" disabled={disabled}
                        className="break-words text-left font-medium text-blue-700 hover:underline disabled:opacity-60"
                        onClick={() => open(day ? "Attendance" : "Payment")}>{employee.name}</button>
                      {employee.department && <span className="block text-xs font-normal text-stone-600">{employee.department}</span>}
                    </th>
                    {canManageAttendance && <>
                      <td className="px-2 py-2">
                        {day ? <ManualAttendanceStatusButtons day={day} change={edit} disabled={disabled} showPending={false}
                          onChange={(change) => void saveChange(day, change)} /> : <span className="text-stone-400">—</span>}
                      </td>
                      <td className="px-2 py-2 align-middle [&>div]:flex-nowrap">
                        {day ? <ManualAttendanceAdjustmentButtons day={day} change={edit} disabled={disabled}
                          onOpen={(kind) => setDialog({ employee: day, kind })} /> : <span className="text-stone-400">—</span>}
                      </td>
                    </>}
                    <td className="px-2 py-2">
                      <div className="flex items-center justify-end gap-1">
                        {employeeActions.map(({ tab, label, Icon }) => {
                          if (tab === "Attendance" && !day) return null;
                          return <button key={tab} type="button" disabled={disabled} onClick={() => open(tab)}
                            aria-label={`${label} for ${employee.name}`} title={label}
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-600 shadow-xs transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-60">
                            <Icon size={14} aria-hidden="true" />
                          </button>;
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!visibleEmployees.length && <tr><td colSpan={canManageAttendance ? 4 : 2} className="p-4 text-stone-600">{roster.length ? "No employees match the filters." : "No employees found for this date."}</td></tr>}
            </tbody>
          </table>
        </Card>
      ) : !error && <p role="status">Loading attendance…</p>}
      {employees.length > pageSize && (
        <div className="flex items-center justify-end gap-3 text-sm">
          <Button variant="secondary" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>Previous</Button>
          Page {visiblePage + 1} of {lastPage + 1}
          <Button variant="secondary" disabled={visiblePage === lastPage} onClick={() => setPage(visiblePage + 1)}>Next</Button>
        </div>
      )}
      {dialog && (
        <ManualAttendanceAdjustment day={dialog.employee} kind={dialog.kind} name={dialog.employee.name}
          date={date}
          onClose={() => setDialog(null)} onChange={(change) => void saveChange(dialog.employee, change)} />
      )}
      {history && (
        <ManualEmployeeAttendanceHistory employee={history.employee} initialDate={date} today={todayIso}
          initialTab={history.tab} canViewAttendance={history.canViewAttendance}
          onClose={() => setHistory(null)}
          onSaved={(savedDate, day: ManualAttendanceDay) => {
            if (savedDate !== date) return;
            setData((current) => current && ({
              employees: current.employees.map((row) => row.id === history.employee.id ? { ...row, ...day } : row),
            }));
          }} />
      )}
    </div>
  );
}
