/**
 * Google Maps JavaScript API loader and helpers.
 * Loads Maps with Places & Geometry libraries.
 */

export const INDIA_BOUNDS = {
  south: 6.5546079,
  west: 68.1113787,
  north: 37.084107,
  east: 97.395561,
};

export const DEFAULT_MAP_CENTER = { lat: 20.5937, lng: 78.9629 };
export const DEFAULT_MAP_ZOOM = 5;
export const AREA_MAP_ZOOM = 14;
export const SELECTED_MAP_ZOOM = 17;
export const PRECISE_GPS_ZOOM = 18;

let loadPromise: Promise<typeof google.maps> | null = null;
let authFailed = false;
const authFailureListeners = new Set<(error: GoogleMapsAuthError) => void>();

export function getGoogleMapsApiKey(): string {
  const envKey =
    import.meta.env.VITE_GOOGLE_MAPS_API_KEY ??
    (typeof process !== "undefined" ? process.env?.VITE_GOOGLE_MAPS_API_KEY : undefined);
  return typeof envKey === "string" ? envKey.trim() : "";
}

export function isGoogleMapsConfigured(): boolean {
  return getGoogleMapsApiKey().length > 0;
}

export class MissingGoogleMapsApiKeyError extends Error {
  constructor(message = "Google Maps API key is not configured. Set VITE_GOOGLE_MAPS_API_KEY in apps/web/.env.") {
    super(message);
    this.name = "MissingGoogleMapsApiKeyError";
  }
}

export class GoogleMapsAuthError extends Error {
  constructor(
    message = "Google Maps authentication failed. Check Google Cloud Console for RefererNotAllowedMapError, ApiNotActivatedMapError, BillingNotEnabledMapError, ApiTargetBlockedMapError, or InvalidKeyMapError.",
  ) {
    super(message);
    this.name = "GoogleMapsAuthError";
  }
}

export function onGoogleMapsAuthFailure(
  listener: (error: GoogleMapsAuthError) => void,
): () => void {
  authFailureListeners.add(listener);
  return () => {
    authFailureListeners.delete(listener);
  };
}

function hasRequiredGoogleMapsLibraries(): boolean {
  return Boolean(
    typeof window !== "undefined" &&
    window.google?.maps?.Map &&
    window.google?.maps?.places?.Autocomplete &&
    window.google?.maps?.Geocoder,
  );
}

async function tryImportLibraries(): Promise<boolean> {
  if (typeof window === "undefined" || !window.google?.maps) {
    return false;
  }

  const importLib = (
    window.google.maps as { importLibrary?: (name: string) => Promise<unknown> }
  ).importLibrary;

  if (typeof importLib !== "function") {
    return false;
  }

  try {
    const [mapsLib, placesLib, geocodingLib] = await Promise.all([
      importLib("maps") as Promise<any>,
      importLib("places") as Promise<any>,
      importLib("geocoding") as Promise<any>,
      importLib("marker").catch(() => null),
      importLib("geometry").catch(() => null),
    ]);

    if (authFailed) {
      throw new GoogleMapsAuthError();
    }

    if (window.google?.maps) {
      if (!window.google.maps.Map && mapsLib?.Map) {
        (window.google.maps as any).Map = mapsLib.Map;
      }
      if (!window.google.maps.places && placesLib) {
        (window.google.maps as any).places = placesLib;
      } else if (placesLib?.Autocomplete && !window.google.maps.places?.Autocomplete) {
        (window.google.maps as any).places = {
          ...window.google.maps.places,
          ...placesLib,
        };
      }
      if (!window.google.maps.Geocoder && geocodingLib?.Geocoder) {
        (window.google.maps as any).Geocoder = geocodingLib.Geocoder;
      }
    }

    return hasRequiredGoogleMapsLibraries() || Boolean(window.google?.maps?.Map);
  } catch (err) {
    if (authFailed) throw new GoogleMapsAuthError();
    return false;
  }
}

async function importRequiredLibraries(timeoutMs = 8000): Promise<typeof google.maps> {
  if (authFailed) {
    throw new GoogleMapsAuthError();
  }

  if (hasRequiredGoogleMapsLibraries()) {
    return window.google.maps;
  }

  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (authFailed) {
      throw new GoogleMapsAuthError();
    }

    if (hasRequiredGoogleMapsLibraries()) {
      return window.google.maps;
    }

    // If importLibrary exists, trigger dynamic import
    if (typeof (window.google?.maps as any)?.importLibrary === "function") {
      const success = await tryImportLibraries();
      if (success && (hasRequiredGoogleMapsLibraries() || window.google?.maps?.Map)) {
        return window.google.maps;
      }
    }

    // Small delay to allow asynchronous script bootstrap to complete
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  if (authFailed) {
    throw new GoogleMapsAuthError();
  }

  if (hasRequiredGoogleMapsLibraries()) {
    return window.google.maps;
  }

  throw new Error(
    "Google Maps script loaded but google.maps namespace was not initialized.",
  );
}

/**
 * Loads the official Google Maps JavaScript API script asynchronously with Places and Geometry libraries.
 * Uses google.maps.importLibrary() when loading=async is active, deduplicates concurrent calls,
 * and clears cached failures so retries work cleanly.
 */
export function loadGoogleMaps(): Promise<typeof google.maps> {
  const apiKey = getGoogleMapsApiKey();
  if (!apiKey) {
    return Promise.reject(new MissingGoogleMapsApiKeyError());
  }

  if (typeof window === "undefined") {
    return Promise.reject(new Error("Cannot load Google Maps in non-browser environment."));
  }

  if (hasRequiredGoogleMapsLibraries() && !authFailed) {
    return Promise.resolve(window.google.maps);
  }

  if (loadPromise) {
    return loadPromise;
  }

  authFailed = false;

  const rawPromise = new Promise<typeof google.maps>((resolve, reject) => {
    let settled = false;
    const safeResolve = (maps: typeof google.maps) => {
      if (settled) return;
      settled = true;
      resolve(maps);
    };
    const safeReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const prevAuthFailure = window.gm_authFailure;
    window.gm_authFailure = () => {
      authFailed = true;
      const authError = new GoogleMapsAuthError();
      if (typeof prevAuthFailure === "function") {
        prevAuthFailure();
      }
      for (const listener of authFailureListeners) {
        listener(authError);
      }
      safeReject(authError);
    };

    const completeInitialization = () => {
      void importRequiredLibraries().then(safeResolve, safeReject);
    };

    // If the Google Maps bootstrap loader is already present on window, import libraries directly
    if (
      typeof (window.google?.maps as { importLibrary?: unknown } | undefined)
        ?.importLibrary === "function" ||
      hasRequiredGoogleMapsLibraries()
    ) {
      completeInitialization();
      return;
    }

    // Check if an existing script tag already exists in the document
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="maps.googleapis.com/maps/api/js"]',
    );
    if (existingScript) {
      if (existingScript.dataset.loaded === "true" || hasRequiredGoogleMapsLibraries()) {
        completeInitialization();
        return;
      }
      existingScript.addEventListener("load", completeInitialization, {
        once: true,
      });
      existingScript.addEventListener(
        "error",
        () => {
          safeReject(
            new Error(
              "Failed to load Google Maps script. Check your internet connection or network/CSP permissions.",
            ),
          );
        },
        { once: true },
      );
      // In case script is already in-flight or loaded before listener attached
      completeInitialization();
      return;
    }

    const script = document.createElement("script");
    script.type = "text/javascript";
    script.async = true;
    script.defer = true;
    const callbackName = "__tavattam_gmaps_callback";
    (window as any)[callbackName] = () => {
      script.dataset.loaded = "true";
      completeInitialization();
    };
    // Keep browser key authorization scoped to the current origin. This is
    // compatible with separate Dev/Production HTTP-referrer restrictions and
    // avoids sending the full ERP route/query as the authorization referrer.
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places,geometry&loading=async&authReferrerPolicy=origin&callback=${callbackName}`;

    script.onload = () => {
      script.dataset.loaded = "true";
      completeInitialization();
    };

    script.onerror = () => {
      script.remove();
      safeReject(
        new Error(
          "Failed to load Google Maps script. Check your internet connection or network/CSP permissions.",
        ),
      );
    };

    document.head.appendChild(script);
  });

  loadPromise = rawPromise.finally(() => {
    loadPromise = null;
  });

  return loadPromise;
}

/**
 * Reverse geocodes coordinates using Google Maps Geocoder when available.
 */
export async function reverseGeocodeWithGoogle(
  latitude: number,
  longitude: number,
): Promise<string | null> {
  if (typeof window === "undefined") {
    return null;
  }

  // Reverse geocoding must use the same deduplicated Maps JS loader as the
  // rendered map. Do not silently return before the async script/importLibrary
  // bootstrap has finished.
  const maps = window.google?.maps?.Geocoder
    ? window.google.maps
    : await loadGoogleMaps();
  if (!maps?.Geocoder) {
    throw new Error("Google Maps Geocoder is unavailable after Maps initialization.");
  }

  return new Promise((resolve, reject) => {
    const geocoder = new maps.Geocoder();
    geocoder.geocode({ location: { lat: latitude, lng: longitude } }, (results, status) => {
      if (status !== "OK") {
        reject(new GoogleMapsGeocodeError(status));
        return;
      }
      const usableResult = results?.find((result) => result.formatted_address?.trim());
      if (usableResult?.formatted_address?.trim()) {
        resolve(usableResult.formatted_address.trim());
        return;
      }
      const componentAddress = results
        ?.flatMap((result) => ((result as google.maps.GeocoderResult & {
          address_components?: Array<{ long_name?: string }>;
        }).address_components ?? []))
        .map((component) => component.long_name?.trim())
        .filter(Boolean)
        .filter((value, index, values) => values.indexOf(value) === index)
        .join(", ");
      if (componentAddress) {
        resolve(componentAddress);
      } else {
        resolve(null);
      }
    });
  });
}

export class GoogleMapsGeocodeError extends Error {
  readonly status: string;

  constructor(status: string) {
    super(`Google Maps reverse geocoding failed with status ${status}.`);
    this.name = "GoogleMapsGeocodeError";
    this.status = status;
  }
}

export interface ResolvedSearchLocation {
  latitude: number;
  longitude: number;
  address: string;
  isAreaLevel: boolean;
  viewport?: google.maps.LatLngBounds | null;
  source: "coordinates" | "places" | "geocoding";
}

export interface LocationSuggestion {
  id: string;
  label: string;
  secondaryText?: string;
  resolveLocation: () => Promise<ResolvedSearchLocation>;
}

export class GoogleMapsSearchError extends Error {
  readonly code:
    | "API_NOT_ENABLED"
    | "AUTH_OR_RESTRICTION"
    | "BILLING_OR_QUOTA"
    | "NETWORK_ERROR"
    | "UNAVAILABLE";

  constructor(
    code: GoogleMapsSearchError["code"],
    message: string,
  ) {
    super(message);
    this.name = "GoogleMapsSearchError";
    this.code = code;
  }
}

const SPECIFIC_LOCATION_TYPES = new Set([
  "street_address",
  "premise",
  "subpremise",
  "route",
  "establishment",
  "point_of_interest",
  "intersection",
  "plus_code",
]);

const BROAD_AREA_TYPES = new Set([
  "locality",
  "sublocality",
  "sublocality_level_1",
  "sublocality_level_2",
  "sublocality_level_3",
  "administrative_area_level_1",
  "administrative_area_level_2",
  "administrative_area_level_3",
  "postal_code",
  "country",
  "political",
  "neighborhood",
]);

/**
 * Determines whether a Google Maps place/geocode result represents a broad area
 * rather than a specific street, building, or landmark.
 */
export function isAreaLevelLocation(types?: readonly string[] | null): boolean {
  if (!types || types.length === 0) return false;
  if (types.some((t) => SPECIFIC_LOCATION_TYPES.has(t))) return false;
  return types.some((t) => BROAD_AREA_TYPES.has(t));
}

/**
 * Parses direct latitude/longitude queries such as "13.1143, 80.1548" or "13.1143 80.1548".
 */
export function tryParseCoordinateQuery(
  input: string,
): { latitude: number; longitude: number } | null {
  const match = input
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }
  return { latitude, longitude };
}

/**
 * Classifies Google Places / Geocoding API errors into actionable user messages
 * without exposing API keys.
 */
export function classifyGoogleSearchError(
  err: unknown,
  apiName: "Places" | "Geocoding",
): GoogleMapsSearchError {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" && err !== null && "status" in err
          ? String((err as { status: unknown }).status)
          : String(err ?? "");
  const upper = raw.toUpperCase();

  if (
    upper.includes("REFERERNOTALLOWED") ||
    upper.includes("REFERER") ||
    upper.includes("INVALIDKEY") ||
    upper.includes("API_KEY_INVALID") ||
    upper.includes("APITARGETBLOCKED")
  ) {
    return new GoogleMapsSearchError(
      "AUTH_OR_RESTRICTION",
      `Google Maps API key restriction or authentication error (${apiName}). Check HTTP referrer and API restrictions in Google Cloud Console.`,
    );
  }

  if (
    upper.includes("BILLINGNOTENABLED") ||
    upper.includes("OVER_QUERY_LIMIT") ||
    upper.includes("BILLING") ||
    upper.includes("QUOTA")
  ) {
    return new GoogleMapsSearchError(
      "BILLING_OR_QUOTA",
      "Google Maps billing is not enabled or quota limit was reached in Google Cloud Console.",
    );
  }

  if (
    upper.includes("REQUEST_DENIED") ||
    upper.includes("APINOTACTIVATED") ||
    upper.includes("NOT_ENABLED") ||
    upper.includes("NOT BEEN USED") ||
    upper.includes("DISABLED") ||
    upper.includes("PERMISSION_DENIED")
  ) {
    return new GoogleMapsSearchError(
      "API_NOT_ENABLED",
      `${apiName} API is not enabled or is blocked for this API key in Google Cloud Console.`,
    );
  }

  if (
    upper.includes("UNKNOWN_ERROR") ||
    upper.includes("NETWORK") ||
    upper.includes("FAILED TO FETCH") ||
    upper.includes("TIMEOUT")
  ) {
    return new GoogleMapsSearchError(
      "NETWORK_ERROR",
      "Network or Google Maps service error while searching. Check your connection and try again.",
    );
  }

  return new GoogleMapsSearchError(
    "UNAVAILABLE",
    `${apiName} search failed. Please check Google Cloud Console API settings or try clicking directly on the map.`,
  );
}

function getIndiaBounds(): google.maps.LatLngBounds | undefined {
  if (typeof window === "undefined" || !window.google?.maps?.LatLngBounds) {
    return undefined;
  }
  const sw = new window.google.maps.LatLng(INDIA_BOUNDS.south, INDIA_BOUNDS.west);
  const ne = new window.google.maps.LatLng(INDIA_BOUNDS.north, INDIA_BOUNDS.east);
  return new window.google.maps.LatLngBounds(sw, ne);
}

/**
 * Fetches live autocomplete suggestions using Places API (New) AutocompleteSuggestion
 * with fallback to legacy AutocompleteService.
 */
export async function fetchLocationSuggestions(
  query: string,
): Promise<LocationSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2 || typeof window === "undefined" || !window.google?.maps) {
    return [];
  }

  const indiaBounds = getIndiaBounds();
  const placesNs = window.google.maps.places as any;

  // Prefer Places API (New): AutocompleteSuggestion
  if (placesNs?.AutocompleteSuggestion?.fetchAutocompleteSuggestions) {
    try {
      const response =
        await placesNs.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: trimmed,
          locationBias: indiaBounds,
        });
      const suggestions: any[] = response?.suggestions ?? [];
      return suggestions
        .map((item, idx): LocationSuggestion | null => {
          const prediction = item?.placePrediction;
          if (!prediction) return null;
          const label =
            prediction.text?.text ||
            prediction.mainText?.text ||
            "";
          if (!label) return null;
          const secondaryText = prediction.secondaryText?.text || undefined;
          return {
            id: prediction.placeId || `sugg-${idx}`,
            label,
            secondaryText,
            resolveLocation: async () => {
              const place = prediction.toPlace();
              await place.fetchFields({
                fields: [
                  "location",
                  "formattedAddress",
                  "displayName",
                  "viewport",
                  "types",
                ],
              });
              if (!place.location) {
                throw new GoogleMapsSearchError(
                  "UNAVAILABLE",
                  "Selected suggestion has no coordinates.",
                );
              }
              return {
                latitude: place.location.lat(),
                longitude: place.location.lng(),
                address: place.formattedAddress || place.displayName || label,
                isAreaLevel: isAreaLevelLocation(place.types),
                viewport: place.viewport ?? null,
                source: "places",
              };
            },
          };
        })
        .filter((s): s is LocationSuggestion => s !== null);
    } catch (err) {
      throw classifyGoogleSearchError(err, "Places");
    }
  }

  // Fallback to legacy AutocompleteService if available
  if (placesNs?.AutocompleteService) {
    return new Promise((resolve, reject) => {
      const service = new placesNs.AutocompleteService();
      service.getPlacePredictions(
        { input: trimmed, locationBias: indiaBounds },
        (predictions: any[] | null, status: string) => {
          if (status === "ZERO_RESULTS" || !predictions) {
            resolve([]);
            return;
          }
          if (status !== "OK") {
            reject(classifyGoogleSearchError(status, "Places"));
            return;
          }
          resolve(
            predictions.map((p, idx) => ({
              id: p.place_id || `leg-${idx}`,
              label: p.description || "",
              secondaryText: p.structured_formatting?.secondary_text,
              resolveLocation: async () => {
                const resolved = await searchGoogleLocation(p.description);
                if (!resolved) {
                  throw new GoogleMapsSearchError(
                    "UNAVAILABLE",
                    "Selected suggestion could not be resolved.",
                  );
                }
                return resolved;
              },
            })),
          );
        },
      );
    });
  }

  return [];
}

/**
 * Searches for a location by coordinates, Places API (New) Text Search, or Geocoding API.
 * Distinguishes empty results (null) from API configuration/auth/network errors (throws GoogleMapsSearchError).
 */
export async function searchGoogleLocation(
  query: string,
): Promise<ResolvedSearchLocation | null> {
  const trimmed = query.trim();
  if (!trimmed) return null;

  // 1. Direct coordinate search
  const coords = tryParseCoordinateQuery(trimmed);
  if (coords) {
    return {
      latitude: coords.latitude,
      longitude: coords.longitude,
      address: `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`,
      isAreaLevel: false,
      source: "coordinates",
    };
  }

  if (typeof window === "undefined" || !window.google?.maps) {
    throw new GoogleMapsSearchError(
      "UNAVAILABLE",
      "Google Maps search is not initialized yet.",
    );
  }

  const indiaBounds = getIndiaBounds();
  const placesNs = window.google.maps.places as any;
  let placesError: GoogleMapsSearchError | null = null;

  // 2. Try Places API (New) Place.searchByText
  if (placesNs?.Place?.searchByText) {
    try {
      const { places } = await placesNs.Place.searchByText({
        textQuery: trimmed,
        fields: [
          "location",
          "formattedAddress",
          "displayName",
          "viewport",
          "types",
        ],
        locationBias: indiaBounds,
        maxResultCount: 1,
      });
      const first = places?.[0];
      if (first?.location) {
        return {
          latitude: first.location.lat(),
          longitude: first.location.lng(),
          address: first.formattedAddress || first.displayName || trimmed,
          isAreaLevel: isAreaLevelLocation(first.types),
          viewport: first.viewport ?? null,
          source: "places",
        };
      }
    } catch (err) {
      placesError = classifyGoogleSearchError(err, "Places");
    }
  }

  // 3. Fallback to Geocoding API
  if (window.google.maps.Geocoder) {
    const geocoder = new window.google.maps.Geocoder();
    const geocodeResult = await new Promise<{
      location: ResolvedSearchLocation | null;
      error: GoogleMapsSearchError | null;
    }>((resolve) => {
      geocoder.geocode(
        { address: trimmed, bounds: indiaBounds },
        (results, status) => {
          if (status === "OK" && results && results.length > 0 && results[0]) {
            const top = results[0];
            resolve({
              location: {
                latitude: top.geometry.location.lat(),
                longitude: top.geometry.location.lng(),
                address: top.formatted_address || trimmed,
                isAreaLevel: isAreaLevelLocation(top.types),
                viewport: top.geometry.viewport ?? null,
                source: "geocoding",
              },
              error: null,
            });
            return;
          }
          if (status === "ZERO_RESULTS") {
            resolve({ location: null, error: null });
            return;
          }
          resolve({
            location: null,
            error: classifyGoogleSearchError(status, "Geocoding"),
          });
        },
      );
    });

    if (geocodeResult.location) {
      return geocodeResult.location;
    }
    if (geocodeResult.error) {
      throw geocodeResult.error;
    }
    return null;
  }

  if (placesError) {
    throw placesError;
  }

  return null;
}
