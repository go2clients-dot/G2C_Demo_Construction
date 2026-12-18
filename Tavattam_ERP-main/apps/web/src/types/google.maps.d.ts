declare namespace google {
  export namespace maps {
    export interface LatLngLiteral {
      lat: number;
      lng: number;
    }

    export class LatLng {
      constructor(lat: number, lng: number);
      lat(): number;
      lng(): number;
      equals(other: LatLng | null): boolean;
    }

    export class LatLngBounds {
      constructor(sw?: LatLngLiteral | LatLng, ne?: LatLngLiteral | LatLng);
      contains(latLng: LatLng | LatLngLiteral): boolean;
      extend(point: LatLng | LatLngLiteral): LatLngBounds;
      getCenter(): LatLng;
      getNorthEast(): LatLng;
      getSouthWest(): LatLng;
      isEmpty(): boolean;
      union(other: LatLngBounds): LatLngBounds;
    }

    export enum MapTypeId {
      ROADMAP = "roadmap",
      SATELLITE = "satellite",
      HYBRID = "hybrid",
      TERRAIN = "terrain",
    }

    export enum ControlPosition {
      TOP_LEFT = 1,
      RIGHT_BOTTOM = 9,
      BOTTOM_RIGHT = 9,
    }

    export enum MapTypeControlStyle {
      DEFAULT = 0,
      HORIZONTAL_BAR = 1,
      DROPDOWN_MENU = 2,
    }

    export interface MapTypeControlOptions {
      mapTypeIds?: (MapTypeId | string)[];
      position?: ControlPosition;
      style?: MapTypeControlStyle;
    }

    export enum Animation {
      DROP = 1,
      BOUNCE = 2,
    }

    export interface MapOptions {
      center?: LatLngLiteral | LatLng;
      zoom?: number;
      mapTypeId?: MapTypeId | string;
      mapTypeControl?: boolean;
      mapTypeControlOptions?: MapTypeControlOptions;
      streetViewControl?: boolean;
      fullscreenControl?: boolean;
      zoomControl?: boolean;
      zoomControlOptions?: { position?: ControlPosition };
      gestureHandling?: string;
      styles?: Array<{ featureType?: string; elementType?: string; stylers: Array<Record<string, string | number>> }>;
    }

    export interface MapMouseEvent {
      latLng: LatLng | null;
    }

    export class Map {
      constructor(mapDiv: HTMLElement, opts?: MapOptions);
      setCenter(latLng: LatLngLiteral | LatLng): void;
      getCenter(): LatLng;
      setZoom(zoom: number): void;
      getZoom(): number;
      setMapTypeId(mapTypeId: MapTypeId | string): void;
      getMapTypeId(): string;
      panTo(latLng: LatLngLiteral | LatLng): void;
      panBy(x: number, y: number): void;
      getBounds(): LatLngBounds | undefined;
      fitBounds(bounds: LatLngBounds, padding?: number | { top: number; right: number; bottom: number; left: number }): void;
      addListener(eventName: string, handler: (event?: any) => void): MapsEventListener;
    }

    export class Size {
      constructor(width: number, height: number);
    }

    export class Point {
      constructor(x: number, y: number);
    }

    export enum SymbolPath { CIRCLE = 0 }

    export interface MarkerOptions {
      position: LatLngLiteral | LatLng;
      map?: Map | null;
      title?: string;
      draggable?: boolean;
      clickable?: boolean;
      zIndex?: number;
      label?: string | { text: string; color?: string; fontWeight?: string; fontSize?: string };
      animation?: Animation;
      icon?: any;
    }

    export class InfoWindow {
      constructor(options?: { disableAutoPan?: boolean });
      setContent(content: Node | string): void;
      open(options: { anchor: Marker; map: Map; shouldFocus?: boolean }): void;
      close(): void;
      addListener(eventName: string, handler: () => void): MapsEventListener;
    }

    export class Marker {
      constructor(opts?: MarkerOptions);
      setPosition(latLng: LatLngLiteral | LatLng): void;
      getPosition(): LatLng | null | undefined;
      setIcon(icon: MarkerOptions["icon"]): void;
      setMap(map: Map | null): void;
      addListener(eventName: string, handler: (event?: any) => void): MapsEventListener;
    }

    export interface CircleOptions {
      center: LatLngLiteral | LatLng;
      radius: number;
      fillColor?: string;
      fillOpacity?: number;
      strokeColor?: string;
      strokeOpacity?: number;
      strokeWeight?: number;
      clickable?: boolean;
      map?: Map | null;
    }

    export class Circle {
      constructor(opts?: CircleOptions);
      setCenter(center: LatLngLiteral | LatLng): void;
      getCenter(): LatLng | null;
      setRadius(radius: number): void;
      getRadius(): number;
      getBounds(): LatLngBounds | null;
      setMap(map: Map | null): void;
    }

    export class Polyline {
      constructor(opts?: {
        map?: Map | null;
        path?: (LatLngLiteral | LatLng)[];
        strokeColor?: string;
        strokeWeight?: number;
        strokeOpacity?: number;
        zIndex?: number;
      });
      setMap(map: Map | null): void;
    }

    export interface GeocoderRequest {
      address?: string;
      location?: LatLngLiteral | LatLng;
      bounds?: LatLngBounds;
    }

    export enum GeocoderStatus {
      OK = "OK",
      ZERO_RESULTS = "ZERO_RESULTS",
      OVER_QUERY_LIMIT = "OVER_QUERY_LIMIT",
      REQUEST_DENIED = "REQUEST_DENIED",
      INVALID_REQUEST = "INVALID_REQUEST",
      UNKNOWN_ERROR = "UNKNOWN_ERROR",
      ERROR = "ERROR",
    }

    export interface GeocoderResult {
      formatted_address: string;
      geometry: {
        location: LatLng;
        viewport?: LatLngBounds;
      };
      place_id?: string;
      types?: string[];
    }

    export class Geocoder {
      constructor();
      geocode(
        request: GeocoderRequest,
        callback: (results: GeocoderResult[] | null, status: GeocoderStatus | string) => void,
      ): void;
    }

    export interface MapsEventListener {
      remove(): void;
    }

    export namespace event {
      export function clearInstanceListeners(instance: any): void;
      export function trigger(instance: any, eventName: string, ...args: any[]): void;
    }

    export namespace places {
      export interface PlaceResult {
        formatted_address?: string;
        name?: string;
        place_id?: string;
        geometry?: {
          location?: LatLng;
          viewport?: LatLngBounds;
        };
      }

      export interface AutocompleteOptions {
        bounds?: LatLngBounds;
        componentRestrictions?: { country: string | string[] };
        fields?: string[];
        strictBounds?: boolean;
        types?: string[];
      }

      export class Autocomplete {
        constructor(inputField: HTMLInputElement, opts?: AutocompleteOptions);
        getPlace(): PlaceResult;
        setBounds(bounds: LatLngBounds): void;
        addListener(eventName: string, handler: () => void): MapsEventListener;
      }
    }
  }
}

interface Window {
  google?: typeof google;
  gm_authFailure?: () => void;
}

