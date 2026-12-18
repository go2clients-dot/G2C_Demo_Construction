import { useCallback, useRef, useState } from "react";
import {
  detectCurrentLocation,
  isPoorAccuracy,
  LocationDetectionError,
  LOCATION_ERROR_MESSAGES,
  POOR_ACCURACY_THRESHOLD_METERS,
  type DetectedLocation,
} from "../lib/geolocation";
import {
  REVERSE_GEOCODE_FAILURE_MESSAGE,
  reverseGeocodeLocation,
} from "../lib/mapLocation";

/**
 * State + action for the "Use Current Location" button and reverse-geocoded Site Address
 * synchronization on Project Create/Edit. Does not auto-save the project; the caller
 * writes coordinates and address into its form and the existing Save workflow persists them.
 */
export function useCurrentLocationDetector() {
  const [locating, setLocating] = useState(false);
  const [detected, setDetected] = useState<DetectedLocation | null>(null);
  const [resolvingAddress, setResolvingAddress] = useState(false);
  const [addressNotice, setAddressNotice] = useState("");
  const [pendingDetectedAddress, setPendingDetectedAddress] = useState<string | null>(null);

  const isAddressManuallyEditedRef = useRef(false);
  const reverseAbortRef = useRef<AbortController | null>(null);

  const markAddressManuallyEdited = useCallback(() => {
    isAddressManuallyEditedRef.current = true;
  }, []);

  const resolveAndApplyAddress = useCallback(
    async (params: {
      latitude: number | string;
      longitude: number | string;
      currentAddress: string;
      setAddress: (nextAddress: string) => void;
    }) => {
      const lat = Number(params.latitude);
      const lng = Number(params.longitude);
      reverseAbortRef.current?.abort();
      const controller = new AbortController();
      reverseAbortRef.current = controller;

      setResolvingAddress(true);
      setAddressNotice("");
      setPendingDetectedAddress(null);

      try {
        const resolved = await reverseGeocodeLocation(lat, lng, {
          signal: controller.signal,
        });
        if (reverseAbortRef.current !== controller) return;

        const trimmedCurrent = (params.currentAddress ?? "").trim();
        if (!trimmedCurrent || !isAddressManuallyEditedRef.current) {
          isAddressManuallyEditedRef.current = false;
          params.setAddress(resolved);
        } else if (trimmedCurrent.toLowerCase() !== resolved.toLowerCase()) {
          setPendingDetectedAddress(resolved);
        }
      } catch (error) {
        if ((error as { name?: string })?.name === "AbortError") return;
        if (reverseAbortRef.current !== controller) return;
        setAddressNotice(REVERSE_GEOCODE_FAILURE_MESSAGE);
      } finally {
        if (reverseAbortRef.current === controller) {
          setResolvingAddress(false);
        }
      }
    },
    [],
  );

  const acceptPendingAddress = useCallback(
    (setAddress: (nextAddress: string) => void) => {
      if (!pendingDetectedAddress) return;
      isAddressManuallyEditedRef.current = false;
      setAddress(pendingDetectedAddress);
      setPendingDetectedAddress(null);
    },
    [pendingDetectedAddress],
  );

  const dismissPendingAddress = useCallback(() => {
    setPendingDetectedAddress(null);
  }, []);

  const detect = useCallback(
    async (handlers: {
      onDetected: (location: DetectedLocation) => void;
      onError: (message: string) => void;
      addressSync?: {
        currentAddress: string;
        setAddress: (nextAddress: string) => void;
      };
    }) => {
      if (locating) return;
      setLocating(true);
      setAddressNotice("");
      setPendingDetectedAddress(null);
      try {
        const location = await detectCurrentLocation();
        setDetected(location);
        handlers.onDetected(location);
        if (handlers.addressSync) {
          void resolveAndApplyAddress({
            latitude: location.latitude,
            longitude: location.longitude,
            currentAddress: handlers.addressSync.currentAddress,
            setAddress: handlers.addressSync.setAddress,
          });
        }
      } catch (error) {
        setDetected(null);
        handlers.onError(
          error instanceof LocationDetectionError
            ? error.message
            : LOCATION_ERROR_MESSAGES.POSITION_UNAVAILABLE,
        );
      } finally {
        setLocating(false);
      }
    },
    [locating, resolveAndApplyAddress],
  );

  const clearDetected = useCallback(() => {
    setDetected(null);
    setAddressNotice("");
    setPendingDetectedAddress(null);
  }, []);

  return {
    locating,
    detected,
    detect,
    clearDetected,
    resolvingAddress,
    addressNotice,
    pendingDetectedAddress,
    markAddressManuallyEdited,
    resolveAndApplyAddress,
    acceptPendingAddress,
    dismissPendingAddress,
  };
}

export function DetectedLocationNotice({
  location,
  resolvingAddress,
  addressNotice,
  pendingDetectedAddress,
  onAcceptPendingAddress,
  onDismissPendingAddress,
}: {
  location: DetectedLocation | null;
  resolvingAddress?: boolean;
  addressNotice?: string;
  pendingDetectedAddress?: string | null;
  onAcceptPendingAddress?: () => void;
  onDismissPendingAddress?: () => void;
}) {
  const poor = location ? isPoorAccuracy(location.accuracy) : false;

  return (
    <>
      {location && (
        <div
          className={`rounded-md border px-3 py-2 text-xs ${
            poor
              ? "border-amber-300 bg-amber-50 text-amber-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
          role="status"
        >
          <p className="font-semibold">Location detected (not saved yet)</p>
          <p>Latitude: {location.latitude.toFixed(6)}</p>
          <p>Longitude: {location.longitude.toFixed(6)}</p>
          <p>
            Accuracy:{" "}
            {location.accuracy !== null
              ? `±${Math.round(location.accuracy)} meters`
              : "not reported by browser"}
          </p>
          {location.usedLowAccuracyFallback && (
            <p className="mt-1">
              High-accuracy positioning was unavailable; a lower-accuracy fix was used.
            </p>
          )}
          {poor && (
            <p className="mt-1 font-medium">
              Warning: accuracy is worse than ±{POOR_ACCURACY_THRESHOLD_METERS} meters.
              Verify the coordinates (ideally capture them on-site) before saving, as
              employees must be within 500 meters of this point.
            </p>
          )}
          <p className="mt-1 text-[11px] opacity-80">
            Review the coordinates, then save the project to store them.
          </p>
        </div>
      )}

      {resolvingAddress && (
        <p className="text-xs text-stone-500" role="status">
          Detecting site address from coordinates…
        </p>
      )}

      {addressNotice && (
        <div
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800"
          role="status"
        >
          {addressNotice}
        </div>
      )}

      {pendingDetectedAddress && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-stone-300 bg-white px-3 py-2 text-xs text-stone-700"
          role="status"
        >
          <div>
            <span className="font-semibold text-stone-900">Detected address: </span>
            <span>{pendingDetectedAddress}</span>
          </div>
          <div className="flex items-center gap-2">
            {onAcceptPendingAddress && (
              <button
                type="button"
                onClick={onAcceptPendingAddress}
                className="rounded bg-stone-900 px-2.5 py-1 font-medium text-white hover:bg-stone-800"
              >
                Use Detected Address
              </button>
            )}
            {onDismissPendingAddress && (
              <button
                type="button"
                onClick={onDismissPendingAddress}
                className="rounded border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-700 hover:bg-stone-50"
              >
                Keep Current Address
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
