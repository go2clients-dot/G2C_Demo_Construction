import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatInr, type MySalaryRecord, type PayrollPayslip } from "@tavattam/shared";
import { API_URL, api } from "../../lib/api";
import { buildCalendarMonthGrid, formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth, shiftIsoDate } from "../../lib/dates";
import { ErrorNotice, Input } from "../ui";
import { MonthlyPayslipDocument } from "../../pages/payroll/MonthlyPayslipDocument";
import { paymentStatusLabels } from "../../pages/payroll/PayrollPayslipDetails";
import { attendanceStatusLabel } from "./AutomatedAttendanceLog";
import { BusinessEmployeeAttendanceDialog } from "./BusinessEmployeeAttendanceDialog";
import { EmployeeCalendarDetails, type EmployeeCalendarDetailsData } from "./EmployeeCalendarDetails";
import type { ManualSalaryStatement } from "./ManualEmployeePaymentForm";
import { BalanceCard, Statement } from "./ManualEmployeeSalaryPanels";

const tabs = ["Attendance Log", "Attendance", "Salary", "Salary Statement"] as const;
const timeFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

export function attendancePunchTime(value?: string | null) {
  if (!value) return "—";
  const date = new Date(/[zZ]$|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isNaN(date.getTime()) ? "—" : timeFormat.format(date);
}

export function attendanceHours(minutes?: number | null) {
  if (minutes == null) return "—";
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

type PersonalRecord = EmployeeCalendarDetailsData & {
  id: string;
  attendanceDate: string;
  status: string;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  checkInAddress?: string | null;
  checkOutAddress?: string | null;
  hasCheckInPhoto?: boolean;
  hasCheckOutPhoto?: boolean;
  totalWorkingMinutes?: number | null;
};

function usePersonalDetails<T>(url: string | null) {
  const [result, setResult] = useState<{ url: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    let active = true;
    void api<T>(url).then((data) => {
      if (active) setResult({ url, data });
    }).catch((error: unknown) => {
      if (active) setResult({ url, error: error instanceof Error ? error.message : "Unable to load your records." });
    });
    return () => { active = false; };
  }, [url]);
  return { data: result?.url === url ? result.data : undefined, error: result?.url === url ? result.error : undefined,
    pending: Boolean(url && result?.url !== url) };
}

export function MyAttendanceDetails({ employee, today, payrollEnabled, onClose }: {
  employee: { name: string; designation?: string | null; department?: string | null };
  today: string;
  payrollEnabled: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Attendance");
  const [date, setDate] = useState(today);
  const [payrollMonth, setPayrollMonth] = useState(today.slice(0, 7));
  const { year, month } = parseIsoYearMonth(date);
  const historyTab = tab === "Attendance" || tab === "Attendance Log";
  const history = usePersonalDetails<{ history: PersonalRecord[] }>(historyTab ? `/employee-attendance/me?year=${year}&month=${month + 1}` : null);
  const salary = usePersonalDetails<{ items: MySalaryRecord[] }>(tab === "Salary" && payrollEnabled
    ? `/employee/payroll/records?year=${payrollMonth.slice(0, 4)}` : null);
  const salaryRecord = salary.data?.items.find((record) => record.month === Number(payrollMonth.slice(5)));
  const payslip = usePersonalDetails<{ payslip: PayrollPayslip }>(tab === "Salary" && salaryRecord
    ? `/employee/payroll/records/${encodeURIComponent(salaryRecord.id)}/payslip` : null);
  const statement = usePersonalDetails<{ statement: ManualSalaryStatement; outstandingAdvancePaise: number }>(
    tab === "Salary Statement" && payrollEnabled
      ? `/employee/payroll/salary-statement?year=${payrollMonth.slice(0, 4)}&month=${Number(payrollMonth.slice(5))}` : null);
  const finalizedPayslip = payslip.data?.payslip;
  const settlement = finalizedPayslip?.settlement;
  const records = new Map(history.data?.history.map((record) => [record.attendanceDate, record]));
  const record = records.get(date);
  const moveMonth = (direction: number) => {
    const next = shiftCalendarMonth(year, month, direction);
    setDate(`${next.year}-${String(next.month + 1).padStart(2, "0")}-01`);
  };

  return (
    <BusinessEmployeeAttendanceDialog employee={employee} availableTabs={tabs} tab={tab} onTabChange={setTab} busy={false} onClose={onClose}>
      <div className="space-y-4">
        {tab === "Attendance Log" && (
          <>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{formatRangeDisplayDate(date)}</h3>
              <Input aria-label="Attendance log date" type="date" value={date} max={today} className="h-9 w-auto"
                onChange={(event) => { if (event.target.value && event.target.value <= today) setDate(event.target.value); }} />
            </div>
            {history.pending ? <p role="status">Loading attendance…</p> : history.error ? <ErrorNotice message={history.error} /> : record ? (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {([
                    ["Check In", "check-in", record.checkInTime, record.checkInAddress, record.hasCheckInPhoto],
                    ["Check Out", "check-out", record.checkOutTime, record.checkOutAddress, record.hasCheckOutPhoto],
                  ] as const).map(([label, punch, time, address, photo]) => (
                    <section className="space-y-2 rounded-xl border border-slate-200 p-3" key={punch}>
                      <h4 className="text-sm font-semibold">{label}</h4>
                      {photo && <img src={`${API_URL}/api/employee-attendance/records/${encodeURIComponent(record.id)}/${punch}/photo`}
                        alt={`${label} attendance photo`} className="h-36 w-full rounded-lg bg-slate-50 object-contain" />}
                      <p className="text-base font-semibold">{attendancePunchTime(time)}</p>
                      {address && <p className="text-xs text-slate-600">{address}</p>}
                    </section>
                  ))}
                </div>
                <p className="text-sm font-medium">{attendanceStatusLabel(record.status)} · Working hours {attendanceHours(record.totalWorkingMinutes)}</p>
                <EmployeeCalendarDetails details={record} />
              </>
            ) : <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No attendance record for this date.</p>}
          </>
        )}
        {tab === "Attendance" && (
          <>
            <div className="flex items-center justify-between">
              <button type="button" aria-label="Previous month" className="rounded-lg p-2 hover:bg-blue-50" onClick={() => moveMonth(-1)}><ChevronLeft size={18} /></button>
              <h3 className="text-sm font-semibold">{formatCalendarMonthYear(year, month)}</h3>
              <button type="button" aria-label="Next month" className="rounded-lg p-2 hover:bg-blue-50 disabled:opacity-40"
                disabled={date.slice(0, 7) >= today.slice(0, 7)} onClick={() => moveMonth(1)}><ChevronRight size={18} /></button>
            </div>
            {history.pending && <p role="status">Loading attendance…</p>}
            {history.error && <ErrorNotice message={history.error} />}
            <div className="grid grid-cols-7 gap-1 text-center sm:gap-2">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day} className="pb-1 text-xs font-medium text-slate-600">{day}</span>)}
              {buildCalendarMonthGrid(year, month).map((cell) => {
                const entry = records.get(cell.isoDate);
                const status = entry && attendanceStatusLabel(entry.status);
                return cell.inCurrentMonth ? (
                  <button type="button" key={cell.isoDate} disabled={cell.isoDate > today}
                    aria-label={`${formatRangeDisplayDate(cell.isoDate)}${status ? `, ${status}` : ""}`}
                    className={`min-h-11 rounded-lg px-0.5 py-1 text-sm disabled:opacity-40 sm:min-h-14 ${entry ? "bg-blue-50 text-blue-800" : "bg-slate-50 text-slate-700"}`}
                    onClick={() => { setDate(cell.isoDate); setTab("Attendance Log"); }}>
                    <span>{cell.dayOfMonth}</span>{status && <span className="block break-words text-[9px] leading-tight sm:text-xs">{status}</span>}
                  </button>
                ) : <span key={cell.isoDate} />;
              })}
            </div>
          </>
        )}
        {!historyTab && (
          <>
            {payrollEnabled ? (
              <>
                <Input aria-label="Salary month" type="month" value={payrollMonth} max={today.slice(0, 7)} className="h-9 w-auto"
                  onChange={(event) => { if (event.target.value && event.target.value <= today.slice(0, 7)) setPayrollMonth(event.target.value); }} />
                {tab === "Salary Statement" ? (
                  statement.error ? <ErrorNotice message={statement.error} /> : statement.data ? (
                    <>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <BalanceCard label="Outstanding advances" amount={statement.data.outstandingAdvancePaise} />
                      </div>
                      <Statement data={statement.data.statement} period={payrollMonth} />
                    </>
                  ) : <p role="status">Loading salary statement…</p>
                ) : salary.pending ? <p role="status">Loading salary…</p> : salary.error ? <ErrorNotice message={salary.error} /> : !salaryRecord ? (
                  <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">No finalized payslip for this month.</p>
                ) : (
                  <>
                    <dl className="grid gap-2 sm:grid-cols-3">
                      {([
                        ["Net earned salary", finalizedPayslip?.datedBreakdown
                          ? finalizedPayslip.summary.netPayablePaise + finalizedPayslip.deductions.advanceRecoveryPaise
                          : salaryRecord.approvedSalaryPaise],
                        ["Salary paid", settlement?.paidPaise ?? salaryRecord.recordedPaymentsPaise],
                        ["Outstanding salary", settlement?.outstandingPaise ?? salaryRecord.outstandingPaise],
                      ] as const).map(([label, amount]) => <div key={label} className="rounded-xl bg-blue-50 p-3">
                        <dt className="text-xs text-slate-600">{label}</dt><dd className="mt-1 font-semibold">{formatInr(amount)}</dd>
                      </div>)}
                    </dl>
                    <p className="text-sm text-slate-600">{finalizedPayslip?.datedBreakdown && (settlement?.paymentStatus ?? salaryRecord.paymentStatus) === "APPROVED"
                      ? "Finalized · no payment recorded" : paymentStatusLabels[settlement?.paymentStatus ?? salaryRecord.paymentStatus]}</p>
                    {payslip.pending && <p role="status" className="text-sm text-slate-600">Loading payslip…</p>}
                    {payslip.error && <ErrorNotice message={payslip.error} />}
                    {finalizedPayslip && <MonthlyPayslipDocument key={finalizedPayslip.id} payslip={finalizedPayslip} />}
                  </>
                )}
              </>
            ) : <p className="text-sm text-slate-600">Salary records are unavailable.</p>}
          </>
        )}
      </div>
    </BusinessEmployeeAttendanceDialog>
  );
}
