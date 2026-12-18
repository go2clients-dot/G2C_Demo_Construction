import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { WalletStatement } from "../../pages/WalletPassbookPage";
import { ChevronRight, Eye, FileText, Landmark, Search, Users, Wallet } from "lucide-react";
import { calculateDateRange, formatCurrencyInr, getKolkataTodayIso, type EmployeeFundRequestItem, type SimplePaymentRequestItem, type SimplePaymentTransactionItem } from "@tavattam/shared";
import { Badge, Button, Card, Dialog, Dropdown, EmptyState, Input } from "../ui";
import { PeriodFilter, type PeriodFilterValue } from "../PeriodFilter";
import { TaskDateRangeControls } from "../TaskDateRangeControls";
import { API_URL } from "../../lib/api";

type ClientFinancialRecord = {
  projectId: string; projectName: string; clientNames: string[]; hasPrimaryClient: boolean;
  agreedValuePaise: number; totalReceivedPaise: number; outstandingPaise: number;
};

export type OverviewData = {
  clientRecords?: ClientFinancialRecord[];
  company: {availablePaise:number;reservedPaise:number} | null;
  completeScope: boolean;
  wallets: {
    id:string; userId:string|null; name:string; designation?:string|null; allocatedPaise:number; spentPaise:number; returnedPaise:number;
    availablePaise:number; reservedPaise:number; peerReceivedPaise:number; peerSentPaise:number;
  }[];
};

export type ProjectRequest = {
  id:string; projectId:string; projectName:string; createdAt:string; requesterId:string; requester:string;
  recipientId:string|null; recipient:string; amountPaise:number; fulfilledPaise:number; status:string; purpose:string;
};
type CashRow = {
  id:string; date:string; createdAt?:string; method:string; amountPaise:number; status:string; sender:string; recipient:string;
  projectId?:string|null; projectName?:string|null; senderId?:string|null; recipientId?:string|null;
  walletEmployeeId?:string|null; notes?:string; reference?:string; reason?:string; addedBy?:string;
  ledgerReference?:string; walletScope?:"legacy"|null; proofFileName?:string|null;
  receivingHolder?:string;
};
type Transfer = CashRow & {
  sourceType:string; targetType:string; senderEmployeeId:string|null; recipientEmployeeId:string|null;
  transactionId:string|null; transactionReference?:string; initiatedBy:string;
};
export type ActivityData = {receipts:CashRow[];transfers:Transfer[];fundings:CashRow[]};

const money = formatCurrencyInr;
const titleCase = (value:string) => value.toLowerCase().replaceAll("_"," ").replace(/\b\w/g, letter=>letter.toUpperCase());
const shortDate = (value:string) => value.slice(0,10).split("-").reverse().join("-");
const formatDateTimeValue = (value?:string) => {
  if (!value) return null;
  const parsed = new Date(value.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true })
    .format(parsed).replace(/\b(am|pm)\b/i, (period) => period.toUpperCase());
};
const isCreditTransaction = (type: string) => type === "Company Fund Added" || type === "Client Collection";
const amount = (value:number|null|undefined) => value == null ? "—" : money(value);
const all = "ALL";
const options = (label:string, values:string[]) => [{value:all,label},...Array.from(new Set(values.filter(Boolean))).sort().map(value=>({value,label:titleCase(value)}))];
const personOptions = (names:string[]) => [{value:all,label:"All people"},...Array.from(new Set(names.filter(Boolean))).sort().map(value=>({value,label:value}))];

function Table({columns, children, empty}: {columns:string[]; children:ReactNode; empty:boolean}) {
  return <Card className="overflow-hidden">
    {empty ? <EmptyState title="No matching records" /> :
      <div className="overflow-x-auto"><table className="w-full min-w-max text-left text-sm">
        <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
          <tr>{columns.map(column=><th key={column} scope="col" className={`whitespace-nowrap px-4 py-3 font-semibold ${column === "Actions" ? "text-right" : ""}`}>{column}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100 [&>tr:hover]:bg-slate-50/70 [&>tr>td]:px-4 [&>tr>td]:py-2.5">{children}</tbody>
      </table></div>}
  </Card>;
}

function Action({title, onClick, children}: {title:string;onClick?:()=>void;children:ReactNode}) {
  return <button type="button" aria-label={title} title={title} onClick={onClick} disabled={!onClick}
    className="inline-grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-blue-50 hover:text-[#345CF4] focus-visible:ring-2 focus-visible:ring-blue-500 disabled:cursor-default disabled:text-slate-300">{children}</button>;
}

function MoneyOverviewSummary({data, adminUserId}: {data:OverviewData; adminUserId?:string}) {
  const myWallet = adminUserId ? data.wallets.find(row => row.userId === adminUserId) : undefined;
  const employeeWallets = data.wallets.filter(row => row !== myWallet);
  const available = employeeWallets.reduce((sum,row)=>sum+row.availablePaise,0);
  const reserved = employeeWallets.reduce((sum,row)=>sum+row.reservedPaise,0);
  const company = adminUserId ? null : data.company;
  const sections = [
    ...(adminUserId ? [{label:"My Wallet",value:myWallet?.availablePaise,caption:myWallet ? `${money(myWallet.reservedPaise)} reserved` : "Wallet unavailable",icon:Wallet,color:"bg-blue-50 text-[#345CF4]"}] : []),
    ...(company ? [{label:"Company Wallet",value:company.availablePaise,caption:`${money(company.reservedPaise)} reserved`,icon:Wallet,color:"bg-blue-50 text-[#345CF4]"}] : []),
    {label:adminUserId ? "Other Employee Funds" : "Employee Funds",value:available,caption:`${employeeWallets.length} ${employeeWallets.length === 1 ? "wallet" : "wallets"} · ${money(reserved)} reserved`,icon:Users,color:"bg-emerald-50 text-emerald-700"},
    ...(company && data.completeScope ? [{label:"Total Cash Held",value:available+reserved+company.availablePaise+company.reservedPaise,
      caption:"Available and reserved",icon:Landmark,color:"bg-amber-50 text-amber-700"}] : []),
  ];
  return (
    <div className={`grid gap-3 ${adminUserId ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
      {sections.map(({label,value,caption,icon:Icon,color})=><Card key={label} className="flex justify-between gap-3 p-4">
        <div><p className="text-xs font-semibold text-slate-600">{label}</p><p className="mt-2 text-xl font-bold tabular-nums text-slate-900">{amount(value)}</p>
          <p className="mt-1 text-xs text-slate-500">{caption}</p></div>
        <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${color}`}><Icon size={17}/></span>
      </Card>)}
    </div>
  );
}

const directoryFilters = [
  { value: "all", label: "All Records" },
  { value: "employees", label: "Employees" },
  { value: "clients", label: "Clients" },
] as const;

const recordLayout = "grid w-full min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-left hover:border-blue-200 hover:bg-blue-50/30 focus-visible:outline-2 focus-visible:outline-blue-600 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-3 sm:px-4";
const recordValues = "grid grid-cols-2 gap-1.5 text-right sm:gap-4 sm:[&>div]:min-w-24 [&_dd]:text-xs sm:[&_dd]:text-sm";

function RecordIdentity({ name, subtitle, client, self }: { name: string; subtitle: string; client?: boolean; self?: boolean }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join("");
  return <div className="flex min-w-0 items-center gap-2">
    <span aria-hidden="true" className={`grid size-8 shrink-0 sm:size-9 place-items-center rounded-lg text-xs font-bold ${client ? "bg-emerald-50 text-emerald-700" : "bg-blue-50 text-blue-700"}`}>{initials}</span>
    <div className="min-w-0 break-words">
      <p className="text-sm font-semibold text-slate-900">{name}{self && <span className="ml-2 rounded-full bg-blue-50 px-2 py-0.5 text-xs text-[#345CF4]">You</span>}</p>
      <p className="text-xs text-slate-500">{subtitle}</p>
    </div>
  </div>;
}

function RecordValue({ label, value, color = "text-slate-900", reserved }: { label: string; value: number; color?: string; reserved?: number }) {
  return <div className="min-w-0 break-words">
    <dt className="text-xs text-slate-500">{label}</dt>
    <dd className={`text-sm font-semibold tabular-nums ${color}`}>{money(value)}</dd>
    {Boolean(reserved) && <dd className="text-[11px] text-slate-500">{money(reserved!)} reserved</dd>}
  </div>;
}

export function MoneyOverview({data, adminUserId, transferRecipients, onTransfer}: {
  data: OverviewData;
  adminUserId?: string;
  transferRecipients: ReadonlySet<string>;
  onTransfer(userId: string): void;
}) {
  const [search,setSearch] = useState("");
  const [balance,setBalance] = useState(all);
  const [filter,setFilter] = useState<(typeof directoryFilters)[number]["value"]>("all");
  const [statementId, setStatementId] = useState<string>();
  const statement = data.wallets.find(wallet => wallet.id === statementId);
  const transferUserId = statement?.userId;
  const canTransfer = transferUserId && transferUserId !== adminUserId && transferRecipients.has(transferUserId);
  const showClients = data.clientRecords !== undefined;
  const query = search.trim().toLowerCase();
  const employees = filter !== "clients" ? data.wallets.filter(row =>
    (row.userId === adminUserId ? `${row.name} You` : row.name).toLowerCase().includes(query)
    && (balance === all || (balance === "WITH" ? row.availablePaise > 0 : row.availablePaise === 0))) : [];
  const clients = filter !== "employees" ? (data.clientRecords ?? []).filter(row =>
    [row.projectName, ...row.clientNames].some(value => value.toLowerCase().includes(query))) : [];
  return <div className="space-y-4">
    <MoneyOverviewSummary data={data} adminUserId={adminUserId}/>
    <section className="space-y-3" aria-labelledby="financial-records-heading">
      <h2 id="financial-records-heading" className="text-base font-bold text-slate-900">Financial Records</h2>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Record type" className="inline-flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
          {directoryFilters.filter(({value}) => showClients || value !== "clients").map(({value,label}) => <button key={value} type="button" aria-pressed={filter === value}
            className={`rounded-md px-2.5 py-1.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-blue-500 ${filter === value ? "bg-[#345CF4] text-white" : "text-slate-600 hover:bg-white"}`}
            onClick={() => setFilter(value)}>{label}</button>)}
        </div>
        <div className="grid w-full gap-2 sm:flex sm:w-auto">
          <div className="sm:w-64"><SearchField placeholder={showClients ? "Search employees, clients or projects" : "Search employees"} value={search} onChange={setSearch}/></div>
          {filter !== "clients" && <div className="sm:w-36"><Dropdown ariaLabel="Wallet balance" value={balance} onChange={setBalance} options={[
            {value:all,label:"All Balances"},{value:"WITH",label:"With Balance"},{value:"ZERO",label:"Zero Balance"},
          ]}/></div>}
        </div>
      </div>
      {employees.length === 0 && clients.length === 0 ? <Card><EmptyState title="No matching financial records" /></Card> :
        <ul className="space-y-2">
          {employees.map(row => <li key={`employee:${row.id}`}>
            <button type="button" className={recordLayout} aria-label={`Open employee statement for ${row.name}`} onClick={() => setStatementId(row.id)}>
              <RecordIdentity name={row.name} subtitle={row.designation || "Employee"} self={row.userId === adminUserId}/>
              <dl className={recordValues}>
                <RecordValue label="Allocated" value={row.allocatedPaise}/>
                <RecordValue label="Available" value={row.availablePaise} color={row.availablePaise > 0 ? "text-emerald-700" : "text-slate-500"}/>
              </dl>
              <ChevronRight size={16} aria-hidden="true" className="text-slate-400"/>
            </button>
          </li>)}
          {clients.map(row => <li key={`client:${row.projectId}`}>
            <Link to={`/money-management/projects/${encodeURIComponent(row.projectId)}?tab=client_payments&from=directory`}
              className={recordLayout} aria-label={`Open client statement for ${row.projectName}`}>
              <RecordIdentity name={row.clientNames.join(", ")} subtitle={row.projectName} client/>
              <dl className={recordValues}>
                <RecordValue label="Received" value={row.totalReceivedPaise} color="text-emerald-700"/>
                <RecordValue label="Outstanding" value={row.outstandingPaise} color={row.outstandingPaise > 0 ? "text-amber-700" : "text-slate-500"}/>
              </dl>
              <ChevronRight size={16} aria-hidden="true" className="text-slate-400"/>
            </Link>
          </li>)}
        </ul>}
    </section>
    {statement && (
      <Dialog open title={`${statement.name} — Employee Wallet Statement`} onClose={() => setStatementId(undefined)}
        className="w-[min(66rem,calc(100%-2rem))]" contentClassName="p-4 sm:p-6">
        <WalletStatement key={statement.id} initialWallet={statement.id} embedded
          embeddedSummary={<dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 [&>div]:rounded-xl [&>div]:border [&>div]:border-slate-200 [&>div]:bg-white [&>div]:p-3">
            <RecordValue label="Total Allocated" value={statement.allocatedPaise}/>
            <RecordValue label="Total Spent" value={statement.spentPaise}/>
            <RecordValue label="Total Returned" value={statement.returnedPaise}/>
            <RecordValue label="Available Balance" value={statement.availablePaise} reserved={statement.reservedPaise} color="text-emerald-700"/>
          </dl>}
          embeddedActions={canTransfer && <Button className="gap-1.5" onClick={() => {
            setStatementId(undefined);
            onTransfer(transferUserId);
          }}><Wallet size={15}/>{adminUserId ? "Send Money" : "Allocate Funds"}</Button>}/>
      </Dialog>
    )}
  </div>;
}

function SearchField({placeholder,value,onChange}: {placeholder:string;value:string;onChange(value:string):void}) {
  return <div className="relative"><Search size={16} className="pointer-events-none absolute left-3 top-3 text-slate-400"/>
    <Input className="h-10 pl-9" aria-label={placeholder} placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}/></div>;
}

function usePeriod() {
  const [period,setPeriod] = useState<PeriodFilterValue>("ALL_TIME");
  const [range,setRange] = useState({startDate:"",endDate:""});
  const dates = calculateDateRange(period,range.startDate,range.endDate);
  return {
    includes: (date:string) => period==="ALL_TIME" || ((!dates.startDate || date.slice(0,10)>=dates.startDate) && (!dates.endDate || date.slice(0,10)<=dates.endDate)),
    selector: <PeriodFilter id="money-period-selector" value={period} onChange={setPeriod}/>,
    custom: period==="CUSTOM" && <TaskDateRangeControls idPrefix="money-period" fromDate={range.startDate} toDate={range.endDate} maxDate={getKolkataTodayIso()}
      onChangeRange={(startDate,endDate)=>setRange({startDate,endDate})}/>,
  };
}

const requestSections = [
  {value:"CLIENT",label:"Client Payment Requests"},
  {value:"EMPLOYEE",label:"Employee Fund Requests"},
] as const;

const openRequestStatuses = new Set(["PENDING", "AWAITING_VERIFICATION", "PARTIALLY_PAID", "PARTIALLY_FULFILLED", "APPROVED"]);

export function MoneyRequests({simple, formal, project, pendingPayments, renderActions, renderPaymentActions}: {
  simple: SimplePaymentRequestItem[];
  formal: EmployeeFundRequestItem[];
  project: ProjectRequest[];
  pendingPayments: HistoryRow[];
  renderActions(source: "simple" | "formal" | "project", id: string): ReactNode;
  renderPaymentActions(row: HistoryRow): ReactNode;
}) {
  const [search,setSearch] = useState("");
  const [type,setType] = useState(all);
  const [status,setStatus] = useState(all);
  const period = usePeriod();
  const records = Array.from(new Map([
    ...formal.map(row=>({source:"formal" as const,id:row.id,type:"EMPLOYEE",requester:row.requesterName || "Employee",recipient:"Company",
      projectName:row.projectName,requested:row.requestedAmountPaise, approved:row.approvedAmountPaise,
      fulfilled:row.disbursedAmountPaise ?? (row.status==="DISBURSED" ? row.approvedAmountPaise ?? row.requestedAmountPaise : 0),
      date:row.createdAt,status:row.status,purpose:row.purpose})),
    ...simple.map(row=>({source:"simple" as const,id:row.id,type:row.recipientRole==="CLIENT" ? "CLIENT" : "EMPLOYEE",
      requester:row.requesterName,recipient:row.recipientName,projectName:row.projectName,requested:row.amountPaise,
      approved:null,fulfilled:row.paidAmountPaise || 0,date:row.createdAt,status:row.status,purpose:row.purpose})),
    ...project.map(row=>({source:"project" as const,id:row.id,type:"CLIENT",requester:row.requester,
      recipient:row.recipient,projectName:row.projectName,requested:row.amountPaise, approved:null,fulfilled:row.fulfilledPaise,
      date:row.createdAt,status:row.status,purpose:row.purpose})),
  ].filter(row => openRequestStatuses.has(row.status)).map(row=>[`${row.source}:${row.id}`,row])).values()).sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  const needle = search.trim().toLowerCase();
  const filtered = records.filter(row=>(status===all||row.status===status)&&period.includes(row.date)
    && (!needle || [row.requester,row.recipient,row.projectName || "Company",row.purpose].some(value=>value.toLowerCase().includes(needle))));

  return <div className="space-y-4">
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-[1.5fr_repeat(3,minmax(0,1fr))]">
      <SearchField placeholder="Search Requests" value={search} onChange={setSearch}/>
      <Dropdown ariaLabel="Request type" value={type} onChange={setType} options={[{value:all,label:"All request types"},...requestSections]}/>
      <Dropdown ariaLabel="Request status" value={status} onChange={setStatus} options={options("All statuses",[...records.map(row=>row.status), ...pendingPayments.map(pendingPaymentStatus)])}/>
      {period.selector}
    </div>
    {period.custom}
    {pendingPayments.length > 0 && <section className="space-y-2" aria-labelledby="pending-money-heading">
      <h2 id="pending-money-heading" className="text-base font-bold text-slate-900">Pending Transactions ({pendingPayments.length})</h2>
      <PendingMoneyTable rows={pendingPayments.filter(row => (type === all || (type === "CLIENT") === (row.type === "Client Collection"))
        && (status === all || pendingPaymentStatus(row) === status) && period.includes(row.date)
        && [row.sender, row.recipient, row.projectName, row.reference, row.notes, row.type].some(text => text?.toLowerCase().includes(needle)))}
        renderActions={renderPaymentActions}/>
    </section>}
    {requestSections.filter(section=>type===all||section.value===type).map(section=>{
      const rows = filtered.filter(row=>row.type===section.value);
      return <section key={section.value} className="space-y-2" aria-labelledby={`money-requests-${section.value}`}>
        <h2 id={`money-requests-${section.value}`} className="text-base font-bold text-slate-900">{section.label}</h2>
        <Table columns={["Date","Requested By","Requested From","Project / Company","Requested","Fulfilled","Pending","Status","Actions"]} empty={!rows.length}>
          {rows.map(row=><tr key={`${row.source}:${row.id}`}>
            <td className="whitespace-nowrap">{shortDate(row.date)}</td>
            <td>{row.requester}<div className="max-w-48 truncate text-xs text-slate-500" title={row.purpose}>{row.purpose}</div></td>
            <td>{row.recipient}</td><td>{row.projectName || "Company"}</td><td className="tabular-nums">{amount(row.requested)}</td>
            <td className="tabular-nums">{amount(row.fulfilled)}</td>
            <td className="tabular-nums">{amount(Math.max(0,(row.approved ?? row.requested)-row.fulfilled))}</td>
            <td><Badge value={row.status}/></td><td>{renderActions(row.source,row.id)}</td>
          </tr>)}
        </Table>
      </section>;
    })}
  </div>;
}

export type HistoryRow = CashRow & {
  type:string; walletReference?:string; transaction?:SimplePaymentTransactionItem; transfer?:Transfer; receipt?:CashRow;
};
const transferType = (source:string,target:string) => source==="COMPANY" ? "Fund Allocation" : target==="COMPANY" ? "Fund Return" : "Employee Transfer";
const finalizedStatuses = new Set(["PAID", "CONFIRMED", "COMPLETED", "REJECTED", "CANCELLED", "REVERSED", "FAILED", "VOIDED", "REFUNDED"]);
const unresolvedStatuses = new Set(["AWAITING_VERIFICATION", "PENDING_CONFIRMATION", "PENDING_RECEIPT", "PENDING",
  "PENDING_APPROVAL", "AWAITING_APPROVAL", "AWAITING_ACCEPTANCE", "PENDING_ACCEPTANCE", "DISPUTED"]);
const normalizeStatus = (status:string) => status === "PAID" ? "CONFIRMED" : status;

export function moneyActivityRecords(activity:ActivityData, simple:SimplePaymentTransactionItem[], userId:string, admin:boolean) {
  const transfers = new Map<string,HistoryRow>();
  for (const transfer of activity.transfers) {
    const key = transfer.transactionId || transfer.id;
    const existing = transfers.get(key);
    if (existing) {
      existing.amountPaise += transfer.amountPaise;
      if (existing.projectId!==transfer.projectId) {
        existing.projectId = null;
        existing.projectName = "Multiple projects";
        if (transfer.walletScope !== existing.walletScope) existing.walletScope = null;
      }
      continue;
    }
    const walletEmployeeId = admin && (transfer.sourceType==="COMPANY"||transfer.targetType==="COMPANY") ? null
      : transfer.senderId===userId ? transfer.senderEmployeeId : transfer.recipientEmployeeId;
    transfers.set(key,{...transfer,id:key,walletEmployeeId,walletReference:key,
      reference:transfer.transactionReference || transfer.reference,type:transferType(transfer.sourceType,transfer.targetType),transfer});
  }
  const receipts = new Set(activity.receipts.map(row=>row.ledgerReference));
  const paymentById = new Map(simple.map(row => [row.id,row]));
  const rows:HistoryRow[] = [
    ...transfers.values(),
    ...activity.receipts.map(receipt=>({...receipt, type:"Client Collection",walletReference:receipt.ledgerReference || receipt.id,
      transaction:receipt.ledgerReference ? paymentById.get(receipt.ledgerReference) : undefined,receipt})),
    ...activity.fundings.map(row=>({...row,type:"Company Fund Added",walletReference:row.id})),
  ];
  for (const tx of simple) {
    const linked = transfers.get(tx.id);
    if (linked) {
      linked.transaction = tx;
      if (unresolvedStatuses.has(linked.status) && finalizedStatuses.has(tx.status)) linked.status = tx.status;
      continue;
    }
    if (receipts.has(tx.id) || tx.rejectionReason?.startsWith("Duplicate of receipt ")) continue;
    const client = tx.payerRole==="CLIENT" || tx.paymentType==="MONEY_RECEIVED";
    const holder = (role: string) => role === "OWNER" || (tx.paymentType !== "INTERNAL_TRANSFER" && ["ADMIN", "SUPER_ADMIN"].includes(role))
      ? "COMPANY" : "EMPLOYEE";
    rows.push({id:tx.id,date:tx.paymentDate,method:tx.paymentMethod,projectId:tx.projectId,projectName:tx.projectName,
      amountPaise:tx.amountPaise,status:tx.status,sender:tx.payerName,recipient:tx.recipientName,
      reference:tx.transactionReference || tx.paymentReference,notes:tx.notes,reason:tx.rejectionReason || undefined,
      type:client ? "Client Collection" : transferType(holder(tx.payerRole),holder(tx.recipientRole)),transaction:tx});
  }
  return rows.sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
}

export function partitionMoneyActivity(rows: HistoryRow[]) {
  return {
    pending: rows.filter(row => unresolvedStatuses.has(row.status)),
    history: rows.filter(row => finalizedStatuses.has(row.status)),
  };
}

function pendingPaymentStatus(row: HistoryRow) {
  return row.status === "AWAITING_VERIFICATION" && row.type !== "Client Collection" ? "AWAITING_ACCEPTANCE" : row.status;
}

function TransactionProof({row}: {row:HistoryRow}) {
  const proofKey = row.transaction?.proofR2Key;
  const href = proofKey ? `${API_URL}/api/payments/proof?key=${encodeURIComponent(proofKey)}`
    : row.receipt?.proofFileName && row.projectId
      ? `${API_URL}/api/projects/${encodeURIComponent(row.projectId)}/payments/${encodeURIComponent(row.receipt.id)}/proof` : null;
  return href && <a className="rounded-lg px-3 py-2 text-sm font-semibold text-[#345CF4] hover:bg-blue-50"
    href={href} target="_blank" rel="noreferrer">View Proof</a>;
}

function TransactionDetails({row, status, onClose, children}: {
  row: HistoryRow; status: string; onClose(): void; children?: ReactNode;
}) {
  const dateDisplay = formatDateTimeValue(row.createdAt) || shortDate(row.date);
  return <Dialog open title={row.type} onClose={onClose}>
    <dl className="grid grid-cols-2 gap-3 text-sm">
      {[
        ["Date & Time",dateDisplay],
        ["Amount",isCreditTransaction(row.type) ? `+${money(row.amountPaise)}` : money(row.amountPaise)],
        [row.type === "Company Fund Added" ? "Source" : "Sender",row.sender],
        ["Recipient",row.recipient],
        ...(row.addedBy ? [["Added By",row.addedBy]] : []),
        ["Project / Company",row.projectName || "Company"],["Method",row.method==="UPI" ? "UPI" : titleCase(row.method || "—")],
        ["Status",titleCase(status)],["Reference",row.reference || "—"],
        ["Notes",row.notes || "—"],...(row.reason ? [["Decision",row.reason]] : []),
      ].map(([label,value])=><div key={label} className="rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 break-words font-medium">{value}</dd></div>)}
    </dl>
    <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
      <TransactionProof row={row}/>
      {children}
      <Button variant="secondary" onClick={onClose}>Close</Button>
    </div>
  </Dialog>;
}

function PendingMoneyTable({rows, renderActions}: {rows: HistoryRow[]; renderActions(row: HistoryRow): ReactNode}) {
  const [detail, setDetail] = useState<string>();
  const selected = rows.find(row => row.id === detail);
  return <>
    <Table columns={["Date","Transaction Type","Sender","Recipient","Project / Company","Amount","Status","Actions"]} empty={!rows.length}>
      {rows.map(row => <tr key={row.id}>
        <td>{shortDate(row.date)}</td><td className="font-medium">{row.type}</td><td>{row.sender}</td><td>{row.recipient}</td>
        <td>{row.projectName || "Company"}</td>
        <td className={`whitespace-nowrap tabular-nums ${isCreditTransaction(row.type) ? "font-semibold text-emerald-700" : ""}`}>
          {isCreditTransaction(row.type) ? `+${money(row.amountPaise)}` : money(row.amountPaise)}
        </td>
        <td><Badge value={pendingPaymentStatus(row)}/></td>
        <td><div className="flex flex-wrap items-center justify-end gap-1">
          <Action title="View transaction" onClick={() => setDetail(row.id)}><Eye size={16}/></Action>
          {renderActions(row)}
        </div></td>
      </tr>)}
    </Table>
    {selected && <TransactionDetails row={selected} status={pendingPaymentStatus(selected)} onClose={() => setDetail(undefined)}/>}
  </>;
}

export function MoneyHistory({records, userId, admin, client, accessibleWallets}: {
  records:HistoryRow[];userId:string;admin:boolean;client:boolean;accessibleWallets:string[];
}) {
  const [search,setSearch] = useState(""), [type,setType] = useState(all), [status,setStatus] = useState(all);
  const [person,setPerson] = useState(all);
  const [detail,setDetail] = useState<string>();
  const period = usePeriod();
  const rows = records.filter(row=>(type===all||row.type===type)&&(status===all||normalizeStatus(row.status)===status)
    && (person===all||row.sender===person||row.recipient===person)
    && period.includes(row.date)&&[row.sender,row.recipient,row.type,row.notes,row.reference,row.projectName].some(text=>text?.toLowerCase().includes(search.trim().toLowerCase())));
  const selected = records.find(row=>row.id===detail);
  const params = new URLSearchParams();
  if (selected?.walletEmployeeId && admin) params.set("employeeId",selected.walletEmployeeId);
  if (admin && !selected?.walletEmployeeId && selected?.walletScope==="legacy") params.set("scope","legacy");
  if (selected?.walletReference) params.set("referenceId",selected.walletReference);
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-[minmax(12rem,1.5fr)_repeat(4,minmax(0,1fr))]">
      <SearchField placeholder="Search Transactions" value={search} onChange={setSearch}/>
      <Dropdown ariaLabel="Transaction type" value={type} onChange={setType} options={options("All transaction types",["Client Collection","Company Fund Added","Fund Allocation","Fund Return","Employee Transfer"])}/>
      <Dropdown ariaLabel="Transaction person" value={person} onChange={setPerson} options={personOptions(records.flatMap(row=>[row.sender,row.recipient]))}/>
      <Dropdown ariaLabel="Transaction status" value={status} onChange={setStatus} options={options("All statuses",records.map(row=>normalizeStatus(row.status)))}/>
      {period.selector}
    </div>
    {period.custom}
    <Table columns={["Date","Transaction Type","Sender","Recipient","Project / Company","Amount","Status","Actions"]} empty={!rows.length}>
      {rows.map(row=><tr key={row.id}>
        <td>{shortDate(row.date)}</td><td className="font-medium">{row.type}</td><td>{row.sender}</td><td>{row.recipient}</td>
        <td>{row.projectName || "Company"}</td>
        <td className={`whitespace-nowrap tabular-nums ${isCreditTransaction(row.type) ? "font-semibold text-emerald-700" : ""}`}>
          {isCreditTransaction(row.type) ? `+${money(row.amountPaise)}` : money(row.amountPaise)}
        </td>
        <td><Badge value={normalizeStatus(row.status)}/></td>
        <td className="text-right"><Action title="View transaction" onClick={()=>setDetail(row.id)}><Eye size={16}/></Action></td>
      </tr>)}
    </Table>
    {selected && <TransactionDetails row={selected} status={normalizeStatus(selected.status)} onClose={() => setDetail(undefined)}>
        {!client && selected.walletReference && ["PAID","CONFIRMED"].includes(selected.status)
          && (admin ? !selected.walletEmployeeId || accessibleWallets.includes(selected.walletEmployeeId)
            : selected.senderId===userId || selected.recipientId===userId)
          && <Link className="rounded-lg px-3 py-2 text-sm font-semibold text-[#345CF4] hover:bg-blue-50"
            to={`/wallet-passbook?${params}`}>View wallet transaction</Link>}
    </TransactionDetails>}
  </div>;
}
