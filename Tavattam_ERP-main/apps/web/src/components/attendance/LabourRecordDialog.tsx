import { useRef, useState } from "react";
import { formatCurrencyInr, getKolkataTodayIso } from "@tavattam/shared";
import { useAuth } from "../../auth";
import { LabourPaymentPanel } from "../LabourPaymentPanel";
import { Dialog } from "../ui";
import { LabourAttendanceHistory } from "./LabourAttendanceHistory";
import type { LabourRecordProject } from "./labourRecordDates";
import { LabourWageStatement } from "./LabourWageStatement";

const tabs = ["Attendance", "Payment", "Wage Statement"] as const;
export type LabourRecordTab = typeof tabs[number];

export function LabourRecordDialog({ labour, initialTab, initialDate, initialProjectId, canViewStatement, canPay, onClose, onChanged }: {
  labour: { id: string; name: string; roleName?: string | null; dailyWagePaise: number };
  initialTab: LabourRecordTab; initialDate: string; initialProjectId: string;
  canViewStatement: boolean; canPay: boolean; onClose: () => void; onChanged: () => void;
}) {
  const { user } = useAuth();
  const canRecordFine = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER";
  const [tab, setTab] = useState(initialTab);
  const [visited, setVisited] = useState<LabourRecordTab[]>([initialTab]);
  const [statementProjectId, setStatementProjectId] = useState("ALL");
  const [statementPayment, setStatementPayment] = useState<{ date: string; revision: number }>();
  const [projects, setProjects] = useState<LabourRecordProject[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const today = getKolkataTodayIso();
  const date = initialDate > today ? today : initialDate;
  const hasPayableProject = projects.some(project => project.payable);

  function changeTab(nextTab: LabourRecordTab) {
    if (nextTab === tab) return;
    if (nextTab === "Wage Statement") setStatementProjectId("ALL");
    setTab(nextTab);
    setVisited(value => value.includes(nextTab) ? value : [...value, nextTab]);
  }

  function changed() {
    setRevision(value => value + 1);
    onChanged();
  }

  function changeBusy(value: boolean) {
    busyRef.current = value;
    setBusy(value);
  }

  return <Dialog open title={labour.name} className="h-[min(85dvh,48rem)] w-[min(66rem,calc(100%-1rem))] [&>div:first-child]:h-full"
    contentClassName="flex flex-col overflow-hidden rounded-b-[23px] p-0 sm:p-0"
    onClose={() => { if (!busyRef.current) onClose(); }}
    headerContent={<span className="max-w-[42vw] truncate text-xs text-slate-600">{[labour.roleName, `${formatCurrencyInr(labour.dailyWagePaise)} / day`].filter(Boolean).join(" · ")}</span>}>
    <div role="tablist" aria-label="Labour record" className="flex shrink-0 flex-wrap border-b border-slate-200 px-5 sm:px-6">
      {tabs.filter(option => option === "Attendance" || (option === "Payment" ? canPay : canViewStatement)).map(option =>
        <button key={option} type="button" role="tab" aria-selected={tab === option} disabled={busy}
          className="border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-600 transition-colors aria-selected:border-blue-600 aria-selected:text-blue-700"
          onClick={() => changeTab(option)}>{option}</button>)}
    </div>
    <div className={tab === "Attendance" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <LabourAttendanceHistory labourId={labour.id} name={labour.name} initialDate={date} initialProjectId={initialProjectId}
        today={today} revision={revision} canRecordFine={canRecordFine} onProjects={setProjects} onChanged={changed} onBusy={changeBusy} />
    </div>
    {visited.includes("Payment") && canPay && <div className={tab === "Payment" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      {hasPayableProject
        ? <LabourPaymentPanel labourId={labour.id} name={labour.name} revision={revision} onSaved={changed} onBusy={changeBusy}
          onViewStatement={canViewStatement ? paymentDate => {
            setStatementPayment({ date: paymentDate, revision });
            changeTab("Wage Statement");
          } : undefined} />
        : <p className="p-5 text-sm text-slate-600" role="status">{projects.length ? "This labourer has no active projects available for payment." : "Loading payment projects…"}</p>}
    </div>}
    {visited.includes("Wage Statement") && canViewStatement && <div className={tab === "Wage Statement" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <LabourWageStatement key={statementPayment?.revision} labourId={labour.id} projectId={statementProjectId} onProjectChange={setStatementProjectId}
        initialDate={statementPayment?.date ?? date} today={today} revision={revision} />
    </div>}
  </Dialog>;
}
