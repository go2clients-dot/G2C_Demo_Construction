/**
 * Pure helpers for the Project Site map location picker.
 * Map tiles: OpenStreetMap. Geocoding: OpenStreetMap Nominatim (public, keyless).
 * No API keys or secrets are used in the frontend.
 */

/**
 * Visual reference only: mirrors the Employee Self-Attendance geofence radius enforced by the API.
 * Changing this value does NOT change attendance validation.
 */
export const ATTENDANCE_RADIUS_METERS = 50;

export const NOMINATIM_SEARCH_URL = "https://nominatim.openstreetmap.org/search";
export const NOMINATIM_REVERSE_URL = "https://nominatim.openstreetmap.org/reverse";
export const OSM_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';

export const OSM_MAX_NATIVE_ZOOM = 19;
export const MAX_MAP_ZOOM = 20;
export const SELECTED_MAP_ZOOM = 17;
export const PRECISE_GPS_ZOOM = 18;

export const SEARCH_NOT_FOUND_MESSAGE =
  "Location not found. Try searching a nearby street or landmark, or use Find My Current Location and move the marker manually.";

export const REVERSE_GEOCODE_FAILURE_MESSAGE =
  "Location selected, but the address could not be detected. Please enter the site address manually.";

export type MapLayerType = "street" | "satellite";

export interface SatelliteLayerConfig {
  tileUrl: string;
  attribution: string;
  maxNativeZoom: number;
}

/**
 * Returns licensed satellite tile configuration from environment variables when provided,
 * or null when no satellite provider is configured. Avoids unlicensed/hardcoded imagery URLs.
 */
export function getSatelliteLayerConfig(
  env: Record<string, unknown> = (import.meta as unknown as { env?: Record<string, unknown> }).env ?? {},
): SatelliteLayerConfig | null {
  const rawUrl = typeof env.VITE_SATELLITE_TILE_URL === "string" ? env.VITE_SATELLITE_TILE_URL.trim() : "";
  if (!rawUrl) return null;
  if (!rawUrl.startsWith("https://") || !rawUrl.includes("{z}") || !rawUrl.includes("{x}") || !rawUrl.includes("{y}")) {
    return null;
  }
  const rawAttribution =
    typeof env.VITE_SATELLITE_ATTRIBUTION === "string" && env.VITE_SATELLITE_ATTRIBUTION.trim()
      ? env.VITE_SATELLITE_ATTRIBUTION.trim()
      : "Satellite imagery &copy; configured provider";
  const rawMaxZoom = Number(env.VITE_SATELLITE_MAX_NATIVE_ZOOM);
  const maxNativeZoom =
    Number.isInteger(rawMaxZoom) && rawMaxZoom >= 10 && rawMaxZoom <= 22 ? rawMaxZoom : 19;
  return {
    tileUrl: rawUrl,
    attribution: rawAttribution,
    maxNativeZoom,
  };
}

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface LocationSearchResult extends LatLng {
  id: string;
  label: string;
}

export function isValidLatLng(latitude: unknown, longitude: unknown): boolean {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/** Parses the form's latitude/longitude strings; returns null unless both are present and valid. */
export function parseCoordinatePair(
  latitude: string | number | null | undefined,
  longitude: string | number | null | undefined,
): LatLng | null {
  if (latitude === null || latitude === undefined || longitude === null || longitude === undefined) {
    return null;
  }
  if (String(latitude).trim() === "" || String(longitude).trim() === "") return null;
  const lat = Number(latitude);
  const lng = Number(longitude);
  return isValidLatLng(lat, lng) ? { latitude: lat, longitude: lng } : null;
}

/** Wraps longitudes outside [-180, 180] (Leaflet allows panning across the antimeridian). */
export function normalizeLongitude(longitude: number): number {
  if (longitude >= -180 && longitude <= 180) return longitude;
  return ((((longitude + 180) % 360) + 360) % 360) - 180;
}

export function formatCoordinate(value: number): string {
  return value.toFixed(6);
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Searches an address / area / locality / city / landmark via Nominatim.
 * Called only on explicit search (no autocomplete) to respect the Nominatim usage policy.
 */
export async function searchLocations(
  query: string,
  options: { fetchFn?: FetchLike; signal?: AbortSignal; limit?: number } = {},
): Promise<LocationSearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 3) return [];
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const params = new URLSearchParams({
    q: trimmed,
    format: "jsonv2",
    limit: String(options.limit ?? 6),
    addressdetails: "0",
    "accept-language": "en",
  });
  const response = await fetchFn(`${NOMINATIM_SEARCH_URL}?${params.toString()}`, {
    headers: { Accept: "application/json" },
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(`Location search failed (HTTP ${response.status}).`);
  }
  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) return [];
  const results: LocationSearchResult[] = [];
  for (const item of payload as Array<Record<string, unknown>>) {
    const latitude = Number(item.lat);
    const longitude = Number(item.lon);
    if (!isValidLatLng(latitude, longitude)) continue;
    results.push({
      id: String(item.place_id ?? `${latitude},${longitude}`),
      label: String(item.display_name ?? `${latitude}, ${longitude}`),
      latitude,
      longitude,
    });
  }
  return results;
}

/**
 * Formats a Nominatim reverse-geocoding payload into a clean, deduplicated address string.
 * Prefers house/building, street/road, area/locality, city, and state + postal code without
 * inventing missing components. Returns null if no usable address data is present.
 */
export function formatReverseGeocodeAddress(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (record.error) return null;

  const parts: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (value: unknown) => {
    if (typeof value !== "string") return;
    const cleaned = value.trim().replace(/\s+/g, " ");
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(cleaned);
  };

  const addr =
    record.address && typeof record.address === "object"
      ? (record.address as Record<string, unknown>)
      : null;

  if (addr) {
    // 1. House / building name or number
    for (const key of [
      "house_name",
      "building",
      "amenity",
      "office",
      "shop",
      "commercial",
      "industrial",
      "house_number",
      "plot",
    ]) {
      pushUnique(addr[key]);
    }
    if (typeof record.name === "string" && record.name.trim()) {
      const topName = record.name.trim();
      const lowerName = topName.toLowerCase();
      const duplicatesAreaOrRoad = [
        addr.road,
        addr.street,
        addr.neighbourhood,
        addr.suburb,
        addr.quarter,
        addr.locality,
        addr.village,
        addr.town,
        addr.city,
        addr.state,
      ].some((v) => typeof v === "string" && v.trim().toLowerCase() === lowerName);
      if (!duplicatesAreaOrRoad) {
        pushUnique(topName);
      }
    }

    // 2. Street / road
    for (const key of ["road", "street", "pedestrian", "footway", "residential", "highway"]) {
      if (typeof addr[key] === "string" && String(addr[key]).trim()) {
        pushUnique(addr[key]);
        break;
      }
    }

    // 3. Area / locality
    for (const key of ["neighbourhood", "suburb", "quarter", "locality", "hamlet", "village"]) {
      pushUnique(addr[key]);
    }

    // 4. City / town / municipality
    for (const key of ["city", "town", "municipality", "city_district", "county", "state_district"]) {
      if (typeof addr[key] === "string" && String(addr[key]).trim()) {
        pushUnique(addr[key]);
        break;
      }
    }

    // 5. State and postal code (combined as "State Postcode" when both exist)
    const state = typeof addr.state === "string" ? addr.state.trim() : "";
    const postcode = typeof addr.postcode === "string" ? addr.postcode.trim() : "";
    if (state && postcode && !seen.has(state.toLowerCase()) && !seen.has(postcode.toLowerCase())) {
      seen.add(state.toLowerCase());
      seen.add(postcode.toLowerCase());
      parts.push(`${state} ${postcode}`);
    } else {
      pushUnique(state);
      pushUnique(postcode);
    }
  }

  if (parts.length === 0 && typeof record.display_name === "string") {
    for (const segment of record.display_name.split(",")) {
      pushUnique(segment);
    }
  }

  const formatted = parts.join(", ").slice(0, 500).trim();
  return formatted.length >= 3 ? formatted : null;
}

/**
 * Retrieves a formatted site address for the given coordinates via Nominatim reverse geocoding.
 * Throws an Error with REVERSE_GEOCODE_FAILURE_MESSAGE if reverse geocoding fails or returns no address.
 */
export async function reverseGeocodeLocation(
  latitude: number,
  longitude: number,
  options: { fetchFn?: FetchLike; signal?: AbortSignal } = {},
): Promise<string> {
  if (!isValidLatLng(latitude, longitude)) {
    throw new Error(REVERSE_GEOCODE_FAILURE_MESSAGE);
  }
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const params = new URLSearchParams({
    lat: String(latitude),
    lon: String(longitude),
    format: "jsonv2",
    addressdetails: "1",
    "accept-language": "en",
  });
  let response: Response;
  try {
    response = await fetchFn(`${NOMINATIM_REVERSE_URL}?${params.toString()}`, {
      headers: { Accept: "application/json" },
      signal: options.signal,
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    throw new Error(REVERSE_GEOCODE_FAILURE_MESSAGE);
  }
  if (!response.ok) {
    throw new Error(REVERSE_GEOCODE_FAILURE_MESSAGE);
  }
  const payload = (await response.json()) as unknown;
  const formatted = formatReverseGeocodeAddress(payload);
  if (!formatted) {
    throw new Error(REVERSE_GEOCODE_FAILURE_MESSAGE);
  }
  return formatted;
}


