import type * as maplibregl from 'maplibre-gl';
import type { MapStyleId, Trip } from '../types/timeline';
import { clamp, computeBearing, haversineMeters } from '../utils/geo';
import {
  precacheCorridorTiles,
  type PrecacheCorridorOptions,
  type TilePrecacheProgress,
} from '../utils/tileCache';

export const ORBITAL_DIVE_MIN_DURATION_MS = 1400;
export const ORBITAL_DIVE_MAX_DURATION_MS = 2500;
export const ORBITAL_DIVE_LANDING_ZOOM = 15.0;
export const ORBITAL_DIVE_LANDING_PITCH_3D = 50;
export const ORBITAL_DIVE_CURVE = 1.55;
export const ORBITAL_DIVE_SPEED = 1.2;

/**
 * Scales Orbital Dive flight duration cleanly between `1400ms` and `2500ms`
 * based on great-circle distance from current orbital camera center to target city.
 */
export function computeOrbitalDiveDurationMs(
  fromLng: number,
  fromLat: number,
  toLng: number,
  toLat: number
): number {
  if (
    !Number.isFinite(fromLng) ||
    !Number.isFinite(fromLat) ||
    !Number.isFinite(toLng) ||
    !Number.isFinite(toLat)
  ) {
    return 2200;
  }
  const distKm = haversineMeters(fromLat, fromLng, toLat, toLng) / 1000;
  // 0 km -> 1400 ms, ~6,500 km -> ~2150 ms, >= 12,000 km -> 2500 ms
  const t = clamp(distKm / 12_000, 0, 1);
  const eased = Math.sqrt(t);
  return Math.round(
    ORBITAL_DIVE_MIN_DURATION_MS +
      eased * (ORBITAL_DIVE_MAX_DURATION_MS - ORBITAL_DIVE_MIN_DURATION_MS)
  );
}

/**
 * Resolves the initial street-level heading bearing at the start of a target day
 * so the Orbital Dive rotates cleanly into the journey's departure direction.
 */
export function computeInitialTripBearing(trip: Trip): number {
  const wps = trip.waypoints;
  if (!wps || wps.length === 0) return 0;
  if (wps.length >= 2) {
    for (let i = 1; i < Math.min(wps.length, 24); i++) {
      if (haversineMeters(wps[0].lat, wps[0].lng, wps[i].lat, wps[i].lng) >= 25) {
        return computeBearing(wps[0].lat, wps[0].lng, wps[i].lat, wps[i].lng);
      }
    }
  }
  return Number.isFinite(wps[0].bearing) ? ((wps[0].bearing % 360) + 360) % 360 : 0;
}

export interface OrbitalDiveMapLike {
  getCenter: () => { lng: number; lat: number };
  flyTo: (options: Record<string, unknown>) => unknown;
  stop: () => unknown;
  on: (event: string, listener: (ev: { originalEvent?: unknown }) => void) => unknown;
  off: (event: string, listener: (ev: { originalEvent?: unknown }) => void) => unknown;
  getStyle?: () => { sources?: Record<string, unknown> } | undefined;
  getSource?: (id: string) => unknown;
}

export interface ExecuteOrbitalDiveOptions {
  map: OrbitalDiveMapLike;
  trip: Trip;
  mapStyle: MapStyleId;
  enable3D: boolean;
  autoPlay?: boolean;
  liveTemplates?: string[];
  precacheFn?: (
    coords: Array<{ lat: number; lng: number }>,
    mapStyle: MapStyleId,
    onProgress?: (progress: TilePrecacheProgress) => void,
    options?: PrecacheCorridorOptions
  ) => Promise<TilePrecacheProgress>;
  onComplete?: (info: { tripId: string; autoPlay: boolean }) => void;
  onCancel?: () => void;
}

export interface OrbitalDiveHandle {
  durationMs: number;
  targetCenter: [number, number];
  cancel: () => void;
}

/**
 * Seamless 2-Phase Space-to-Street "Orbital Dive" (v4.3.0):
 * 1. Fires `precacheCorridorTiles` (`z=11–13` base pyramid + Start/End `z=14`
 *    anchor blocks) asynchronously in the background at `t = 0ms` so the ~2.1s
 *    orbital flight acts as natural hidden loading time.
 * 2. Executes a cinema-weighted curved descent via `map.flyTo({ zoom: 15.0,
 *    pitch: 50, curve: 1.55, speed: 1.2, essential: true })`.
 * 3. Any user touch/drag/pinch/wheel immediately cancels `map.stop()` cleanly
 *    without fighting fingers.
 */
export function executeOrbitalDive(
  options: ExecuteOrbitalDiveOptions
): OrbitalDiveHandle {
  const {
    map,
    trip,
    mapStyle,
    enable3D,
    autoPlay = false,
    liveTemplates,
    precacheFn = precacheCorridorTiles,
    onComplete,
    onCancel,
  } = options;

  const firstWp = trip.waypoints[0];
  const firstVisit = trip.visits[0];
  const startLng = firstWp?.lng ?? firstVisit?.lng ?? 14.4208;
  const startLat = firstWp?.lat ?? firstVisit?.lat ?? 50.0875;
  const initialBearing = computeInitialTripBearing(trip);

  const curCenter = map.getCenter();
  const durationMs = computeOrbitalDiveDurationMs(
    curCenter.lng,
    curCenter.lat,
    startLng,
    startLat
  );

  let settled = false;
  let safetyTimerId: ReturnType<typeof setTimeout> | null = null;
  const precacheAbort = new AbortController();

  // Phase 1 (t = 0ms): Immediately fire parallel background corridor tile pre-warming
  if (trip.waypoints.length > 0) {
    void precacheFn(trip.waypoints, mapStyle, undefined, {
      bounds: trip.bounds,
      visits: trip.visits,
      map: map as unknown as maplibregl.Map,
      styleSources: map.getStyle?.()?.sources as Record<string, unknown> | undefined,
      liveTemplates,
      signal: precacheAbort.signal,
    }).catch(() => {
      // Non-fatal background tile warming error
    });
  }

  const detachListeners = () => {
    if (safetyTimerId !== null) {
      clearTimeout(safetyTimerId);
      safetyTimerId = null;
    }
    map.off('moveend', handleMoveEnd);
    map.off('dragstart', handleUserInterrupt);
    map.off('touchstart', handleUserInterrupt);
    map.off('wheel', handleUserInterrupt);
    map.off('rotatestart', handleUserInterrupt);
    map.off('pitchstart', handleUserInterrupt);
  };

  const handleMoveEnd = () => {
    if (settled) return;
    settled = true;
    detachListeners();
    onComplete?.({ tripId: trip.id, autoPlay });
  };

  const handleUserInterrupt = (ev: { originalEvent?: unknown }) => {
    if (!ev?.originalEvent || settled) return;
    settled = true;
    detachListeners();
    precacheAbort.abort();
    try {
      map.stop();
    } catch {
      // Ignore stop errors
    }
    onCancel?.();
  };

  map.on('moveend', handleMoveEnd);
  map.on('dragstart', handleUserInterrupt);
  map.on('touchstart', handleUserInterrupt);
  map.on('wheel', handleUserInterrupt);
  map.on('rotatestart', handleUserInterrupt);
  map.on('pitchstart', handleUserInterrupt);

  // Safety fallback in case moveend does not fire (e.g. headless/rapid transition)
  safetyTimerId = setTimeout(() => {
    if (!settled) {
      handleMoveEnd();
    }
  }, durationMs + 500);

  // Phase 2 (t = 0ms): Cinema-weighted curved space-to-street descent
  map.flyTo({
    center: [startLng, startLat],
    zoom: ORBITAL_DIVE_LANDING_ZOOM,
    pitch: enable3D ? ORBITAL_DIVE_LANDING_PITCH_3D : 0,
    bearing: initialBearing,
    duration: durationMs,
    curve: ORBITAL_DIVE_CURVE,
    speed: ORBITAL_DIVE_SPEED,
    essential: true,
  });

  return {
    durationMs,
    targetCenter: [startLng, startLat],
    cancel: () => {
      if (settled) return;
      settled = true;
      detachListeners();
      precacheAbort.abort();
      try {
        map.stop();
      } catch {
        // Ignore stop errors
      }
      onCancel?.();
    },
  };
}
