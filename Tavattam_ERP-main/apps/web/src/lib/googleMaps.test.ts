import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyGoogleSearchError,
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  fetchLocationSuggestions,
  getGoogleMapsApiKey,
  GoogleMapsAuthError,
  GoogleMapsSearchError,
  INDIA_BOUNDS,
  isAreaLevelLocation,
  isGoogleMapsConfigured,
  loadGoogleMaps,
  MissingGoogleMapsApiKeyError,
  onGoogleMapsAuthFailure,
  PRECISE_GPS_ZOOM,
  reverseGeocodeWithGoogle,
  searchGoogleLocation,
  SELECTED_MAP_ZOOM,
  tryParseCoordinateQuery,
} from "./googleMaps";
import { ATTENDANCE_RADIUS_METERS, formatCoordinate, isValidLatLng, parseCoordinatePair } from "./mapLocation";

describe("Google Maps configuration & constants", () => {
  it("defines accurate bounds and zoom levels for site selection", () => {
    expect(INDIA_BOUNDS.south).toBeLessThan(INDIA_BOUNDS.north);
    expect(INDIA_BOUNDS.west).toBeLessThan(INDIA_BOUNDS.east);
    expect(DEFAULT_MAP_CENTER.lat).toBeGreaterThanOrEqual(INDIA_BOUNDS.south);
    expect(DEFAULT_MAP_CENTER.lat).toBeLessThanOrEqual(INDIA_BOUNDS.north);
    expect(DEFAULT_MAP_ZOOM).toBe(5);
    expect(SELECTED_MAP_ZOOM).toBe(17);
    expect(PRECISE_GPS_ZOOM).toBe(18);
  });

  it("handles missing API key gracefully", async () => {
    if (!getGoogleMapsApiKey()) {
      expect(isGoogleMapsConfigured()).toBe(false);
      await expect(loadGoogleMaps()).rejects.toThrow(MissingGoogleMapsApiKeyError);
    }
  });

  it("detects and trims configured API key correctly", () => {
    const originalEnv = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    try {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = "  AIzaSyMockKeyForVerification  ";
      expect(getGoogleMapsApiKey()).toBe("AIzaSyMockKeyForVerification");
      expect(isGoogleMapsConfigured()).toBe(true);
    } finally {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = originalEnv;
    }
  });

  it("reverseGeocodeWithGoogle returns null safely when google geocoder is not initialized", async () => {
    const address = await reverseGeocodeWithGoogle(13.1143, 80.1548);
    expect(address).toBeNull();
  });

  it("reverseGeocodeWithGoogle calls Geocoder and extracts formatted_address when available", async () => {
    const mockGeocode = vi.fn((_request, callback) => {
      callback(
        [{ formatted_address: "Ambattur Industrial Estate, Chennai, Tamil Nadu 600058, India" }],
        "OK",
      );
    });

    function MockGeocoder(this: any) {
      this.geocode = mockGeocode;
    }

    (globalThis as any).window = {
      google: {
        maps: {
          Geocoder: MockGeocoder,
        },
      },
    };

    const address = await reverseGeocodeWithGoogle(13.1143, 80.1548);
    expect(address).toBe("Ambattur Industrial Estate, Chennai, Tamil Nadu 600058, India");
    expect(mockGeocode).toHaveBeenCalledWith(
      { location: { lat: 13.1143, lng: 80.1548 } },
      expect.any(Function),
    );

    delete (globalThis as any).window;
  });

  it("preserves 50-meter attendance circle radius and coordinate precision", () => {
    expect(ATTENDANCE_RADIUS_METERS).toBe(50);
    expect(formatCoordinate(13.1143004)).toBe("13.114300");
    expect(isValidLatLng(13.1143, 80.1548)).toBe(true);

    const parsed = parseCoordinatePair("13.114300", "80.154800");
    expect(parsed).toEqual({ latitude: 13.1143, longitude: 80.1548 });
  });

  it("awaits google.maps.importLibrary when loading=async bootstrap loads before Map is populated, and deduplicates concurrent calls", async () => {
    const originalEnv = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    const originalWindow = (globalThis as any).window;
    const originalDocument = (globalThis as any).document;

    try {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = "AIzaSyMockKeyForAsyncTest";

      const appendedScripts: any[] = [];
      const mapsNamespace: any = {
        importLibrary: vi.fn(async (lib: string) => {
          if (lib === "maps") mapsNamespace.Map = function MockMap() { };
          if (lib === "places") mapsNamespace.places = { Autocomplete: function MockAutocomplete() { } };
          if (lib === "geocoding") mapsNamespace.Geocoder = function MockGeocoder() { };
          return {};
        }),
      };

      (globalThis as any).window = { google: undefined };
      (globalThis as any).document = {
        querySelector: vi.fn(() => null),
        createElement: vi.fn(() => ({
          type: "",
          async: false,
          defer: false,
          src: "",
          dataset: {},
          onload: null as null | (() => void),
          onerror: null as null | (() => void),
          remove: vi.fn(),
        })),
        head: {
          appendChild: vi.fn((script: any) => {
            appendedScripts.push(script);
          }),
        },
      };

      // Concurrent calls should inject only one script and share the same promise
      const p1 = loadGoogleMaps();
      const p2 = loadGoogleMaps();
      expect(appendedScripts).toHaveLength(1);
      expect(appendedScripts[0].src).toContain("loading=async");
      expect(appendedScripts[0].src).toContain("authReferrerPolicy=origin");

      // Simulate Google's loading=async bootstrap: importLibrary exists on onload, Map does not yet exist
      (globalThis as any).window.google = { maps: mapsNamespace };
      appendedScripts[0].onload();

      const [res1, res2] = await Promise.all([p1, p2]);
      expect(res1).toBe(mapsNamespace);
      expect(res2).toBe(mapsNamespace);
      expect(mapsNamespace.importLibrary).toHaveBeenCalledWith("maps");
      expect(mapsNamespace.importLibrary).toHaveBeenCalledWith("places");
      expect(mapsNamespace.importLibrary).toHaveBeenCalledWith("geocoding");
    } finally {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = originalEnv;
      (globalThis as any).window = originalWindow;
      (globalThis as any).document = originalDocument;
    }
  });

  it("resolves successfully when script onload fires before google.maps namespace finishes initializing (first-open race condition)", async () => {
    const originalEnv = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    const originalWindow = (globalThis as any).window;
    const originalDocument = (globalThis as any).document;

    try {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = "AIzaSyMockKeyForFirstOpenTest";

      const appendedScripts: any[] = [];
      const mockMap = function MockMap() {};
      const mockAutocomplete = function MockAutocomplete() {};
      const mockGeocoder = function MockGeocoder() {};

      (globalThis as any).window = {};
      (globalThis as any).document = {
        querySelector: vi.fn(() => null),
        createElement: vi.fn(() => ({
          type: "",
          async: false,
          defer: false,
          src: "",
          dataset: {},
          onload: null as null | (() => void),
          onerror: null as null | (() => void),
          remove: vi.fn(),
        })),
        head: {
          appendChild: vi.fn((script: any) => {
            appendedScripts.push(script);
          }),
        },
      };

      const loadPromise = loadGoogleMaps();
      expect(appendedScripts).toHaveLength(1);

      // Simulate first-open race condition: script.onload fires while window.google is still undefined
      appendedScripts[0].onload();

      // 40ms later, Google Maps finishes internal async initialization
      setTimeout(() => {
        (globalThis as any).window.google = {
          maps: {
            Map: mockMap,
            places: { Autocomplete: mockAutocomplete },
            Geocoder: mockGeocoder,
          },
        };
      }, 40);

      const maps = await loadPromise;
      expect(maps).toBeDefined();
      expect(maps.Map).toBe(mockMap);
      expect(maps.places.Autocomplete).toBe(mockAutocomplete);
      expect(maps.Geocoder).toBe(mockGeocoder);
    } finally {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = originalEnv;
      (globalThis as any).window = originalWindow;
      (globalThis as any).document = originalDocument;
    }
  });

  it("clears failed loadPromise so retries work and notifies auth failure listeners", async () => {
    const originalEnv = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    const originalWindow = (globalThis as any).window;
    const originalDocument = (globalThis as any).document;

    try {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = "AIzaSyMockKeyForRetryTest";
      const scripts: any[] = [];
      (globalThis as any).window = {};
      (globalThis as any).document = {
        querySelector: vi.fn(() => null),
        createElement: vi.fn(() => ({
          type: "",
          async: false,
          defer: false,
          src: "",
          dataset: {},
          onload: null as null | (() => void),
          onerror: null as null | (() => void),
          remove: vi.fn(),
        })),
        head: {
          appendChild: vi.fn((s: any) => scripts.push(s)),
        },
      };

      const listener = vi.fn();
      const unsubscribe = onGoogleMapsAuthFailure(listener);

      const firstAttempt = loadGoogleMaps();
      expect(scripts).toHaveLength(1);
      (globalThis as any).window.gm_authFailure();

      await expect(firstAttempt).rejects.toThrow(GoogleMapsAuthError);
      expect(listener).toHaveBeenCalledTimes(1);
      unsubscribe();

      // Second attempt should not be stuck on the rejected promise
      const secondAttempt = loadGoogleMaps();
      expect(scripts).toHaveLength(2);
      scripts[1].onerror();
      await expect(secondAttempt).rejects.toThrow("Failed to load Google Maps script");
    } finally {
      (import.meta.env as any).VITE_GOOGLE_MAPS_API_KEY = originalEnv;
      (globalThis as any).window = originalWindow;
      (globalThis as any).document = originalDocument;
    }
  });

  it("parses direct lat/lng queries and distinguishes area-level vs specific location types", () => {
    expect(tryParseCoordinateQuery("13.1143, 80.1548")).toEqual({
      latitude: 13.1143,
      longitude: 80.1548,
    });
    expect(tryParseCoordinateQuery("13.0827 80.2707")).toEqual({
      latitude: 13.0827,
      longitude: 80.2707,
    });
    expect(tryParseCoordinateQuery("95.0, 80.0")).toBeNull();
    expect(tryParseCoordinateQuery("Ambattur, Chennai")).toBeNull();

    expect(isAreaLevelLocation(["sublocality_level_1", "political"])).toBe(true);
    expect(isAreaLevelLocation(["postal_code"])).toBe(true);
    expect(isAreaLevelLocation(["transit_station", "point_of_interest", "establishment"])).toBe(false);
    expect(isAreaLevelLocation(["street_address", "political"])).toBe(false);
  });

  it("searches areas, landmarks, PIN codes, and coordinates using Places API (New) and Geocoding fallback", async () => {
    const originalWindow = (globalThis as any).window;
    try {
      const searchByText = vi.fn(async ({ textQuery }: { textQuery: string }) => {
        if (textQuery === "Ambattur, Chennai") {
          return {
            places: [
              {
                location: { lat: () => 13.1143, lng: () => 80.1548 },
                formattedAddress: "Ambattur, Chennai, Tamil Nadu, India",
                types: ["sublocality_level_1", "political"],
              },
            ],
          };
        }
        if (textQuery === "Chennai Central Railway Station") {
          return {
            places: [
              {
                location: { lat: () => 13.0827, lng: () => 80.2755 },
                formattedAddress: "Puratchi Thalaivar Dr. M.G. Ramachandran Central Railway Station, Chennai",
                types: ["train_station", "point_of_interest", "establishment"],
              },
            ],
          };
        }
        return { places: [] };
      });

      function MockLatLng(this: any, lat: number, lng: number) {
        this.lat = () => lat;
        this.lng = () => lng;
      }
      function MockLatLngBounds(this: any, sw: any, ne: any) {
        this.sw = sw;
        this.ne = ne;
      }
      function MockGeocoder(this: any) {
        this.geocode = vi.fn(({ address }: { address: string }, cb: any) => {
          if (address === "Chennai 600053") {
            cb(
              [
                {
                  formatted_address: "Chennai, Tamil Nadu 600053, India",
                  types: ["postal_code"],
                  geometry: { location: { lat: () => 13.1188, lng: () => 80.1575 } },
                },
              ],
              "OK",
            );
            return;
          }
          cb([], "ZERO_RESULTS");
        });
      }

      (globalThis as any).window = {
        google: {
          maps: {
            LatLng: MockLatLng,
            LatLngBounds: MockLatLngBounds,
            Geocoder: MockGeocoder,
            places: {
              Place: { searchByText },
              AutocompleteSuggestion: {
                fetchAutocompleteSuggestions: vi.fn(async () => ({
                  suggestions: [
                    {
                      placePrediction: {
                        placeId: "place-ambattur",
                        text: { text: "Ambattur, Chennai, Tamil Nadu, India" },
                        toPlace: () => ({
                          fetchFields: vi.fn(async function (this: any) {
                            this.location = { lat: () => 13.1143, lng: () => 80.1548 };
                            this.formattedAddress = "Ambattur, Chennai, Tamil Nadu, India";
                            this.types = ["sublocality_level_1", "political"];
                          }),
                        }),
                      },
                    },
                  ],
                })),
              },
            },
          },
        },
      };

      // Area search via Places API (New)
      const ambattur = await searchGoogleLocation("Ambattur, Chennai");
      expect(ambattur).toMatchObject({
        latitude: 13.1143,
        longitude: 80.1548,
        isAreaLevel: true,
        source: "places",
      });

      // Landmark search via Places API (New)
      const central = await searchGoogleLocation("Chennai Central Railway Station");
      expect(central).toMatchObject({
        latitude: 13.0827,
        longitude: 80.2755,
        isAreaLevel: false,
        source: "places",
      });

      // PIN code search via Geocoding fallback
      const pin = await searchGoogleLocation("Chennai 600053");
      expect(pin).toMatchObject({
        latitude: 13.1188,
        longitude: 80.1575,
        isAreaLevel: true,
        source: "geocoding",
      });

      // Coordinate pair search
      const coord = await searchGoogleLocation("12.9010, 80.1920");
      expect(coord).toMatchObject({
        latitude: 12.901,
        longitude: 80.192,
        isAreaLevel: false,
        source: "coordinates",
      });

      // Empty result returns null
      expect(await searchGoogleLocation("NonExistentPlaceXYZ123")).toBeNull();

      // Autocomplete suggestions resolve cleanly
      const suggestions = await fetchLocationSuggestions("Ambattur");
      expect(suggestions).toHaveLength(1);
      const picked = await suggestions[0]!.resolveLocation();
      expect(picked.latitude).toBe(13.1143);
      expect(picked.isAreaLevel).toBe(true);
    } finally {
      (globalThis as any).window = originalWindow;
    }
  });

  it("distinguishes Google API configuration/billing/auth errors from Location not found", async () => {
    expect(classifyGoogleSearchError("REQUEST_DENIED", "Geocoding")).toBeInstanceOf(
      GoogleMapsSearchError,
    );
    expect(classifyGoogleSearchError("REQUEST_DENIED", "Geocoding").code).toBe(
      "API_NOT_ENABLED",
    );
    expect(classifyGoogleSearchError("RefererNotAllowedMapError", "Places").code).toBe(
      "AUTH_OR_RESTRICTION",
    );
    expect(classifyGoogleSearchError("OVER_QUERY_LIMIT", "Geocoding").code).toBe(
      "BILLING_OR_QUOTA",
    );
    expect(classifyGoogleSearchError("UNKNOWN_ERROR", "Geocoding").code).toBe(
      "NETWORK_ERROR",
    );
  });
});
