import { describe, expect, it, vi } from "vitest";
import {
  ATTENDANCE_RADIUS_METERS,
  formatCoordinate,
  formatReverseGeocodeAddress,
  getSatelliteLayerConfig,
  isValidLatLng,
  MAX_MAP_ZOOM,
  NOMINATIM_REVERSE_URL,
  NOMINATIM_SEARCH_URL,
  normalizeLongitude,
  OSM_MAX_NATIVE_ZOOM,
  parseCoordinatePair,
  PRECISE_GPS_ZOOM,
  REVERSE_GEOCODE_FAILURE_MESSAGE,
  reverseGeocodeLocation,
  SEARCH_NOT_FOUND_MESSAGE,
  searchLocations,
  SELECTED_MAP_ZOOM,
} from "./mapLocation";

describe("map location helpers", () => {
  it("keeps the visual radius aligned with the 50 m attendance geofence", () => {
    expect(ATTENDANCE_RADIUS_METERS).toBe(50);
  });

  it("validates latitude/longitude ranges", () => {
    expect(isValidLatLng(13.1143, 80.1548)).toBe(true);
    expect(isValidLatLng(-90, -180)).toBe(true);
    expect(isValidLatLng(90.0001, 80)).toBe(false);
    expect(isValidLatLng(13, -180.5)).toBe(false);
    expect(isValidLatLng(Number.NaN, 80)).toBe(false);
    expect(isValidLatLng("13", 80)).toBe(false);
  });

  it("parses saved/detected form coordinates for opening the map", () => {
    expect(parseCoordinatePair("13.114300", "80.154800")).toEqual({ latitude: 13.1143, longitude: 80.1548 });
    expect(parseCoordinatePair(13.1, 80.2)).toEqual({ latitude: 13.1, longitude: 80.2 });
    expect(parseCoordinatePair("", "80.15")).toBeNull();
    expect(parseCoordinatePair("13.1", undefined)).toBeNull();
    expect(parseCoordinatePair("abc", "80")).toBeNull();
    expect(parseCoordinatePair("95", "80")).toBeNull();
  });

  it("wraps longitudes after panning across the antimeridian", () => {
    expect(normalizeLongitude(80.2)).toBe(80.2);
    expect(normalizeLongitude(440.2)).toBeCloseTo(80.2, 6);
    expect(normalizeLongitude(-279.8)).toBeCloseTo(80.2, 6);
  });

  it("formats coordinates to 6 decimals like the form fields", () => {
    expect(formatCoordinate(13.11429876)).toBe("13.114299");
  });

  it("exposes high-zoom constants for property-level selection and the exact empty-search guidance", () => {
    expect(MAX_MAP_ZOOM).toBeGreaterThanOrEqual(20);
    expect(OSM_MAX_NATIVE_ZOOM).toBe(19);
    expect(PRECISE_GPS_ZOOM).toBeGreaterThanOrEqual(SELECTED_MAP_ZOOM);
    expect(SEARCH_NOT_FOUND_MESSAGE).toBe(
      "Location not found. Try searching a nearby street or landmark, or use Find My Current Location and move the marker manually.",
    );
  });

  it("validates satellite tile configuration and returns null when unconfigured or invalid", () => {
    expect(getSatelliteLayerConfig({})).toBeNull();
    expect(
      getSatelliteLayerConfig({ VITE_SATELLITE_TILE_URL: "http://insecure.example/{z}/{x}/{y}.jpg" }),
    ).toBeNull();
    expect(
      getSatelliteLayerConfig({ VITE_SATELLITE_TILE_URL: "https://missing-placeholders.example/tiles" }),
    ).toBeNull();

    const configured = getSatelliteLayerConfig({
      VITE_SATELLITE_TILE_URL: "https://tiles.example.com/satellite/{z}/{x}/{y}.jpg",
      VITE_SATELLITE_ATTRIBUTION: "© Example Satellite",
      VITE_SATELLITE_MAX_NATIVE_ZOOM: "20",
    });
    expect(configured).toEqual({
      tileUrl: "https://tiles.example.com/satellite/{z}/{x}/{y}.jpg",
      attribution: "© Example Satellite",
      maxNativeZoom: 20,
    });
  });
});

describe("searchLocations", () => {
  it("queries Nominatim and maps valid results", async () => {
    const fetchFn = vi.fn(async (_url: string) =>
      new Response(
        JSON.stringify([
          { place_id: 1, display_name: "Ambattur, Chennai, Tamil Nadu, India", lat: "13.1143", lon: "80.1548" },
          { place_id: 2, display_name: "Broken", lat: "abc", lon: "80" },
        ]),
        { status: 200 },
      ),
    );
    const results = await searchLocations("Ambattur, Chennai", { fetchFn });
    expect(results).toEqual([
      { id: "1", label: "Ambattur, Chennai, Tamil Nadu, India", latitude: 13.1143, longitude: 80.1548 },
    ]);
    const url = new URL(fetchFn.mock.calls[0]![0]);
    expect(`${url.origin}${url.pathname}`).toBe(NOMINATIM_SEARCH_URL);
    expect(url.searchParams.get("q")).toBe("Ambattur, Chennai");
    expect(url.searchParams.get("format")).toBe("jsonv2");
    // No API keys are sent
    expect([...url.searchParams.keys()].some((k) => /key|token/i.test(k))).toBe(false);
  });

  it("does not query for very short input", async () => {
    const fetchFn = vi.fn();
    expect(await searchLocations("ab", { fetchFn })).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws on provider errors so the UI can fall back to manual entry", async () => {
    const fetchFn = vi.fn(async () => new Response("rate limited", { status: 429 }));
    await expect(searchLocations("Ambattur", { fetchFn })).rejects.toThrow(/429/);
  });
});

describe("formatReverseGeocodeAddress & reverseGeocodeLocation", () => {
  it("formats area, city, state and postal code cleanly when house/street are absent", () => {
    const formatted = formatReverseGeocodeAddress({
      address: {
        suburb: "Ambattur",
        city: "Chennai",
        state: "Tamil Nadu",
        postcode: "600053",
        country: "India",
      },
    });
    expect(formatted).toBe("Ambattur, Chennai, Tamil Nadu 600053");
  });

  it("includes building/house number and street while deduplicating repeated components", () => {
    const formatted = formatReverseGeocodeAddress({
      name: "Ambattur",
      address: {
        building: "Sri Sai Tower",
        house_number: "Plot 12",
        road: "MTH Road",
        suburb: "Ambattur",
        town: "Ambattur",
        city: "Chennai",
        state_district: "Chennai",
        state: "Tamil Nadu",
        postcode: "600053",
      },
    });
    expect(formatted).toBe(
      "Sri Sai Tower, Plot 12, MTH Road, Ambattur, Chennai, Tamil Nadu 600053",
    );
  });

  it("falls back to display_name when structured address fields are missing, and returns null on error", () => {
    expect(
      formatReverseGeocodeAddress({
        display_name: "OMR Phase 2, Sholinganallur, Chennai, Chennai, Tamil Nadu",
      }),
    ).toBe("OMR Phase 2, Sholinganallur, Chennai, Tamil Nadu");
    expect(formatReverseGeocodeAddress({ error: "Unable to geocode" })).toBeNull();
    expect(formatReverseGeocodeAddress(null)).toBeNull();
  });

  it("queries Nominatim reverse endpoint and returns the formatted site address", async () => {
    const fetchFn = vi.fn(async (_url: string) =>
      new Response(
        JSON.stringify({
          address: {
            road: "CTH Road",
            suburb: "Ambattur",
            city: "Chennai",
            state: "Tamil Nadu",
            postcode: "600053",
          },
        }),
        { status: 200 },
      ),
    );
    const address = await reverseGeocodeLocation(13.1143, 80.1548, { fetchFn });
    expect(address).toBe("CTH Road, Ambattur, Chennai, Tamil Nadu 600053");
    const url = new URL(fetchFn.mock.calls[0]![0]);
    expect(`${url.origin}${url.pathname}`).toBe(NOMINATIM_REVERSE_URL);
    expect(url.searchParams.get("lat")).toBe("13.1143");
    expect(url.searchParams.get("lon")).toBe("80.1548");
    expect(url.searchParams.get("format")).toBe("jsonv2");
    expect(url.searchParams.get("addressdetails")).toBe("1");
  });

  it("throws the exact non-blocking failure message when reverse geocoding fails", async () => {
    expect(REVERSE_GEOCODE_FAILURE_MESSAGE).toBe(
      "Location selected, but the address could not be detected. Please enter the site address manually.",
    );
    const failingFetch = vi.fn(async () => new Response("error", { status: 503 }));
    await expect(
      reverseGeocodeLocation(13.1143, 80.1548, { fetchFn: failingFetch }),
    ).rejects.toThrow(REVERSE_GEOCODE_FAILURE_MESSAGE);

    const emptyFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: "Unable to geocode" }), { status: 200 }),
    );
    await expect(
      reverseGeocodeLocation(13.1143, 80.1548, { fetchFn: emptyFetch }),
    ).rejects.toThrow(REVERSE_GEOCODE_FAILURE_MESSAGE);

    await expect(reverseGeocodeLocation(95, 80, { fetchFn: emptyFetch })).rejects.toThrow(
      REVERSE_GEOCODE_FAILURE_MESSAGE,
    );
  });
});

