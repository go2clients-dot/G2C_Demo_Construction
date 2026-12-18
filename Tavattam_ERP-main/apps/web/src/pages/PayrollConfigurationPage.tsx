import { useEffect, useState, type FormEvent } from "react";
import {
  AlertCircle,
  Calendar,
  Filter,
  Search,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  formatCurrencyInr,
  formatInr,
  type CalculationResult,
  type PayrollAttendanceBreakdown,
} from "@tavattam/shared";
import { Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { useAuth } from "../auth";
import { api, ApiClientError } from "../lib/api";
import { PayrollHeader } from "./payroll/PayrollHeader";

interface EmployeeItem {
  id: string;
  employeeCode: string;
  fullName: string;
  email: string;
  contactNumber: string;
  designation: string;
  department: string | null;
  joiningDate: string;
  employmentStatus: string;
  monthlyGrossPaise: number;
  basicSalaryPaise: number;
  daPaise: number;
  hraPaise: number;
  otherAllowancesPaise: number;
  effectiveDate: string;
  payrollStatus: "ACTIVE" | "INACTIVE";
  pfMode: "STATUTORY" | "FIXED" | "NOT_APPLICABLE";
  fixedPfPaise: number;
  esiMode: "STATUTORY" | "FIXED" | "NOT_APPLICABLE";
  fixedEsiPaise: number;
  ptApplicable: boolean;
  otherDeductionsPaise: number;
  salaryAdvanceRecoveryPaise: number;
  remarks: string;
  hasConfig: boolean;
  totalWorkingDays?: number;
  leaveDays?: number;
  leaveType?: "UNPAID" | "PAID";
  paidLeaveDays?: number;
  unpaidLeaveDays?: number;
  presentDays?: number;
  hasAttendance?: boolean;
  absentDays?: number;
  halfDays?: number;
  payableDays?: number;
  overtimeMinutes?: number;
  attendanceCompletionStatus?: "COMPLETE" | "INCOMPLETE";
  professionalTaxPaise?: number;
  netPayablePaise?: number | null;
  periodStatus?: string | null;
  preview?: CalculationResult | null;
  calculationBlocked?: boolean;
  pendingOvertimeCount?: number;
  attendanceBreakdown?: PayrollAttendanceBreakdown | null;
  finalizedAmounts?: Pick<CalculationResult, "netPayablePaise" | "earnedGrossPaise" |
    "totalDeductionsPaise" | "employeePfPaise" | "employeeEsiPaise" | "professionalTaxPaise" |
    "otherDeductionsPaise" | "advanceRecoveryPaise" | "overtimeAmountPaise"> | null;
}

interface StatutorySettings {
  effectiveFrom: string;
  payrollDivisorMode: "CALENDAR_DAYS" | "FIXED_30" | "FIXED_26";
  customDivisor: number | null;
  pfWageCeilingPaise: number;
  pfEmployeeRatePercent: number;
  pfEmployerRatePercent: number;
  pfRestrictToCeiling: boolean;
  esiWageCeilingPaise: number;
  esiEmployeeRatePercent: number;
  esiEmployerRatePercent: number;
  ptRulesJson: string;
  showPfColumn?: boolean;
  showEsiColumn?: boolean;
  showPtColumn?: boolean;
  isActive: boolean;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function AttendanceBreakdown({ value }: { value?: PayrollAttendanceBreakdown | null }) {
  if (!value || value.mode !== "AUTOMATED") return null;
  return (
    <div className="text-xs text-stone-600">
      {value.absentDays} absent · {value.unpaidLeaveDays} unpaid leave · {value.unresolvedDays} unresolved
      {value.insufficientHoursDays > 0 && ` · ${value.insufficientHoursDays} insufficient hours`}
    </div>
  );
}

const salaryAmounts = [
  ["monthlyGrossPaise", "Monthly gross"],
  ["basicSalaryPaise", "Basic salary"],
  ["daPaise", "Dearness allowance"],
  ["hraPaise", "House rent allowance"],
  ["otherAllowancesPaise", "Other allowances"],
  ["salaryAdvanceRecoveryPaise", "Advance recovery"],
  ["otherDeductionsPaise", "Other deductions"],
] as const;

function SalaryEditor({ employee, period, onClose, onSaved }: {
  employee: EmployeeItem;
  period: string;
  onClose(): void;
  onSaved(): void;
}) {
  const [pfMode, setPfMode] = useState(employee.pfMode);
  const [esiMode, setEsiMode] = useState(employee.esiMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = (key: string) => Math.round(Number(form.get(key)) * 100);
    setSaving(true);
    setError(null);
    try {
      await api(`/payroll/employees/${employee.id}/config`, {
        method: "POST",
        body: JSON.stringify({
          ...Object.fromEntries(salaryAmounts.map(([key]) => [key, amount(key)])),
          employeeId: employee.id,
          effectiveDate: `${form.get("effectiveMonth")}-01`,
          payrollStatus: employee.payrollStatus,
          pfMode,
          fixedPfPaise: pfMode === "FIXED" ? amount("fixedPfPaise") : 0,
          esiMode,
          fixedEsiPaise: esiMode === "FIXED" ? amount("fixedEsiPaise") : 0,
          ptApplicable: form.has("ptApplicable"),
          remarks: employee.remarks,
          changeReason: form.get("changeReason"),
        }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to save salary configuration");
    } finally {
      setSaving(false);
    }
  }

  const modeOptions = (
    <>
      <option value="STATUTORY">Statutory</option>
      <option value="FIXED">Fixed amount</option>
      <option value="NOT_APPLICABLE">Not applicable</option>
    </>
  );
  const currencyInput = (name: string, label: string, paise: number, min = 0) => (
    <label key={name} className="block text-sm font-medium">
      {label} (₹)
      <Input name={name} type="number" required min={min} step="0.01" defaultValue={(paise / 100).toFixed(2)} />
    </label>
  );

  return (
    <Dialog open title={`Edit salary for ${employee.fullName}`} onClose={() => { if (!saving) onClose(); }}>
      <form onSubmit={save} className="space-y-4">
        {error && <ErrorNotice message={error} />}
        <p className="text-sm text-stone-600">
          The revision applies from the first day of the effective month. Finalized payroll keeps its saved amounts.
        </p>
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            Effective month
            <Input name="effectiveMonth" type="month" min="2020-01" max="2100-12" required defaultValue={period} />
          </label>
          {salaryAmounts.map(([name, label]) => currencyInput(name, label, employee[name]))}
          <label className="block text-sm font-medium">
            Provident Fund (PF)
            <select className="field" value={pfMode} onChange={(e) => setPfMode(e.target.value as EmployeeItem["pfMode"])}>
              {modeOptions}
            </select>
          </label>
          {pfMode === "FIXED" && currencyInput("fixedPfPaise", "Fixed PF", employee.fixedPfPaise, 0.01)}
          <label className="block text-sm font-medium">
            Employee State Insurance (ESI)
            <select className="field" value={esiMode} onChange={(e) => setEsiMode(e.target.value as EmployeeItem["esiMode"])}>
              {modeOptions}
            </select>
          </label>
          {esiMode === "FIXED" && currencyInput("fixedEsiPaise", "Fixed ESI", employee.fixedEsiPaise, 0.01)}
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="ptApplicable" defaultChecked={employee.ptApplicable} />
            Professional Tax applies
          </label>
          <label className="block text-sm font-medium sm:col-span-2">
            Change reason
            <Input name="changeReason" maxLength={200} />
          </label>
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save salary revision"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function PayrollConfigurationPage() {
  const { user } = useAuth();
  const canConfigure = Boolean(user?.permissions.includes("payroll.configure"));
  const now = new Date();
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);
  const [daysInMonth, setDaysInMonth] = useState(30);
  const [defaultWorkingDays, setDefaultWorkingDays] = useState(26);

  const [editing, setEditing] = useState<EmployeeItem | null>(null);
  const [employees, setEmployees] = useState<EmployeeItem[]>([]);
  const [settings, setSettings] = useState<StatutorySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  useEffect(() => {
    const controller = new AbortController();
    const fetchData = async () => {
      setLoading(true);
      setError(null);
      try {
        const query = `year=${selectedYear}&month=${selectedMonth}`;
        const options = { signal: controller.signal };
        const [empRes, setRes] = await Promise.all([
          api<{ items: EmployeeItem[]; daysInMonth: number; defaultWorkingDays: number }>(`/payroll/employees?${query}`, options),
          api<{ settings: StatutorySettings }>(`/payroll/settings?${query}`, options),
        ]);
        if (controller.signal.aborted) return;
        setEmployees(empRes.items);
        setSettings(setRes.settings);
        setDaysInMonth(empRes.daysInMonth);
        setDefaultWorkingDays(empRes.defaultWorkingDays);
      } catch (err) {
        if (controller.signal.aborted) return;
        setEmployees([]);
        setSettings(null);
        setError(err instanceof ApiClientError ? err.message : "Failed to load payroll configuration");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void fetchData();
    return () => controller.abort();
  }, [selectedYear, selectedMonth, refresh]);

  const showPf = settings?.showPfColumn ?? true;
  const showEsi = settings?.showEsiColumn ?? true;
  const showPt = settings?.showPtColumn ?? true;

  const getEmployeeCalculatedData = (emp: EmployeeItem) => {
    const calcResult = emp.finalizedAmounts ?? emp.preview;
    return {
      workingDays: emp.totalWorkingDays ?? defaultWorkingDays,
      leaveDays: emp.leaveDays ?? 0,
      leaveType: emp.leaveType ?? "UNPAID",
      calcResult,
      otherAndAdvancePaise: calcResult ? calcResult.otherDeductionsPaise + calcResult.advanceRecoveryPaise : null,
    };
  };

  const filteredEmployees = employees.filter((emp) => {
    const matchStatus = statusFilter === "ALL" || emp.payrollStatus === statusFilter;
    const query = searchTerm.toLowerCase().trim();
    const matchSearch =
      !query ||
      emp.fullName.toLowerCase().includes(query) ||
      emp.employeeCode.toLowerCase().includes(query) ||
      (emp.department && emp.department.toLowerCase().includes(query)) ||
      (emp.designation && emp.designation.toLowerCase().includes(query));
    return matchStatus && matchSearch;
  });

  return (
    <div className="p-3 sm:p-6 w-full max-w-[1600px] mx-auto">
      <PayrollHeader
        title="Payroll Configuration"
        action={canConfigure ? (
          <Link
            to="/settings/payroll"
            className="inline-flex items-center gap-2 rounded-md border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-800 shadow-xs hover:bg-stone-50 transition"
          >
            <Sliders size={15} /> Payroll Settings
          </Link>
        ) : undefined}
      />

      {editing && (
        <SalaryEditor
          employee={editing}
          period={`${selectedYear}-${String(selectedMonth).padStart(2, "0")}`}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setRefresh((revision) => revision + 1); }}
        />
      )}
      {error && employees.length > 0 && <ErrorNotice message={error} />}

      {/* Statutory Rules Preview Card */}
      {settings && (
        <Card className="mb-6 p-4 bg-stone-50 border border-stone-200">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <ShieldCheck className="text-amber-700" size={18} />
              <span className="text-sm font-semibold text-stone-900">Statutory policy for selected month</span>
              <span className="text-xs text-stone-600">
                Divisor: <strong className="text-stone-900">{settings.payrollDivisorMode}</strong>
              </span>
              {showPf && (
                <>
                  <span className="text-stone-300">•</span>
                  <span className="text-xs text-stone-600">
                    PF: <strong className="text-stone-900">{settings.pfEmployeeRatePercent}%</strong> (Ceiling: {formatCurrencyInr(settings.pfWageCeilingPaise)})
                  </span>
                </>
              )}
              {showEsi && (
                <>
                  <span className="text-stone-300">•</span>
                  <span className="text-xs text-stone-600">
                    ESI: <strong className="text-stone-900">{settings.esiEmployeeRatePercent}%</strong> (Ceiling: {formatCurrencyInr(settings.esiWageCeilingPaise)})
                  </span>
                </>
              )}
            </div>
            {canConfigure && <Link
              to="/settings/payroll"
              className="text-xs font-semibold text-amber-700 hover:text-amber-800 underline"
            >
              Configure Payroll Settings
            </Link>}
          </div>
        </Card>
      )}

      {/* Month & Year Selection Bar */}
      <Card className="mb-6 p-4 bg-white border border-stone-200">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Calendar size={18} className="text-stone-500" />
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-stone-700">Payroll Period:</span>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                {MONTH_NAMES.map((name, i) => (
                  <option key={i + 1} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                {Array.from({ length: 81 }, (_, i) => 2020 + i).map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-stone-400">
              ({daysInMonth} calendar days in {MONTH_NAMES[selectedMonth - 1]} {selectedYear})
            </span>
          </div>

          <div className="text-xs text-stone-500 italic">
            Employee salary configuration and attendance summary for {MONTH_NAMES[selectedMonth - 1]} {selectedYear}.
          </div>
        </div>
      </Card>

      {/* Filter and Search Bar */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full max-w-md">
          <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
          <Input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by employee name, code, department..."
            className="pl-9"
          />
        </div>

        <div className="flex items-center gap-2">
          <Filter size={16} className="text-stone-400" />
          <span className="text-xs font-medium text-stone-500">Status:</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "ALL" | "ACTIVE" | "INACTIVE")}
            className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 focus:outline-none focus:ring-1 focus:ring-stone-900"
          >
            <option value="ALL">All ({employees.length})</option>
            <option value="ACTIVE">Active ({employees.filter((e) => e.payrollStatus === "ACTIVE").length})</option>
            <option value="INACTIVE">Inactive ({employees.filter((e) => e.payrollStatus === "INACTIVE").length})</option>
          </select>
        </div>
      </div>

      {/* Employee Listing Table */}
      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-stone-500">Loading payroll employee directory...</div>
        ) : error && employees.length === 0 ? (
          <div className="p-8 text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-red-600">
              <AlertCircle size={24} />
            </div>
            <h3 className="text-sm font-semibold text-stone-900">Failed to load payroll employees</h3>
            <p className="mt-1 text-xs text-stone-500 max-w-md mx-auto">{error}</p>
            <div className="mt-4">
              <Button variant="secondary" onClick={() => setRefresh((revision) => revision + 1)}>
                Retry
              </Button>
            </div>
          </div>
        ) : filteredEmployees.length === 0 ? (
          <EmptyState title="No employees found" />
        ) : (
          <div>
            {/* Desktop Read-Only Table View */}
            <div className="hidden md:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-stone-200 bg-stone-100 text-[10px] font-semibold uppercase tracking-wider text-stone-600">
                  <tr>
                    <th className="px-3 py-2.5">Employee</th>
                    <th className="px-2.5 py-2.5">Department</th>
                    <th className="px-2.5 py-2.5">Designation</th>
                    <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Monthly<br />Gross (₹)</th>
                    <th className="px-2 py-2.5 text-center whitespace-nowrap">Working<br />Days</th>
                    <th className="px-2 py-2.5 text-center whitespace-nowrap">Leave<br />Days</th>
                    <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Other<br />Ded. (₹)</th>
                    <th className="px-2.5 py-2.5 text-right whitespace-nowrap">Net<br />Salary (₹)</th>
                    {showPf && <th className="px-2.5 py-2.5 text-right whitespace-nowrap">PF (₹)</th>}
                    {showEsi && <th className="px-2.5 py-2.5 text-right whitespace-nowrap">ESI (₹)</th>}
                    {showPt && <th className="px-2.5 py-2.5 text-right whitespace-nowrap">PT (₹)</th>}
                    <th className="px-2.5 py-2.5 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200 bg-white text-xs">
                  {filteredEmployees.map((emp) => {
                    const {
                      workingDays,
                      leaveDays,
                      leaveType,
                      calcResult,
                      otherAndAdvancePaise,
                    } = getEmployeeCalculatedData(emp);

                    return (
                      <tr key={emp.id} className="hover:bg-stone-50/80 transition-colors">
                        {/* 1. Employee */}
                        <td className="px-3 py-2.5 font-medium text-stone-900">
                          <div className="font-semibold text-stone-900 leading-tight truncate max-w-[150px]" title={emp.fullName}>
                            {emp.fullName}
                          </div>
                          <div className="font-mono text-[10px] text-stone-500">{emp.employeeCode}</div>
                          {canConfigure && <Button type="button" variant="secondary" className="mt-1 text-xs" aria-label={`Edit salary for ${emp.fullName}`} onClick={() => setEditing(emp)}>
                            Edit salary
                          </Button>}
                          <AttendanceBreakdown value={emp.attendanceBreakdown} />
                          {Boolean(emp.pendingOvertimeCount) && <span className="block text-xs text-amber-800">Overtime review pending</span>}
                        </td>

                        {/* 2. Department */}
                        <td className="px-2.5 py-2.5 text-stone-600">
                          <div className="truncate max-w-[110px]" title={emp.department || "—"}>
                            {emp.department || "—"}
                          </div>
                        </td>

                        {/* 3. Designation */}
                        <td className="px-2.5 py-2.5 text-stone-600">
                          <div className="truncate max-w-[120px]" title={emp.designation || "—"}>
                            {emp.designation || "—"}
                          </div>
                        </td>

                        {/* 4. Monthly Gross (₹) */}
                        <td className="px-2.5 py-2.5 text-right font-semibold text-stone-900">
                          {formatInr(emp.monthlyGrossPaise)}
                        </td>

                        {/* 5. Total Working Days */}
                        <td className="px-2 py-2.5 text-center text-stone-800">
                          <span className="font-semibold">{workingDays}</span>
                          <span className="text-[10px] text-stone-400"> / {daysInMonth}d</span>
                          {(!emp.hasAttendance || emp.attendanceCompletionStatus === "INCOMPLETE") && (
                            <span className="block text-[9px] font-semibold text-amber-700 mt-0.5">
                              {emp.calculationBlocked ? "Payroll on hold" : "Attendance incomplete"}
                            </span>
                          )}
                        </td>

                        {/* 6. Leave Days */}
                        <td className="px-2 py-2.5 text-center">
                          {Boolean(emp.paidLeaveDays && emp.unpaidLeaveDays) ? (
                            <span>{emp.paidLeaveDays} paid · {emp.unpaidLeaveDays} unpaid</span>
                          ) : leaveDays > 0 ? (
                            <div>
                              <span
                                className={`font-semibold ${leaveType === "UNPAID" ? "text-red-600" : "text-amber-700"
                                  }`}
                              >
                                {leaveDays}
                              </span>
                              <span className="block text-[9px] text-stone-500 uppercase">
                                {leaveType === "UNPAID" ? "Unpaid" : "Paid"}
                              </span>
                            </div>
                          ) : (
                            <span className="text-stone-400">0</span>
                          )}
                        </td>

                        {/* 7. Other Deductions (₹) */}
                        <td className="px-2.5 py-2.5 text-right text-stone-800 font-medium">
                          {otherAndAdvancePaise == null ? "—" : formatInr(otherAndAdvancePaise)}
                        </td>

                        {/* 8. Net Salary (₹) */}
                        <td className="px-2.5 py-2.5 text-right bg-stone-50/70">
                          <div className="font-bold text-stone-900 text-xs">
                            {calcResult ? formatInr(calcResult.netPayablePaise) : "—"}
                          </div>
                          {Boolean(calcResult?.overtimeAmountPaise) && <span className="block text-[10px] text-stone-600">
                            Overtime {formatInr(calcResult?.overtimeAmountPaise ?? 0)}
                          </span>}
                          {calcResult && <span
                            className="block text-[9px] text-stone-400 mt-0.5"
                            title={`Earned: ${formatInr(calcResult.earnedGrossPaise)} − Ded: ${formatInr(calcResult.totalDeductionsPaise)}`}
                          >
                            Ded: {formatInr(calcResult.totalDeductionsPaise)}
                          </span>}
                        </td>

                        {/* 9. PF (₹) */}
                        {showPf && (
                          <td className="px-2.5 py-2.5 text-right text-stone-800 font-medium">
                            {calcResult ? formatInr(calcResult.employeePfPaise) : "—"}
                          </td>
                        )}

                        {/* 10. ESI (₹) */}
                        {showEsi && (
                          <td className="px-2.5 py-2.5 text-right text-stone-800 font-medium">
                            {calcResult ? formatInr(calcResult.employeeEsiPaise) : "—"}
                          </td>
                        )}

                        {/* 11. PT (₹) */}
                        {showPt && (
                          <td className="px-2.5 py-2.5 text-right text-stone-800 font-medium">
                            {calcResult ? formatInr(calcResult.professionalTaxPaise) : "—"}
                          </td>
                        )}

                        {/* 12. Status */}
                        <td className="px-2.5 py-2.5 text-center">
                          <span
                            className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold ${emp.payrollStatus === "ACTIVE"
                                ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border border-stone-200 bg-stone-100 text-stone-600"
                              }`}
                          >
                            {emp.payrollStatus === "ACTIVE" ? "Active" : "Inactive"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked cards */}
            <div className="divide-y divide-stone-200 bg-white md:hidden">
              {filteredEmployees.map((emp) => {
                const {
                  workingDays,
                  leaveDays,
                  leaveType,
                  calcResult,
                  otherAndAdvancePaise,
                } = getEmployeeCalculatedData(emp);

                return (
                  <div key={emp.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-stone-900 text-sm">{emp.fullName}</div>
                        <div className="font-mono text-xs text-stone-500">
                          {emp.employeeCode} • {emp.department || "No Dept"} • {emp.designation || "No Desig"}
                        </div>
                      </div>
                      <span
                        className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold ${emp.payrollStatus === "ACTIVE"
                            ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
                            : "border border-stone-200 bg-stone-100 text-stone-600"
                          }`}
                      >
                        {emp.payrollStatus === "ACTIVE" ? "Active" : "Inactive"}
                      </span>
                    </div>

                    {canConfigure && <Button type="button" variant="secondary" className="text-xs" aria-label={`Edit salary for ${emp.fullName}`} onClick={() => setEditing(emp)}>
                      Edit salary
                    </Button>}
                    <AttendanceBreakdown value={emp.attendanceBreakdown} />
                    {Boolean(emp.pendingOvertimeCount) && <p className="text-xs text-amber-800">Overtime review pending</p>}
                    {Boolean(calcResult?.overtimeAmountPaise) && <p className="text-xs">Overtime {formatInr(calcResult?.overtimeAmountPaise ?? 0)}</p>}
                    {emp.calculationBlocked && <p className="text-xs font-medium text-amber-700">Payroll on hold</p>}
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded border border-stone-100 bg-stone-50 p-2">
                        <span className="block text-[10px] text-stone-500">Monthly Gross</span>
                        <span className="font-semibold text-stone-900">{formatInr(emp.monthlyGrossPaise)}</span>
                      </div>
                      <div className="rounded border border-stone-100 bg-stone-50 p-2">
                        <span className="block text-[10px] text-stone-500">Working Days</span>
                        <span className="font-semibold text-stone-900">{workingDays} / {daysInMonth}d</span>
                      </div>
                      <div className="rounded border border-stone-100 bg-stone-50 p-2">
                        <span className="block text-[10px] text-stone-500">Leave Days</span>
                        <span className="font-semibold text-stone-900">
                          {leaveDays} {leaveDays > 0 ? `(${leaveType === "UNPAID" ? "Unpaid" : "Paid"})` : ""}
                        </span>
                      </div>
                      <div className="rounded border border-stone-100 bg-stone-50 p-2">
                        <span className="block text-[10px] text-stone-500">Other Deductions</span>
                        <span className="font-semibold text-stone-900">{otherAndAdvancePaise == null ? "—" : formatInr(otherAndAdvancePaise)}</span>
                      </div>
                    </div>

                    {(showPf || showEsi || showPt) && (
                      <div className="flex flex-wrap gap-3 rounded-lg border border-stone-100 bg-stone-50 p-2.5 text-xs">
                        {showPf && (
                          <div>
                            <span className="text-stone-500">PF: </span>
                            <strong className="text-stone-900">{calcResult ? formatInr(calcResult.employeePfPaise) : "—"}</strong>
                          </div>
                        )}
                        {showEsi && (
                          <div>
                            <span className="text-stone-500">ESI: </span>
                            <strong className="text-stone-900">{calcResult ? formatInr(calcResult.employeeEsiPaise) : "—"}</strong>
                          </div>
                        )}
                        {showPt && (
                          <div>
                            <span className="text-stone-500">PT: </span>
                            <strong className="text-stone-900">{calcResult ? formatInr(calcResult.professionalTaxPaise) : "—"}</strong>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between border-t border-stone-100 pt-2">
                      <span className="text-xs text-stone-500">Net Salary</span>
                      <span className="font-bold text-stone-900 text-sm">
                        {calcResult ? formatInr(calcResult.netPayablePaise) : "—"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
