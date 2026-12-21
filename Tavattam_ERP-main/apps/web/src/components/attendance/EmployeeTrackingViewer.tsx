import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, CirclePause, Flag, MapPin, PanelLeftClose, PanelLeftOpen, Pause, Play, Radio, Route, WifiOff } from "lucide-react";
import {
  getKolkataTodayIso, type EmployeeDailyTrackingHistory, type LiveEmployeeTrackingItem, type LiveEmployeeTrackingResponse, type TrackingHistoryPoint,
} from "@tavattam/shared";
import { nextRoadBatch, roadMatchRuns, routeEdgeKey, snapCoordinatesToRoads, type RoadEdges } from "../../lib/googleRoads";
import { reverseGeocodeWithGoogle } from "../../lib/googleMaps";
import { api } from "../../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "../ui";
import { LiveEmployeeTrackingMap } from "./LiveEmployeeTrackingMap";
import { buildMovementTimeline, headingBetween, movementEventAt, playbackPoseAt, shiftTrackingDate, startLiveTrackingPolling, trackingHistoryRefreshMs,
  TRACKING_STATUS_LABELS, type MovementTimelineEvent, type TrackingRouteSession } from "./liveTrackingModel";

type ViewerProps = { employeeId: string; employeeName: string; initialDate: string; onClose: () => void;
  employees?: Array<{ id: string; name: string }>;
};
type DayView = { history: EmployeeDailyTrackingHistory; employee?: LiveEmployeeTrackingItem };
const noItems: LiveEmployeeTrackingItem[] = [];
const noGeofences: LiveEmployeeTrackingResponse["geofences"] = [];
const emptyHistory: EmployeeDailyTrackingHistory = { intervalSeconds: 0, punches: [], sessions: [] };
const ignoreSelection = () => {};
const timeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit",
});
const dateTimeFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short",
});
function dateTime(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? dateTimeFormat.format(new Date(value)) : "—";
}

const eventLabels = {
  start: "Tracking Started", travel: "Movement", stop: "Stop", gap: "Tracking Interrupted",
  resume: "Tracking Resumed", end: "Tracking Ended", offDuty: "Between Tracking Sessions",
} as const;
const eventIcons = {
  start: Flag, travel: Route, stop: CirclePause, gap: WifiOff, resume: Radio, end: Flag, offDuty: CirclePause,
};
const eventColors = {
  start: "bg-emerald-50 text-emerald-700", travel: "bg-blue-50 text-blue-700", stop: "bg-amber-50 text-amber-700",
  gap: "bg-slate-100 text-slate-600", resume: "bg-emerald-50 text-emerald-700",
  end: "bg-rose-50 text-rose-700", offDuty: "bg-slate-100 text-slate-600",
};
const playbackSpeeds = [1, 2, 4, 8] as const;
const addressEvents = new Set(["start", "stop", "end"]);

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatRecordedDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}h ${pad(minutes)}m ${pad(seconds)}s` : `${pad(minutes)}m ${pad(seconds)}s`;
}

const shortTimeFormat = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

function describeCheckpoint(event: MovementTimelineEvent) {
  return {
    title: eventLabels[event.kind],
    time: event.point && (event.kind === "start" || event.kind === "end") && Date.parse(event.point.recordedAt) !== event.time
      ? `${shortTimeFormat.format(event.time)} · ${event.kind === "start" ? "First" : "Last"} fix ${shortTimeFormat.format(Date.parse(event.point.recordedAt))}`
      : shortTimeFormat.format(event.time),
    duration: event.kind === "stop" && event.until !== undefined ? duration(event.until - event.time) : undefined,
  };
}

function useRoadEdges(routes: TrackingRouteSession[], self: boolean) {
  const runs = useMemo(() => routes.flatMap((session) => {
    const paths = session.paths.map((path) => session.active && path.at(-1)?.recordedAt === session.lastPointAt
      ? path.slice(0, -2) : path);
    return roadMatchRuns(paths).map((run) => ({ sessionId: session.id, run }));
  }), [routes]);
  const attempted = useRef(new Map<string, Set<string>>());
  type PendingBatch = {
    key: string;
    edges: string[];
    seen: Set<string>;
    request: ReturnType<typeof snapCoordinatesToRoads>;
  };
  const inFlight = useRef<PendingBatch>();
  const retries = useRef(new Set<string>());
  const retryAt = useRef(0);
  const unavailable = useRef(false);
  const [roads, setRoads] = useState<RoadEdges>(() => new Map());
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const consume = async (pending: PendingBatch) => {
      const match = await pending.request;
      if (disposed) return false;
      inFlight.current = undefined;
      if (!match.available) { unavailable.current = true; return false; }
      if (match.retryAfterMs) {
        retryAt.current = Date.now() + Math.max(1000, match.retryAfterMs);
        if (retries.current.delete(pending.key)) pending.edges.forEach((edge) => pending.seen.add(edge));
        else retries.current.add(pending.key);
        timer = setTimeout(() => void load(), retryAt.current - Date.now());
        return false;
      }
      retries.current.delete(pending.key);
      pending.edges.forEach((edge) => pending.seen.add(edge));
      if (match.edges?.size) setRoads((previous) => {
        const next = new Map(previous);
        // Keep already drawn anchors stable when an overlapping request adds new edges.
        for (const [edge, path] of match.edges!) if (!next.has(edge)) next.set(edge, path);
        return next;
      });
      return true;
    };

    const load = async () => {
      if (disposed || unavailable.current) return;
      if (retryAt.current > Date.now()) {
        timer = setTimeout(() => void load(), retryAt.current - Date.now());
        return;
      }
      if (inFlight.current && !await consume(inFlight.current)) return;
      for (const { sessionId, run } of runs) {
        if (disposed) return;
        const seen = attempted.current.get(sessionId) ?? new Set<string>();
        attempted.current.set(sessionId, seen);
        for (let batch = nextRoadBatch(run, seen); batch && !disposed; batch = nextRoadBatch(run, seen)) {
          const edges = batch.slice(1).map((point, i) => routeEdgeKey(batch[i]!, point));
          inFlight.current = { key: JSON.stringify([sessionId, edges]), edges, seen,
            request: snapCoordinatesToRoads(sessionId, batch, self) };
          if (!await consume(inFlight.current)) return;
        }
      }
    };
    void load();
    return () => { disposed = true; clearTimeout(timer); };
  }, [runs, self]);
  return roads;
}

function distanceLabel(meters: number) {
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(2)} km`;
}

export function EmployeeTrackingViewer({ employeeId, employeeName, initialDate, onClose, employees }: ViewerProps) {
  const today = getKolkataTodayIso();
  const [date, setDate] = useState(initialDate);
  const [activeId, setActiveId] = useState(employeeId);
  const options = employees?.length ? employees : [{ id: employeeId, name: employeeName }];
  const activeName = options.find((employee) => employee.id === activeId)?.name ?? employeeName;
  const dateControls = <TrackingDateControls date={date} onDateChange={setDate}>
    <select aria-label="Tracking employee" value={activeId} onChange={(event) => setActiveId(event.target.value)}
      className="field h-8 max-w-[11rem] text-xs">
      {options.map((employee) => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
    </select>
  </TrackingDateControls>;

  return <Dialog open title={activeName} aria-label="Employee Live Tracking" onClose={onClose}
    className="!max-h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none [&>div]:!max-h-[calc(100dvh-1rem)] [&_.erp-modal-header]:flex-wrap [&_.erp-modal-header]:items-center [&_.erp-modal-header]:gap-2 [&_.erp-modal-header]:p-2.5 sm:[&_.erp-modal-header]:px-4"
    contentClassName="!p-0" headerContent={dateControls}>
    <TrackingDay key={`${activeId}:${date}`} employeeId={activeId} employeeName={activeName} date={date} live={date === today} />
  </Dialog>;
}

export function EmployeeTrackingPanel({ employeeId, employeeName, date, onDateChange, standalone = false, self = false, overview, employeeSelector, refreshSignal }: {
  employeeId: string; employeeName?: string; date: string; onDateChange: (date: string) => void;
  standalone?: boolean; self?: boolean; overview?: LiveEmployeeTrackingItem; employeeSelector?: ReactNode; refreshSignal?: number;
}) {
  return (
    <div className={`flex min-h-0 flex-col overflow-hidden ${standalone ? "h-[max(27rem,calc(100dvh-12rem))] rounded-xl border border-blue-100 bg-white" : "h-full"}`}>
      <div className="shrink-0 border-b border-slate-200 px-3 py-2">
        <TrackingDateControls date={date} onDateChange={onDateChange}>{employeeSelector}</TrackingDateControls>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <TrackingDay employeeId={employeeId} employeeName={employeeName} overview={overview} self={self} refreshSignal={refreshSignal}
          date={date} live={date === getKolkataTodayIso()} teamMap={standalone && !self} embedded keepEmptyMap={standalone} />
      </div>
    </div>
  );
}

export function TrackingDateControls({ date, onDateChange, children }: {
  date: string; onDateChange: (date: string) => void; children?: ReactNode;
}) {
  const today = getKolkataTodayIso();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      {children}
      <div className="flex shrink-0 items-center gap-1.5">
        <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Previous tracking date"
          disabled={date <= "2000-01-01"} onClick={() => onDateChange(shiftTrackingDate(date, -1))}><ChevronLeft size={15} /></Button>
        <Input type="date" aria-label="Tracking date" className="h-8 w-[8.25rem] px-1.5 text-xs" value={date}
          min="2000-01-01" max={today} onChange={(event) => {
            const next = event.target.value;
            if (next >= "2000-01-01" && next <= today) onDateChange(next);
          }} />
        <Button type="button" variant="secondary" className="size-8 px-0" aria-label="Next tracking date"
          disabled={date >= today} onClick={() => onDateChange(shiftTrackingDate(date, 1))}><ChevronRight size={15} /></Button>
      </div>
    </div>
  );
}

function TrackingDay({ employeeId, employeeName, overview, self = false, date, live, teamMap = false, embedded = false, keepEmptyMap = false, refreshSignal }: {
  employeeId: string; employeeName?: string; overview?: LiveEmployeeTrackingItem; self?: boolean; date: string; live: boolean;
  teamMap?: boolean; embedded?: boolean; keepEmptyMap?: boolean; refreshSignal?: number;
}) {
  const [history, setHistory] = useState<EmployeeDailyTrackingHistory>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const params = new URLSearchParams({ employeeId, date });
    if (self) params.set("scope", "self");
    else if (teamMap && !live) params.set("calendarDay", "1");
    const polling = startLiveTrackingPolling({
      page: document, live,
      load: (signal) => api<EmployeeDailyTrackingHistory>(`/employee-tracking/sessions?${params}`, { signal, cache: "no-store" }),
      getRefreshMs: live ? trackingHistoryRefreshMs : undefined,
      onData: (result) => { setHistory(result); setError(""); },
      onError: (cause) => { setHistory(undefined); setError(cause instanceof Error ? cause.message : "Could not load this day's route."); },
      onPause: () => setHistory(undefined),
    });
    return () => polling.stop();
  }, [date, employeeId, live, retry, self, refreshSignal, teamMap]);

  const retryLoad = () => { setError(""); setRetry((current) => current + 1); };
  if (!keepEmptyMap && error) return <div className="space-y-2"><ErrorNotice message={error} />
    <Button variant="secondary" onClick={retryLoad}>Retry</Button></div>;
  if (!keepEmptyMap && !history) return <p className="p-8 text-center text-sm text-slate-600" role="status">Loading recorded locations…</p>;
  return <DailyRoute day={{ history: history ?? emptyHistory, employee: history ? overview : undefined }}
    employeeName={employeeName} date={date} embedded={embedded} self={self} keepEmptyMap={keepEmptyMap}
    emptyMessage={error ? <>{error} <button type="button" className="ml-1 font-semibold text-blue-700 underline" onClick={retryLoad}>Retry</button></> :
      history ? "No recorded locations" : "Loading recorded locations…"} />;
}

function DailyRoute({ day: { history, employee }, employeeName, date, embedded, self, keepEmptyMap, emptyMessage }: {
  day: DayView; employeeName?: string; date: string; embedded: boolean; self: boolean; keepEmptyMap: boolean; emptyMessage: ReactNode;
}) {
  const { fixes, events, routes, observedMs, movementMs, stationaryMs, distanceMeters, hasValidSession, sessionElapsedMs, activeStartedAt, attendanceMs } = useMemo(() => buildMovementTimeline(history), [history]);
  const [liveNow, setLiveNow] = useState(() => Date.now());
  useEffect(() => {
    if (activeStartedAt === null) return;
    setLiveNow(Date.now());
    const timer = window.setInterval(() => setLiveNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeStartedAt]);
  const roads = useRoadEdges(routes, self);
  const [timelineOpen, setTimelineOpen] = useState(() => window.matchMedia("(min-width: 640px)").matches);
  const panelId = useId();
  const [addresses, setAddresses] = useState<Record<string, string | null>>({});
  const addressRequests = useRef(new Map<string, Promise<string | null>>());
  const activeRow = useRef<HTMLButtonElement>(null);
  const motion = useRef<number>();
  const [cursor, setCursor] = useState<number>();
  const [selection, setSelection] = useState<MovementTimelineEvent>();
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [indicator, setIndicator] = useState<MovementTimelineEvent>();
  const [focus, setFocus] = useState<{ point: Pick<TrackingHistoryPoint, "latitude" | "longitude"> }>();
  const cursorRef = useRef<number>();
  const first = fixes[0]?.time ?? 0;
  const last = fixes.at(-1)?.time ?? 0;
  const canPlay = fixes.length >= 2 && last > first;
  const time = Math.max(first, Math.min(cursor ?? first, last));

  useEffect(() => {
    if (!playing || !canPlay) return;
    const base = Math.max(first, Math.min(cursorRef.current ?? first, last));
    const started = performance.now();
    const tick = (now: number) => {
      const next = Math.min(last, base + (now - started) * speed);
      cursorRef.current = next;
      setCursor(next);
      if (next >= last) setPlaying(false);
      else motion.current = window.requestAnimationFrame(tick);
    };
    motion.current = window.requestAnimationFrame(tick);
    return () => { if (motion.current !== undefined) window.cancelAnimationFrame(motion.current); };
  }, [playing, first, last, canPlay, speed]);

  const session = history.sessions[0];
  const latest = session?.latestFix ?? employee?.latestFix ?? fixes.at(-1)?.point;
  const previousFix = fixes.at(-2);
  const latestArrow = useMemo(() => latest ? { ...latest, heading: previousFix && fixes.at(-1)?.edgeFromPrevious === "movement" && previousFix.sessionId === fixes.at(-1)?.sessionId &&
    latest.recordedAt === fixes.at(-1)?.point.recordedAt ? headingBetween(previousFix.point, latest) : undefined } : null,
    [latest, previousFix, fixes]);
  const checkOut = history.attendance?.checkOut ?? employee?.checkOutTime;
  const endedAtCutoff = session?.stopReason === "ATTENDANCE_WINDOW_ENDED" ||
    Boolean(session?.sessionStatus === "COMPLETED" && !session.stopReason && !session.actualEndTime &&
      session.configuredCutoffAt && Date.parse(session.configuredCutoffAt) <= Date.now());
  const status = session?.sessionStatus === "ACTIVE" ? session.stale ? "Interrupted" : latest ? "Live" : "Not Started" :
    endedAtCutoff ? "Cutoff Reached" : checkOut ? "Checked Out" : session?.actualEndTime ? "Ended" :
      employee ? TRACKING_STATUS_LABELS[employee.locationStatus] : session ? "Interrupted" : "Not Started";
  const contact = Math.max(0, ...[session?.lastHeartbeatAt, employee?.lastHeartbeatAt, latest?.recordedAt]
    .flatMap((value) => value && Number.isFinite(Date.parse(value)) ? [Date.parse(value)] : []));
  const focused = selection && selection.kind !== "travel" ? selection.point ?? null : cursor !== undefined ? playbackPoseAt(fixes, time, roads) : null;
  const activeEvent = selection ?? (cursor === undefined ? undefined : movementEventAt(events, time));
  const highlightedPath = useMemo(() => selection?.kind === "travel" ? routes.find((route) => route.id === selection.sessionId)?.paths
    .find((path) => Date.parse(path[0]?.recordedAt ?? "") === selection.time && Date.parse(path.at(-1)?.recordedAt ?? "") === selection.until) : undefined,
    [routes, selection]);
  const indicators = useMemo(() => events.filter((event) => event.kind !== "travel" && event.kind !== "offDuty" &&
    event.time >= first && event.time <= last), [events, first, last]);
  useEffect(() => {
    if (timelineOpen && activeEvent) activeRow.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeEvent, timelineOpen]);
  const withoutPose = !selection && cursor !== undefined && focused === null && canPlay;
  const playbackLabel = activeEvent?.kind === "offDuty" ? "Between tracking sessions" :
    activeEvent?.kind === "gap" ? "No GPS data" : "No verified movement";
  const showMap = fixes.length > 0 || history.punches.length > 0 || Boolean(latest) || events.length > 0;
  const latestAtEnd = Boolean(latest && events.some((event) => event.kind === "end" && event.point &&
    event.point.latitude === latest.latitude && event.point.longitude === latest.longitude));
  const seek = (next: number) => {
    setFocus(undefined);
    cursorRef.current = next;
    setCursor(next);
  };
  const togglePlaying = () => {
    if (playing) { setPlaying(false); return; }
    setSelection(undefined);
    seek(cursor === undefined || time >= last ? first : time);
    setPlaying(true);
  };
  const chooseEntry = (entry: MovementTimelineEvent) => {
    setPlaying(false);
    setSelection(entry);
    seek(Math.max(first, Math.min(entry.time, last)));
    if (entry.point && entry.kind !== "travel") setFocus({ point: entry.point });
  };
  const getShortAddress = useCallback((point: { latitude: number; longitude: number }) => {
    const key = `${point.latitude},${point.longitude}`;
    let request = addressRequests.current.get(key);
    if (!request && addressRequests.current.size < 30) {
      request = reverseGeocodeWithGoogle(point.latitude, point.longitude).catch(() => null).then((address) => {
        const short = address?.split(",").slice(0, 2).join(",").trim() || null;
        setAddresses((current) => ({ ...current, [key]: short }));
        return short;
      });
      addressRequests.current.set(key, request);
    }
    return request ?? Promise.resolve(null);
  }, []);
  useEffect(() => {
    if (!timelineOpen) return;
    let cancelled = false;
    const load = async () => {
      for (const event of events) {
        if (cancelled) break;
        if (event.point && addressEvents.has(event.kind)) await getShortAddress(event.point);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [events, getShortAddress, timelineOpen]);

  if (!showMap && !keepEmptyMap) return <div className="grid h-full min-h-32 place-content-center gap-2 px-4 text-center">
    <MapPin className="mx-auto size-5 text-blue-600" aria-hidden="true" />
    <p className="text-sm font-semibold">No recorded locations</p>
  </div>;

  return (
    <div className={`relative overflow-hidden bg-blue-50 ${embedded ? "h-full" : "h-[calc(100dvh-7rem)] min-h-[23rem]"}`}>
      <LiveEmployeeTrackingMap className="absolute inset-0 !min-h-0 !rounded-none !border-0" items={noItems} geofences={noGeofences}
        selectedId={null} history={history} routes={routes} viewportKey={date}
        eventMarkers={events} viewerControls latestLocation={latestArrow} focusedLocation={focused} onSelect={ignoreSelection}
        roadEdges={roads} focusLocation={focus} followPlayback={cursor !== undefined && !selection} panelOpen={timelineOpen}
        highlightedPath={highlightedPath} showLatestArrow={cursor === undefined && !latestAtEnd}
        describeCheckpoint={describeCheckpoint} getCheckpointAddress={getShortAddress} />
      {!showMap && <p role="status" className="absolute inset-x-2 bottom-8 z-10 mx-auto w-fit rounded-md bg-white/95 px-3 py-1.5 text-xs text-slate-700 shadow-sm">
        {emptyMessage}
      </p>}
      {showMap && <section className="absolute bottom-[4.25rem] left-2 z-20 flex max-h-[min(52%,18rem)] w-[min(17.5rem,calc(100%-4.5rem))] flex-col overflow-hidden rounded-xl border border-blue-100 bg-white shadow-lg sm:bottom-auto sm:left-3 sm:top-3 sm:max-h-[calc(100%-6rem)] sm:w-[16rem]"
        aria-label="Employee movement timeline">
        <button type="button" aria-expanded={timelineOpen} aria-controls={panelId}
          className="flex shrink-0 items-center justify-between gap-2 bg-white px-3 py-2 text-left hover:bg-blue-50"
          onClick={() => setTimelineOpen((open) => !open)}>
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-blue-950">{employeeName ?? employee?.fullName ?? "Movement timeline"}</span>
            <span className="flex items-center gap-1.5 text-[11px] text-slate-600" title={contact ? `Last received ${dateTime(new Date(contact).toISOString())}` : undefined}>
              <span aria-hidden="true" className={`size-1.5 rounded-full ${status === "Live" ? "bg-emerald-500" : status === "Interrupted" ? "bg-amber-500" : "bg-slate-400"}`} />
              {status}
            </span>
          </span>
          {timelineOpen ? <PanelLeftClose size={16} className="shrink-0" /> : <PanelLeftOpen size={16} className="shrink-0" />}
        </button>
        <div id={panelId} hidden={!timelineOpen} className={timelineOpen ? "flex min-h-0 flex-col" : undefined}>
          <dl className="grid shrink-0 grid-cols-2 gap-1.5 border-y border-blue-100 bg-blue-50/60 p-2">
            <div className="rounded-md bg-white px-2 py-1.5"><dt className="text-[10px] font-medium text-slate-600">Recorded Distance</dt>
              <dd className="text-xs font-semibold text-blue-950">
                {distanceMeters !== null
                  ? `${(distanceMeters / 1000).toFixed(2)} km`
                  : hasValidSession || fixes.length >= 1
                    ? <>0.00 km <span className="block text-[10px] font-normal text-slate-500">{fixes.length >= 1 ? "Awaiting movement" : "Initializing"}</span></>
                    : "Insufficient route data"}
              </dd></div>
            <div className="rounded-md bg-white px-2 py-1.5"><dt className="text-[10px] font-medium text-slate-600"
              title={`Moving: ${formatRecordedDuration(movementMs)}${attendanceMs !== null ? ` · Attendance: ${duration(attendanceMs)}` : ""}`}>Recorded Duration</dt>
              <dd className="text-xs font-semibold tabular-nums text-blue-950">
                {hasValidSession || observedMs > 0
                  ? formatRecordedDuration(Math.max(observedMs, sessionElapsedMs + (activeStartedAt !== null ? Math.max(0, liveNow - activeStartedAt) : 0)))
                  : "—"}
              </dd></div>
          </dl>
          <ol className="min-h-0 overflow-y-auto overscroll-contain" aria-label="Tracking events">
            {events.map((event, index) => {
              const highlighted = activeEvent?.kind === event.kind && activeEvent.time === event.time && activeEvent.sessionId === event.sessionId;
              const address = event.point && addressEvents.has(event.kind) ? addresses[`${event.point.latitude},${event.point.longitude}`] : null;
              const Icon = eventIcons[event.kind];
              const detail = event.until !== undefined && Number.isFinite(event.until) ? duration(event.until - event.time) : undefined;
              return <li key={`${event.sessionId}:${event.kind}:${event.time}:${index}`}>
                <button type="button" ref={highlighted ? activeRow : undefined} aria-pressed={highlighted} aria-current={highlighted ? "true" : undefined}
                  onClick={() => chooseEntry(event)} className="flex w-full items-start gap-2 border-b border-slate-50 px-3 py-2 text-left hover:bg-blue-50 aria-pressed:bg-blue-100">
                  <span className={`grid size-6 shrink-0 place-items-center rounded-full ${eventColors[event.kind]}`}><Icon size={13} aria-hidden="true" /></span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-900">{eventLabels[event.kind]}</span>
                    <span className="block text-[11px] tabular-nums text-slate-600">
                      {shortTimeFormat.format(event.time)}
                      {event.distanceMeters !== undefined && ` · ${distanceLabel(event.distanceMeters)}`}
                      {detail && ` · ${detail}`}
                      {event.kind === "gap" && (!detail ? " · No GPS data" : " missing")}
                    </span>
                    {address && <span className="block break-words text-[11px] text-slate-600">{address}</span>}
                  </span>
                </button>
              </li>;
            })}
          </ol>
        </div>
      </section>}
      {showMap && <div className="absolute inset-x-2 bottom-6 z-20 mx-auto flex max-w-lg items-center gap-2 rounded-xl border border-blue-100 bg-white px-2 py-1.5 shadow-lg">
        <button type="button" disabled={!canPlay} onClick={togglePlaying} aria-label={playing ? "Pause route" : "Play route"}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-45">
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="relative h-6">
            {indicator && <span role="status" className="absolute bottom-full left-0 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-[10px] text-white">
              {timeFormat.format(indicator.time)} · {eventLabels[indicator.kind]}
            </span>}
            {indicators.map((event) => {
              const label = `${timeFormat.format(event.time)} · ${eventLabels[event.kind]}`;
              return <button type="button" key={`${event.sessionId}:${event.kind}:${event.time}`}
                aria-label={label} title={label} disabled={!canPlay}
                style={{ left: `calc(6px + (100% - 12px) * ${(event.time - first) / Math.max(1, last - first)})` }}
                className="absolute top-0 grid h-3 w-3 -translate-x-1/2 place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-blue-600"
                onFocus={() => setIndicator(event)} onBlur={() => setIndicator(undefined)}
                onMouseEnter={() => setIndicator(event)} onMouseLeave={() => setIndicator(undefined)}
                onClick={() => chooseEntry(event)}>
                <span aria-hidden="true" className={`size-1.5 rounded-full ${event.kind === "stop" ? "bg-amber-500" : event.kind === "gap" ? "bg-slate-500" : "bg-blue-700"}`} />
              </button>;
            })}
            <input type="range" min={0} max={Math.max(1, last - first)} step={1} value={canPlay ? Math.floor(time - first) : 0}
              disabled={!canPlay} aria-label="Route playback progress"
              aria-valuetext={canPlay ? (withoutPose ? playbackLabel : timeFormat.format(time)) : undefined}
              className="absolute bottom-0 block h-3 w-full accent-blue-600"
              onChange={(event) => {
                const next = first + Number(event.target.value);
                setPlaying(false);
                setSelection(undefined);
                seek(next);
                const point = playbackPoseAt(fixes, next, roads);
                if (point) setFocus({ point });
              }} />
          </div>
          <p className="truncate text-[11px] tabular-nums text-slate-600" aria-live={playing ? "off" : "polite"}>
            {!canPlay ? "Playback unavailable" : `${timeFormat.format(selection?.time ?? time)}${withoutPose ? ` · ${playbackLabel}` : ""}`}
          </p>
        </div>
        <select className="field h-8 w-14 bg-white px-1 text-xs" aria-label="Playback speed" value={speed}
          disabled={!canPlay} onChange={(event) => setSpeed(Number(event.target.value))}>
          {playbackSpeeds.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
      </div>}
    </div>
  );
}
