import { useEffect, useState } from "react";
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileCheck,
  Info,
  Lock,
  RefreshCw,
  Search,
  UserCheck,
} from "lucide-react";
import { attendanceFineReasonLabels, earlyDepartureDeductionLabels, estimateLatePolicySalaryRequest, formatCurrencyInr, formatInr, lateDeductionLabels } from "@tavattam/shared";
import { Badge, Button, Card, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { useAuth } from "../auth";
import { api, ApiClientError } from "../lib/api";
import { PayrollHeader } from "./payroll/PayrollHeader";

interface StatutorySettings {
  automatedPayrollEnabled?: boolean;
  pfWageCeilingPaise?: number;
  pfEmployeeRatePercent?: number;
  pfEmployerRatePercent?: number;
  esiWageCeilingPaise?: number;
  esiEmployeeRatePercent?: number;
  esiEmployerRatePercent?: number;
  showPfColumn?: boolean;
  showEsiColumn?: boolean;
  showPtColumn?: boolean;
}

import { overtimeDayLabels } from "./payroll/PayrollOvertimePaymentRules";
import type { PayrollOvertimePaymentSnapshot } from "@tavattam/shared";

interface PayrollEntryItem {
  id: string;
  payrollRunId: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string | null;
  designation: string | null;
  year: number;
  month: number;
  status: string;
  calendarDays: number;
  payableDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  halfDays: number;
  holidayDays: number;
  weeklyOffDays: number;
  otherPaidDays: number;
  monthlyGrossPaise: number;
  basicPaise: number;
  daPaise: number;
  hraPaise: number;
  otherAllowancesPaise: number;
  dailySalaryPaise: number;
  unpaidDeductionPaise: number;
  earnedGrossPaise: number;
  pfMode: string;
  pfWagePaise: number;
  employeePfPaise: number;
  employerPfPaise: number;
  esiApplicable: boolean;
  employeeEsiPaise: number;
  employerEsiPaise: number;
  professionalTaxPaise: number;
  advanceRecoveryPaise: number;
  otherDeductionsPaise: number;
  totalDeductionsPaise: number;
  netPayablePaise: number;
  paidAmountPaise: number;
  balancePaise: number;
  calculationSnapshotJson?: string;
  hasAttendance?: boolean;
  attendanceCompletionStatus?: "COMPLETE" | "INCOMPLETE";
  absentDays?: number;
  calculationBlocked?: boolean;
  pendingOvertimeCount?: number;
  overtimeAmountPaise?: number;
  automatedOvertime?: PayrollOvertimePaymentSnapshot | null;
  attendanceBreakdown?: import("@tavattam/shared").PayrollAttendanceBreakdown;
  overtimeMinutes?: number;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function PayrollCalculationPage() {
  const { user } = useAuth();
  const canProcess = Boolean(user?.permissions.includes("payroll.drafts"));
  const now = new Date();
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth() + 1);

  const [entries, setEntries] = useState<PayrollEntryItem[]>([]);
  const [settings, setSettings] = useState<StatutorySettings | null>(null);
  const [run, setRun] = useState<any>(null);
  const [daysInMonth, setDaysInMonth] = useState(30);
  const [loading, setLoading] = useState(true);
  const [calculating, setCalculating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");

  // Breakdown modal
  const [selectedBreakdown, setSelectedBreakdown] = useState<PayrollEntryItem | null>(null);

  // Attendance adjustment modal
  const [attendanceModalEmp, setAttendanceModalEmp] = useState<PayrollEntryItem | null>(null);
  const [attPresentDays, setAttPresentDays] = useState("0");
  const [attPaidLeaveDays, setAttPaidLeaveDays] = useState("0");
  const [attUnpaidLeaveDays, setAttUnpaidLeaveDays] = useState("0");
  const [attHalfDays, setAttHalfDays] = useState("0");
  const [attHolidayDays, setAttHolidayDays] = useState("0");
  const [attOtherPaidDays, setAttOtherPaidDays] = useState("0");
  const [attNotes, setAttNotes] = useState("");
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [attError, setAttError] = useState<string | null>(null);

  const fetchCalculation = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api<{
        year: number;
        month: number;
        daysInMonth: number;
        run: any;
        items: PayrollEntryItem[];
        settings?: StatutorySettings;
      }>(`/payroll/calculation?year=${selectedYear}&month=${selectedMonth}`);

      setEntries(res.items);
      setRun(res.run);
      setDaysInMonth(res.daysInMonth);
      if (res.settings) {
        setSettings(res.settings);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load calculation");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCalculation();
  }, [selectedYear, selectedMonth]);

  const isLocked = run && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(run.status);

  const handleCalculate = async () => {
    try {
      setCalculating(true);
      setError(null);
      const res = await api<{ success: boolean; count: number; blockedCount: number }>("/payroll/calculation/calculate", {
        method: "POST",
        body: JSON.stringify({ year: selectedYear, month: selectedMonth }),
      });

      setSuccessNotice(`Calculated payroll for ${res.count} employees.${res.blockedCount ? ` Attendance needs resolution for ${res.blockedCount}.` : ""}`);
      await fetchCalculation();
      setTimeout(() => setSuccessNotice(null), 4000);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : (err as Error).message);
    } finally {
      setCalculating(false);
    }
  };

  const openAttendanceModal = (item: PayrollEntryItem) => {
    setAttendanceModalEmp(item);
    setAttPresentDays(item.presentDays.toString());
    setAttPaidLeaveDays(item.paidLeaveDays.toString());
    setAttUnpaidLeaveDays(item.unpaidLeaveDays.toString());
    setAttHalfDays(item.halfDays.toString());
    setAttHolidayDays(item.holidayDays.toString());
    setAttOtherPaidDays(item.otherPaidDays.toString());
    setAttNotes("");
    setAttError(null);
  };

  const handleSaveAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attendanceModalEmp) return;

    try {
      setSavingAttendance(true);
      setAttError(null);

      const present = parseFloat(attPresentDays) || 0;
      const paidLeave = parseFloat(attPaidLeaveDays) || 0;
      const unpaidLeave = parseFloat(attUnpaidLeaveDays) || 0;
      const halfDays = parseFloat(attHalfDays) || 0;
      const holiday = parseFloat(attHolidayDays) || 0;
      const otherPaid = parseFloat(attOtherPaidDays) || 0;

      const totalAccounted = present + paidLeave + unpaidLeave + halfDays + holiday + otherPaid;
      if (totalAccounted > daysInMonth + 0.1) {
        throw new Error(`Total days entered (${totalAccounted}) cannot exceed ${daysInMonth} days in ${MONTH_NAMES[selectedMonth - 1]}`);
      }

      await api("/payroll/attendance", {
        method: "POST",
        body: JSON.stringify({
          employeeId: attendanceModalEmp.employeeId,
          year: selectedYear,
          month: selectedMonth,
          presentDays: present,
          paidLeaveDays: paidLeave,
          unpaidLeaveDays: unpaidLeave,
          halfDays,
          holidayDays: holiday,
          weeklyOffDays: 0,
          otherPaidDays: otherPaid,
          notes: attNotes.trim(),
        }),
      });

      // Recalculate this employee's salary
      await api("/payroll/calculation/calculate", {
        method: "POST",
        body: JSON.stringify({
          year: selectedYear,
          month: selectedMonth,
          employeeId: attendanceModalEmp.employeeId,
        }),
      });

      setSuccessNotice(`Attendance updated and salary recalculated for ${attendanceModalEmp.fullName}`);
      setAttendanceModalEmp(null);
      await fetchCalculation();
      setTimeout(() => setSuccessNotice(null), 4000);
    } catch (err) {
      setAttError(err instanceof ApiClientError ? err.message : (err as Error).message);
    } finally {
      setSavingAttendance(false);
    }
  };

  const getRates = (item?: PayrollEntryItem | null) => {
    let pfRate = settings?.pfEmployeeRatePercent ?? 12;
    let pfEmployerRate = settings?.pfEmployerRatePercent ?? 12;
    let esiRate = settings?.esiEmployeeRatePercent ?? 0.75;
    let esiEmployerRate = settings?.esiEmployerRatePercent ?? 3.25;

    if (item?.calculationSnapshotJson) {
      try {
        const parsed = JSON.parse(item.calculationSnapshotJson);
        if (parsed.settingsSnapshot) {
          if (typeof parsed.settingsSnapshot.pfEmployeeRatePercent === "number") {
            pfRate = parsed.settingsSnapshot.pfEmployeeRatePercent;
          }
          if (typeof parsed.settingsSnapshot.pfEmployerRatePercent === "number") {
            pfEmployerRate = parsed.settingsSnapshot.pfEmployerRatePercent;
          }
          if (typeof parsed.settingsSnapshot.esiEmployeeRatePercent === "number") {
            esiRate = parsed.settingsSnapshot.esiEmployeeRatePercent;
          }
          if (typeof parsed.settingsSnapshot.esiEmployerRatePercent === "number") {
            esiEmployerRate = parsed.settingsSnapshot.esiEmployerRatePercent;
          }
        }
      } catch { }
    }
    return { pfRate, pfEmployerRate, esiRate, esiEmployerRate };
  };

  const breakdownRates = getRates(selectedBreakdown);
  const showPf = settings?.showPfColumn ?? true;
  const showEsi = settings?.showEsiColumn ?? true;
  const showPt = settings?.showPtColumn ?? true;

  const filteredEntries = entries.filter((item) => {
    const q = searchTerm.toLowerCase().trim();
    if (!q) return true;
    return (
      item.fullName.toLowerCase().includes(q) ||
      item.employeeCode.toLowerCase().includes(q) ||
      (item.department && item.department.toLowerCase().includes(q))
    );
  });

  return (
    <div className="p-4 sm:p-7 max-w-7xl mx-auto">
      <PayrollHeader
        title="Payroll Calculation"
        action={
          canProcess ? <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              onClick={handleCalculate}
              disabled={calculating || isLocked || Boolean(settings?.automatedPayrollEnabled && !entries.length)}
              title={isLocked ? "Payroll is approved and cannot be recalculated" : "Recalculate draft"}
            >
              <RefreshCw size={15} className={calculating ? "animate-spin" : ""} />
              {entries.length > 0 ? "Recalculate Draft" : "Calculate Draft"}
            </Button>
            {!settings?.automatedPayrollEnabled && <Button
              variant="primary"
              onClick={handleCalculate}
              disabled={calculating || isLocked}
            >
              {calculating ? "Calculating..." : "Calculate Payroll"}
            </Button>}
          </div> : undefined
        }
      />

      {error && <ErrorNotice message={error} />}
      {successNotice && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 size={16} />
          {successNotice}
        </div>
      )}

      {/* Month & Year Selection Bar */}
      <Card className="mb-6 p-4 bg-white border border-stone-200">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Calendar size={18} className="text-stone-500" />
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-stone-600">Payroll Period:</span>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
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
                className="rounded-md border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                {[2024, 2025, 2026, 2027, 2028].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <span className="text-xs text-stone-400">
              ({daysInMonth} days in {MONTH_NAMES[selectedMonth - 1]})
            </span>
          </div>

          <div className="flex items-center gap-3">
            {run ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-stone-500">Run Status:</span>
                <Badge value={run.status} />
                {isLocked && (
                  <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                    <Lock size={12} /> Approved / Locked
                  </span>
                )}
              </div>
            ) : (
              <span className="text-xs text-stone-400 italic">No calculations generated for this period yet</span>
            )}
          </div>
        </div>
      </Card>

      {/* Locked Notice */}
      {isLocked && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 flex items-start gap-3">
          <Lock size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">Payroll for this month has been approved</p>
            <p className="text-xs mt-0.5 text-amber-700">
              Approved calculations cannot be modified or recalculated to preserve historical financial integrity. To view disbursements or issue payslips, navigate to the Payroll tab.
            </p>
          </div>
        </div>
      )}

      {/* Search Input */}
      {entries.length > 0 && (
        <div className="mb-4 flex items-center justify-between">
          <div className="relative w-full max-w-sm">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
            <Input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search calculated employees..."
              className="pl-9 text-xs"
            />
          </div>
          <span className="text-xs text-stone-500">
            Showing {filteredEntries.length} of {entries.length} employees
          </span>
        </div>
      )}

      {/* Calculation Table */}
      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-sm text-stone-500">Loading payroll calculation...</div>
        ) : entries.length === 0 ? (
          <EmptyState title="No payroll calculated for this month">
            {canProcess && (settings?.automatedPayrollEnabled
              ? <p>Generate drafts from Payroll Records.</p>
              : <Button onClick={handleCalculate} disabled={calculating}>{calculating ? "Calculating..." : "Calculate Payroll Now"}</Button>)}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-stone-200 bg-stone-100 text-[11px] font-semibold uppercase tracking-wider text-stone-600">
                <tr>
                  <th className="px-3 py-3">Employee</th>
                  <th className="px-3 py-3">Department</th>
                  <th className="px-3 py-3 text-right">Gross Salary</th>
                  <th className="px-3 py-3 text-center">Payable / Cal</th>
                  <th className="px-3 py-3 text-center">Present</th>
                  <th className="px-3 py-3 text-center">Paid Leave</th>
                  <th className="px-3 py-3 text-center">Unpaid</th>
                  <th className="px-3 py-3 text-right">Earned Gross</th>
                  {showPf && <th className="px-3 py-3 text-right">PF Ded. (%)</th>}
                  {showEsi && <th className="px-3 py-3 text-right">ESI Ded. (%)</th>}
                  {showPt && <th className="px-3 py-3 text-right">PT</th>}
                  <th className="px-3 py-3 text-right">Other Ded.</th>
                  <th className="px-3 py-3 text-right font-bold text-stone-900">Net Payable</th>
                  <th className="px-3 py-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200 bg-white text-xs">
                {filteredEntries.map((item) => {
                  if (item.calculationBlocked) return (
                    <tr key={item.id}>
                      <td className="px-3 py-2.5 font-medium">{item.fullName}</td>
                      <td className="px-3 py-2.5 text-amber-800" colSpan={9 + Number(showPf) + Number(showEsi) + Number(showPt)}>
                        Payroll on hold · {item.attendanceBreakdown?.unresolvedDays ?? 0} unresolved days
                      </td>
                    </tr>
                  );
                  const { pfRate, esiRate } = getRates(item);
                  return (
                    <tr key={item.id} className="hover:bg-stone-50 transition-colors">
                      <td className="px-3 py-2.5 font-medium text-stone-900">
                        <div>{item.fullName}</div>
                        <div className="font-mono text-[10px] text-stone-500">{item.employeeCode}</div>
                        {Boolean(item.pendingOvertimeCount) && <div className="text-[10px] text-amber-800">Overtime needs review</div>}
                      </td>
                      <td className="px-3 py-2.5 text-stone-600">{item.department || "—"}</td>
                      <td className="px-3 py-2.5 text-right font-medium text-stone-800">
                        {formatInr(item.monthlyGrossPaise)}
                      </td>
                      <td className="px-3 py-2.5 text-center font-medium">
                        <span className={item.payableDays < item.calendarDays ? "text-amber-700" : "text-emerald-700"}>
                          {item.payableDays}
                        </span>{" "}
                        / <span className="text-stone-400">{item.calendarDays}</span>
                        {item.attendanceCompletionStatus === "INCOMPLETE" && (
                          <span className="block text-[10px] font-semibold text-amber-700 mt-0.5">
                            Attendance Incomplete
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center text-stone-700">{item.presentDays}</td>
                      <td className="px-3 py-2.5 text-center text-stone-700">{item.paidLeaveDays}</td>
                      <td className="px-3 py-2.5 text-center">
                        {item.unpaidLeaveDays > 0 ? (
                          <span className="font-semibold text-red-600">
                            {item.unpaidLeaveDays}
                          </span>
                        ) : (
                          <span className="text-stone-400">0</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium text-stone-900">
                        {formatInr(item.earnedGrossPaise)}
                      </td>
                      {showPf && (
                        <td className="px-3 py-2.5 text-right">
                          {item.pfMode === "NOT_APPLICABLE" ? (
                            <span className="text-stone-400">N/A</span>
                          ) : item.pfMode === "FIXED" ? (
                            <div>
                              <span className="font-medium text-stone-800">{formatInr(item.employeePfPaise)}</span>
                              <span className="block text-[10px] font-semibold text-purple-700">Fixed PF</span>
                            </div>
                          ) : (
                            <div>
                              <span className="font-medium text-stone-800">{formatInr(item.employeePfPaise)}</span>
                              <span className="block text-[10px] font-semibold text-blue-700">{pfRate}%</span>
                            </div>
                          )}
                        </td>
                      )}
                      {showEsi && (
                        <td className="px-3 py-2.5 text-right">
                          {!item.esiApplicable || item.employeeEsiPaise === 0 ? (
                            <span className="text-stone-400">N/A</span>
                          ) : (
                            <div>
                              <span className="font-medium text-stone-800">{formatInr(item.employeeEsiPaise)}</span>
                              <span className="block text-[10px] font-semibold text-emerald-700">{esiRate}%</span>
                            </div>
                          )}
                        </td>
                      )}
                      {showPt && (
                        <td className="px-3 py-2.5 text-right text-stone-700">
                          {formatInr(item.professionalTaxPaise)}
                        </td>
                      )}
                      <td className="px-3 py-2.5 text-right text-stone-700">
                        {formatInr(
                          item.advanceRecoveryPaise + item.otherDeductionsPaise,
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-bold text-stone-900 bg-stone-50/50">
                        {formatInr(item.netPayablePaise)}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setSelectedBreakdown(item)}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-200 transition"
                            title="View detailed calculation breakdown"
                          >
                            <Eye size={13} /> Breakdown
                          </button>
                          {canProcess && !isLocked && (
                            <button
                              type="button"
                              onClick={() => openAttendanceModal(item)}
                              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 transition"
                              title="Adjust attendance for this employee"
                            >
                              <Calendar size={13} /> Attendance
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Attendance Adjustment Modal */}
      {attendanceModalEmp && (
        <Dialog
          open={Boolean(attendanceModalEmp)}
          title={`Adjust Attendance: ${attendanceModalEmp.fullName} (${MONTH_NAMES[selectedMonth - 1]} ${selectedYear})`}
          onClose={() => setAttendanceModalEmp(null)}
        >
          <form onSubmit={handleSaveAttendance} className="space-y-4">
            {attError && <ErrorNotice message={attError} />}

            <div className="rounded border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600">
              <div className="flex items-center justify-between">
                <span>Days in this month: <strong>{daysInMonth}</strong></span>
                <span>Configured Daily Rate: <strong>{formatInr(attendanceModalEmp.dailySalaryPaise)}</strong></span>
              </div>
              <p className="mt-1 text-[11px] text-stone-500">
                Paid leaves and holidays do not reduce salary. Only unpaid leave and half-day absences deduct salary proportionally.
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Present Days *
                </label>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max={daysInMonth}
                  required
                  value={attPresentDays}
                  onChange={(e) => setAttPresentDays(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Paid Leave Days
                </label>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max={daysInMonth}
                  value={attPaidLeaveDays}
                  onChange={(e) => setAttPaidLeaveDays(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Unpaid Absence Days
                </label>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max={daysInMonth}
                  className="border-red-300 text-red-700"
                  value={attUnpaidLeaveDays}
                  onChange={(e) => setAttUnpaidLeaveDays(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Half Days
                </label>
                <Input
                  type="number"
                  step="1"
                  min="0"
                  max={daysInMonth}
                  value={attHalfDays}
                  onChange={(e) => setAttHalfDays(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  Company Holidays
                </label>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max={daysInMonth}
                  value={attHolidayDays}
                  onChange={(e) => setAttHolidayDays(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-700 mb-1">
                Attendance Adjustment Note
              </label>
              <Input
                value={attNotes}
                onChange={(e) => setAttNotes(e.target.value)}
                placeholder="Reason for attendance adjustment..."
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="secondary" onClick={() => setAttendanceModalEmp(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={savingAttendance}>
                {savingAttendance ? "Saving..." : "Save & Recalculate"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}

      {/* Detailed Calculation Breakdown Modal */}
      {selectedBreakdown && (
        <Dialog
          open={Boolean(selectedBreakdown)}
          title={`Calculation Breakdown: ${selectedBreakdown.fullName} (${MONTH_NAMES[selectedMonth - 1]} ${selectedYear})`}
          onClose={() => setSelectedBreakdown(null)}
        >
          <div className="space-y-4 text-xs">
            {/* Attendance & Salary Basis */}
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 space-y-2">
              <h4 className="font-bold text-stone-800 uppercase tracking-wider text-[11px]">
                1. Attendance & Proration
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-stone-700">
                <div>Calendar Days: <strong>{selectedBreakdown.calendarDays}</strong></div>
                <div>Present Days: <strong>{selectedBreakdown.presentDays}</strong></div>
                <div>Paid Leaves: <strong>{selectedBreakdown.paidLeaveDays}</strong></div>
                <div>Unpaid Leaves: <strong className="text-red-600">{selectedBreakdown.unpaidLeaveDays}</strong></div>
                <div>Holidays: <strong>{selectedBreakdown.holidayDays}</strong></div>
                <div>Payable Days: <strong className="text-emerald-700">{selectedBreakdown.payableDays}</strong></div>
                <div>Daily Salary Rate: <strong>{formatInr(selectedBreakdown.dailySalaryPaise)}</strong></div>
                <div>Unpaid Deduction: <strong className="text-red-700">-{formatInr(selectedBreakdown.unpaidDeductionPaise)}</strong></div>
              </div>
            </div>

            {["DRAFT", "CALCULATED"].includes(selectedBreakdown.status) &&
              [
                { title: "Late policy deductions for review", unit: "late", reviews: selectedBreakdown.attendanceBreakdown?.latePolicyReviews },
                { title: "Early departure deductions for review", unit: "early", reviews: selectedBreakdown.attendanceBreakdown?.earlyDeparturePolicyReviews },
              ].map(({ title, unit, reviews }) => reviews?.length ? (
                <div key={unit} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-amber-900">
                  <h4 className="font-bold">{title}</h4>
                  <p>These estimates require wage or leave eligibility checks before any deduction.</p>
                  <ul className="space-y-1">
                    {reviews.map((review) => {
                      const amount = estimateLatePolicySalaryRequest(review, selectedBreakdown.dailySalaryPaise);
                      return (
                        <li key={review.date} className="flex flex-wrap justify-between gap-1">
                          <span>{review.date} · {review.policyName} · {review.minutes} min {unit}</span>
                          <span>{(unit === "early" ? earlyDepartureDeductionLabels : lateDeductionLabels)[review.condition.deduction]}
                            {amount !== undefined && ` · ${formatInr(amount)} estimate`}
                            {review.condition.leaveDays !== undefined && ` · ${review.condition.leaveDays} days`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null)}

            {["DRAFT", "CALCULATED"].includes(selectedBreakdown.status) &&
              Boolean(selectedBreakdown.attendanceBreakdown?.attendanceFineReviews?.length) && (
                <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-amber-900">
                  <h4 className="font-bold">Attendance fines for review</h4>
                  <p>Confirm wage or leave eligibility before applying any deduction.</p>
                  <ul className="space-y-1">
                    {selectedBreakdown.attendanceBreakdown?.attendanceFineReviews?.map((fine) => (
                      <li key={`${fine.date}:${fine.reason}`} className="flex flex-wrap justify-between gap-1">
                        <span>{fine.date} · {attendanceFineReasonLabels[fine.reason]}{fine.minutes > 0 && ` · ${fine.minutes} min`}{fine.note && ` · ${fine.note}`}</span>
                        <span>{(fine.reason === "EARLY_DEPARTURE" ? earlyDepartureDeductionLabels : lateDeductionLabels)[fine.deduction]}
                          {fine.fixedAmountPaise && ` · ${formatInr(fine.fixedAmountPaise)} proposed`}
                          {fine.leaveDays && ` · ${fine.leaveDays} days`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            {/* Earnings Breakdown */}
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 space-y-2">
              <h4 className="font-bold text-stone-800 uppercase tracking-wider text-[11px]">
                2. Salary Earnings
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-stone-700">
                <div>Monthly Gross: <strong>{formatInr(selectedBreakdown.monthlyGrossPaise)}</strong></div>
                <div>Basic Salary: <strong>{formatInr(selectedBreakdown.basicPaise)}</strong></div>
                <div>DA: <strong>{formatInr(selectedBreakdown.daPaise)}</strong></div>
                <div>HRA: <strong>{formatInr(selectedBreakdown.hraPaise)}</strong></div>
                <div>Allowances: <strong>{formatInr(selectedBreakdown.otherAllowancesPaise)}</strong></div>
                <div className="font-semibold text-emerald-800 bg-emerald-50 p-1.5 rounded">
                  Earned Gross: <strong>{formatInr(selectedBreakdown.earnedGrossPaise)}</strong>
                </div>
              </div>
            </div>

            {/* Deductions Breakdown */}
            <div className="rounded-lg border border-stone-200 bg-stone-50 p-3.5 space-y-2">
              <h4 className="font-bold text-stone-800 uppercase tracking-wider text-[11px]">
                3. Employee Statutory & Other Deductions
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-stone-700">
                {showPf && (
                  <div>
                    <span className="text-stone-600">
                      PF Employee{" "}
                      {selectedBreakdown.pfMode === "NOT_APPLICABLE"
                        ? "(N/A)"
                        : selectedBreakdown.pfMode === "FIXED"
                          ? "(Fixed)"
                          : `(${breakdownRates.pfRate}%)`}
                      :{" "}
                    </span>
                    <strong className="text-stone-900">
                      {selectedBreakdown.pfMode === "NOT_APPLICABLE"
                        ? "N/A"
                        : formatInr(selectedBreakdown.employeePfPaise)}
                    </strong>
                    <span className="block text-[10px] text-stone-400">
                      Mode:{" "}
                      {selectedBreakdown.pfMode === "NOT_APPLICABLE"
                        ? "Not Applicable"
                        : selectedBreakdown.pfMode === "FIXED"
                          ? "Fixed PF"
                          : `Statutory (${breakdownRates.pfRate}%)`}
                    </span>
                  </div>
                )}
                {showEsi && (
                  <div>
                    <span className="text-stone-600">
                      ESI Employee{" "}
                      {!selectedBreakdown.esiApplicable || selectedBreakdown.employeeEsiPaise === 0
                        ? "(N/A)"
                        : `(${breakdownRates.esiRate}%)`}
                      :{" "}
                    </span>
                    <strong className="text-stone-900">
                      {!selectedBreakdown.esiApplicable || selectedBreakdown.employeeEsiPaise === 0
                        ? "N/A"
                        : formatInr(selectedBreakdown.employeeEsiPaise)}
                    </strong>
                    <span className="block text-[10px] text-stone-400">
                      Status:{" "}
                      {!selectedBreakdown.esiApplicable || selectedBreakdown.employeeEsiPaise === 0
                        ? "Not Applicable"
                        : `Statutory (${breakdownRates.esiRate}%)`}
                    </span>
                  </div>
                )}
                {showPt && (
                  <div>
                    Professional Tax (PT):{" "}
                    <strong className="text-stone-900">
                      {formatInr(selectedBreakdown.professionalTaxPaise)}
                    </strong>
                  </div>
                )}
                <div>
                  Advance Recovery:{" "}
                  <strong className="text-stone-900">
                    {formatInr(selectedBreakdown.advanceRecoveryPaise)}
                  </strong>
                </div>
                <div>
                  Other Deductions:{" "}
                  <strong className="text-stone-900">
                    {formatInr(selectedBreakdown.otherDeductionsPaise)}
                  </strong>
                </div>
                <div className="font-semibold text-red-800 bg-red-50 p-1.5 rounded">
                  Total Deductions: <strong>{formatInr(selectedBreakdown.totalDeductionsPaise)}</strong>
                </div>
              </div>
            </div>

            {/* Employer Contributions Note */}
            {(showPf || showEsi) && (
              <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 text-stone-700">
                <h5 className="font-bold text-blue-900 text-[11px] mb-1">
                  Employer Statutory Contributions (Not deducted from employee take-home)
                </h5>
                <div className="flex items-center gap-4 text-xs text-blue-800">
                  {showPf && (
                    <span>
                      Employer PF{" "}
                      {selectedBreakdown.pfMode === "NOT_APPLICABLE"
                        ? "(N/A)"
                        : selectedBreakdown.pfMode === "FIXED"
                          ? "(Fixed)"
                          : `(${breakdownRates.pfEmployerRate}%)`}
                      :{" "}
                      <strong>
                        {selectedBreakdown.pfMode === "NOT_APPLICABLE"
                          ? "N/A"
                          : formatInr(selectedBreakdown.employerPfPaise)}
                      </strong>
                    </span>
                  )}
                  {showEsi && (
                    <span>
                      Employer ESI{" "}
                      {!selectedBreakdown.esiApplicable
                        ? "(N/A)"
                        : `(${breakdownRates.esiEmployerRate}%)`}
                      :{" "}
                      <strong>
                        {!selectedBreakdown.esiApplicable
                          ? "N/A"
                          : formatInr(selectedBreakdown.employerEsiPaise)}
                      </strong>
                    </span>
                  )}
                </div>
              </div>
            )}

            {Boolean(selectedBreakdown.overtimeAmountPaise || selectedBreakdown.pendingOvertimeCount) && (
              <div className="space-y-1 rounded-lg border border-stone-200 p-3 text-xs text-stone-700">
                <div className="font-semibold">Overtime earnings {formatInr(selectedBreakdown.overtimeAmountPaise ?? 0)}</div>
                {selectedBreakdown.automatedOvertime?.lines.filter((line) => line.approvedMinutes > 0).map((line, index) => (
                  <div key={`${line.dayType}-${index}`}>
                    {overtimeDayLabels[line.dayType]} · {line.approvedMinutes} min · {formatInr(line.hourlyRatePaise)}/hr · {formatInr(line.earningsPaise)}
                  </div>
                ))}
                {Boolean(selectedBreakdown.pendingOvertimeCount) && <div className="text-amber-800">
                  {selectedBreakdown.pendingOvertimeCount} overtime records need review. Confirm attendance approval and the statutory wage basis in Payroll Settings.
                </div>}
              </div>
            )}

            {/* Net Take-Home */}
            <div className="rounded-lg border border-stone-900 bg-stone-900 text-white p-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-stone-300">Net Payable Take-Home Salary</p>
                <p className="text-xs text-stone-400 font-mono">
                  Earnings ({formatInr(selectedBreakdown.earnedGrossPaise + (selectedBreakdown.overtimeAmountPaise ?? 0))}) − Total Deductions ({formatInr(selectedBreakdown.totalDeductionsPaise)})
                </p>
              </div>
              <div className="text-xl font-bold">{formatInr(selectedBreakdown.netPayablePaise)}</div>
            </div>

            <div className="flex justify-end pt-2">
              <Button type="button" variant="secondary" onClick={() => setSelectedBreakdown(null)}>
                Close
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

