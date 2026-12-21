import { useEffect, useRef, useState } from "react";
import { LocateFixed, MapPin, Minus, Plus } from "lucide-react";
import { EMPLOYEE_TRACKING_STALE_INTERVALS, type EmployeeDailyTrackingHistory, type LiveEmployeeTrackingItem, type LiveTrackingGeofence, type TrackingHistoryPoint } from "@tavattam/shared";
import { isGoogleMapsConfigured, loadGoogleMaps } from "../../lib/googleMaps";
import { cn } from "../../lib/utils";
import { API_URL } from "../../lib/api";
import { createAvatarMarkerIcon, loadEmployeeMarkerPhoto } from "../../lib/employeeAvatarMarker";
import type { RoadEdges } from "../../lib/googleRoads";
import { displayRoutePaths, formatTrackingRecordedTime, trackingMarkerPosition, TRACKING_STATUS_LABELS, type MovementTimelineEvent, type TrackingRouteSession } from "./liveTrackingModel";

type Props = {
  items: LiveEmployeeTrackingItem[];
  geofences: LiveTrackingGeofence[];
  selectedId: string | null;
  history?: EmployeeDailyTrackingHistory;
  routes?: TrackingRouteSession[];
  viewportKey: string;
  onSelect: (id: string) => void;
  className?: string;
  eventMarkers?: MovementTimelineEvent[];
  viewerControls?: boolean;
  clusterEmployees?: boolean;
  historical?: boolean;
  locationClock?: { now: number; intervalSeconds: number };
  roadEdges?: RoadEdges;
  showLatestArrow?: boolean;
  focusLocation?: { point: Pick<TrackingHistoryPoint, "latitude" | "longitude"> };
  followPlayback?: boolean;
  panelOpen?: boolean;
  highlightedPath?: TrackingHistoryPoint[];
  describeCheckpoint?: (event: MovementTimelineEvent) => { title: string; time: string; duration?: string };
  getCheckpointAddress?: (point: { latitude: number; longitude: number }) => Promise<string | null>;
  latestLocation?: { latitude: number; longitude: number; heading?: number; recordedAt?: string } | null;
  focusedLocation?: { latitude: number; longitude: number; heading?: number } | null;
};

const noRoadEdges: RoadEdges = new Map();
const mapStyles: NonNullable<google.maps.MapOptions["styles"]> = [
  { featureType: "poi", stylers: [{ visibility: "off" }] },
  { featureType: "transit", stylers: [{ visibility: "off" }] },
  { featureType: "landscape", elementType: "geometry", stylers: [{ color: "#f3f5f3" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#dce8ed" }] },
  { featureType: "road", elementType: "geometry.fill", stylers: [{ color: "#ffffff" }] },
  { featureType: "road", elementType: "geometry.stroke", stylers: [{ color: "#dfe5e7" }] },
  { featureType: "road", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
];

function groupEmployeePins(items: LiveEmployeeTrackingItem[], zoom: number, groupNearby: boolean) {
  const world = 256 * 2 ** zoom;
  const groups: Array<{ x: number; y: number; pins: Array<{
    item: LiveEmployeeTrackingItem; location: NonNullable<ReturnType<typeof trackingMarkerPosition>>;
  }> }> = [];
  for (const item of items) {
    const location = trackingMarkerPosition(item);
    if (!location) continue;
    const x = world * (location.longitude + 180) / 360;
    const latitude = Math.max(-85, Math.min(85, location.latitude)) * Math.PI / 180;
    const y = world * (0.5 - Math.asinh(Math.tan(latitude)) / (2 * Math.PI));
    const group = groupNearby ? groups.find((other) => {
      const dx = Math.abs(x - other.x);
      return Math.hypot(Math.min(dx, world - dx), y - other.y) < 45;
    }) : undefined;
    if (group) group.pins.push({ item, location });
    else groups.push({ x, y, pins: [{ item, location }] });
  }
  return groups;
}

function navigationArrow(rotation = 0) {
  return { path: "M 0 -10 L 7 8 L 0 4 L -7 8 Z", fillColor: "#2563eb",
    fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2, rotation, scale: 1.35 };
}

function routePadding(width: number, viewerControls?: boolean, panelOpen?: boolean) {
  if (!viewerControls) return { left: 36, right: 36, top: 36, bottom: 36 };
  if (width < 600) return { left: 28, right: 56, top: 30, bottom: panelOpen ? 152 : 92 };
  return { left: panelOpen ? 280 : 42, right: 78, top: 38, bottom: 85 };
}

export function LiveEmployeeTrackingMap({ items, geofences, history, routes, selectedId, viewportKey, onSelect, className, latestLocation, focusedLocation, eventMarkers, viewerControls, clusterEmployees = false, historical = false, locationClock, roadEdges = noRoadEdges, focusLocation, followPlayback, panelOpen, highlightedPath, showLatestArrow = true, describeCheckpoint, getCheckpointAddress }: Props) {
  const element = useRef<HTMLDivElement>(null);
  const fitted = useRef<string | null>(null);
  const routeBounds = useRef<google.maps.LatLngBounds | null>(null);
  const cursor = useRef<google.maps.Marker | null>(null);
  const cursorVisible = useRef(false);
  const lastHeading = useRef(0);
  const lastCameraMove = useRef(0);
  const manualPanAt = useRef(-Infinity);
  const [mapType, setMapType] = useState("roadmap");
  const [map, setMap] = useState<google.maps.Map | null>(null);
  const [zoom, setZoom] = useState(5);
  const photos = useRef(new Map<string, Promise<HTMLImageElement | null>>());
  const markerPositions = useRef(new Map<string, { lat: number; lng: number }>());
  const locationClockRef = useRef(locationClock);
  locationClockRef.current = locationClock;
  const configured = isGoogleMapsConfigured();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!configured) return;
    let cancelled = false;
    void loadGoogleMaps().then((maps) => {
      if (cancelled || !element.current) return;
      fitted.current = null;
      setMap(new maps.Map(element.current, {
        center: { lat: 20.59, lng: 78.96 }, zoom: 5, mapTypeControl: false, streetViewControl: false,
        fullscreenControl: false, gestureHandling: viewerControls ? "greedy" : "cooperative",
        zoomControl: !viewerControls && !clusterEmployees, styles: mapStyles,
      }));
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [configured, viewerControls, clusterEmployees]);

  useEffect(() => {
    if (!map || !clusterEmployees) return;
    const listener = map.addListener("zoom_changed", () => setZoom(map.getZoom()));
    return () => listener.remove();
  }, [map, clusterEmployees]);

  useEffect(() => {
    if (!map) return;
    let cancelled = false;
    const maps = window.google.maps;
    const overlays: Array<{ setMap: (map: google.maps.Map | null) => void }> = [];
    const listeners: google.maps.MapsEventListener[] = [];
    const bounds = new maps.LatLngBounds();
    const position = (point: { latitude: number; longitude: number }) => ({ lat: point.latitude, lng: point.longitude });
    const hasFocus = items.some((item) => item.employeeId === selectedId && trackingMarkerPosition(item)) || Boolean(history?.punches.length || history?.sessions.some((session) => session.points.length));

    for (const fence of geofences) {
      const color = fence.type === "OFFICE" ? "#2563eb" : "#7c3aed";
      const circle = new maps.Circle({
        map, center: position(fence), radius: fence.radiusMeters, clickable: false,
        strokeColor: color, strokeWeight: 2, strokeOpacity: 0.85, fillColor: color, fillOpacity: 0.11,
      });
      overlays.push(circle);
      const label = new maps.Marker({
        map, position: position(fence), title: `${fence.name} · ${fence.type === "OFFICE" ? "Office" : "Project"} · ${fence.radiusMeters} m`,
        icon: { path: maps.SymbolPath.CIRCLE, scale: 4, fillColor: color, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 1 },
      });
      overlays.push(label);
      const extent = circle.getBounds();
      if (!hasFocus && extent) bounds.union(extent);
    }

    const groups = groupEmployeePins(items, zoom, clusterEmployees);
    const clusterInfo = clusterEmployees ? new maps.InfoWindow() : null;
    for (const { pins } of groups) {
      const { item, location } = pins[0]!;
      if (pins.length > 1 && clusterInfo) {
        for (const member of pins) bounds.extend(position(member.location));
        const cluster = new maps.Marker({
          map, position: position(location), title: `${pins.length} employees at nearby locations`, zIndex: 20,
          icon: { path: maps.SymbolPath.CIRCLE, scale: 16, fillColor: "#1e40af", fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 },
          label: { text: String(pins.length), color: "#fff", fontWeight: "bold" },
        });
        overlays.push(cluster);
        listeners.push(cluster.addListener("click", () => {
          const list = document.createElement("div");
          list.className = "max-h-44 w-40 overflow-auto";
          for (const member of pins) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-blue-50";
            button.textContent = historical
              ? `${member.item.fullName} · Recorded ${formatTrackingRecordedTime(member.location.recordedAt)} IST`
              : member.item.fullName;
            button.onclick = () => onSelect(member.item.employeeId);
            list.append(button);
          }
          clusterInfo.setContent(list);
          clusterInfo.open({ map, anchor: cluster, shouldFocus: true });
        }));
        continue;
      }
      const selected = item.employeeId === selectedId;
      const clock = locationClockRef.current;
      const livePosition = !historical && item.locationStatus === "LIVE" && location === item.latestFix &&
        (!clock || clock.now - Date.parse(location.recordedAt) <=
          (item.reportingIntervalSeconds ?? clock.intervalSeconds) * EMPLOYEE_TRACKING_STALE_INTERVALS * 1000);
      const color = livePosition ? "#047857" : "#64748b";
      const shortName = item.fullName.length > 22 ? `${item.fullName.slice(0, 20)}…` : item.fullName;
      const nextPosition = position(location);
      const previousPosition = markerPositions.current.get(item.employeeId);
      const pin = new maps.Marker({
        map, position: historical ? nextPosition : previousPosition ?? nextPosition, clickable: true, zIndex: selected ? 30 : 10,
        title: historical ? `${item.fullName} · Historical location · Recorded ${formatTrackingRecordedTime(location.recordedAt)} IST`
          : `${item.fullName} · ${livePosition ? "Live" : "Last known location"}${item.locationStatus === "LIVE" ? "" : ` · ${TRACKING_STATUS_LABELS[item.locationStatus]}`}`,
        label: clusterEmployees && groups.length <= 8 && zoom >= 12
          ? { text: shortName, color: "#17243b", fontSize: "11px", fontWeight: "600" } : undefined,
        icon: createAvatarMarkerIcon(maps, item.fullName, color, selected),
      });
      if (!historical) markerPositions.current.set(item.employeeId, nextPosition);
      if (!historical && previousPosition && (previousPosition.lat !== nextPosition.lat || previousPosition.lng !== nextPosition.lng)) {
        const started = performance.now();
        const animate = (frameTime: number) => {
          if (cancelled) return;
          const progress = Math.min(1, (frameTime - started) / 450);
          const eased = progress * (2 - progress);
          pin.setPosition({
            lat: previousPosition.lat + (nextPosition.lat - previousPosition.lat) * eased,
            lng: previousPosition.lng + (nextPosition.lng - previousPosition.lng) * eased,
          });
          if (progress < 1) requestAnimationFrame(animate);
        };
        requestAnimationFrame(animate);
      }
      if (item.avatarUrl?.startsWith("/api/")) {
        const url = `${API_URL}${item.avatarUrl}`;
        let photo = photos.current.get(url);
        if (!photo) {
          photo = loadEmployeeMarkerPhoto(url);
          photos.current.set(url, photo);
        }
        void photo.then((image) => {
          if (!cancelled && image) pin.setIcon(createAvatarMarkerIcon(maps, item.fullName, color, selected, image));
        });
      }
      listeners.push(pin.addListener("click", () => onSelect(item.employeeId)));
      overlays.push(pin);
      if (!hasFocus || selected) bounds.extend(position(location));
    }

    for (const [index, session] of (routes ?? []).entries()) {
      const strokeColor = index % 2 === 0 ? "#17365d" : "#315b91";
      for (const segment of session.paths) {
        for (const displayPath of displayRoutePaths(segment, roadEdges)) {
          const path = displayPath.map(position);
          if (path.length > 1) overlays.push(new maps.Polyline({ map, path, strokeColor, strokeWeight: 3, strokeOpacity: 0.95 }));
          for (const point of path) bounds.extend(point);
        }
      }
    }

    for (const punch of history?.punches ?? []) {
      const point = position(punch);
      overlays.push(new maps.Marker({
        map, position: point, title: `Attendance ${punch.kind}`, zIndex: 20,
        icon: { path: maps.SymbolPath.CIRCLE, scale: 10, fillColor: punch.kind === "IN" ? "#047857" : "#be123c",
          fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 },
        label: { text: punch.kind, color: "#fff", fontWeight: "bold" },
      }));
      bounds.extend(point);
    }

    const info = describeCheckpoint && maps.InfoWindow ? new maps.InfoWindow({ disableAutoPan: true }) : null;
    let infoGeneration = 0;
    let pinned: google.maps.Marker | undefined;
    if (info) listeners.push(info.addListener("closeclick", () => { pinned = undefined; }));
    const describePin = (pin: google.maps.Marker, checkpoint: { latitude: number; longitude: number },
      details: { title: string; time: string; duration?: string }) => {
      if (!info) return;
      const open = () => {
        const generation = ++infoGeneration;
        const root = document.createElement("div");
        root.className = "space-y-1 text-xs text-slate-700";
        const title = document.createElement("strong");
        title.textContent = details.title;
        const time = document.createElement("div");
        time.textContent = [details.time, details.duration].filter(Boolean).join(" · ");
        const address = document.createElement("div");
        root.append(title, time, address);
        info.setContent(root);
        info.open({ map, anchor: pin, shouldFocus: false });
        void getCheckpointAddress?.(checkpoint).then((label) => {
          if (!cancelled && generation === infoGeneration && label) address.textContent = label;
        });
      };
      listeners.push(pin.addListener("mouseover", () => { if (!pinned) open(); }));
      listeners.push(pin.addListener("mouseout", () => {
        if (!pinned) { infoGeneration++; info.close(); }
      }));
      listeners.push(pin.addListener("click", () => { pinned = pin; open(); }));
    };
    for (const event of eventMarkers ?? []) {
      if (!event.point || (event.kind !== "start" && event.kind !== "stop" && event.kind !== "end" && event.kind !== "gap")) continue;
      const checkpoint = event.point;
      const styles = {
        start: { title: "Started", color: "#047857", path: maps.SymbolPath.CIRCLE, scale: 7 },
        stop: { title: "Stopped", color: "#ea580c", path: maps.SymbolPath.CIRCLE, scale: 5 },
        gap: { title: "Tracking gap", color: "#64748b", path: maps.SymbolPath.CIRCLE, scale: 5 },
        end: { title: "Ended", color: "#be123c", path: "M -5 -5 H 5 V 5 H -5 Z", scale: 1.25 },
      }[event.kind];
      const point = position(checkpoint);
      const details = describeCheckpoint?.(event);
      const pin = new maps.Marker({ map, position: point, title: styles.title, zIndex: 21,
        icon: { path: styles.path, scale: styles.scale, fillColor: styles.color, fillOpacity: 1, strokeColor: "#fff", strokeWeight: 2 },
      });
      overlays.push(pin);
      bounds.extend(point);
      if (details) describePin(pin, checkpoint, details);
    }

    if (latestLocation) {
      const point = position(latestLocation);
      if (showLatestArrow) {
        const pin = new maps.Marker({ map, position: point, title: "Latest recorded location",
          zIndex: 25, icon: navigationArrow(latestLocation.heading) });
        overlays.push(pin);
        const latestTime = Date.parse(latestLocation.recordedAt ?? "");
        if (describeCheckpoint && Number.isFinite(latestTime)) describePin(pin, latestLocation, {
          ...describeCheckpoint({ kind: "travel", time: latestTime }), title: "Latest recorded location",
        });
      }
      bounds.extend(point);
    }

    routeBounds.current = bounds.isEmpty() ? null : bounds;
    const fitKey = viewerControls ? `${viewportKey}:${Boolean(panelOpen)}` : viewportKey;
    if (bounds.isEmpty()) fitted.current = null;
    if (!bounds.isEmpty() && fitted.current !== fitKey) {
      fitted.current = fitKey;
      if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
        map.setCenter(bounds.getCenter());
        map.setZoom(16);
      } else map.fitBounds(bounds, routePadding(element.current?.clientWidth ?? 0, viewerControls, panelOpen));
    }

    return () => {
      cancelled = true;
      info?.close();
      clusterInfo?.close();
      for (const listener of listeners) listener.remove();
      for (const overlay of overlays) overlay.setMap(null);
    };
  }, [map, items, geofences, selectedId, history, routes, viewportKey, onSelect, latestLocation, eventMarkers, roadEdges, showLatestArrow, describeCheckpoint, getCheckpointAddress, viewerControls, panelOpen, clusterEmployees, historical, zoom]);

  useEffect(() => {
    if (!map || !viewerControls) return;
    const drag = map.addListener("dragstart", () => { manualPanAt.current = performance.now(); });
    const end = map.addListener("dragend", () => { manualPanAt.current = performance.now(); });
    return () => { drag.remove(); end.remove(); };
  }, [map, viewerControls]);

  useEffect(() => {
    if (!map || !focusLocation) return;
    map.panTo({ lat: focusLocation.point.latitude, lng: focusLocation.point.longitude });
  }, [map, focusLocation]);

  useEffect(() => {
    if (!map || !highlightedPath) return;
    const maps = window.google.maps;
    const bounds = new maps.LatLngBounds();
    const lines = displayRoutePaths(highlightedPath, roadEdges).map((path) => {
      const coordinates = path.map(({ latitude, longitude }) => ({ lat: latitude, lng: longitude }));
      for (const point of coordinates) bounds.extend(point);
      return new maps.Polyline({ map, path: coordinates, strokeColor: "#2563eb", strokeWeight: 5, strokeOpacity: 1, zIndex: 10 });
    });
    if (!bounds.isEmpty()) map.fitBounds(bounds, routePadding(element.current?.clientWidth ?? 0, viewerControls, panelOpen));
    return () => { for (const line of lines) line.setMap(null); };
  }, [map, highlightedPath, roadEdges, viewerControls, panelOpen]);

  useEffect(() => () => {
    cursor.current?.setMap(null);
    cursor.current = null;
    cursorVisible.current = false;
  }, [map]);
  useEffect(() => {
    if (!map) return;
    if (!focusedLocation) {
      if (cursorVisible.current) cursor.current?.setMap(null);
      cursorVisible.current = false;
      lastHeading.current = 0;
      return;
    }
    const position = { lat: focusedLocation.latitude, lng: focusedLocation.longitude };
    const maps = window.google.maps;
    lastHeading.current = focusedLocation.heading ?? lastHeading.current;
    const icon = navigationArrow(lastHeading.current);
    if (cursor.current) {
      cursor.current.setPosition(position);
      cursor.current.setIcon(icon);
      if (!cursorVisible.current) cursor.current.setMap(map);
    } else {
      cursor.current = new maps.Marker({ map, position, title: "Playback location", zIndex: 40, icon });
    }
    cursorVisible.current = true;
    if (followPlayback && element.current) {
      const now = performance.now();
      const bounds = map.getBounds();
      const size = element.current;
      if (bounds && size.clientWidth && size.clientHeight && now - lastCameraMove.current > 400 && now - manualPanAt.current > 2_000) {
        const padding = routePadding(size.clientWidth, viewerControls, panelOpen);
        const ne = bounds.getNorthEast(), sw = bounds.getSouthWest();
        const latSpan = ne.lat() - sw.lat(), lngSpan = (ne.lng() - sw.lng() + 360) % 360;
        const x = ((position.lng - sw.lng() + 360) % 360) / lngSpan * size.clientWidth;
        const y = (ne.lat() - position.lat) / latSpan * size.clientHeight;
        if (!bounds.contains(position) || x < padding.left || x > size.clientWidth - padding.right ||
            y < padding.top || y > size.clientHeight - padding.bottom) {
          map.panTo(position);
          map.panBy((padding.right - padding.left) / 2, (padding.bottom - padding.top) / 2);
          lastCameraMove.current = now;
        }
      }
    }
  }, [map, focusedLocation, followPlayback, panelOpen, viewerControls]);

  const recenter = () => {
    const bounds = routeBounds.current;
    if (!map || !bounds) return;
    if (bounds.getNorthEast().equals(bounds.getSouthWest())) {
      map.setCenter(bounds.getCenter());
      map.setZoom(16);
    } else map.fitBounds(bounds, routePadding(element.current?.clientWidth ?? 0, viewerControls, panelOpen));
  };

  return (
    <div className={cn("relative min-h-[320px] overflow-hidden rounded-xl border border-stone-200 bg-stone-100 lg:min-h-[480px]", className)}>
      <div className="absolute inset-0" ref={element} role="region" aria-label="Employee GPS locations and geofence map" />
      {(viewerControls || clusterEmployees) && map && <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
        <select aria-label="Map type" value={mapType} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs shadow-sm"
          onChange={(event) => { setMapType(event.target.value); map.setMapTypeId(event.target.value); }}>
          <option value="roadmap">Map</option><option value="satellite">Satellite</option>
        </select>
        <div className="flex flex-col divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white shadow-sm">
          <button type="button" aria-label="Zoom in" className="p-2 hover:bg-blue-50" onClick={() => map.setZoom(map.getZoom() + 1)}><Plus size={17} /></button>
          <button type="button" aria-label="Zoom out" className="p-2 hover:bg-blue-50" onClick={() => map.setZoom(map.getZoom() - 1)}><Minus size={17} /></button>
          <button type="button" aria-label={clusterEmployees ? "Fit employee locations" : "Recenter route"} className="p-2 hover:bg-blue-50" onClick={recenter}><LocateFixed size={17} /></button>
        </div>
      </div>}
      {(!configured || failed || !map) && (
        <div className="absolute inset-0 grid place-content-center gap-2 p-6 text-center text-sm text-stone-600">
          <MapPin className="mx-auto h-6 w-6" aria-hidden="true" />
          <p>{!configured ? "The map needs the existing Google Maps configuration." :
            failed ? "The map could not load." : "Loading map…"}</p>
        </div>
      )}
    </div>
  );
}
