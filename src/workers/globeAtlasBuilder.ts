import type {
  GlobeAtlasArc,
  GlobeAtlasDayRef,
  GlobeAtlasPin,
  GlobeAtlasResult,
  Trip,
} from '../types/timeline';
import {
  ChronoMapBinaryArchive,
  MODE_INDEX_TO_MODE,
} from '../utils/chronomapFormat';
import { clamp, haversineMeters, isValidCoordinate } from '../utils/geo';

export const GLOBE_ARCS_SOURCE_ID = 'chronomap-globe-arcs';
export const GLOBE_PINS_SOURCE_ID = 'chronomap-globe-pins';
export const GLOBE_ARCS_GLOW_LAYER_ID = 'chronomap-globe-arcs-glow';
export const GLOBE_ARCS_CORE_LAYER_ID = 'chronomap-globe-arcs-core';
export const GLOBE_PINS_HALO_LAYER_ID = 'chronomap-globe-pins-halo';
export const GLOBE_PINS_CORE_LAYER_ID = 'chronomap-globe-pins-core';
export const GLOBE_PIN_LABELS_LAYER_ID = 'chronomap-globe-pin-labels';

export const GLOBE_PIN_CLUSTER_RADIUS_M = 15_000; // ~15 km regional hub clustering
export const GLOBE_ARC_MIN_DISTANCE_M = 35_000; // > 35 km intercity legs & flights
export const GLOBE_ARC_SLERP_SEGMENTS = 24;
export const GLOBE_MAX_PINS = 160;
export const GLOBE_MAX_ARCS = 180;
export const GLOBE_MAX_DAYS_PER_PIN = 18;

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const MAX_ATLAS_MEMO = 8;

const atlasMemoCache = new Map<string, GlobeAtlasResult>();

export function clearGlobeAtlasCache(): void {
  atlasMemoCache.clear();
}

export interface GlobeAtlasBuildOptions {
  datasetKey?: string;
  placeNicknames?: Record<string, string>;
  clusterRadiusM?: number;
  minArcDistanceM?: number;
  maxPins?: number;
  maxArcs?: number;
}

interface RawCluster {
  id: string;
  sumLat: number;
  sumLng: number;
  lat: number;
  lng: number;
  sampleCount: number;
  nameCounts: Map<string, number>;
  dayMap: Map<string, GlobeAtlasDayRef>;
  totalKm: number;
  lastVisitedDate: string;
}

interface RawArcBucket {
  key: string;
  fromPinId: string;
  toPinId: string;
  fromLng: number;
  fromLat: number;
  toLng: number;
  toLat: number;
  isFlight: boolean;
  distanceKm: number;
  count: number;
}

function isGenericPlaceName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'stop' ||
    lower === 'visited place' ||
    lower === 'unknown place' ||
    lower === 'location' ||
    lower === 'untitled'
  );
}

function normalizePlaceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  // Prefer concise region/city segment if a full postal address was supplied
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 3) {
    // Keep most recognizable non-numeric city/district component
    for (let i = parts.length - 2; i >= 0; i--) {
      if (!/^\d{3,6}$/.test(parts[i]) && parts[i].length >= 2) {
        return parts[i].slice(0, 36);
      }
    }
  }
  return trimmed.slice(0, 36);
}

function lookupPlaceNickname(
  lat: number,
  lng: number,
  nicknames?: Record<string, string>
): string | null {
  if (!nicknames) return null;
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const direct = nicknames[key];
  if (direct && direct.trim()) return direct.trim();
  return null;
}

function formatFallbackRegionName(lat: number, lng: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lng >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(1)}°${ns}, ${Math.abs(lng).toFixed(1)}°${ew}`;
}

/**
 * Generates smooth spherical SLERP Great-Circle coordinates (`segments` steps ->
 * `segments + 1` points) between two `[lng, lat]` endpoints.
 */
export function interpolateGreatCircleSlerp(
  fromLng: number,
  fromLat: number,
  toLng: number,
  toLat: number,
  segments = GLOBE_ARC_SLERP_SEGMENTS
): [number, number][] {
  const steps = Math.max(2, Math.floor(segments));
  const lat1 = clamp(fromLat, -89.9, 89.9) * DEG2RAD;
  const lon1 = fromLng * DEG2RAD;
  const lat2 = clamp(toLat, -89.9, 89.9) * DEG2RAD;
  const lon2 = toLng * DEG2RAD;

  const x1 = Math.cos(lat1) * Math.cos(lon1);
  const y1 = Math.cos(lat1) * Math.sin(lon1);
  const z1 = Math.sin(lat1);

  const x2 = Math.cos(lat2) * Math.cos(lon2);
  const y2 = Math.cos(lat2) * Math.sin(lon2);
  const z2 = Math.sin(lat2);

  const dot = clamp(x1 * x2 + y1 * y2 + z1 * z2, -1, 1);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    let x: number;
    let y: number;
    let z: number;
    if (sinOmega < 1e-6) {
      x = x1 + (x2 - x1) * t;
      y = y1 + (y2 - y1) * t;
      z = z1 + (z2 - z1) * t;
    } else {
      const w1 = Math.sin((1 - t) * omega) / sinOmega;
      const w2 = Math.sin(t * omega) / sinOmega;
      x = w1 * x1 + w2 * x2;
      y = w1 * y1 + w2 * y2;
      z = w1 * z1 + w2 * z2;
    }
    const norm = Math.hypot(x, y, z) || 1;
    const lat = Math.asin(clamp(z / norm, -1, 1)) * RAD2DEG;
    const lng = Math.atan2(y, x) * RAD2DEG;
    pts.push([Number(lng.toFixed(5)), Number(lat.toFixed(5))]);
  }
  return pts;
}

/**
 * Splits a Great-Circle coordinate sequence cleanly whenever consecutive points
 * cross the `±180°` antimeridian (`|lng1 - lng0| > 180°`) so trans-Pacific
 * flights never render backwards across the map.
 */
export function splitGeodesicAtAntimeridian(
  coords: readonly [number, number][]
): [number, number][][] {
  if (coords.length < 2) return coords.length === 1 ? [[coords[0]]] : [];

  const parts: [number, number][][] = [];
  let current: [number, number][] = [coords[0]];

  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const dLng = curr[0] - prev[0];

    if (Math.abs(dLng) > 180) {
      // Crosses antimeridian: solve crossing latitude at ±180°
      const goingWestToEast = dLng > 180; // e.g., -175 -> +175 crosses -180/+180 westward
      const edgeOut = goingWestToEast ? -180 : 180;
      const edgeIn = goingWestToEast ? 180 : -180;
      const unwrappedNextLng = goingWestToEast ? curr[0] - 360 : curr[0] + 360;
      const span = unwrappedNextLng - prev[0];
      const frac = Math.abs(span) > 1e-6 ? clamp((edgeOut - prev[0]) / span, 0, 1) : 0.5;
      const crossLat = Number((prev[1] + (curr[1] - prev[1]) * frac).toFixed(5));

      current.push([edgeOut, crossLat]);
      if (current.length >= 2) {
        parts.push(current);
      }
      current = [
        [edgeIn, crossLat],
        curr,
      ];
    } else {
      current.push(curr);
    }
  }

  if (current.length >= 2) {
    parts.push(current);
  }
  return parts;
}

class GlobeAtlasAccumulator {
  private readonly clusters: RawCluster[] = [];
  private readonly arcBuckets = new Map<string, RawArcBucket>();
  private readonly uniqueDayIds = new Set<string>();
  private totalDistanceM = 0;

  private readonly datasetKey: string;
  private readonly placeNicknames?: Record<string, string>;
  private readonly clusterRadiusM: number;
  private readonly minArcDistanceM: number;
  private readonly maxPins: number;
  private readonly maxArcs: number;

  constructor(options: GlobeAtlasBuildOptions = {}) {
    this.datasetKey = options.datasetKey ?? 'default';
    this.placeNicknames = options.placeNicknames;
    this.clusterRadiusM = options.clusterRadiusM ?? GLOBE_PIN_CLUSTER_RADIUS_M;
    this.minArcDistanceM = options.minArcDistanceM ?? GLOBE_ARC_MIN_DISTANCE_M;
    this.maxPins = options.maxPins ?? GLOBE_MAX_PINS;
    this.maxArcs = options.maxArcs ?? GLOBE_MAX_ARCS;
  }

  private findOrCreateCluster(
    lat: number,
    lng: number,
    candidateName?: string
  ): RawCluster | null {
    if (!isValidCoordinate(lat, lng)) return null;

    let matched: RawCluster | null = null;
    let bestDist = Infinity;

    for (let i = 0; i < this.clusters.length; i++) {
      const c = this.clusters[i];
      const d = haversineMeters(c.lat, c.lng, lat, lng);
      if (d <= this.clusterRadiusM && d < bestDist) {
        bestDist = d;
        matched = c;
      }
    }

    if (!matched) {
      matched = {
        id: `pin-${this.clusters.length + 1}`,
        sumLat: 0,
        sumLng: 0,
        lat,
        lng,
        sampleCount: 0,
        nameCounts: new Map<string, number>(),
        dayMap: new Map<string, GlobeAtlasDayRef>(),
        totalKm: 0,
        lastVisitedDate: '',
      };
      this.clusters.push(matched);
    }

    matched.sampleCount += 1;
    matched.sumLat += lat;
    matched.sumLng += lng;
    matched.lat = matched.sumLat / matched.sampleCount;
    matched.lng = matched.sumLng / matched.sampleCount;

    const nick = lookupPlaceNickname(lat, lng, this.placeNicknames);
    const preferred = nick ?? (candidateName ? normalizePlaceName(candidateName) : '');
    if (preferred) {
      const boost = nick ? 3 : 1;
      matched.nameCounts.set(preferred, (matched.nameCounts.get(preferred) ?? 0) + boost);
    }

    return matched;
  }

  private registerDayOnCluster(cluster: RawCluster, dayRef: GlobeAtlasDayRef): void {
    if (!cluster.dayMap.has(dayRef.id)) {
      cluster.dayMap.set(dayRef.id, dayRef);
      cluster.totalKm += dayRef.distanceM / 1000;
      if (dayRef.dateKey > cluster.lastVisitedDate) {
        cluster.lastVisitedDate = dayRef.dateKey;
      }
    }
  }

  private registerArc(
    fromCluster: RawCluster,
    toCluster: RawCluster,
    isFlight: boolean
  ): void {
    if (fromCluster.id === toCluster.id) return;
    const distM = haversineMeters(
      fromCluster.lat,
      fromCluster.lng,
      toCluster.lat,
      toCluster.lng
    );
    if (distM < this.minArcDistanceM) return;

    const flightFlag = isFlight || distM > 380_000;
    const ordered = fromCluster.id < toCluster.id;
    const a = ordered ? fromCluster : toCluster;
    const b = ordered ? toCluster : fromCluster;
    const key = `${a.id}|${b.id}`;

    const existing = this.arcBuckets.get(key);
    if (existing) {
      existing.count += 1;
      if (flightFlag) existing.isFlight = true;
    } else {
      this.arcBuckets.set(key, {
        key,
        fromPinId: a.id,
        toPinId: b.id,
        fromLng: a.lng,
        fromLat: a.lat,
        toLng: b.lng,
        toLat: b.lat,
        isFlight: flightFlag,
        distanceKm: Number((distM / 1000).toFixed(1)),
        count: 1,
      });
    }
  }

  public ingestDay(params: {
    id: string;
    dateKey: string;
    title: string;
    distanceM: number;
    hasFlightMode: boolean;
    stops: ReadonlyArray<{ name: string; lat: number; lng: number }>;
    anchorPoints: ReadonlyArray<{ lat: number; lng: number; isFlight?: boolean }>;
  }): void {
    if (!params.id || this.uniqueDayIds.has(params.id)) return;
    this.uniqueDayIds.add(params.id);
    this.totalDistanceM += Math.max(0, Number.isFinite(params.distanceM) ? params.distanceM : 0);

    const firstAnchor = params.anchorPoints[0] ?? params.stops[0];
    if (!firstAnchor || !isValidCoordinate(firstAnchor.lat, firstAnchor.lng)) return;

    const dayRef: GlobeAtlasDayRef = {
      id: params.id,
      dateKey: params.dateKey,
      title: params.title,
      distanceM: Math.max(0, params.distanceM),
      visitCount: params.stops.length,
      startLat: firstAnchor.lat,
      startLng: firstAnchor.lng,
    };

    const touchedClusters: RawCluster[] = [];

    if (params.stops.length > 0) {
      for (let i = 0; i < params.stops.length; i++) {
        const s = params.stops[i];
        const c = this.findOrCreateCluster(s.lat, s.lng, s.name);
        if (c) {
          this.registerDayOnCluster(c, dayRef);
          if (
            touchedClusters.length === 0 ||
            touchedClusters[touchedClusters.length - 1].id !== c.id
          ) {
            touchedClusters.push(c);
          }
        }
      }
    } else {
      const fallbackName = !isGenericPlaceName(params.title) ? params.title : undefined;
      const c = this.findOrCreateCluster(firstAnchor.lat, firstAnchor.lng, fallbackName);
      if (c) {
        this.registerDayOnCluster(c, dayRef);
        touchedClusters.push(c);
      }
    }

    // Also inspect distant waypoint transitions (e.g., flights or highway trips with few named stops)
    let prevAnchorCluster: RawCluster | null = touchedClusters[0] ?? null;
    for (let i = 0; i < params.anchorPoints.length; i++) {
      const pt = params.anchorPoints[i];
      if (!isValidCoordinate(pt.lat, pt.lng)) continue;
      if (prevAnchorCluster) {
        const hopDistM = haversineMeters(
          prevAnchorCluster.lat,
          prevAnchorCluster.lng,
          pt.lat,
          pt.lng
        );
        if (hopDistM >= this.minArcDistanceM) {
          const destCluster = this.findOrCreateCluster(pt.lat, pt.lng);
          if (destCluster) {
            this.registerDayOnCluster(destCluster, dayRef);
            const legIsFlight =
              Boolean(pt.isFlight) ||
              hopDistM > 380_000 ||
              (params.hasFlightMode && hopDistM >= 280_000);
            this.registerArc(prevAnchorCluster, destCluster, legIsFlight);
            prevAnchorCluster = destCluster;
          }
        }
      } else {
        prevAnchorCluster = this.findOrCreateCluster(pt.lat, pt.lng);
        if (prevAnchorCluster) {
          this.registerDayOnCluster(prevAnchorCluster, dayRef);
        }
      }
    }

    // Connect consecutive regional stop hubs visited on the same day (> 35 km)
    for (let i = 1; i < touchedClusters.length; i++) {
      const c0 = touchedClusters[i - 1];
      const c1 = touchedClusters[i];
      const stopDistM = haversineMeters(c0.lat, c0.lng, c1.lat, c1.lng);
      const legIsFlight =
        stopDistM > 380_000 || (params.hasFlightMode && stopDistM >= 280_000);
      this.registerArc(c0, c1, legIsFlight);
    }
  }

  public finalize(): GlobeAtlasResult {
    const sortedClusters = this.clusters
      .filter((c) => c.dayMap.size > 0)
      .sort((a, b) => b.dayMap.size - a.dayMap.size || b.totalKm - a.totalKm)
      .slice(0, this.maxPins);

    const maxDays = sortedClusters.length > 0 ? sortedClusters[0].dayMap.size : 1;
    const logDenom = Math.max(1e-6, Math.log1p(maxDays));

    const pinById = new Map<string, GlobeAtlasPin>();
    const pins: GlobeAtlasPin[] = [];
    const pinFeatures: GeoJSON.Feature[] = [];

    for (let i = 0; i < sortedClusters.length; i++) {
      const c = sortedClusters[i];

      let bestName = formatFallbackRegionName(c.lat, c.lng);
      let bestScore = -1;
      for (const [name, cnt] of c.nameCounts.entries()) {
        const score = cnt * (isGenericPlaceName(name) ? 0.15 : 1.0);
        if (score > bestScore) {
          bestScore = score;
          bestName = name;
        }
      }

      const days = Array.from(c.dayMap.values())
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
        .slice(0, GLOBE_MAX_DAYS_PER_PIN);
      const dayIds = Array.from(c.dayMap.values())
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
        .map((d) => d.id);

      const dayCount = c.dayMap.size;
      const weight = Number(clamp(Math.log1p(dayCount) / logDenom, 0.2, 1.0).toFixed(3));
      const pin: GlobeAtlasPin = {
        id: c.id,
        name: bestName,
        lng: Number(c.lng.toFixed(5)),
        lat: Number(c.lat.toFixed(5)),
        dayCount,
        totalKm: Number(c.totalKm.toFixed(1)),
        lastVisitedDate: c.lastVisitedDate,
        dayIds,
        days,
        weight,
      };
      pins.push(pin);
      pinById.set(pin.id, pin);

      pinFeatures.push({
        type: 'Feature',
        id: pin.id,
        properties: {
          id: pin.id,
          name: pin.name,
          dayCount: pin.dayCount,
          totalKm: pin.totalKm,
          lastVisitedDate: pin.lastVisitedDate,
          weight: pin.weight,
          isTopHub: i < 24,
        },
        geometry: {
          type: 'Point',
          coordinates: [pin.lng, pin.lat],
        },
      });
    }

    const homeCentroid: [number, number] =
      pins.length > 0 ? [pins[0].lng, pins[0].lat] : [14.4208, 50.0875];

    let farthestKmFromHome = 0;
    for (let i = 0; i < pins.length; i++) {
      const distKm =
        haversineMeters(homeCentroid[1], homeCentroid[0], pins[i].lat, pins[i].lng) / 1000;
      if (distKm > farthestKmFromHome) {
        farthestKmFromHome = distKm;
      }
    }

    // Finalize Great-Circle geodesic arcs (split cleanly at ±180° antimeridian)
    const sortedArcBuckets = Array.from(this.arcBuckets.values())
      .filter((b) => pinById.has(b.fromPinId) && pinById.has(b.toPinId))
      .sort((a, b) => b.count - a.count || b.distanceKm - a.distanceKm)
      .slice(0, this.maxArcs);

    const maxArcCount = sortedArcBuckets.length > 0 ? sortedArcBuckets[0].count : 1;
    const arcLogDenom = Math.max(1e-6, Math.log1p(maxArcCount));
    const arcs: GlobeAtlasArc[] = [];
    const arcFeatures: GeoJSON.Feature[] = [];

    for (let i = 0; i < sortedArcBuckets.length; i++) {
      const b = sortedArcBuckets[i];
      const fromPin = pinById.get(b.fromPinId)!;
      const toPin = pinById.get(b.toPinId)!;
      const weight = Number(clamp(Math.log1p(b.count) / arcLogDenom, 0.22, 1.0).toFixed(3));
      const distKm = Number(
        (haversineMeters(fromPin.lat, fromPin.lng, toPin.lat, toPin.lng) / 1000).toFixed(1)
      );

      const arc: GlobeAtlasArc = {
        id: `arc-${i + 1}`,
        fromPinId: fromPin.id,
        toPinId: toPin.id,
        fromName: fromPin.name,
        toName: toPin.name,
        isFlight: b.isFlight,
        distanceKm: distKm,
        count: b.count,
        weight,
      };
      arcs.push(arc);

      const slerpPts = interpolateGreatCircleSlerp(
        fromPin.lng,
        fromPin.lat,
        toPin.lng,
        toPin.lat,
        GLOBE_ARC_SLERP_SEGMENTS
      );
      const splitParts = splitGeodesicAtAntimeridian(slerpPts);

      if (splitParts.length === 1) {
        arcFeatures.push({
          type: 'Feature',
          id: arc.id,
          properties: {
            id: arc.id,
            fromName: arc.fromName,
            toName: arc.toName,
            isFlight: arc.isFlight,
            distanceKm: arc.distanceKm,
            count: arc.count,
            weight: arc.weight,
          },
          geometry: {
            type: 'LineString',
            coordinates: splitParts[0],
          },
        });
      } else if (splitParts.length > 1) {
        arcFeatures.push({
          type: 'Feature',
          id: arc.id,
          properties: {
            id: arc.id,
            fromName: arc.fromName,
            toName: arc.toName,
            isFlight: arc.isFlight,
            distanceKm: arc.distanceKm,
            count: arc.count,
            weight: arc.weight,
          },
          geometry: {
            type: 'MultiLineString',
            coordinates: splitParts,
          },
        });
      }
    }

    return {
      datasetKey: this.datasetKey,
      pins,
      arcs,
      pinsGeoJson: {
        type: 'FeatureCollection',
        features: pinFeatures,
      },
      arcsGeoJson: {
        type: 'FeatureCollection',
        features: arcFeatures,
      },
      totalPlaces: pins.length,
      totalDays: this.uniqueDayIds.size,
      totalKm: Number((this.totalDistanceM / 1000).toFixed(1)),
      farthestKmFromHome: Number(farthestKmFromHome.toFixed(1)),
      homeCentroid,
    };
  }
}

function saveAtlasMemo(key: string, result: GlobeAtlasResult): GlobeAtlasResult {
  if (atlasMemoCache.size >= MAX_ATLAS_MEMO) {
    const oldest = atlasMemoCache.keys().next().value;
    if (oldest !== undefined) atlasMemoCache.delete(oldest);
  }
  atlasMemoCache.set(key, result);
  return result;
}

function buildMemoKey(options?: GlobeAtlasBuildOptions): string {
  const nickCount = options?.placeNicknames
    ? Object.keys(options.placeNicknames).length
    : 0;
  return `${options?.datasetKey ?? 'default'}|n:${nickCount}`;
}

/**
 * Pure-TypeScript Offline Life Constellation & Geodesic Arc Atlas builder over
 * in-memory `Trip[]` days, memoized by `datasetKey`.
 */
export function buildGlobeAtlasFromTrips(
  trips: Iterable<Trip>,
  options?: GlobeAtlasBuildOptions,
  useMemoCache = true
): GlobeAtlasResult {
  const memoKey = buildMemoKey(options);
  if (useMemoCache) {
    const cached = atlasMemoCache.get(memoKey);
    if (cached) return cached;
  }

  const acc = new GlobeAtlasAccumulator(options);

  for (const trip of trips) {
    if (!trip) continue;
    const hasFlightMode = trip.modes.includes('FLYING');
    const stops = trip.visits.map((v) => ({
      name: v.name,
      lat: v.lat,
      lng: v.lng,
    }));

    const wps = trip.waypoints;
    const anchorPoints: Array<{ lat: number; lng: number; isFlight?: boolean }> = [];
    if (wps.length > 0) {
      const stride = Math.max(1, Math.floor(wps.length / 24));
      for (let i = 0; i < wps.length; i += stride) {
        const w = wps[i];
        anchorPoints.push({
          lat: w.lat,
          lng: w.lng,
          isFlight: w.mode === 'FLYING' || w.speedKmh > 220,
        });
      }
      const last = wps[wps.length - 1];
      if (anchorPoints.length === 0 || anchorPoints[anchorPoints.length - 1].lat !== last.lat) {
        anchorPoints.push({
          lat: last.lat,
          lng: last.lng,
          isFlight: last.mode === 'FLYING' || last.speedKmh > 220,
        });
      }
    }

    acc.ingestDay({
      id: trip.id,
      dateKey: trip.dateKey,
      title: trip.title,
      distanceM: trip.distanceM,
      hasFlightMode,
      stops,
      anchorPoints,
    });
  }

  const result = acc.finalize();
  return useMemoCache ? saveAtlasMemo(memoKey, result) : result;
}

/**
 * Zero-overhead `.chronomap` binary archive Life Constellation & Geodesic Arc
 * builder, memoized by `datasetKey`.
 */
export function buildGlobeAtlasFromBinaryArchive(
  archive: ChronoMapBinaryArchive,
  options?: GlobeAtlasBuildOptions,
  useMemoCache = true
): GlobeAtlasResult {
  const memoKey = buildMemoKey(options);
  if (useMemoCache) {
    const cached = atlasMemoCache.get(memoKey);
    if (cached) return cached;
  }

  const acc = new GlobeAtlasAccumulator(options);
  const summaryByDate = new Map(
    (archive.globalMeta.daySummaries ?? []).map((d) => [d.dateKey, d])
  );

  for (let dIdx = 0; dIdx < archive.toc.length; dIdx++) {
    const tocEntry = archive.toc[dIdx];
    const day = archive.decodeDaySlice(tocEntry);
    if (!day) continue;

    const summary = summaryByDate.get(tocEntry.dateKey);
    const hasFlightMode =
      tocEntry.dominantMode === 'FLYING' ||
      (summary?.modes?.includes('FLYING') ?? false);

    const stops = day.stops.map((v) => ({
      name: v.name,
      lat: v.lat,
      lng: v.lng,
    }));

    const anchorPoints: Array<{ lat: number; lng: number; isFlight?: boolean }> = [];
    if (day.sampleCount > 0) {
      const stride = Math.max(1, Math.floor(day.sampleCount / 24));
      for (let i = 0; i < day.sampleCount; i += stride) {
        const mode = MODE_INDEX_TO_MODE[day.modeIds[i]] ?? 'STILL';
        anchorPoints.push({
          lat: day.lats[i],
          lng: day.lngs[i],
          isFlight: mode === 'FLYING' || day.speedsKmh[i] > 220,
        });
      }
      const lastIdx = day.sampleCount - 1;
      const lastMode = MODE_INDEX_TO_MODE[day.modeIds[lastIdx]] ?? 'STILL';
      anchorPoints.push({
        lat: day.lats[lastIdx],
        lng: day.lngs[lastIdx],
        isFlight: lastMode === 'FLYING' || day.speedsKmh[lastIdx] > 220,
      });
    }

    acc.ingestDay({
      id: summary?.id ?? `day-${tocEntry.dateKey}`,
      dateKey: tocEntry.dateKey,
      title: summary?.title ?? tocEntry.dateKey,
      distanceM: tocEntry.totalDistanceM,
      hasFlightMode,
      stops,
      anchorPoints,
    });
  }

  const result = acc.finalize();
  return useMemoCache ? saveAtlasMemo(memoKey, result) : result;
}
