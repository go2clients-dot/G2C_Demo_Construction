import { ChevronLeft, ChevronRight, Eye, FileText, Lock, ReceiptText, Search, Wallet } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { formatCurrencyInr, getKolkataTodayIso, type BusinessPayrollAttendance, type BusinessPayrollEmployee } from "@tavattam/shared";
import { useAuth } from "../../auth";
import { AutomatedAttendancePeriod, attendanceStatusLabel } from "../../components/attendance/AutomatedAttendanceLog";
import { BusinessEmployeeAttendanceDialog } from "../../components/attendance/BusinessEmployeeAttendanceDialog";
import { BusinessEmployeeSalaryPanel } from "../../components/attendance/BusinessEmployeeSalaryPanel";
import { BalanceCard } from "../../components/attendance/ManualEmployeeSalaryPanels";
import { Button, Card, EmptyState, ErrorNotice, Input } from "../../components/ui";
import { api } from "../../lib/api";
import { formatCalendarMonthYear, formatRangeDisplayDate, parseIsoYearMonth, shiftCalendarMonth } from "../../lib/dates";
import { BusinessPayrollPayslip } from "./BusinessPayrollPayslip";
import { BusinessPayrollBulkPayment, bulkPaymentStorageKey, maxBulkSalaryEmployees, type BulkSalaryEmployee } from "./BusinessPayrollBulkPayment";

const tabs = ["Payroll Summary", "Attendance", "Payment", "Salary Statement"] as const;
type Tab = (typeof tabs)[number];
type Dashboard = { employees: BusinessPayrollEmployee[]; canPay: boolean; companyWalletAvailablePaise: number | null; canIssuePayslips: boolean };
type Eligibility = { payablePaise: number; error?: string };
type PayrollDetails = {
  monthEarnings: { regularPaise: number; overtimePaise: number };
  outstandingAdvancePaise: number;
  payroll: { status: string; deductionsPaise: number } | null;
  statement: { openingPaise: number; closingPaise: number; salaryPaidPaise: number; recoveredPaise: number; earnedPaise: number };
  days: BusinessPayrollAttendance[];
  reconciliation: { period: string; reason: string }[];
  blockedDates: string[];
  statutoryWageBlockedDates?: string[];
};
const money = formatCurrencyInr;
const statuses = { PAID: "Paid", PARTIALLY_PAID: "Partially Paid", UNPAID: "Unpaid" } as const;
const actions = [
  { tab: "Payment", label: "Payment", icon: Wallet },
  { tab: "Salary Statement", label: "Salary Statement", icon: FileText },
  { tab: "Payroll Summary", label: "Payroll Summary", icon: Eye },
] as const;
const actionStyle = "grid size-8 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-blue-700 hover:border-blue-300 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600";

function moveMonth(period: string, direction: number) {
  const { year, month } = parseIsoYearMonth(period + "-01");
  const next = shiftCalendarMonth(year, month, direction);
  return `${next.year}-${String(next.month + 1).padStart(2, "0")}`;
}

export function BusinessPayrollPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const today = getKolkataTodayIso();
  const currentMonth = today.slice(0, 7);
  const [period, setPeriod] = useState(() => {
    const requested = params.get("period") ?? "";
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) && requested >= "2000-01" && requested <= currentMonth ? requested : currentMonth;
  });
  const [result, setResult] = useState<{ period: string; data: Dashboard }>();
  const [failure, setFailure] = useState<{ period: string; message: string }>();
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [status, setStatus] = useState("");
  const [popup, setPopup] = useState<{ employee: BusinessPayrollEmployee; tab: Tab; period: string }>();
  const [openedFromLink, setOpenedFromLink] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [eligibility, setEligibility] = useState<{ data: Dashboard; quotes: Record<string, Eligibility> }>();
  const [bulkEmployees, setBulkEmployees] = useState<BulkSalaryEmployee[]>();
  const [savedBatch, setSavedBatch] = useState(false);
  const data = result?.period === period ? result.data : undefined;
  const error = failure?.period === period ? failure.message : "";
  const employees = data?.employees ?? [];
  const { year, month } = parseIsoYearMonth(period + "-01");

  useEffect(() => {
    const controller = new AbortController();
    api<Dashboard>(`/employee-salary/dashboard?month=${period}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setResult({ period, data }); setFailure(undefined); } })
      .catch((cause: Error) => { if (!controller.signal.aborted) setFailure({ period, message: cause.message }); });
    return () => controller.abort();
  }, [period, refresh]);

  useEffect(() => {
    const reload = () => setRefresh(value => value + 1);
    window.addEventListener("tavattam:employee-salary-settled", reload);
    window.addEventListener("tavattam:attendance-updated", reload);
    return () => {
      window.removeEventListener("tavattam:employee-salary-settled", reload);
      window.removeEventListener("tavattam:attendance-updated", reload);
    };
  }, []);

  useEffect(() => {
    const employeeId = params.get("employeeId");
    if (!employeeId || !data || openedFromLink) return;
    const employee = data.employees.find(item => item.id === employeeId);
    if (employee) setPopup({ employee, period, tab: params.get("detail") === "statement" ? "Salary Statement" :
      params.has("disbursement") ? "Payment" : "Payroll Summary" });
    setOpenedFromLink(true);
  }, [data, openedFromLink, params, period]);

  useEffect(() => {
    if (!data?.canPay) return;
    const candidates = data.employees.filter(row => row.balancePaise > 0);
    const controller = new AbortController();
    async function loadQuotes() {
      const entries: [string, Eligibility][] = [];
      for (let offset = 0; offset < candidates.length && !controller.signal.aborted; offset += 8) {
        entries.push(...await Promise.all(candidates.slice(offset, offset + 8).map(async row => {
          try {
            const quote = await api<Eligibility>(`/employee-salary/${encodeURIComponent(row.id)}/quote?date=${today}`,
              { signal: controller.signal });
            return [row.id, quote] as [string, Eligibility];
          } catch (cause) {
            return [row.id, { payablePaise: 0, error: cause instanceof Error ? cause.message : "Could not verify eligibility." }] as [string, Eligibility];
          }
        })));
      }
      if (!controller.signal.aborted && data) {
        const quotes = Object.fromEntries(entries);
        setEligibility({ data, quotes });
        setSelected(current => current.filter(id => (quotes[id]?.payablePaise ?? 0) > 0));
      }
    }
    void loadQuotes();
    return () => controller.abort();
  }, [data, today]);

  useEffect(() => {
    if (!user) return;
    const key = bulkPaymentStorageKey(user.id);
    const check = () => {
      try { setSavedBatch(Boolean(localStorage.getItem(key))); }
      catch { setSavedBatch(false); }
    };
    check();
    window.addEventListener("storage", check);
    return () => window.removeEventListener("storage", check);
  }, [user]);

  const departments = [...new Map(employees.map(row => [row.departmentId ?? "unassigned", row.department ?? "Unassigned"])).entries()]
    .sort((a, b) => a[1].localeCompare(b[1]));
  const keyword = search.trim().toLocaleLowerCase();
  const filtered = employees.filter(row =>
    (!department || (row.departmentId ?? "unassigned") === department) &&
    (!status || row.status === status) &&
    (!keyword || [row.name, row.code, row.designation, row.department].some(value => value?.toLocaleLowerCase().includes(keyword))));
  const total = (field: "earnedPaise" | "paidPaise" | "balancePaise" | "outstandingAdvancePaise") =>
    employees.reduce((sum, row) => sum + row[field], 0);

  const quotes = eligibility?.data === data ? eligibility?.quotes : undefined;
  const eligibleVisible = filtered.filter(row => (quotes?.[row.id]?.payablePaise ?? 0) > 0);
  const picked = new Set(selected);
  const selectedEmployees = employees.flatMap(row => {
    const payablePaise = quotes?.[row.id]?.payablePaise ?? 0;
    return picked.has(row.id) && payablePaise > 0 ? [{ id: row.id, name: row.name, payablePaise }] : [];
  });
  const selectedTotal = selectedEmployees.reduce((sum, row) => sum + row.payablePaise, 0);
  const checkedCount = eligibleVisible.filter(row => picked.has(row.id)).length;
  const allVisibleChecked = eligibleVisible.length > 0 && checkedCount === eligibleVisible.length;
  const atLimit = selectedEmployees.length >= maxBulkSalaryEmployees;

  function toggleAll() {
    const visibleIds = new Set(eligibleVisible.map(row => row.id));
    setSelected(current => {
      const outside = current.filter(id => !visibleIds.has(id));
      if (allVisibleChecked || (atLimit && checkedCount > 0)) return outside;
      return [...outside, ...eligibleVisible.map(row => row.id)].slice(0, maxBulkSalaryEmployees);
    });
  }

  function selectPeriod(next: string) {
    setSelected([]);
    setPeriod(next);
  }

  function refreshAfterBulk() {
    window.dispatchEvent(new Event("tavattam:balance-updated"));
    window.dispatchEvent(new Event("tavattam:employee-salary-settled"));
  }

  return <div className="space-y-4">
    <h1 className="text-2xl font-bold text-slate-900">Payroll</h1>
    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {([
        ["Total Earned Salary", "earnedPaise"], ["Salary Paid", "paidPaise"],
        ["Outstanding Salary", "balancePaise"], ["Outstanding Advances", "outstandingAdvancePaise"],
      ] as const).map(([label, field]) => data ? <BalanceCard key={label} label={label} amount={total(field)} /> :
        <Card key={label} className="px-3 py-2.5"><dt className="text-xs text-slate-600">{label}</dt><dd className="mt-1 font-semibold">—</dd></Card>)}
    </dl>
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-blue-50/50 p-3">
        <div className="flex items-center gap-1" aria-label="Salary month controls">
          <Button type="button" variant="secondary" className="size-9 px-0" aria-label="Previous salary month"
            disabled={period <= "2000-01"} onClick={() => selectPeriod(moveMonth(period, -1))}><ChevronLeft size={16} aria-hidden /></Button>
          <Input type="month" aria-label="Salary month" className="h-9 min-w-0 w-auto"
            value={period} min="2000-01" max={currentMonth} onChange={event => {
              const value = event.target.value;
              if (value >= "2000-01" && value <= currentMonth) selectPeriod(value);
            }} />
          <Button type="button" variant="secondary" className="size-9 px-0" aria-label="Next salary month"
            disabled={period >= currentMonth} onClick={() => selectPeriod(moveMonth(period, 1))}><ChevronRight size={16} aria-hidden /></Button>
        </div>
        <label className="relative min-w-[10rem] flex-1 sm:max-w-xs">
          <Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <Input type="search" aria-label="Search employees" placeholder="Search employees" className="h-9 pl-9"
            value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <select aria-label="Department" value={department} onChange={event => setDepartment(event.target.value)} className="field h-9 w-auto">
          <option value="">All departments</option>
          {departments.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label="Payment status" value={status} onChange={event => setStatus(event.target.value)} className="field h-9 w-auto">
          <option value="">All payment statuses</option>
          {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {error && <div className="flex flex-wrap items-center gap-3 p-3"><ErrorNotice message={error} />
        <Button variant="secondary" onClick={() => { setFailure(undefined); setRefresh(value => value + 1); }}>Retry</Button></div>}
      {!data && !error && <p role="status" className="p-4 text-sm text-slate-600">Loading payroll…</p>}
      {data && <>
        {data.canPay && (selectedEmployees.length > 0 || savedBatch) && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-blue-50/70 px-3 py-2">
          {selectedEmployees.length > 0 && <p aria-live="polite" className="text-sm text-slate-700">
            <strong>{selectedEmployees.length} selected</strong> · {money(selectedTotal)} outstanding salary
          </p>}
          <Button type="button" className="ml-auto h-8" onClick={() => setBulkEmployees(selectedEmployees)}>
            {savedBatch ? "Resume Bulk Payment" : "Bulk Payment"}
          </Button>
        </div>}
        <p className="px-3 py-2 text-xs text-slate-600">
          Earned and paid in {formatCalendarMonthYear(year, month)}. Balances include amounts carried from earlier months.
        </p>
        {data.canPay && atLimit && <p className="px-3 pb-2 text-xs text-slate-600">A bulk payment can include up to {maxBulkSalaryEmployees} employees.</p>}
        {data.canPay && quotes && Object.values(quotes).some(quote => quote.error) &&
          <p className="px-3 pb-2 text-xs text-amber-800">Some salary balances could not be verified. Hover over an unavailable selection for details.</p>}
        {filtered.length === 0 ? <EmptyState title={employees.length ? "No employees match these filters" : "No payroll records for this month"} /> :
          <div className="overflow-x-auto">
            <table aria-label="Employee payroll" className="w-full min-w-[42rem] text-left text-sm">
              <thead className="border-y border-slate-200 bg-blue-50/60 text-xs text-slate-700">
                <tr>{data.canPay && <th scope="col" className="w-10 px-3 py-2.5">
                  <input type="checkbox" aria-label="Select all eligible employees" title="Select all eligible employees in the filtered table"
                    checked={allVisibleChecked} disabled={!eligibleVisible.length || (atLimit && checkedCount === 0)}
                    ref={node => { if (node) node.indeterminate = checkedCount > 0 && !allVisibleChecked; }}
                    onChange={toggleAll} className="size-4 accent-blue-600" />
                </th>}{["Employee", "Monthly Salary", "Earned Salary", "Paid", "Balance", "Actions"].map((title, index) =>
                  <th key={title} scope="col" className={`whitespace-nowrap px-3 py-2.5 font-semibold ${index > 0 && index < 5 ? "text-right" : ""}`}>{title}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map(row => <tr key={row.id} className="hover:bg-blue-50/40">
                  {data.canPay && <td className="px-3 py-2">
                    <input type="checkbox" aria-label={`Select ${row.name}`} title={quotes?.[row.id]?.error ??
                      (!quotes && row.balancePaise > 0 ? "Checking salary eligibility" : undefined)}
                      checked={picked.has(row.id) && (quotes?.[row.id]?.payablePaise ?? 0) > 0}
                      disabled={(quotes?.[row.id]?.payablePaise ?? 0) <= 0 || (atLimit && !picked.has(row.id))}
                      onChange={event => {
                        const checked = event.target.checked;
                        setSelected(current => checked ? [...current, row.id].slice(0, maxBulkSalaryEmployees) : current.filter(id => id !== row.id));
                      }} className="size-4 accent-blue-600" />
                  </td>}
                  <th scope="row" className="px-3 py-2 font-normal">
                    <div className="font-semibold text-slate-900">{row.name}</div>
                    <div className="text-xs text-slate-500">{[row.designation, row.department].filter(Boolean).join(" · ") || row.code}</div>
                  </th>
                  {[row.monthlySalaryPaise, row.earnedPaise, row.paidPaise, row.balancePaise].map((value, index) =>
                    <td key={index} className={`whitespace-nowrap px-3 py-2 text-right tabular-nums ${index === 3 ? "font-semibold" : ""}`}>{money(value)}</td>)}
                  <td className="w-px px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      {actions.map(({ tab, label, icon: Icon }) => <button type="button" key={tab} title={label}
                        aria-label={`${label} for ${row.name}`} className={actionStyle}
                        onClick={() => setPopup({ employee: row, period, tab })}><Icon size={15} aria-hidden /></button>)}
                    </div>
                  </td>
                </tr>)}
              </tbody>
            </table>
          </div>}
      </>}
    </Card>
    {bulkEmployees && user && data?.canPay && <BusinessPayrollBulkPayment
      employees={bulkEmployees} directory={employees} userId={user.id} wallet={data.companyWalletAvailablePaise}
      onClose={() => setBulkEmployees(undefined)} onRecorded={refreshAfterBulk}
      onSavedBatchChange={setSavedBatch} />}
    {popup && user && <PayrollEmployeePopup key={popup.employee.id} {...popup} userId={user.id} canPay={data?.canPay ?? false}
      refresh={refresh} canIssuePayslips={data?.canIssuePayslips ?? false} onClose={() => setPopup(undefined)}
      changeTab={tab => setPopup(current => current && { ...current, tab })}
      changePeriod={period => setPopup(current => current && { ...current, period })} />}
  </div>;
}

function PayrollEmployeePopup({ employee, period, tab, userId, canPay, canIssuePayslips, refresh, onClose, changeTab, changePeriod }: {
  employee: BusinessPayrollEmployee; period: string; tab: Tab; userId: string; canPay: boolean; canIssuePayslips: boolean; refresh: number;
  onClose: () => void; changeTab: (tab: Tab) => void; changePeriod: (period: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ period: string; data: PayrollDetails }>();
  const [error, setError] = useState("");
  const [selectedDay, setSelectedDay] = useState("");
  const [payslipOpen, setPayslipOpen] = useState(false);
  const [paymentVisited, setPaymentVisited] = useState(tab === "Payment");
  const data = result?.period === period ? result.data : undefined;
  const { year, month } = parseIsoYearMonth(period + "-01");
  const attendanceDate = selectedDay.startsWith(period + "-") ? selectedDay : "";
  const day = data?.days.find(record => record.date === attendanceDate);
  const finalized = !!data?.payroll && ["APPROVED", "PARTIALLY_PAID", "PAID"].includes(data.payroll.status);
  useEffect(() => {
    if (tab !== "Payroll Summary" && tab !== "Attendance") return;
    const controller = new AbortController();
    setError("");
    api<PayrollDetails>(`/employee-salary/${encodeURIComponent(employee.id)}/summary?month=${period}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ period, data }); })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [employee.id, period, refresh, tab]);

  useEffect(() => { if (tab === "Payment") setPaymentVisited(true); }, [tab]);

  return <BusinessEmployeeAttendanceDialog employee={employee} availableTabs={tabs} tab={tab} onTabChange={changeTab}
    busy={busy} onClose={onClose}>
    {(tab === "Payroll Summary" || tab === "Attendance") && (error ? <ErrorNotice message={error} /> :
      !data ? <p role="status" className="text-sm text-slate-600">Loading {tab === "Attendance" ? "attendance" : "payroll summary"}…</p> :
        tab === "Payroll Summary" ? <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Previous payroll summary month"
                disabled={busy || period <= "2000-01"} onClick={() => changePeriod(moveMonth(period, -1))}><ChevronLeft size={16} /></Button>
              <h3 className="text-sm font-semibold">{formatCalendarMonthYear(year, month)}</h3>
              <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Next payroll summary month"
                disabled={busy || period >= getKolkataTodayIso().slice(0, 7)} onClick={() => changePeriod(moveMonth(period, 1))}><ChevronRight size={16} /></Button>
            </div>
            <Button type="button" variant="secondary" className="h-8" aria-expanded={payslipOpen} disabled={busy}
              onClick={() => setPayslipOpen(open => !open)}><ReceiptText size={15} aria-hidden />Payslip</Button>
          </div>
          {payslipOpen && <BusinessPayrollPayslip key={`${period}/${refresh}`} employeeId={employee.id} period={period}
            canIssue={canIssuePayslips} onBusy={setBusy} />}
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <BalanceCard label="Regular earnings" amount={data.monthEarnings.regularPaise} />
            <BalanceCard label="Overtime" amount={data.monthEarnings.overtimePaise} />
            <BalanceCard label="Net earnings" amount={data.statement.earnedPaise} />
            {finalized ? <BalanceCard label="Recorded deductions" amount={data.payroll?.deductionsPaise ?? 0} /> : <>
              <BalanceCard label="Fines" amount={data.days.reduce((sum, row) => sum + row.fine, 0)} />
              <BalanceCard label="Other deductions" amount={data.days.reduce((sum, row) => sum + row.deductions, 0)} />
            </>}
            <BalanceCard label="Opening balance" amount={data.statement.openingPaise} />
            <BalanceCard label="Salary paid" amount={data.statement.salaryPaidPaise} />
            <BalanceCard label="Outstanding salary" amount={data.statement.closingPaise} />
            <BalanceCard label="Outstanding advances" amount={data.outstandingAdvancePaise} />
            <BalanceCard label="Advance recovery" amount={data.statement.recoveredPaise} />
          </dl>
          <dl className="grid grid-cols-3 gap-2 rounded-lg bg-blue-50 p-3 text-xs text-slate-700">
            <div><dt>Attendance dates</dt><dd className="mt-1 font-semibold">{data.days.filter(row => row.status).length}</dd></div>
            <div><dt>Paid leave days</dt><dd className="mt-1 font-semibold">{data.days.reduce((sum, row) => sum + row.paidLeave, 0)}</dd></div>
            <div><dt>Unpaid leave days</dt><dd className="mt-1 font-semibold">{data.days.reduce((sum, row) => sum + row.unpaidLeave, 0)}</dd></div>
          </dl>
          {!!data.statutoryWageBlockedDates?.length && <p className="text-sm text-amber-800">
            Configure the statutory ordinary hourly wage in Payroll Settings for {data.statutoryWageBlockedDates.map(formatRangeDisplayDate).join(", ")}.
          </p>}
          {data.blockedDates.some(date => !data.statutoryWageBlockedDates?.includes(date)) && <p className="text-sm text-amber-800">
            Attendance or overtime still needs review for {data.blockedDates.filter(date => !data.statutoryWageBlockedDates?.includes(date)).map(formatRangeDisplayDate).join(", ")}.
          </p>}
          {data.reconciliation.some(flag => flag.reason !== "FINALIZED_BUSINESS_PERIOD") &&
            <p className="text-sm text-amber-800">This period has earlier salary records that require reconciliation.</p>}
        </div> : <div className="space-y-3">
          <AutomatedAttendancePeriod key={period} embedded employeeId={employee.id} name={employee.name} period={period}
            payrollCalendar={{ days: data.days, finalized }} onLog={setSelectedDay}
            onPeriodChange={value => { setSelectedDay(""); changePeriod(value); }} onClose={onClose} onSaved={() => {}} />
          {attendanceDate && <section aria-label="Attendance day details" className="rounded-lg border border-slate-200 p-3 text-sm">
            <h3 className="font-semibold">{formatRangeDisplayDate(attendanceDate)}</h3>
            {day ? <>
              <p className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                {day.source === "STANDARD" ? "Standard" : "Business"} · {day.status ? attendanceStatusLabel(day.status) : "No attendance status"}
                {day.settled && <span className="inline-flex items-center gap-1"><Lock size={12} /> Salary settled</span>}
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <BalanceCard label="Regular earnings" amount={day.regular} />
                <BalanceCard label="Overtime" amount={day.overtime} />
                <BalanceCard label="Fines" amount={day.fine} />
                <BalanceCard label="Other deductions" amount={day.deductions} />
              </dl>
              {(day.paidLeave > 0 || day.unpaidLeave > 0) && <p className="mt-2 text-xs text-slate-600">{day.paidLeave} paid leave · {day.unpaidLeave} unpaid leave</p>}
            </> : <p className="mt-1 text-slate-600">No payroll attendance record for this date.</p>}
          </section>}
        </div>)}
    {canPay && paymentVisited && <div hidden={tab !== "Payment"}>
      <BusinessEmployeeSalaryPanel employee={employee} mode="payment" userId={userId} period={period}
        onPeriodChange={changePeriod} attendanceRevision={refresh} onBusy={setBusy} onClose={onClose}
        onViewStatement={value => { changePeriod(value); changeTab("Salary Statement"); }} />
    </div>}
    {tab === "Payment" && !canPay && <p className="text-sm text-slate-600">Salary payments require Company Wallet payment access.</p>}
    {tab === "Salary Statement" && <BusinessEmployeeSalaryPanel employee={employee} mode="statement" userId={userId} period={period}
      onPeriodChange={changePeriod} attendanceRevision={refresh} onBusy={setBusy} onClose={onClose} />}
  </BusinessEmployeeAttendanceDialog>;
}
