import { ChevronLeft, ChevronRight, Eye } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Dialog, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";

const categories = {
  AUTHENTICATION:"Authentication", ACCOUNTS:"Accounts", PERMISSIONS:"Permissions", PLANS:"Plan Management",
  RESET:"Reset Data", TECHNICAL:"Technical Settings", DATA_ACCESS:"Sensitive Access", BUSINESS:"Business Records",
};
type Category = keyof typeof categories;
type Activity = {
  id:string; dateTime:string; action:string; targetType:string; targetId:string|null;
  actorId:string|null; actorName:string|null; status:"SUCCESS"|"FAILURE"; category:Category;
};
type ActivityPage = {
  totals:{total:number;successful:number;failed:number}; items:Activity[]; page:number; pageSize:number;
};
type ActivityDetail = Activity & { actorRole:string; metadata:Record<string,unknown>; networkFingerprint:string|null };

const endpoint = "/admin/activity-log";
const dateTime = new Intl.DateTimeFormat("en-IN",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Kolkata"});
const formatTime = (time:string) => time ? dateTime.format(new Date(time)) : "—";
const titleCase = (key:string) => key.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ")
  .toLowerCase().replace(/^./,character => character.toUpperCase());
const actionLabels: Record<string,string> = {
  AUTH_LOGIN:"Sign in", AUTH_LOGOUT:"Sign out", AUTH_SESSION_EXPIRED:"Session expired",
  AUTH_LOGIN_RATE_LIMITED:"Sign-in rate limit", PLAN_CHANGE_COMMITTED:"Plan changed",
  PLAN_CHANGE_PREVIEW:"Plan change reviewed", TECHNICAL_ATTENDANCE_MODE_UPDATED:"Development attendance mode updated",
};

function actorLabel(activity: Activity) {
  return activity.actorName || (activity.actorId ? "Super Admin" : activity.category === "AUTHENTICATION" ? "Sign-in attempt" : "System");
}

function Status({ status }: { status:Activity["status"] }) {
  return <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${status==="SUCCESS"
    ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
    {status==="SUCCESS" ? "Successful" : "Failed"}
  </span>;
}

function MetadataValues({ entries }: { entries:Record<string,unknown> }) {
  return <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
    {Object.entries(entries).filter(([,value]) => value!=null).map(([label,value]) => (
      <div key={label} className="contents">
        <dt className="text-slate-600">{label}</dt>
        <dd className="min-w-0 break-words text-slate-900">
          {typeof value === "object" ? <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(value,null,2)}</pre>
            : typeof value === "boolean" ? value ? "Yes" : "No" : String(value)}
        </dd>
      </div>
    ))}
  </dl>;
}

export function ActivityLogSection() {
  const [filters,setFilters] = useState({q:"",category:"",status:"",from:"",to:""});
  const [page,setPage] = useState(1);
  const [data,setData] = useState<ActivityPage>();
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState("");
  const [selected,setSelected] = useState<Activity>();
  const [details,setDetails] = useState<ActivityDetail>();
  const [detailsError,setDetailsError] = useState("");

  useEffect(() => {
    setLoading(true);
    setError("");
    if (filters.from && filters.to && filters.from>filters.to) {
      setError("Choose an end date on or after the start date.");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({page:String(page)});
      for (const [key,value] of Object.entries(filters)) if (value.trim()) query.set(key,value);
      void api<ActivityPage>(`${endpoint}?${query}`,{signal:controller.signal}).then(result => {
        if (!controller.signal.aborted) setData(result);
      }).catch((failure:Error) => {
        if (!controller.signal.aborted) setError(failure.message);
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    },200);
    return () => {window.clearTimeout(timer);controller.abort();};
  },[filters,page]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void api<ActivityDetail>(`${endpoint}/${encodeURIComponent(selected.id)}`,{signal:controller.signal}).then(result => {
      if (!controller.signal.aborted) setDetails(result);
    }).catch((failure:Error) => {
      if (!controller.signal.aborted) setDetailsError(failure.message);
    });
    return () => controller.abort();
  },[selected]);

  const update = (name: keyof typeof filters, value:string) => {
    setFilters(previous => ({...previous,[name]:value}));
    setPage(1);
  };
  const maxPage = Math.max(1,Math.ceil((data?.totals.total ?? 0)/(data?.pageSize ?? 25)));
  const field = "field h-9 w-full text-sm";

  return <section className="space-y-4">
    <h2 className="text-lg font-semibold text-slate-900">Activity Log</h2>
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
      {([
        ["Total Activities",data?.totals.total],
        ["Successful Activities",data?.totals.successful],
        ["Failed Activities",data?.totals.failed],
      ] as const).map(([label,value]) => <div key={label} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
        <p className="text-xs font-medium text-slate-600">{label}</p>
        <p className="mt-1 text-xl font-semibold text-slate-900">{value?.toLocaleString("en-IN") ?? "—"}</p>
      </div>)}
    </div>

    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
      <label className="text-xs font-medium text-slate-700">Search
        <Input type="search" value={filters.q} maxLength={120} placeholder="Activity, actor or ID" onChange={event => update("q",event.target.value)} />
      </label>
      <label className="text-xs font-medium text-slate-700">Category
        <select aria-label="Category" className={field} value={filters.category} onChange={event => update("category",event.target.value)}>
          <option value="">All categories</option>
          {Object.entries(categories).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-slate-700">Status
        <select aria-label="Status" className={field} value={filters.status} onChange={event => update("status",event.target.value)}>
          <option value="">All statuses</option><option value="SUCCESS">Successful</option><option value="FAILURE">Failed</option>
        </select>
      </label>
      <label className="text-xs font-medium text-slate-700">From date
        <Input type="date" value={filters.from} onChange={event => update("from",event.target.value)} />
      </label>
      <label className="text-xs font-medium text-slate-700">To date
        <Input type="date" value={filters.to} min={filters.from || undefined} onChange={event => update("to",event.target.value)} />
      </label>
    </div>

    {error && <ErrorNotice message={error}/>}
    {loading && <p role="status" className="text-sm text-slate-600">Loading activities…</p>}
    {!error && !loading && data && (data.items.length ? <>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600"><tr>
            {["Date & Time","Activity","Performed By","Status","Action"].map(label => <th scope="col" className="p-3" key={label}>{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.map(activity => <tr key={activity.id}>
              <td className="px-3 py-2 whitespace-nowrap">{formatTime(activity.dateTime)}</td>
              <td className="px-3 py-2"><div className="font-medium text-slate-900">{actionLabels[activity.action] ?? titleCase(activity.action)}</div>
                <div className="text-xs text-slate-600">{categories[activity.category]}</div></td>
              <td className="px-3 py-2">{actorLabel(activity)}</td>
              <td className="px-3 py-2"><Status status={activity.status}/></td>
              <td className="px-3 py-2">
                <button type="button" aria-label="View Details" title="View Details"
                  className="inline-grid h-8 w-8 place-items-center rounded-lg text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
                  onClick={() => {setDetails(undefined);setDetailsError("");setSelected(activity);}}><Eye size={16} aria-hidden="true"/></button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-600">Page {page} of {maxPage}</p>
        <div className="flex gap-2">
          <Button variant="secondary" aria-label="Previous page" disabled={page<=1} onClick={() => setPage(page-1)}><ChevronLeft size={16}/></Button>
          <Button variant="secondary" aria-label="Next page" disabled={page>=maxPage} onClick={() => setPage(page+1)}><ChevronRight size={16}/></Button>
        </div>
      </div>
    </> : <EmptyState title="No matching activities"/>)}
    {selected && <Dialog open title="Activity Details" onClose={() => setSelected(undefined)}>
      {detailsError && <ErrorNotice message={detailsError}/>}
      {!detailsError && !details && <p role="status">Loading details…</p>}
      {details && <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{actionLabels[details.action] ?? titleCase(details.action)}</h3>
          <Status status={details.status}/>
        </div>
        <MetadataValues entries={{
          "Activity ID":details.id, "Date & Time":formatTime(details.dateTime), "Category":categories[details.category],
          "Performed By":actorLabel(details), "Role":titleCase(details.actorRole), "Actor ID":details.actorId,
          "Affected Module":titleCase(details.targetType), "Affected Record":details.targetId, "Network Fingerprint":details.networkFingerprint,
          ...Object.fromEntries(Object.entries(details.metadata)
            .filter(([key]) => key!=="auditActorRole")
            .map(([key,value]) => [titleCase(key),value])),
        }}/>
      </div>}
    </Dialog>}
  </section>;
}
