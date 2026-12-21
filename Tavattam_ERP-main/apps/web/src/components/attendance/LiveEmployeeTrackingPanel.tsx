import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ArrowLeft, RefreshCw, Search, SlidersHorizontal } from "lucide-react";
import { getKolkataTodayIso, liveLocationStatuses, type LiveEmployeeTrackingResponse } from "@tavattam/shared";
import { api } from "../../lib/api";
import { Button, Input } from "../ui";
import { LiveEmployeeTrackingMap } from "./LiveEmployeeTrackingMap";
import { EmployeeTrackingPanel } from "./EmployeeTrackingViewer";
import { filterTrackingItems, formatTrackingRecordedTime, liveTrackingRefreshMs, startLiveTrackingPolling, statusAt, trackingDate, trackingMarkerPosition, TRACKING_STATUS_LABELS } from "./liveTrackingModel";

const emptyFilters = { search: "", project: "", department: "", status: "" };
const noGeofences: [] = [];

export function LiveEmployeeTrackingPanel({ selfId }: { selfId?: string }) {
  const [query, setQuery] = useSearchParams();
  const [today, setToday] = useState(getKolkataTodayIso);
  const selectedId = selfId ?? query.get("employeeId");
  const requestedDate = query.get("date");
  const date = trackingDate(requestedDate, today);
  const historical = date !== today;
  const live = !selectedId && !historical;
  const [overview, setOverview] = useState<{ date: string; snapshot?: LiveEmployeeTrackingResponse; error?: boolean }>();
  const [now, setNow] = useState(0);
  const [filters, setFilters] = useState(emptyFilters);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [lastSuccessfulRefresh, setLastSuccessfulRefresh] = useState<string>();
  const pollingRef = useRef<ReturnType<typeof startLiveTrackingPolling<LiveEmployeeTrackingResponse>> | undefined>(undefined);
  const snapshot = overview?.date === date ? overview.snapshot : undefined;
  const overviewError = overview?.date === date && overview.error;

  useEffect(() => {
    const updateToday = () => setToday(getKolkataTodayIso());
    const nextMidnight = Date.parse(`${today}T00:00:00+05:30`) + 86_400_000;
    const clock = setTimeout(updateToday, Math.max(0, nextMidnight - Date.now()));
    document.addEventListener("visibilitychange", updateToday);
    return () => { clearTimeout(clock); document.removeEventListener("visibilitychange", updateToday); };
  }, [today]);

  useEffect(() => {
    if (selfId) return;
    let clock: ReturnType<typeof setInterval> | undefined;
    const controller = startLiveTrackingPolling({
      page: document,
      live,
      load: (signal) => api<LiveEmployeeTrackingResponse>(historical ? `/employee-tracking/live?date=${date}` :
        "/employee-tracking/live", { signal, cache: "no-store" }),
      getRefreshMs: liveTrackingRefreshMs,
      onData: (response, roundTripMs) => {
        const server = Date.parse(response.asOf) + roundTripMs;
        const browser = performance.now();
        setOverview({ date, snapshot: response });
        setLastSuccessfulRefresh(new Date().toISOString());
        if (live) {
          setNow(server);
          clearInterval(clock);
          clock = setInterval(() => setNow(server + performance.now() - browser), 15_000);
        }
      },
      onError: () => setOverview({ date, error: true }),
      onPause: () => { clearInterval(clock); setOverview(undefined); },
    });
    pollingRef.current = controller;
    return () => { controller.stop(); clearInterval(clock); if (pollingRef.current === controller) pollingRef.current = undefined; };
  }, [selfId, date, historical, live]);

  const refreshLiveLocation = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshSignal((value) => value + 1);
    try {
      await pollingRef.current?.refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refreshing]);

  const openTimeline = useCallback((id: string) => {
    setSearchOpen(false);
    setFiltersOpen(false);
    setQuery((previous) => { const next = new URLSearchParams(previous); next.set("employeeId", id); return next; });
  }, [setQuery]);

  const changeDate = (value: string) => {
    if (!value || trackingDate(value, today) !== value) return;
    setQuery((previous) => {
      const next = new URLSearchParams(previous);
      if (value === today) next.delete("date"); else next.set("date", value);
      return next;
    });
  };

  if (selfId) return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-xl font-bold text-[#17243B]">My Location History</h1>
      <Button type="button" variant="secondary" className="h-8 gap-1.5 px-2 text-xs" onClick={refreshLiveLocation} disabled={refreshing}>
        <RefreshCw size={14} className={refreshing ? "animate-spin" : undefined} aria-hidden="true" /> {refreshing ? "Refreshing" : "Refresh"}
      </Button>
    </div>
    <EmployeeTrackingPanel employeeId={selfId} employeeName="My location history" date={date} onDateChange={changeDate} self standalone refreshSignal={refreshSignal} />
  </section>;

  const interval = snapshot?.intervalSeconds ?? 300;
  const items = (snapshot?.items ?? []).map((item) => live ? { ...item, locationStatus: statusAt(item, interval, now) } : item);
  const filtered = filterTrackingItems(items, filters);
  const located = filtered.filter(trackingMarkerPosition);
  const selected = items.find((item) => item.employeeId === selectedId);
  const projects = new Map<string, string>();
  const departments = new Map<string, string>();
  for (const item of items) {
    for (const project of item.projects) projects.set(project.id, project.name);
    if (item.projectId && item.projectName) projects.set(item.projectId, item.projectName);
    if (item.departmentId && item.departmentName) departments.set(item.departmentId, item.departmentName);
  }

  const selectedFixTime = selected && trackingMarkerPosition(selected)?.recordedAt;

  return <section className="space-y-2" aria-labelledby="live-location-heading">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 id="live-location-heading" className="text-xl font-bold text-[#17243B]">Live Location</h1>
      <Button type="button" variant="secondary" className="h-8 gap-1.5 px-2 text-xs" onClick={refreshLiveLocation} disabled={refreshing}>
        <RefreshCw size={14} className={refreshing ? "animate-spin" : undefined} aria-hidden="true" /> {refreshing ? "Refreshing" : "Refresh"}
      </Button>
    </div>
    {historical && <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
      Historical locations · {date} · Asia/Kolkata (IST) · Automatic refresh paused
    </p>}
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600" aria-live="polite">
      <span>Last successful dashboard refresh: {formatTrackingRecordedTime(lastSuccessfulRefresh)}</span>
      {selectedId && <>
        <span>Last location recorded (IST): {formatTrackingRecordedTime(selectedFixTime)}</span>
        {!historical && <span>Last tracking heartbeat: {formatTrackingRecordedTime(selected?.lastHeartbeatAt)}</span>}
      </>}
    </div>
    {selectedId ? <EmployeeTrackingPanel key={`${selectedId}:${date}`} employeeId={selectedId} employeeName={selected?.fullName} date={date}
      onDateChange={changeDate} standalone overview={historical || selected?.attendanceDate === date ? selected : undefined} refreshSignal={refreshSignal}
      employeeSelector={<>
        <Button type="button" variant="secondary" className="h-8 px-2 text-xs" onClick={() => setQuery((previous) => {
          const next = new URLSearchParams(previous); next.delete("employeeId"); next.delete("tab"); return next;
        })}>
          <ArrowLeft size={15} aria-hidden="true" /> All employees
        </Button>
        <select aria-label="Tracking employee" className="field h-8 max-w-[min(12rem,46vw)] text-xs" value={selectedId}
          onChange={(event) => openTimeline(event.target.value)}>
          {!selected && <option value={selectedId}>Selected employee</option>}
          {items.map((item) => <option key={item.employeeId} value={item.employeeId}>{item.fullName}</option>)}
        </select>
        {historical && <Button type="button" variant="secondary" className="h-8 px-2 text-xs" onClick={() => changeDate(today)}>Today</Button>}
      </>} /> : <div className="relative h-[max(25rem,calc(100dvh-9rem))]">
      <LiveEmployeeTrackingMap items={located} geofences={noGeofences} selectedId={null} clusterEmployees
        historical={historical} locationClock={live ? { now, intervalSeconds: interval } : undefined}
        viewportKey={`${date}:${JSON.stringify(located.map((item) => item.employeeId).sort())}`}
        onSelect={openTimeline} className="h-full" />
      <div className="absolute left-2 top-2 z-20 flex max-w-[calc(100%-6.5rem)] flex-wrap items-start gap-1.5 sm:left-3 sm:top-3">
        <div className="w-[min(16rem,calc(100%-5.5rem))]"
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setSearchOpen(false); }}
          onKeyDown={(event) => { if (event.key === "Escape") setSearchOpen(false); }}>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-slate-500" aria-hidden="true" />
          <Input className="h-9 bg-white pl-8 text-sm shadow-sm" placeholder="Search employee"
            aria-label="Search employee" aria-controls={searchOpen ? "location-search-results" : undefined}
            value={filters.search} onFocus={() => { setFiltersOpen(false); setSearchOpen(true); }}
            onChange={(event) => { setFilters({ ...filters, search: event.target.value }); setSearchOpen(true); }} />
          {searchOpen && <div id="location-search-results" aria-label="Employee search results"
            className="absolute left-0 top-full mt-1 max-h-64 w-72 max-w-full overflow-auto rounded-lg border border-slate-200 bg-white shadow-lg">
            {filtered.map((item) => <button type="button" key={item.employeeId} onClick={() => openTimeline(item.employeeId)}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-blue-50">
              <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${!historical && item.locationStatus === "LIVE" ? "bg-emerald-500" : "bg-slate-400"}`} />
              <span className="min-w-0 flex-1"><span className="block truncate">{item.fullName}</span>
                {historical && <span className="block text-[10px] text-slate-600">{trackingMarkerPosition(item)
                  ? `Recorded ${formatTrackingRecordedTime(trackingMarkerPosition(item)?.recordedAt)} IST`
                  : "No location recorded on this date"}</span>}
              </span>
              <span className="shrink-0 text-[10px] text-slate-600">{TRACKING_STATUS_LABELS[item.locationStatus]}</span>
            </button>)}
            {!filtered.length && <p className="p-3 text-sm text-slate-600">{snapshot ? "No matching employees." : overviewError ? "Employees unavailable." : "Loading employees…"}</p>}
          </div>}
        </div>
        <Button type="button" variant="secondary" className="h-9 gap-1.5 bg-white px-2 shadow-sm" aria-expanded={filtersOpen}
          aria-controls="location-map-filters" onClick={() => { setSearchOpen(false); setFiltersOpen(!filtersOpen); }}>
          <SlidersHorizontal size={15} aria-hidden="true" /> Filters
        </Button>
        <input type="date" aria-label="Location date" title="Location date (Asia/Kolkata)" min="2000-01-01" max={today}
          value={date} onChange={(event) => changeDate(event.target.value)} className="field h-9 w-36 bg-white text-xs shadow-sm" />
        <Button type="button" variant="secondary" className="h-9 bg-white px-2 text-xs shadow-sm"
          disabled={!historical} onClick={() => changeDate(today)}>Today</Button>
        <div id="location-map-filters" hidden={!filtersOpen}
          className="absolute left-0 top-full mt-1 w-64 max-w-full space-y-2 rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
          <label className="block text-xs">Department
            <select className="field mt-1 h-8 w-full" value={filters.department} onChange={(event) => setFilters({ ...filters, department: event.target.value })}>
              <option value="">All departments</option>
              {filters.department && !departments.has(filters.department) && <option value={filters.department}>Selected department unavailable</option>}
              {[...departments].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="block text-xs">Project
            <select className="field mt-1 h-8 w-full" value={filters.project} onChange={(event) => setFilters({ ...filters, project: event.target.value })}>
              <option value="">All projects</option>
              {filters.project && !projects.has(filters.project) && <option value={filters.project}>Selected project unavailable</option>}
              {[...projects].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <label className="block text-xs">Tracking status
            <select className="field mt-1 h-8 w-full" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
              <option value="">All statuses</option>
              {liveLocationStatuses.map((status) => <option key={status} value={status}>{TRACKING_STATUS_LABELS[status]}</option>)}
            </select>
          </label>
        </div>
      </div>
      {!located.length && <p role="status" className="pointer-events-none absolute inset-x-2 bottom-8 z-10 mx-auto w-fit max-w-[calc(100%-1rem)] rounded-md bg-white/95 px-3 py-1.5 text-center text-xs text-slate-700 shadow-sm">
        {snapshot ? historical ? `No employee locations recorded on ${date} for the selected search and filters.`
          : "No employee locations available." : overviewError ? "Employee locations could not be loaded." : "Loading employee locations…"}
      </p>}
    </div>}
  </section>;
}
