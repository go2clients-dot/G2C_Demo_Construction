import { AlertTriangle, Layers, Loader2, LocateFixed, MapPin, Maximize2, Minimize2, Minus, Plus, RotateCcw, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "./ui";
import {
  detectCurrentLocation,
  isPoorAccuracy,
  LocationDetectionError,
  LOCATION_ERROR_MESSAGES,
  POOR_ACCURACY_THRESHOLD_METERS,
  type DetectedLocation,
} from "../lib/geolocation";
import {
  ATTENDANCE_RADIUS_METERS,
  formatCoordinate,
  isValidLatLng,
  parseCoordinatePair,
  reverseGeocodeLocation,
  type LatLng,
} from "../lib/mapLocation";
import {
  AREA_MAP_ZOOM,
  DEFAULT_MAP_CENTER,
  DEFAULT_MAP_ZOOM,
  fetchLocationSuggestions,
  GoogleMapsSearchError,
  isGoogleMapsConfigured,
  loadGoogleMaps,
  onGoogleMapsAuthFailure,
  PRECISE_GPS_ZOOM,
  reverseGeocodeWithGoogle,
  searchGoogleLocation,
  SELECTED_MAP_ZOOM,
  type LocationSuggestion,
  type ResolvedSearchLocation,
} from "../lib/googleMaps";

type MapViewType = "street" | "satellite";

/**
 * "Select Location on Map" button + modal using official Google Maps JavaScript API.
 * Provides coordinates only; it does not save the project.
 */
export function MapLocationPicker({
  latitude,
  longitude,
  onConfirm,
  onGeocodeError,
  onGeocodeStart,
  centerOnCurrentLocation = false,
  vendorLocation = false,
  geofenceRadiusMeters,
  disabled,
}: {
  latitude: string | number | null | undefined;
  longitude: string | number | null | undefined;
  /** Receives 6-decimal coordinate strings matching the existing form fields. */
  onConfirm: (latitude: string, longitude: string, address?: string) => void;
  onGeocodeError?: (message: string) => void;
  onGeocodeStart?: () => void;
  centerOnCurrentLocation?: boolean;
  vendorLocation?: boolean;
  /** Enables the workplace picker. A null radius hides the preview while the override is invalid. */
  geofenceRadiusMeters?: number | null;
  disabled?: boolean;
}) {
  return (
    <GoogleMapPickerModal
      embedded
      disabled={disabled}
      initial={parseCoordinatePair(latitude, longitude)}
      onCancel={() => undefined}
      onGeocodeError={onGeocodeError}
      onGeocodeStart={onGeocodeStart}
      centerOnCurrentLocation={centerOnCurrentLocation}
      vendorLocation={vendorLocation}
      geofenceRadiusMeters={geofenceRadiusMeters}
      onConfirm={(value, address) =>
        onConfirm(
          formatCoordinate(value.latitude),
          formatCoordinate(value.longitude),
          address,
        )
      }
    />
  );
}

function GoogleMapPickerModal({
  initial,
  onCancel,
  onConfirm,
  onGeocodeError,
  onGeocodeStart,
  centerOnCurrentLocation = false,
  vendorLocation = false,
  embedded = false,
  geofenceRadiusMeters,
  disabled = false,
}: {
  initial: LatLng | null;
  onCancel: () => void;
  onConfirm: (value: LatLng, address?: string) => void;
  onGeocodeError?: (message: string) => void;
  onGeocodeStart?: () => void;
  centerOnCurrentLocation?: boolean;
  vendorLocation?: boolean;
  embedded?: boolean;
  geofenceRadiusMeters?: number | null;
  disabled?: boolean;
}) {
  const titleId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.Marker | null>(null);
  const circleRef = useRef<google.maps.Circle | null>(null);
  const workplace = geofenceRadiusMeters !== undefined;
  const radiusRef = useRef(geofenceRadiusMeters);
  const latestInitial = useRef(initial);
  latestInitial.current = initial;
  const externalSelectionRef = useRef(
    initial ? `${initial.latitude}:${initial.longitude}` : "",
  );
  const suppressAutocompleteRef = useRef(false);
  const geocodeRequestRef = useRef(0);
  const hasPickedLocation = useRef(false);
  const requestedLocationManually = useRef(false);
  const hasInitialLocation = initial !== null;

  const isConfigured = isGoogleMapsConfigured();
  const [selected, setSelected] = useState<LatLng | null>(initial);
  const [selectedAddress, setSelectedAddress] = useState<string>("");
  const vendorSelection = vendorLocation ? selected : null;
  const [activeLayer, setActiveLayer] = useState<MapViewType>("street");
  const [mapStatus, setMapStatus] = useState<"loading" | "ready" | "error" | "unconfigured">(
    isConfigured ? "loading" : "unconfigured",
  );
  const [errorMessage, setErrorMessage] = useState("");
  const [retryCount, setRetryCount] = useState(0);

  const handleRetry = () => {
    setErrorMessage("");
    setMapStatus("loading");
    setRetryCount((c) => c + 1);
  };

  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [areaNotice, setAreaNotice] = useState("");
  const [suggestions, setSuggestions] = useState<LocationSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);

  const [locatingGps, setLocatingGps] = useState(false);
  const [gpsLocation, setGpsLocation] = useState<DetectedLocation | null>(null);
  const [gpsError, setGpsError] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [vendorMapExpanded, setVendorMapExpanded] = useState(false);

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current?.parentElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  useEffect(() => {
    if (embedded && selected && (!(vendorLocation || workplace) || hasPickedLocation.current)) {
      if (workplace) {
        // Ignore the formatted coordinates echoed back by the workplace form.
        externalSelectionRef.current = `${Number(formatCoordinate(selected.latitude))}:${Number(formatCoordinate(selected.longitude))}`;
      }
      onConfirm(selected, selectedAddress);
    }
  }, [embedded, selected?.latitude, selected?.longitude, selectedAddress, vendorSelection, workplace]);

  useEffect(() => {
    radiusRef.current = geofenceRadiusMeters;
    if (geofenceRadiusMeters === undefined) return;
    circleRef.current?.setMap(geofenceRadiusMeters === null ? null : mapRef.current);
    if (geofenceRadiusMeters !== null) circleRef.current?.setRadius(geofenceRadiusMeters);
  }, [geofenceRadiusMeters]);

  /**
   * Places or updates the draggable marker and its radius preview.
   */
  const placeMarker = (
    point: LatLng,
    options: { pan?: boolean; zoom?: number; address?: string; initialPin?: boolean } = {},
  ) => {
    if (!isValidLatLng(point.latitude, point.longitude)) return;
    if (!options.initialPin) hasPickedLocation.current = true;
    // Invalidate any response for the previous coordinates before exposing the
    // new marker to the embedded form.
    geocodeRequestRef.current += 1;
    const value = { latitude: point.latitude, longitude: point.longitude };
    setSelected(value);

    if (options.address !== undefined) {
      setSelectedAddress(options.address);
    } else {
      setSelectedAddress("");
    }

    const map = mapRef.current;
    if (!map || typeof window === "undefined" || !window.google?.maps) return;

    const latLng = new window.google.maps.LatLng(value.latitude, value.longitude);

    if (markerRef.current) {
      markerRef.current.setPosition(latLng);
      circleRef.current?.setCenter(latLng);
    } else {
      if (!vendorLocation) circleRef.current = new window.google.maps.Circle({
        center: latLng,
        radius: radiusRef.current ?? ATTENDANCE_RADIUS_METERS,
        strokeColor: "#0284c7", // Vivid sky blue for visibility in both roadmap & satellite
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: "#38bdf8",
        fillOpacity: 0.22,
        clickable: false,
        map: radiusRef.current === null ? null : map,
      });

      // Draggable Site Location Marker
      const marker = new window.google.maps.Marker({
        position: latLng,
        map,
        draggable: true,
        title: vendorLocation ? "Shop location (drag to adjust)" : workplace ? "Workplace location (drag to adjust)" : "Project site location (drag to adjust)",
        animation: window.google.maps.Animation.DROP,
      });

      marker.addListener("drag", () => {
        const pos = marker.getPosition();
        if (!pos) return;
        const liveLat = pos.lat();
        const liveLng = pos.lng();
        hasPickedLocation.current = true;
        circleRef.current?.setCenter(pos);
        geocodeRequestRef.current += 1;
        if (!vendorLocation) {
          setSelected({ latitude: liveLat, longitude: liveLng });
          setSelectedAddress("");
        }
      });

      marker.addListener("dragend", () => {
        const pos = marker.getPosition();
        if (!pos) return;
        const finalLat = pos.lat();
        const finalLng = pos.lng();
        hasPickedLocation.current = true;
        setAreaNotice("");
        circleRef.current?.setCenter(pos);
        setSelected({ latitude: finalLat, longitude: finalLng });
        if (vendorLocation || workplace) setSelectedAddress("");
        void fetchReverseGeocode(finalLat, finalLng);
      });

      markerRef.current = marker;
    }

    if (options.pan) {
      map.panTo(latLng);
      if (options.zoom) {
        map.setZoom(options.zoom);
      }
    }
  };

  const fetchReverseGeocode = async (lat: number, lng: number, notifyStart = true) => {
    const requestId = ++geocodeRequestRef.current;
    if (notifyStart) onGeocodeStart?.();
    try {
      let address: string | null;
      if (vendorLocation) {
        address = mapStatus === "unconfigured" || mapStatus === "error"
          ? null
          : await reverseGeocodeWithGoogle(lat, lng).catch(() => null);
        if (requestId !== geocodeRequestRef.current) return;
        address ??= await reverseGeocodeLocation(lat, lng, { signal: AbortSignal.timeout(8000) });
      } else {
        address = await reverseGeocodeWithGoogle(lat, lng);
      }
      if (requestId !== geocodeRequestRef.current) return;
      if (address) {
        setSelectedAddress(address);
        return;
      }
      setSelectedAddress("");
      onGeocodeError?.("Google Maps could not find an address for this location. You can enter it manually.");
    } catch (error) {
      if (requestId !== geocodeRequestRef.current) return;
      setSelectedAddress("");
      onGeocodeError?.(error instanceof Error ? `${error.message} You can enter the address manually.` : "Unable to fetch the address for this location. You can enter it manually.");
    }
  };

  useEffect(() => {
    if (vendorLocation || (!workplace && !initial)) return;
    const selectionKey = initial ? `${initial.latitude}:${initial.longitude}` : "";
    if (selectionKey === externalSelectionRef.current) return;
    externalSelectionRef.current = selectionKey;
    if (workplace) {
      hasPickedLocation.current = false;
      if (!initial) {
        geocodeRequestRef.current += 1;
        markerRef.current?.setMap(null);
        circleRef.current?.setMap(null);
        markerRef.current = null;
        circleRef.current = null;
        setSelected(null);
        setSelectedAddress("");
        return;
      }
    }
    if (!initial) return;
    placeMarker(initial, { pan: true, zoom: SELECTED_MAP_ZOOM, initialPin: workplace });
    if (!workplace) void fetchReverseGeocode(initial.latitude, initial.longitude);
    // The picker stays mounted while the parent form state changes, so an
    // external GPS selection still moves the marker without losing its address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial?.latitude, initial?.longitude]);

  // Initialise Google Maps once when the modal mounts
  useEffect(() => {
    if (!isConfigured) {
      if (vendorLocation) return () => { geocodeRequestRef.current += 1; };
      onGeocodeError?.("Google Maps is not configured for this environment. Add VITE_GOOGLE_MAPS_API_KEY to the Dev web build.");
      return;
    }

    let cancelled = false;
    setMapStatus("loading");
    setErrorMessage("");

    const unsubscribeAuth = onGoogleMapsAuthFailure((authErr) => {
      if (!cancelled) {
        setMapStatus("error");
        setErrorMessage(authErr.message);
      }
    });

    void (async () => {
      try {
        const googleMaps = await loadGoogleMaps();
        if (cancelled || !containerRef.current) return;

        // Clean up previous marker / circle if re-initializing
        if (markerRef.current) {
          markerRef.current.setMap(null);
          markerRef.current = null;
        }
        if (circleRef.current) {
          circleRef.current.setMap(null);
          circleRef.current = null;
        }

        const openingPoint = workplace ? latestInitial.current : initial;
        const initialCenter = openingPoint
          ? { lat: openingPoint.latitude, lng: openingPoint.longitude }
          : DEFAULT_MAP_CENTER;

        const initialZoom = openingPoint ? SELECTED_MAP_ZOOM : DEFAULT_MAP_ZOOM;

        const map = new googleMaps.Map(containerRef.current, {
          center: initialCenter,
          zoom: initialZoom,
          mapTypeId: googleMaps.MapTypeId.ROADMAP,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          zoomControl: false,
          keyboardShortcuts: false,
          gestureHandling: workplace ? "cooperative" : "greedy",
          disableDoubleClickZoom: true,
        } as any);

        if (cancelled) return;

        mapRef.current = map;

        map.addListener(vendorLocation || workplace ? "click" : "dblclick", (event: google.maps.MapMouseEvent) => {
          if (!event.latLng) return;
          const lat = event.latLng.lat();
          const lng = event.latLng.lng();
          setAreaNotice("");
          placeMarker({ latitude: lat, longitude: lng });
          void fetchReverseGeocode(lat, lng);
        });

        if (openingPoint) {
          placeMarker(openingPoint, { initialPin: true });
          if (!vendorLocation && !workplace) void fetchReverseGeocode(openingPoint.latitude, openingPoint.longitude);
        }

        setMapStatus("ready");

        // Guarantee crisp tiles and correct dimensions on first open / mobile
        requestAnimationFrame(() => {
          if (!cancelled && mapRef.current) {
            googleMaps.event.trigger(mapRef.current, "resize");
            if (!workplace) mapRef.current.setCenter(initialCenter);
          }
        });
      } catch (err) {
        if (!cancelled) {
          setMapStatus("error");
          setErrorMessage(
            err instanceof Error
              ? err.message
              : "Unable to load Google Maps. Please check your internet connection or Google Cloud API key.",
          );
        }
      }
    })();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        if (!cancelled && mapRef.current && window.google?.maps) {
          window.google.maps.event.trigger(mapRef.current, "resize");
        }
      });
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      cancelled = true;
      geocodeRequestRef.current += 1;
      unsubscribeAuth();
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
      if (markerRef.current) {
        markerRef.current.setMap(null);
        markerRef.current = null;
      }
      if (circleRef.current) {
        circleRef.current.setMap(null);
        circleRef.current = null;
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConfigured, retryCount]);

  useEffect(() => {
    const map = mapRef.current;
    if (!centerOnCurrentLocation || hasInitialLocation || mapStatus !== "ready" || !map ||
        hasPickedLocation.current || requestedLocationManually.current) return;

    const startingCenter = map.getCenter();
    const startingZoom = map.getZoom();
    let cancelled = false;

    void detectCurrentLocation().then(({ latitude, longitude }) => {
      if (cancelled || mapRef.current !== map || hasPickedLocation.current || requestedLocationManually.current) return;
      if (!startingCenter?.equals(map.getCenter()) || map.getZoom() !== startingZoom) return;

      map.setCenter({ lat: latitude, lng: longitude });
      map.setZoom(SELECTED_MAP_ZOOM);
    }).catch(() => {
      // Leave the default view in place when the browser cannot supply a position.
    });

    return () => { cancelled = true; };
  }, [centerOnCurrentLocation, hasInitialLocation, mapStatus]);

  // Escape closes modal without changing coordinates
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const handleSelectLayer = (nextLayer: MapViewType) => {
    setActiveLayer(nextLayer);
    const map = mapRef.current;
    if (!map || typeof window === "undefined" || !window.google?.maps) return;

    // In Google Maps, HYBRID shows photographic satellite imagery with roads and labels
    map.setMapTypeId(
      nextLayer === "satellite"
        ? window.google.maps.MapTypeId.HYBRID
        : window.google.maps.MapTypeId.ROADMAP,
    );
  };

  const handleFindMyCurrentLocation = async () => {
    if (locatingGps) return;
    requestedLocationManually.current = true;
    setLocatingGps(true);
    setGpsError("");
    setSearchError("");
    const requestId = vendorLocation || workplace ? ++geocodeRequestRef.current : 0;
    if (vendorLocation) onGeocodeStart?.();

    try {
      const location = await detectCurrentLocation();
      if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
      setGpsLocation(location);
      placeMarker(
        { latitude: location.latitude, longitude: location.longitude },
        { pan: true, zoom: PRECISE_GPS_ZOOM },
      );
      void fetchReverseGeocode(location.latitude, location.longitude, !vendorLocation);
    } catch (error) {
      if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
      setGpsLocation(null);
      setGpsError(
        error instanceof LocationDetectionError
          ? error.message
          : LOCATION_ERROR_MESSAGES.POSITION_UNAVAILABLE,
      );
    } finally {
      setLocatingGps(false);
    }
  };

    const applyResolvedLocation = (resolved: ResolvedSearchLocation) => {
      const zoom = resolved.isAreaLevel ? AREA_MAP_ZOOM : SELECTED_MAP_ZOOM;
      placeMarker(
        { latitude: resolved.latitude, longitude: resolved.longitude },
        { pan: true, zoom, address: resolved.address },
      );
      if (resolved.isAreaLevel && resolved.viewport && mapRef.current) {
        mapRef.current.fitBounds(resolved.viewport);
      }
      if (resolved.source === "coordinates") {
        void fetchReverseGeocode(resolved.latitude, resolved.longitude);
      }
      setAreaNotice(
        resolved.isAreaLevel
          ? vendorLocation ? "Zoom in and move the pin to the shop." : workplace ? "Zoom in and adjust the pin to the exact workplace." :
            "Area-level match selected. Zoom in and click or drag the marker to pinpoint the exact construction site."
          : "",
      );
      setSearchError("");
    };

    useEffect(() => {
      if (mapStatus !== "ready") return;
      if (suppressAutocompleteRef.current) {
        suppressAutocompleteRef.current = false;
        return;
      }

      const trimmed = query.trim();
        if (trimmed.length < 2) {
          setSuggestions([]);
          setShowSuggestions(false);
          setActiveSuggestionIndex(-1);
          return;
        }

          let cancelled = false;
          const timer = window.setTimeout(() => {
            void fetchLocationSuggestions(trimmed)
              .then((items) => {
                if (cancelled) return;
                setSuggestions(items);
                setShowSuggestions(items.length > 0);
                setActiveSuggestionIndex(-1);
              })
              .catch(() => {
                if (!cancelled) {
                  setSuggestions([]);
                  setShowSuggestions(false);
                }
              });
          }, 220);

          return () => {
            cancelled = true;
            window.clearTimeout(timer);
          };
        }, [query, mapStatus]);

    const handleSelectSuggestion = async (suggestion: LocationSuggestion) => {
      suppressAutocompleteRef.current = true;
      setQuery(suggestion.label);
      setSuggestions([]);
      setShowSuggestions(false);
      setActiveSuggestionIndex(-1);
      setSearching(true);
      setSearchError("");
      const requestId = vendorLocation || workplace ? ++geocodeRequestRef.current : 0;
      if (vendorLocation) onGeocodeStart?.();

      try {
        const resolved = await suggestion.resolveLocation();
        if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
        applyResolvedLocation(resolved);
      } catch (err) {
        if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
        setSearchError(
          vendorLocation ? "Address search is unavailable. Try moving the pin or enter the address manually."
          : err instanceof GoogleMapsSearchError
            ? err.message
            : "Unable to load selected location details. Try searching again or click on the map.",
        );
      } finally {
        setSearching(false);
      }
    };

    const runSearch = async () => {
      const trimmed = query.trim();
      if (trimmed.length < 2) {
        setSearchError("Enter at least 2 characters or coordinates (lat, lng) to search.");
        return;
      }

      setShowSuggestions(false);
      setSearching(true);
      setSearchError("");
      const requestId = vendorLocation || workplace ? ++geocodeRequestRef.current : 0;
      if (vendorLocation) onGeocodeStart?.();

      try {
        const resolved = await searchGoogleLocation(trimmed);
        if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
        if (resolved) {
          applyResolvedLocation(resolved);
        } else {
          setAreaNotice("");
          setSearchError(
            "No matching location found. Try searching a nearby street, area, PIN code, or coordinates (lat, lng).",
          );
        }
      } catch (err) {
        if ((vendorLocation || workplace) && requestId !== geocodeRequestRef.current) return;
        setAreaNotice("");
        setSearchError(
          vendorLocation ? "Address search is unavailable. Try moving the pin or enter the address manually."
          : err instanceof GoogleMapsSearchError
            ? err.message
            : "Location search failed. Please check your connection or click directly on the map.",
        );
      } finally {
        setSearching(false);
      }
    };

    const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (showSuggestions && suggestions.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveSuggestionIndex((prev) =>
            prev < suggestions.length - 1 ? prev + 1 : 0,
          );
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveSuggestionIndex((prev) =>
            prev > 0 ? prev - 1 : suggestions.length - 1,
          );
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setShowSuggestions(false);
          setActiveSuggestionIndex(-1);
          return;
        }
        if (event.key === "Enter" && activeSuggestionIndex >= 0) {
          event.preventDefault();
          const chosen = suggestions[activeSuggestionIndex];
          if (chosen) {
            void handleSelectSuggestion(chosen);
          }
          return;
        }
      }

      if (event.key === "Enter") {
        event.preventDefault();
        void runSearch();
      }
    };

    const locationSearch = (
      <div className={vendorLocation
          ? "relative h-9 min-w-0 flex-1 rounded-xl border border-[#E5EAF2] bg-white"
          : "pointer-events-auto relative h-10 w-full rounded-xl bg-white shadow-md ring-1 ring-black/10"}>
        <Search
          size={16}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-400"
        />
        <input
          ref={searchInputRef}
          type="text"
          enterKeyHint="search"
          disabled={vendorLocation && (mapStatus !== "ready" || searching)}
          className={`h-full w-full rounded-xl border-0 bg-white pl-10 pr-11 text-stone-900 outline-none placeholder:text-stone-400 focus:ring-2 focus:ring-inset focus:ring-[#345CF4]/70 ${vendorLocation ? "text-xs disabled:bg-[#F8FAFC]" : "text-sm"}`}
          placeholder={vendorLocation ? "Search for a shop or address" : "Search location or address..."}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (vendorLocation) {
              setSuggestions([]);
              setShowSuggestions(false);
              setActiveSuggestionIndex(-1);
              setSearchError("");
            }
          }}
          onFocus={() => {
            if (suggestions.length > 0) setShowSuggestions(true);
          }}
          onBlur={() => {
            window.setTimeout(() => setShowSuggestions(false), 150);
          }}
          onKeyDown={onSearchKeyDown}
          aria-label={vendorLocation ? "Search for a shop or address" : "Search location or address"}
          role={vendorLocation ? "combobox" : undefined}
          aria-autocomplete="list"
          aria-expanded={showSuggestions && suggestions.length > 0}
          aria-controls={showSuggestions && suggestions.length > 0 ? `${titleId}-suggestions` : undefined}
          aria-activedescendant={showSuggestions && activeSuggestionIndex >= 0 ? `${titleId}-suggestion-${activeSuggestionIndex}` : undefined}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setSuggestions([]);
              setShowSuggestions(false);
              searchInputRef.current?.focus();
            }}
            className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-lg text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/70"
            aria-label="Clear location search"
          >
            <X size={15} />
          </button>
        )}
        {showSuggestions && suggestions.length > 0 && (
          <ul
            id={`${titleId}-suggestions`}
            role="listbox"
            aria-label="Location suggestions"
            className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-y-auto rounded-xl border border-stone-200 bg-white py-1 shadow-lg"
          >
            {suggestions.map((item, idx) => (
              <li
                key={item.id}
                id={`${titleId}-suggestion-${idx}`}
                role="option"
                aria-selected={idx === activeSuggestionIndex}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void handleSelectSuggestion(item)}
                className={`cursor-pointer px-3 py-2 text-left text-xs transition-colors ${idx === activeSuggestionIndex
                    ? "bg-stone-100 text-stone-900"
                    : "text-stone-700 hover:bg-stone-50"
                  }`}
              >
                <div className="font-medium text-stone-900">{item.label}</div>
                {item.secondaryText && (
                  <div className="text-[11px] text-stone-500">{item.secondaryText}</div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    );

    if (vendorLocation) {
      const mapReady = mapStatus === "ready";
      const mapUnavailable = mapStatus === "error" || mapStatus === "unconfigured";
      return (
        <div className="space-y-2">
          <div className="relative z-10 flex items-center gap-2">
            {locationSearch}
            <Button type="button" variant="secondary" className="h-9 w-9 shrink-0 rounded-xl p-0"
              aria-label="Use current location" title="Use current location"
              disabled={locatingGps || mapStatus === "loading"} onClick={() => void handleFindMyCurrentLocation()}>
              {locatingGps ? <Loader2 size={15} className="animate-spin" /> : <LocateFixed size={15} />}
            </Button>
          </div>
          <div className={`relative overflow-hidden rounded-xl border border-[#E5EAF2] bg-[#F8FAFC] ${
            mapUnavailable ? "h-14" : vendorMapExpanded ? "h-72" : "h-40 sm:h-44"
          }`}>
            <div ref={containerRef} className="absolute inset-0" />
            {mapUnavailable && <p role="status" className="absolute inset-0 grid place-items-center bg-[#F8FAFC] px-3 text-center text-xs text-[#69768B]">
              Map unavailable. Enter the shop address below.
            </p>}
            {mapStatus === "loading" && <p role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-[#69768B]">
              <Loader2 size={14} className="animate-spin" /> Loading map…
            </p>}
            {mapReady && <Button type="button" variant="secondary" className="absolute right-2 top-2 h-7 w-7 rounded-lg p-0"
              aria-label={vendorMapExpanded ? "Shrink map" : "Expand map"}
              title={vendorMapExpanded ? "Shrink map" : "Expand map"}
              aria-expanded={vendorMapExpanded} onClick={() => setVendorMapExpanded(expanded => !expanded)}>
              {vendorMapExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </Button>}
          </div>
          {(gpsError || searchError) && <p role="status" className="text-xs text-amber-700">
            {gpsError ? "Current location unavailable. Enter the shop address manually." : searchError}
          </p>}
        </div>
      );
    }

    const canConfirm = selected !== null && isValidLatLng(selected.latitude, selected.longitude);

    return (
      <div
        className={embedded
          ? workplace ? "relative h-56 w-full sm:h-64" : "relative h-72 w-full sm:h-80"
          : "fixed inset-0 z-[2000] flex items-stretch justify-center bg-stone-950/50 sm:items-center sm:p-4"}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onCancel();
        }}
      >
        <div
          role={workplace ? "region" : "dialog"}
          aria-modal={workplace ? undefined : true}
          aria-label={workplace ? "Workplace location map" : undefined}
          aria-labelledby={workplace ? undefined : titleId}
          className={embedded
            ? "relative h-full w-full rounded-xl border border-stone-200 bg-stone-100 shadow-sm"
            : "flex h-[100dvh] w-full flex-col overflow-hidden bg-white shadow-xl sm:h-auto sm:max-h-[92vh] sm:max-w-3xl sm:rounded-lg"}
        >
          {/* Modal Header */}
          <div className={embedded ? "hidden" : "flex items-start justify-between gap-3 border-b border-stone-200 px-4 py-3"}>
            <div>
              <h2 id={titleId} className="text-base font-semibold text-stone-900">
                Select Project Site Location
              </h2>
              <p className="text-xs text-stone-500">
                Search, use Find My Current Location, or zoom in and click/drag the marker to the exact construction site. The circle shows the{" "}
                {ATTENDANCE_RADIUS_METERS}-meter attendance radius.
              </p>
            </div>
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              aria-label="Close map"
            >
              <X size={18} />
            </button>
          </div>

          {/* Search, GPS & View Controls */}
          <div className={embedded ? "hidden" : "space-y-2 border-b border-stone-100 px-4 py-3"}>
            <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  className="text-xs"
                  disabled={locatingGps || mapStatus === "error" || mapStatus === "unconfigured"}
                  onClick={() => void handleFindMyCurrentLocation()}
                >
                  {locatingGps ? (
                    <>
                      <Loader2 size={14} className="animate-spin" /> Detecting Location...
                    </>
                  ) : (
                    <>
                      <LocateFixed size={14} /> Find My Current Location
                    </>
                  )}
                </Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 p-0.5 text-xs">
                  <span className="inline-flex items-center gap-1 px-2 py-1 font-medium text-stone-600">
                    <Layers size={13} /> Map View:
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSelectLayer("street")}
                    aria-pressed={activeLayer === "street"}
                    className={`rounded px-2.5 py-1 font-medium transition-colors ${activeLayer === "street"
                        ? "bg-stone-900 text-white"
                        : "text-stone-700 hover:bg-stone-200/70"
                      }`}
                  >
                    Roadmap
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectLayer("satellite")}
                    aria-pressed={activeLayer === "satellite"}
                    title="Switch to Google Satellite & Hybrid imagery"
                    className={`rounded px-2.5 py-1 font-medium transition-colors ${activeLayer === "satellite"
                        ? "bg-stone-900 text-white"
                        : "text-stone-700 hover:bg-stone-200/70"
                      }`}
                  >
                    Satellite (Hybrid)
                  </button>
                </div>
                <span className="text-[11px] text-stone-500">
                  Tip: Zoom in and click or drag the marker to pinpoint any unlabelled building or plot.
                </span>
              </div>

              {searchError && <p className="text-xs text-amber-700">{searchError}</p>}
              {areaNotice && !searchError && (
                <p className="text-xs text-sky-700">{areaNotice}</p>
              )}
              {gpsError && <p className="text-xs text-red-700">{gpsError}</p>}
              {gpsLocation && (
                <div
                  className={`rounded-md border px-3 py-1.5 text-xs ${isPoorAccuracy(gpsLocation.accuracy)
                      ? "border-amber-300 bg-amber-50 text-amber-800"
                      : "border-emerald-200 bg-emerald-50 text-emerald-800"
                    }`}
                  role="status"
                >
                  <span className="font-semibold">GPS Detected:</span> Latitude{" "}
                  {formatCoordinate(gpsLocation.latitude)}, Longitude{" "}
                  {formatCoordinate(gpsLocation.longitude)} (Accuracy:{" "}
                  {gpsLocation.accuracy !== null
                    ? `±${Math.round(gpsLocation.accuracy)} meters`
                    : "not reported"}
                  )
                  {gpsLocation.usedLowAccuracyFallback && " — low-accuracy fallback used."}
                  {isPoorAccuracy(gpsLocation.accuracy) &&
                    ` — accuracy is worse than ±${POOR_ACCURACY_THRESHOLD_METERS}m; drag the marker to the exact site before confirming.`}
                </div>
              )}
            </div>

            {/* Map Container & Status Overlays */}
            <div className={embedded
              ? "relative h-full w-full rounded-xl bg-stone-100"
              : "relative min-h-[280px] flex-1 bg-stone-100 sm:h-[420px] sm:flex-none"}>
              <div ref={containerRef} className="absolute inset-0 rounded-xl" />

              <div className="pointer-events-none absolute left-3 right-[60px] top-3 z-50 sm:left-1/2 sm:right-auto sm:w-[min(28rem,calc(100%-7.5rem))] sm:-translate-x-1/2">
                {locationSearch}
              </div>

              {!workplace && <button
                type="button"
                onClick={() => void handleFindMyCurrentLocation()}
                disabled={disabled || locatingGps || mapStatus !== "ready"}
                className="absolute bottom-[88px] right-3 z-40 grid h-7 w-7 place-items-center rounded-lg bg-white text-stone-700 shadow-sm ring-1 ring-black/10 transition-colors hover:bg-stone-50 hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/70 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-60"
                aria-label="My Current Location"
                title="My Current Location"
              >
                {locatingGps ? <Loader2 size={14} className="animate-spin" /> : <LocateFixed size={14} />}
              </button>}

              <button
                type="button"
                onClick={() => {
                  const shell = containerRef.current?.parentElement;
                  if (!shell) return;
                  if (document.fullscreenElement === shell) {
                    void document.exitFullscreen();
                  } else {
                    void shell.requestFullscreen();
                  }
                }}
                className="absolute right-3 top-3 z-[60] grid h-7 w-7 place-items-center rounded-lg bg-white text-stone-700 shadow-sm ring-1 ring-black/10 transition-colors hover:bg-stone-50 hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/70 focus-visible:ring-offset-1"
                aria-label={isFullscreen ? "Exit fullscreen" : "View fullscreen"}
                title={isFullscreen ? "Exit fullscreen" : "View fullscreen"}
              >
                {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>

              <div className="absolute bottom-6 right-3 z-40 flex w-7 flex-col overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-black/10">
                <button
                  type="button"
                  onClick={() => {
                    const zoom = mapRef.current?.getZoom();
                    if (typeof zoom === "number") mapRef.current?.setZoom(zoom + 1);
                  }}
                  className="grid h-7 w-7 place-items-center text-stone-700 transition-colors hover:bg-stone-50 hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/70"
                  aria-label="Zoom in"
                >
                  <Plus size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const zoom = mapRef.current?.getZoom();
                    if (typeof zoom === "number") mapRef.current?.setZoom(zoom - 1);
                  }}
                  className="grid h-7 w-7 place-items-center border-t border-stone-200 text-stone-700 transition-colors hover:bg-stone-50 hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/70"
                  aria-label="Zoom out"
                >
                  <Minus size={14} />
                </button>
              </div>

              <div className="absolute bottom-6 left-3 z-40 inline-flex h-7 items-center overflow-hidden rounded-md bg-white shadow-sm ring-1 ring-black/10">
                <button
                  type="button"
                  onClick={() => handleSelectLayer("street")}
                  className={`h-7 px-2 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/70 ${activeLayer === "street"
                    ? "bg-[#345CF4] text-white"
                    : "bg-white text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  Map
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectLayer("satellite")}
                  className={`h-7 border-l border-stone-200 px-2 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#345CF4]/70 ${activeLayer === "satellite"
                    ? "bg-[#345CF4] text-white"
                    : "bg-white text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  Satellite
                </button>
              </div>

              {workplace && (searchError || areaNotice) && (
                <p role="status" className="absolute inset-x-3 bottom-16 z-40 rounded-lg bg-white px-2 py-1.5 text-xs text-slate-700 shadow">
                  {searchError || areaNotice}
                </p>
              )}

              {/* Missing API Key Guidance Banner */}
              {workplace && mapStatus === "unconfigured" && (
                <p role="status" className="absolute inset-0 z-[65] grid place-items-center rounded-xl bg-stone-50 px-4 text-center text-sm text-stone-600">
                  Google Maps is unavailable. Enter the coordinates below.
                </p>
              )}
              {!workplace && mapStatus === "unconfigured" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-stone-50">
                  <div className="max-w-md space-y-3 rounded-lg border border-amber-200 bg-amber-50/90 p-5 text-amber-900 shadow-sm">
                    <div className="flex items-center justify-center gap-2 font-semibold text-amber-800 text-sm">
                      <AlertTriangle className="h-5 w-5 text-amber-600" />
                      <span>Google Maps API Key Not Configured</span>
                    </div>
                    <p className="text-xs leading-relaxed text-amber-700">
                      Google Maps requires an API key for map rendering, Places autocomplete, and satellite imagery.
                    </p>
                    <div className="rounded bg-stone-900 px-3 py-2 text-left font-mono text-xs text-stone-100 select-all overflow-x-auto">
                      VITE_GOOGLE_MAPS_API_KEY=your_api_key_here
                    </div>
                    <p className="text-[11px] text-amber-700/80 leading-normal">
                      Configure this environment variable in <code className="font-semibold">apps/web/.env</code>.
                      Ensure <strong>Maps JavaScript API</strong>, <strong>Places API</strong>, and <strong>Geocoding API</strong> are enabled in Google Cloud Console.
                    </p>
                    <div className="pt-1 flex justify-center gap-2">
                      <Button type="button" variant="secondary" onClick={onCancel} className="text-xs">
                        Close Window
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {/* Loading State */}
              {mapStatus === "loading" && (
                <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-stone-500 bg-stone-100">
                  <Loader2 size={16} className="animate-spin" /> Loading Google Maps…
                </div>
              )}

              {/* Error State */}
              {mapStatus === "error" && (
                <div className={`absolute inset-0 flex flex-col items-center justify-center rounded-xl bg-stone-50 p-6 text-center ${workplace ? "z-[65]" : ""}`}>
                  <div className="max-w-md space-y-2 rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800">
                    <p className="font-semibold">Google Maps failed to load</p>
                    <p className="text-red-700">{errorMessage || "Check your API key restrictions and network connection."}</p>
                    <p className="text-[11px] text-stone-500 pt-1">
                      {workplace ? "Enter coordinates manually below." :
                        'You can retry loading, enter coordinates manually, or use "Find My Current Location".'}
                    </p>
                    <div className="pt-2 flex justify-center gap-2">
                      <Button type="button" variant="secondary" onClick={handleRetry} className="text-xs">
                        <RotateCcw size={13} className="mr-1" /> Retry
                      </Button>
                      {!workplace && <Button type="button" variant="secondary" onClick={onCancel} className="text-xs">
                        Close Window
                      </Button>}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer: Coordinates, Address & Actions */}
            <div className={embedded ? "hidden" : "flex flex-col gap-3 border-t border-stone-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"}>
              <div className="text-xs text-stone-600">
                {selected ? (
                  <div className="space-y-0.5">
                    <div>
                      <span className="font-semibold text-stone-800">Selected Coordinates:</span> Latitude{" "}
                      <span className="font-mono font-medium text-stone-900">{formatCoordinate(selected.latitude)}</span>, Longitude{" "}
                      <span className="font-mono font-medium text-stone-900">{formatCoordinate(selected.longitude)}</span>
                    </div>
                    {selectedAddress && (
                      <div className="truncate text-[11px] text-stone-500 max-w-md">
                        <span className="font-medium text-stone-700">Nearest Address:</span> {selectedAddress}
                      </div>
                    )}
                  </div>
                ) : (
                  "No location selected yet. Click on the map, use Find My Current Location, or search for a place."
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={onCancel}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  disabled={!canConfirm}
                  onClick={() => {
                    if (selected && canConfirm) {
                      onConfirm(selected, selectedAddress || undefined);
                    }
                  }}
                >
                  Confirm Location
                </Button>
              </div>
            </div>
          </div>
        </div>
        );
}
