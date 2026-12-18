import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight, CircleCheck, Download, Eye, HandCoins, HardHat, Plus, ReceiptIndianRupee, Search, ShoppingBag, Users, Wallet } from "lucide-react";
import { formatCurrencyInr, getKolkataTodayIso, type EmployeeMoneyWorkspaceResponse } from "@tavattam/shared";
import { useSearchParams } from "react-router-dom";
import { PeriodFilter, type PeriodFilterValue } from "../components/PeriodFilter";
import { RecordExpenseModal } from "../components/RecordExpenseModal";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { Button, Card, Dialog, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatRangeDisplayDate } from "../lib/dates";

const categories = {
  salary: { label: "Employee Salary", icon: Users },
  labour: { label: "Labour Wages", icon: HardHat },
  purchase: { label: "Purchases", icon: ShoppingBag },
  other: { label: "Other Expenses", icon: ReceiptIndianRupee },
};
type Category = keyof typeof categories;
type Amounts = { incurredPaise: number; cashPaise: number; offsetPaise: number; settledPaise: number; outstandingPaise: number };
type Breakdown = Amounts & { key: string; label: string };
type Summary = { totals: Amounts; categories: Breakdown[]; projects: Breakdown[]; paidLabourWagesPaise: number; clientPayments: { totalReceivedPaise: number; balancePaise: number } };
type ExpenseRow = Amounts & {
  id: string; sourceId: string; source: string; date: string; category: Category; typeName: string | null;
  projectName: string; party: string; particulars: string; reference: string | null; recordedBy: string | null; legacy: number;
};
type Details = {
  row: ExpenseRow;
  receipt: string | null;
  settlements: {
    id: string; date: string; cashPaise: number; offsetPaise: number; method: string | null;
    reference: string | null; recordedBy: string | null; receipt: string | null;
  }[];
};
type Options = { projects: { id: string; name: string }[]; types: { id: string; name: string }[]; company: boolean; canExport: boolean; categories: Category[] };
type Records = { rows: ExpenseRow[]; total: number };
const zero = { incurredPaise: 0, cashPaise: 0, offsetPaise: 0, settledPaise: 0, outstandingPaise: 0 };
const base = { category: "", typeId: "", status: "", search: "", preset: "THIS_MONTH" as PeriodFilterValue };
const heading = "border-b border-stone-200 bg-stone-50 text-xs font-semibold text-stone-600";
const amount = "whitespace-nowrap px-3 py-2 text-right tabular-nums";
const money = formatCurrencyInr;
const pageSize = 20;

function endpoint(query: string, view: string, extra: Record<string,string> = {}) {
  const params = new URLSearchParams(query);
  params.set("view",view);
  for (const [key,value] of Object.entries(extra)) params.set(key,value);
  return `/expenses/reporting?${params}`;
}

function useExpenseQuery<T>(path: string | null, revision: number) {
  const [result, setResult] = useState<{path: string; revision: number; data?: T; error?: string}>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<T>(path,{signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setResult({path,revision,data});
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({path,revision,error:error instanceof Error ? error.message : "Could not load expenses."});
    });
    return () => controller.abort();
  },[path,revision]);
  const current = path && result?.path === path && result.revision === revision ? result : undefined;
  return { data: current?.data, error: current?.error, loading: Boolean(path && !current) };
}

function AmountCard({ title, value, icon: Icon, tone, amountTone = "text-[#17243B]", detail, onClick }: {
  title: string; value: number; icon: typeof Wallet; tone: string; amountTone?: string; detail?: ReactNode; onClick?: () => void;
}) {
  const Tag = onClick ? "button" : Card;
  return <Tag {...(onClick ? {type:"button" as const,onClick} : {})}
    className={`flex min-w-0 flex-col gap-2 border border-[#E5EAF2] bg-white p-2.5 text-left shadow-none sm:flex-row-reverse sm:items-start sm:justify-between lg:p-4 ${onClick ? "panel transition-colors hover:border-blue-300 hover:bg-blue-50/25 focus-visible:ring-2 focus-visible:ring-[var(--royal)]" : ""}`}>
    <span className={`flex items-center gap-1 ${onClick ? "justify-between" : ""}`}>
      <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg lg:h-9 lg:w-9 ${tone}`}>
        <Icon size={16} aria-hidden="true" />
      </span>
      {onClick && <ChevronRight size={15} className="shrink-0 text-[#69768B]" aria-hidden="true" />}
    </span>
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="min-h-7 text-[10px] font-semibold leading-tight text-[#69768B] sm:min-h-0 sm:text-xs">{title}</span>
      <span className={`break-words text-sm font-bold tabular-nums lg:text-2xl ${amountTone}`}>{money(value)}</span>
      {detail && <span className="text-[10px] leading-tight text-[#69768B] lg:text-xs">{detail}</span>}
    </span>
  </Tag>;
}

export function ExpensesPage() {
  const [url, setUrl] = useSearchParams();
  const tab = url.get("tab") === "records" ? "records" : "overview";
  const projectId = url.get("projectId") ?? "";
  function selectView(next: typeof tab, nextProjectId = projectId) {
    setUrl(current => {
      const params = new URLSearchParams(current);
      if (next === "records") params.set("tab", next);
      else params.delete("tab");
      if (nextProjectId) params.set("projectId", nextProjectId);
      else params.delete("projectId");
      return params;
    }, { replace: true });
    if (nextProjectId !== projectId) setPage(1);
  }
  const [filters,setFilters] = useState(base);
  const today = getKolkataTodayIso();
  const [range,setRange] = useState({ startDate: today, endDate: today });
  const [page,setPage] = useState(1);
  const [revision,setRevision] = useState(0);
  const [drill,setDrill] = useState<{title: string; category?: Category; projectId?: string}>();
  const [detailId,setDetailId] = useState<string>();
  const [recordOpen,setRecordOpen] = useState(false);
  const [workspace,setWorkspace] = useState<EmployeeMoneyWorkspaceResponse | null>(null);
  const [error,setError] = useState("");
  const [saved,setSaved] = useState(false);
  const [exporting,setExporting] = useState(false);

  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener("tavattam:balance-updated", refresh);
    return () => window.removeEventListener("tavattam:balance-updated", refresh);
  }, []);

  function update(next: Partial<typeof base>) {
    setFilters(current => ({...current,...next}));
    setPage(1);
  }

  const dateQuery = new URLSearchParams({preset:filters.preset, ...(filters.preset === "CUSTOM" ? range : {})});
  const summaryQuery = new URLSearchParams(dateQuery);
  if (projectId) summaryQuery.set("projectId",projectId);
  const recordsQuery = new URLSearchParams(summaryQuery);
  for (const key of ["category","typeId","status","search"] as const) if (filters[key]) recordsQuery.set(key,filters[key]);
  const drillQuery = new URLSearchParams(summaryQuery);
  if (drill?.category) drillQuery.set("category",drill.category);
  if (drill?.projectId) drillQuery.set("projectId",drill.projectId);

  const options = useExpenseQuery<Options>(endpoint("","options"),revision);
  const summary = useExpenseQuery<Summary>(tab === "overview" ? endpoint(summaryQuery.toString(),"summary") : null,revision);
  const records = useExpenseQuery<Records>(tab === "records" ? endpoint(recordsQuery.toString(),"records",{page:String(page),pageSize:String(pageSize)}) : null,revision);
  const breakdown = useExpenseQuery<Breakdown[]>(drill ? endpoint(drillQuery.toString(),"group") : null,revision);
  const details = useExpenseQuery<Details>(detailId ? endpoint(recordsQuery.toString(),"detail",{id:detailId}) : null,revision);
  const totals = summary.data?.totals;
  const projectOptions = [
    {value:"",label:"All Projects / Company"},
    ...(options.data?.company ? [{value:"company",label:"Company Only"}] : []),
    ...(options.data?.projects ?? []).map(project => ({value:project.id,label:project.name})),
  ];
  const categoryOptions = (options.data?.categories ?? []).map(value => ({value,label:categories[value].label}));
  const totalPages = Math.max(1,Math.ceil((records.data?.total ?? 0)/pageSize));
  const displayError = error || options.error || summary.error || records.error;

  function openRecordForm() {
    setError("");
    setSaved(false);
    setRecordOpen(true);
    if (!workspace) void api<EmployeeMoneyWorkspaceResponse>("/employee-money-management/workspace")
      .then(setWorkspace).catch(reason => setError(reason instanceof Error ? reason.message : "Could not load expense options."));
  }

  async function exportExpenses(format: "excel" | "pdf") {
    setError("");
    setExporting(true);
    try {
      const [{exportToExcel,exportToPdf},rows] = await Promise.all([
        import("../lib/export"), api<ExpenseRow[]>(endpoint(recordsQuery.toString(),"export")),
      ]);
      const fields = [
        {header:"Date", key:"date"}, {header:"Category",key:"categoryLabel"},
        {header:"Project / Company",key:"projectName"}, {header:"Particulars",key:"particulars"},
        ...[
          ["Total Amount","incurredPaise"],["Cash Paid","cashPaise"],["Advance Offsets","offsetPaise"],
          ["Settled Amount","settledPaise"],["Outstanding","outstandingPaise"],
        ].map(([header,key]) => ({header:header!,key:key!,format:(value: number) => money(value)})),
      ];
      const rangeLabel = filters.preset === "CUSTOM" ? `${range.startDate} – ${range.endDate}` :
        {TODAY:"Today",THIS_WEEK:"This Week",THIS_MONTH:"This Month",ALL_TIME:"All Time"}[filters.preset];
      await (format === "excel" ? exportToExcel : exportToPdf)({
        reportTitle:"Expense Records",dateRangeText:rangeLabel,columns:fields,filename:"expense-records",
        data:rows.map(row => ({...row,categoryLabel:row.typeName && row.category === "other" ? row.typeName : categories[row.category].label})),
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not export expenses.");
    } finally {
      setExporting(false);
    }
  }

  return <div className="space-y-4 lg:space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Expenses</h1>
      <Button type="button" onClick={openRecordForm} className="h-9 shrink-0 gap-1.5 px-3 text-xs font-bold sm:h-10 sm:px-4 sm:text-sm"><Plus size={16} /> Record Expense</Button>
    </div>
    <div className="flex gap-2" aria-label="Expenses views">
      {(["overview","records"] as const).map(value => <button key={value} type="button" onClick={() => selectView(value)}
        aria-current={tab === value ? "page" : undefined}
        className={`h-9 rounded-[11px] border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${tab === value ? "border-[var(--royal)] bg-[var(--royal)] text-white" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
        {value === "overview" ? "Overview" : "Records"}
      </button>)}
    </div>
    {displayError && <ErrorNotice message={displayError} />}
    {saved && <p role="status" className="text-sm text-emerald-700">Expense recorded.</p>}

    <section aria-label="Expense filters" className="flex flex-wrap items-center gap-2">
      <div className={tab === "records"
        ? "grid w-full grid-cols-2 gap-2 sm:grid-cols-3 [&>*]:min-w-0"
        : "grid min-w-0 grid-cols-[minmax(0,14rem)_minmax(0,10rem)] gap-2"}>
        {tab === "records" && <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-3 text-slate-400" aria-hidden="true" />
          <Input type="search" aria-label="Search Expenses" placeholder="Search Expenses" value={filters.search}
            className="h-10 rounded-[11px] pl-9" onChange={event => update({search:event.target.value})} />
        </div>}
        <Dropdown ariaLabel="Project / Company" value={projectId} options={projectOptions} searchable
          onChange={value => selectView(tab,value)} />
        {tab === "records" && <>
          <Dropdown ariaLabel="Expense Category" value={filters.category} options={[{value:"",label:"All Categories"},...categoryOptions]}
            onChange={category => update({category,typeId:""})} />
          {(!filters.category || filters.category === "other") && <Dropdown ariaLabel="Expense Type" value={filters.typeId}
            options={[{value:"",label:"All Expense Types"},...(options.data?.types ?? []).map(type => ({value:type.id,label:type.name}))]}
            searchable onChange={typeId => update({typeId,category:typeId ? "other" : filters.category})} />}
          <Dropdown ariaLabel="Payment Status" value={filters.status} onChange={status => update({status})}
            options={[{value:"",label:"All Payment Statuses"},{value:"settled",label:"Settled"},{value:"partial",label:"Partial"},{value:"unpaid",label:"Unpaid"}]} />
        </>}
        <PeriodFilter id="expenses-period" value={filters.preset} onChange={preset => update({preset})} />
      </div>
      {filters.preset === "CUSTOM" && <TaskDateRangeControls idPrefix="expenses-range" fromDate={range.startDate} toDate={range.endDate}
        maxDate={today} todayDate={today} displayFormat="numeric"
        onChangeRange={(startDate,endDate) => {setRange({startDate,endDate});setPage(1);}} />}
    </section>

    {tab === "overview" && summary.loading && <p role="status" className="text-sm text-slate-500">Loading expenses…</p>}
    {tab === "overview" && totals && <>
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
        <AmountCard title="Total Expenses" value={totals.incurredPaise} icon={ReceiptIndianRupee} tone="bg-[#345CF4]/10 text-[#345CF4]" />
        <AmountCard title="Total Settled" value={totals.settledPaise} icon={CircleCheck} tone="bg-emerald-50 text-emerald-700" amountTone="text-emerald-700"
          detail={`${money(totals.cashPaise)} cash · ${money(totals.offsetPaise)} advance offsets`} />
        <AmountCard title="Total Outstanding" value={totals.outstandingPaise} icon={Wallet} tone="bg-orange-50 text-orange-700" amountTone="text-orange-700" />
        <AmountCard title="Received from Client" value={summary.data?.clientPayments.totalReceivedPaise ?? 0} icon={HandCoins} tone="bg-emerald-50 text-emerald-700" amountTone="text-emerald-700"
          detail={<span className={(summary.data?.clientPayments.balancePaise ?? 0) < 0 ? "text-rose-700" : "text-emerald-700"}>Balance Amount {money(summary.data?.clientPayments.balancePaise ?? 0)}</span>} />
      </div>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-900">Expense Categories</h2>
        <div className="grid gap-2 min-[440px]:grid-cols-2 xl:grid-cols-4">
          {categoryOptions.map(({value,label}) => {
            const values = summary.data?.categories.find(item => item.key === value) ?? zero;
            const isLabour = value === "labour";
            return <AmountCard key={value} title={label}
              value={isLabour ? summary.data?.paidLabourWagesPaise ?? 0 : values.incurredPaise}
              icon={categories[value].icon} tone="bg-[#345CF4]/10 text-[#345CF4]"
              detail={isLabour ? undefined : `${money(values.outstandingPaise)} outstanding`} onClick={() => setDrill({title:label,category:value})} />;
          })}
        </div>
      </section>
    </>}

    {tab === "records" && <>
      {options.data?.canExport && <div className="flex justify-end gap-2">
        <Button variant="secondary" disabled={exporting || !records.data?.total} onClick={() => void exportExpenses("excel")}><Download size={14} /> Excel</Button>
        <Button variant="secondary" disabled={exporting || !records.data?.total} onClick={() => void exportExpenses("pdf")}>PDF</Button>
      </div>}
      <Card className="overflow-x-auto rounded-xl border border-stone-200 bg-white p-0 shadow-none">
        <table className="w-full min-w-[800px] text-left text-xs">
          <thead className={heading}><tr>
            {["Date","Category / Type","Project / Company","Particulars"].map(label => <th scope="col" key={label} className="px-3 py-2 font-semibold">{label}</th>)}
            {["Total Amount","Settled Amount","Outstanding"].map(label => <th scope="col" key={label} className={amount}>{label}</th>)}
            <th scope="col" className="w-14 px-3 py-2 text-right font-semibold">Actions</th>
          </tr></thead>
          <tbody className="divide-y divide-stone-100 text-[#17243B]">
            {records.data?.rows.map(row => <tr key={row.id} className="transition-colors hover:bg-[#F8FAFC]">
              <td className="whitespace-nowrap px-3 py-2 font-medium text-[#69768B]">{formatRangeDisplayDate(row.date)}</td>
              <td className="px-3 py-2">{categories[row.category].label}
                {row.category === "other" && row.typeName && <span className="block text-xs text-slate-500">{row.typeName}</span>}</td>
              <td className="px-3 py-2">{row.projectName}</td>
              <td className="max-w-64 truncate px-3 py-2" title={row.particulars}>{row.particulars}</td>
              <td className={`${amount} font-semibold`}>{money(row.incurredPaise)}</td>
              <td className={`${amount} ${row.settledPaise > 0 ? "text-emerald-700" : "text-[#69768B]"}`}>{money(row.settledPaise)}</td>
              <td className={`${amount} ${row.outstandingPaise > 0 ? "text-orange-700" : "text-[#69768B]"}`}>{money(row.outstandingPaise)}</td>
              <td className="px-3 py-1 text-right"><button type="button" aria-label={`View ${row.particulars}`} title="View expense"
                className="inline-grid h-8 w-8 place-items-center rounded-lg text-slate-600 hover:bg-blue-50 hover:text-blue-700"
                onClick={() => setDetailId(row.id)}><Eye size={16} /></button></td>
            </tr>)}
            {records.loading && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-500" role="status">Loading records…</td></tr>}
            {records.data?.total === 0 && <tr><td colSpan={8}><EmptyState title="No expense records" /></td></tr>}
          </tbody>
        </table>
      </Card>
      {Boolean(records.data?.total) && <div className="flex items-center justify-between gap-2 text-sm text-slate-600">
        <span>{records.data?.total} records</span>
        <div className="flex items-center gap-2">
          <Button variant="secondary" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page-1)}><ChevronLeft size={16} /></Button>
          <span>Page {page} of {totalPages}</span>
          <Button variant="secondary" aria-label="Next page" disabled={page >= totalPages} onClick={() => setPage(page+1)}><ChevronRight size={16} /></Button>
        </div>
      </div>}
    </>}

    <Dialog open={Boolean(drill)} title={drill?.title ?? "Expense summary"} onClose={() => setDrill(undefined)}>
      {breakdown.error && <ErrorNotice message={breakdown.error} />}
      {breakdown.loading && <p role="status" className="text-sm text-slate-500">Loading summary…</p>}
      {breakdown.data?.length === 0 && <EmptyState title="No expenses for this period" />}
      {Boolean(breakdown.data?.length) && <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full min-w-[430px] text-left text-sm">
          <thead className={heading}><tr><th scope="col" className="px-3 py-2">Breakdown</th>
            {["Incurred","Settled","Outstanding"].map(label => <th scope="col" key={label} className={amount}>{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{breakdown.data?.map(row => <tr key={row.key}>
            <td className="px-3 py-2">{drill?.category ? row.label : categories[row.key as Category]?.label ?? row.label}</td>
            <td className={amount}>{money(row.incurredPaise)}</td><td className={amount}>{money(row.settledPaise)}</td>
            <td className={amount}>{money(row.outstandingPaise)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      {drill && <div className="mt-4 flex justify-end"><Button onClick={() => {
        update({category:drill.category ?? "",typeId:"",search:"",status:""});
        selectView("records",drill.projectId ?? projectId);
        setDrill(undefined);
      }}>View Records</Button></div>}
    </Dialog>

    <Dialog open={Boolean(detailId)} title="Expense Details" onClose={() => setDetailId(undefined)}>
      {details.error && <ErrorNotice message={details.error} />}
      {details.loading && <p role="status" className="text-sm text-slate-500">Loading expense…</p>}
      {details.data && <ExpenseDetails detail={details.data} query={recordsQuery.toString()} />}
    </Dialog>
    <RecordExpenseModal open={recordOpen} onClose={() => setRecordOpen(false)} workspace={workspace} onSuccess={() => {
      setSaved(true);
      setWorkspace(null);
      setRevision(value => value+1);
      window.dispatchEvent(new Event("tavattam:balance-updated"));
    }} />
  </div>;
}

function ExpenseDetails({ detail, query }: {detail: Details; query: string}) {
  const { row, receipt, settlements } = detail;
  return <div className="space-y-4 text-sm">
    <div>
      <p className="font-semibold text-slate-900">{row.particulars}</p>
      <p className="mt-1 text-slate-600">{formatRangeDisplayDate(row.date)} · {row.projectName} · {categories[row.category].label}</p>
      {Boolean(row.legacy) && <p className="mt-1 text-xs text-amber-800">Legacy salary expense recorded against this project.</p>}
    </div>
    <dl className="grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-3">
      {[
        ["Incurred",money(row.incurredPaise)],["Settled",money(row.settledPaise)],["Outstanding",money(row.outstandingPaise)],
        ["Cash Paid",money(row.cashPaise)],["Advance Offsets",money(row.offsetPaise)],["Recorded By",row.recordedBy ?? "—"],
        ["Reference",row.reference ?? "—"],["Payee",row.party],["Expense Type",row.typeName ?? "—"],
      ].map(([label,value]) => <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="font-medium">{value}</dd></div>)}
    </dl>
    {receipt && <a className="font-medium text-blue-700 hover:underline"
      href={`${API_URL}/api/employee-money-management/purchases/${encodeURIComponent(row.sourceId)}/receipt`}
      target="_blank" rel="noreferrer">{receipt}</a>}
    <section className="space-y-2">
      <h3 className="font-semibold">Settlement History</h3>
      {settlements.length === 0 && <p className="text-slate-500">No settlements recorded for this period.</p>}
      {settlements.map(payment => <div key={payment.id} className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-200 p-3">
        <div>
          <p>{formatRangeDisplayDate(payment.date)}{payment.method && ` · ${payment.method.replaceAll("_"," ")}`}</p>
          <p className="text-xs text-slate-500">{[payment.reference,payment.recordedBy].filter(Boolean).join(" · ")}</p>
          {payment.receipt && <a className="text-xs font-medium text-blue-700 hover:underline" href={
            `${API_URL}/api${endpoint(query,"receipt",{id:row.id,paymentId:payment.id})}`
          }>{payment.receipt}</a>}
        </div>
        <div className="text-right tabular-nums">
          {payment.cashPaise > 0 && <p>{money(payment.cashPaise)} paid</p>}
          {payment.offsetPaise > 0 && <p>{money(payment.offsetPaise)} advance offset</p>}
        </div>
      </div>)}
    </section>
  </div>;
}

export default ExpensesPage;
