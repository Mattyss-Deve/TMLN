import type {
  ActivitySubtype,
  MetroCorridor,
  MetroCorridorModeStat,
  MetroCorridorTrack,
  MetroCustomPlacesInput,
  MetroDensity,
  MetroEfficiencyComparison,
  MetroLabelAnchor,
  MetroStation,
  MetroStationDayRef,
  MetroThemeId,
  MetroTimeframe,
  MetroTransitMode,
  MetroWeeklyRhythm,
  PersonalMetroMapResult,
  PlaceCategoryId,
  PlaceRoleBadge,
  PlaceVisit,
  TransportMode,
  Trip,
  TripSegment,
} from '../types/timeline';
import {
  ChronoMapBinaryArchive,
  MODE_INDEX_TO_MODE,
} from '../utils/chronomapFormat';
import { clamp, haversineMeters, isValidCoordinate } from '../utils/geo';
import { getCoordKey, isGenericVisitName } from '../utils/geocoder';

export const METRO_VIEWBOX_WIDTH = 1000;
export const METRO_VIEWBOX_HEIGHT = 720;
export const METRO_LAYOUT_MARGIN = 110;
export const METRO_CLUSTER_RADIUS_M = 180;
export const METRO_MIN_STATION_DIST = 110;
export const METRO_SEPARATION_ITERATIONS = 20;
export const METRO_GRID_SNAP_UNITS = 20;
export const METRO_FILLET_RADIUS = 18;
export const METRO_PARALLEL_OFFSET = 5.5;
export const METRO_MAX_CORRIDORS = 28;
export const METRO_COMPACT_MAX_STATIONS = 10;
export const METRO_STANDARD_MAX_STATIONS = 15;
export const METRO_MAX_EFFICIENCY_COMPARISONS = 5;

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_LAT_DEG = 111_320;
const MAX_METRO_MEMO = 16;

export const DAY_OF_WEEK_LABELS = [
  'Mon',
  'Tue',
  'Wed',
  'Thu',
  'Fri',
  'Sat',
  'Sun',
] as const;

export const METRO_MODE_LABELS: Record<MetroTransitMode, string> = {
  WALK: 'Walk',
  CYCLE: 'Bike',
  CAR: 'Car',
  BUS: 'Bus',
  TRAM: 'Tram',
  TRAIN: 'Train',
  SUBWAY: 'Subway',
  FLIGHT: 'Flight',
};

export const METRO_MODE_PALETTES: Record<
  MetroThemeId,
  Record<MetroTransitMode, string>
> = {
  obsidian: {
    WALK: '#34D399', // Emerald Walk
    CYCLE: '#34D399', // Emerald Cycle
    CAR: '#38BDF8', // Cyan Car
    BUS: '#38BDF8', // Cyan Bus
    TRAM: '#F59E0B', // Amber Tram
    TRAIN: '#F59E0B', // Amber Train
    SUBWAY: '#A78BFA', // Violet Subway
    FLIGHT: '#7DD3FC', // Sky Flight
  },
  paper: {
    WALK: '#15803D', // Forest Emerald
    CYCLE: '#15803D', // Forest Emerald
    CAR: '#1D4ED8', // Cobalt Transit
    BUS: '#1D4ED8', // Cobalt Transit
    TRAM: '#B45309', // Ochre Rail
    TRAIN: '#B45309', // Ochre Rail
    SUBWAY: '#6D28D9', // Plum Subway
    FLIGHT: '#0369A1', // Cerulean Air
  },
};

export interface MetroMapBuildOptions {
  datasetKey?: string;
  timeframe?: MetroTimeframe;
  density?: MetroDensity;
  clusterRadiusM?: number;
}

const metroMapMemoCache = new Map<string, PersonalMetroMapResult>();

export function clearMetroMapCache(): void {
  metroMapMemoCache.clear();
}

function buildCustomPlacesSignature(customPlaces?: MetroCustomPlacesInput): string {
  if (!customPlaces) return '';
  const nickEntries = Object.entries(customPlaces.placeNicknames ?? {}).sort((a, b) =>
    a[0].localeCompare(b[0])
  );
  const catEntries = Object.entries(customPlaces.placeCategories ?? {}).sort((a, b) =>
    a[0].localeCompare(b[0])
  );
  if (nickEntries.length === 0 && catEntries.length === 0) return '';
  return `${nickEntries.map(([k, v]) => `${k}=${v}`).join(';')}|${catEntries
    .map(([k, v]) => `${k}=${v}`)
    .join(';')}`;
}

export function getMetroMapCacheKey(
  datasetKey: string,
  timeframe: MetroTimeframe,
  density: MetroDensity,
  customPlaces?: MetroCustomPlacesInput
): string {
  const sig = buildCustomPlacesSignature(customPlaces);
  return sig
    ? `${datasetKey}|${timeframe}|${density}|${sig}`
    : `${datasetKey}|${timeframe}|${density}`;
}

export function resolveMetroTransitMode(
  mode: TransportMode,
  subtype?: ActivitySubtype
): MetroTransitMode | null {
  if (subtype) {
    switch (subtype) {
      case 'SUBWAY':
        return 'SUBWAY';
      case 'TRAM':
        return 'TRAM';
      case 'BUS':
        return 'BUS';
      case 'TRAIN':
        return 'TRAIN';
      case 'WALKING':
      case 'RUNNING':
        return 'WALK';
      case 'CYCLING':
        return 'CYCLE';
      case 'DRIVING':
        return 'CAR';
      case 'FLYING':
        return 'FLIGHT';
      case 'STILL':
        return null;
    }
  }
  switch (mode) {
    case 'WALKING':
      return 'WALK';
    case 'CYCLING':
      return 'CYCLE';
    case 'DRIVING':
      return 'CAR';
    case 'TRANSIT':
      return 'TRAIN';
    case 'FLYING':
      return 'FLIGHT';
    case 'STILL':
    default:
      return null;
  }
}

export function formatCompactMinutes(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0m';
  const roundedSec = Math.round(seconds);
  if (roundedSec < 60) return `${roundedSec}s`;
  const totalMins = Math.round(roundedSec / 60);
  if (totalMins < 60) return `${totalMins}m`;
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function isGenericStationLabel(name?: string): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (isGenericVisitName(trimmed)) return true;
  if (/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower === 'unknown place' ||
    lower === 'location' ||
    lower === 'untitled' ||
    lower === 'place'
  );
}

function cleanStationLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const primary = parts.length >= 2 && parts[0].length >= 3 ? parts[0] : trimmed;
  return primary.length > 24 ? `${primary.slice(0, 23).trimEnd()}…` : primary;
}

function parseCoordKeyLatLng(key: string): [number, number] | null {
  const parts = key.split(',');
  if (parts.length !== 2) return null;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  if (!isValidCoordinate(lat, lng)) return null;
  return [lat, lng];
}

interface ParsedCustomPlaceEntry {
  key: string;
  lat: number;
  lng: number;
  nickname?: string;
  category?: PlaceCategoryId;
}

function indexCustomPlaces(
  customPlaces?: MetroCustomPlacesInput
): {
  nicknames: Record<string, string>;
  categories: Record<string, PlaceCategoryId>;
  geocodeCache: Record<string, string>;
  spatialEntries: ParsedCustomPlaceEntry[];
} {
  const nicknames = customPlaces?.placeNicknames ?? {};
  const categories = customPlaces?.placeCategories ?? {};
  const geocodeCache = customPlaces?.geocodeCache ?? {};
  const byKey = new Map<string, ParsedCustomPlaceEntry>();

  for (const [key, val] of Object.entries(nicknames)) {
    if (!val || !val.trim()) continue;
    const coords = parseCoordKeyLatLng(key);
    if (!coords) continue;
    byKey.set(key, {
      key,
      lat: coords[0],
      lng: coords[1],
      nickname: val.trim(),
    });
  }
  for (const [key, cat] of Object.entries(categories)) {
    const existing = byKey.get(key);
    if (existing) {
      existing.category = cat;
      continue;
    }
    const coords = parseCoordKeyLatLng(key);
    if (!coords) continue;
    byKey.set(key, {
      key,
      lat: coords[0],
      lng: coords[1],
      category: cat,
    });
  }

  return {
    nicknames,
    categories,
    geocodeCache,
    spatialEntries: Array.from(byKey.values()),
  };
}

function inferCategoryFromVisit(
  name: string,
  role: PlaceRoleBadge | null,
  semanticType?: string
): PlaceCategoryId {
  if (role === 'HOME') return 'home';
  if (role === 'BASE') return 'work';
  if (role === 'TRANSFER') return 'transit';

  const sem = (semanticType ?? '').toUpperCase();
  if (sem.includes('HOME')) return 'home';
  if (sem.includes('WORK')) return 'work';

  const lower = name.toLowerCase();
  if (/\b(home|apartment|flat|domov|house)\b/.test(lower)) return 'home';
  if (/\b(work|office|hq|studio|campus|university|school)\b/.test(lower)) {
    return 'work';
  }
  if (
    /\b(station|airport|terminal|metro|subway|central|hlavni|nádraží|nadrazi|tram|depot|hub)\b/.test(
      lower
    )
  ) {
    return 'transit';
  }
  if (/\b(caf[eé]|coffee|bistro|bakery|bar|pub|restaurant|tea|roastery)\b/.test(lower)) {
    return 'cafe';
  }
  return 'landmark';
}

interface RawStationCluster {
  index: number;
  sumLat: number;
  sumLng: number;
  lat: number;
  lng: number;
  visits: number;
  totalDwellMs: number;
  overnightCount: number;
  hourCounts: Uint32Array;
  nameCounts: Map<string, number>;
  coordKeys: Set<string>;
  role: PlaceRoleBadge | null;
  semanticType?: string;
  dayMap: Map<string, MetroStationDayRef>;
}

interface RawCorridorModeAcc {
  trips: number;
  totalDurationSec: number;
  fastestDurationSec: number;
  fastestDayId: string;
  totalDistanceKm: number;
}

interface RawCorridorAcc {
  id: string;
  fromId: string;
  toId: string;
  totalTrips: number;
  dayIds: Set<string>;
  dayDates: Map<string, string>;
  fastestDayId: string;
  fastestDurationSec: number;
  modes: Map<MetroTransitMode, RawCorridorModeAcc>;
}

interface NormalizedDayInput {
  id: string;
  dateKey: string;
  title: string;
  distanceM: number;
  startTimeMs: number;
  endTimeMs: number;
  visits: PlaceVisit[];
  segments: TripSegment[];
  sampleCount: number;
  getSampleAt: (idx: number) => {
    lat: number;
    lng: number;
    timestampMs: number;
    mode: TransportMode;
    cumDistM: number;
  };
}

function normalizeTripDay(trip: Trip): NormalizedDayInput {
  const wps = trip.waypoints;
  return {
    id: trip.id,
    dateKey: trip.dateKey,
    title: trip.title,
    distanceM: trip.distanceM,
    startTimeMs: trip.startTimeMs,
    endTimeMs: trip.endTimeMs,
    visits: trip.visits,
    segments: trip.segments,
    sampleCount: wps.length,
    getSampleAt: (idx: number) => {
      const w = wps[idx];
      return {
        lat: w.lat,
        lng: w.lng,
        timestampMs: w.timestampMs,
        mode: w.mode,
        cumDistM: w.cumulativeDistanceM,
      };
    },
  };
}

function extractLocalDowHour(timestampMs: number): { dow: number; hour: number } {
  const dt = new Date(timestampMs);
  // 0 = Mon .. 6 = Sun
  const dow = (dt.getDay() + 6) % 7;
  const hour = dt.getHours();
  return { dow, hour };
}

function addIntervalToWeeklyGrid(
  rawGrid: Float64Array[],
  startMs: number,
  endMs: number,
  weightMultiplier = 1
): void {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return;
  }
  const clampedEnd = Math.min(endMs, startMs + 12 * 3_600_000);
  let cursor = startMs;
  while (cursor < clampedEnd) {
    const dt = new Date(cursor);
    const dow = (dt.getDay() + 6) % 7;
    const hour = dt.getHours();
    const nextHourBoundary = new Date(
      dt.getFullYear(),
      dt.getMonth(),
      dt.getDate(),
      hour + 1,
      0,
      0,
      0
    ).getTime();
    const sliceEnd = Math.min(
      clampedEnd,
      nextHourBoundary > cursor ? nextHourBoundary : cursor + 3_600_000
    );
    const minutes = Math.max(0.25, (sliceEnd - cursor) / 60_000);
    rawGrid[dow][hour] += minutes * weightMultiplier;
    cursor = sliceEnd;
  }
}

function inferLegMetrics(
  day: NormalizedDayInput,
  prevVisit: PlaceVisit,
  nextVisit: PlaceVisit,
  fallbackDistM: number
): {
  mode: MetroTransitMode;
  durationSec: number;
  distanceKm: number;
} | null {
  const windowStart = Math.min(prevVisit.endTimeMs, nextVisit.startTimeMs);
  const windowEnd = Math.max(prevVisit.endTimeMs, nextVisit.startTimeMs);
  const rawGapMs = nextVisit.startTimeMs - prevVisit.endTimeMs;

  // Reject impossible negative overlap or > 18h stale gaps between stops
  if (rawGapMs < -120_000 || rawGapMs > 18 * 3_600_000) {
    return null;
  }

  const modeScore = new Map<MetroTransitMode, number>();
  let totalSegDurationMs = 0;
  let totalSegDistanceM = 0;

  if (day.segments.length > 0) {
    const padMs = 120_000;
    for (const seg of day.segments) {
      if (seg.kind !== 'ACTIVITY' || seg.mode === 'STILL') continue;
      if (seg.endTimeMs < windowStart - padMs || seg.startTimeMs > windowEnd + padMs) {
        continue;
      }
      const overlapStart = Math.max(seg.startTimeMs, windowStart - padMs);
      const overlapEnd = Math.min(seg.endTimeMs, windowEnd + padMs);
      const segSpan = Math.max(1, seg.endTimeMs - seg.startTimeMs);
      const overlapFrac = clamp((overlapEnd - overlapStart) / segSpan, 0, 1);
      if (overlapFrac < 0.25) continue;

      const metroMode = resolveMetroTransitMode(seg.mode, seg.subtype);
      if (!metroMode) continue;

      const segDur = Math.max(10_000, seg.durationMs * overlapFrac);
      const segDist = Math.max(0, seg.distanceM * overlapFrac);
      totalSegDurationMs += segDur;
      totalSegDistanceM += segDist;

      // Slightly weight mechanized transit/driving/flight over tiny station access walks
      const modePriorityWeight =
        metroMode === 'WALK' ? 1.0 : metroMode === 'CYCLE' ? 1.15 : 1.35;
      const metric = (segDist > 50 ? segDist : segDur * 0.05) * modePriorityWeight;
      modeScore.set(metroMode, (modeScore.get(metroMode) ?? 0) + metric);
    }
  }

  // Fallback to waypoint sampling if segments were not populated
  if (modeScore.size === 0 && day.sampleCount >= 2) {
    let prevSample: ReturnType<NormalizedDayInput['getSampleAt']> | null = null;
    for (let i = 0; i < day.sampleCount; i++) {
      const s = day.getSampleAt(i);
      if (s.timestampMs < windowStart - 60_000) continue;
      if (s.timestampMs > windowEnd + 60_000) break;
      if (prevSample) {
        const dtMs = Math.max(0, s.timestampMs - prevSample.timestampMs);
        const dDist = Math.max(
          0,
          s.cumDistM >= prevSample.cumDistM
            ? s.cumDistM - prevSample.cumDistM
            : haversineMeters(prevSample.lat, prevSample.lng, s.lat, s.lng)
        );
        const m = resolveMetroTransitMode(prevSample.mode);
        if (m && dtMs > 0) {
          totalSegDurationMs += dtMs;
          totalSegDistanceM += dDist;
          const weight = m === 'WALK' ? 1.0 : 1.3;
          modeScore.set(m, (modeScore.get(m) ?? 0) + Math.max(dDist, dtMs * 0.04) * weight);
        }
      }
      prevSample = s;
    }
  }

  let dominantMode: MetroTransitMode = fallbackDistM > 2200 ? 'CAR' : 'WALK';
  if (modeScore.size > 0) {
    let bestScore = -1;
    for (const [m, score] of modeScore.entries()) {
      if (score > bestScore) {
        bestScore = score;
        dominantMode = m;
      }
    }
  }

  // Prefer actual segment travel duration when available and sensible; else door-to-door gap
  const effectiveDurationMs =
    totalSegDurationMs >= 30_000
      ? rawGapMs > 0 && rawGapMs < totalSegDurationMs * 2.5
        ? Math.max(totalSegDurationMs, rawGapMs)
        : totalSegDurationMs
      : Math.max(60_000, rawGapMs);

  const effectiveDistM =
    totalSegDistanceM >= 50 ? totalSegDistanceM : Math.max(100, fallbackDistM);

  return {
    mode: dominantMode,
    durationSec: Math.max(30, Math.round(effectiveDurationMs / 1000)),
    distanceKm: effectiveDistM / 1000,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function roundCoord(v: number): number {
  return Number(v.toFixed(2));
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const ox = px - ax;
    const oy = py - ay;
    return ox * ox + oy * oy;
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ox = px - cx;
  const oy = py - cy;
  return ox * ox + oy * oy;
}

/**
 * Computes a strictly octilinear (`0° / 45° / 90°`) 1- or 2-segment path
 * between `(x1, y1)` and `(x2, y2)` with optional perpendicular parallel-track
 * offset (`offsetUnits`) and smooth quadratic corner fillet (`Q`).
 */
export function computeOctilinearPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  offsetUnits = 0,
  preferAxisFirst = false
): {
  vertices: Array<[number, number]>;
  filletRadius: number;
  svgPath: string;
} {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);

  if (ax < 1e-6 && ay < 1e-6) {
    const pt: [number, number] = [roundCoord(x1), roundCoord(y1)];
    return {
      vertices: [pt],
      filletRadius: 0,
      svgPath: `M ${pt[0]} ${pt[1]}`,
    };
  }

  const diag = Math.min(ax, ay);
  const isStraightOctilinear =
    ax < 1e-3 || ay < 1e-3 || Math.abs(ax - ay) < 1e-3;

  if (isStraightOctilinear) {
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const p1: [number, number] = [
      roundCoord(x1 + nx * offsetUnits),
      roundCoord(y1 + ny * offsetUnits),
    ];
    const p2: [number, number] = [
      roundCoord(x2 + nx * offsetUnits),
      roundCoord(y2 + ny * offsetUnits),
    ];
    return {
      vertices: [p1, p2],
      filletRadius: 0,
      svgPath: `M ${p1[0]} ${p1[1]} L ${p2[0]} ${p2[1]}`,
    };
  }

  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;

  // Choose diagonal-first or axis-first elbow
  let ex: number;
  let ey: number;
  if (preferAxisFirst) {
    if (ax > ay) {
      ex = x2 - sx * diag;
      ey = y1;
    } else {
      ex = x1;
      ey = y2 - sy * diag;
    }
  } else {
    ex = x1 + sx * diag;
    ey = y1 + sy * diag;
  }

  // Unit directions & normals of both legs
  const v1x = ex - x1;
  const v1y = ey - y1;
  const len1 = Math.hypot(v1x, v1y);
  const u1x = v1x / len1;
  const u1y = v1y / len1;
  const n1x = -u1y;
  const n1y = u1x;

  const v2x = x2 - ex;
  const v2y = y2 - ey;
  const len2 = Math.hypot(v2x, v2y);
  const u2x = v2x / len2;
  const u2y = v2y / len2;
  const n2x = -u2y;
  const n2y = u2x;

  let p1x = x1;
  let p1y = y1;
  let elbowX = ex;
  let elbowY = ey;
  let p2x = x2;
  let p2y = y2;

  if (Math.abs(offsetUnits) > 1e-4) {
    const a1x = x1 + n1x * offsetUnits;
    const a1y = y1 + n1y * offsetUnits;
    const a2x = x2 + n2x * offsetUnits;
    const a2y = y2 + n2y * offsetUnits;

    const det = u1x * u2y - u1y * u2x;
    let miterValid = false;
    if (Math.abs(det) > 1e-5) {
      const rx = a2x - a1x;
      const ry = a2y - a1y;
      const t = (rx * u2y - ry * u2x) / det;
      const s = (rx * u1y - ry * u1x) / det;
      if (t > 6 && s < -6) {
        p1x = a1x;
        p1y = a1y;
        elbowX = a1x + t * u1x;
        elbowY = a1y + t * u1y;
        p2x = a2x;
        p2y = a2y;
        miterValid = true;
      }
    }

    if (!miterValid) {
      // Uniform perpendicular bisector shift preserves exact 0/45/90 leg angles
      const bx = n1x + n2x;
      const by = n1y + n2y;
      const bLen = Math.hypot(bx, by) || 1;
      const shiftX = (bx / bLen) * offsetUnits;
      const shiftY = (by / bLen) * offsetUnits;
      p1x = x1 + shiftX;
      p1y = y1 + shiftY;
      elbowX = ex + shiftX;
      elbowY = ey + shiftY;
      p2x = x2 + shiftX;
      p2y = y2 + shiftY;
    }
  }

  const finalLen1 = Math.hypot(elbowX - p1x, elbowY - p1y);
  const finalLen2 = Math.hypot(p2x - elbowX, p2y - elbowY);
  const fillet = Math.max(
    0,
    Math.min(METRO_FILLET_RADIUS, finalLen1 * 0.42, finalLen2 * 0.42)
  );

  const rp1: [number, number] = [roundCoord(p1x), roundCoord(p1y)];
  const relbow: [number, number] = [roundCoord(elbowX), roundCoord(elbowY)];
  const rp2: [number, number] = [roundCoord(p2x), roundCoord(p2y)];

  if (fillet < 1) {
    return {
      vertices: [rp1, relbow, rp2],
      filletRadius: 0,
      svgPath: `M ${rp1[0]} ${rp1[1]} L ${relbow[0]} ${relbow[1]} L ${rp2[0]} ${rp2[1]}`,
    };
  }

  const f1x = roundCoord(elbowX - u1x * fillet);
  const f1y = roundCoord(elbowY - u1y * fillet);
  const f2x = roundCoord(elbowX + u2x * fillet);
  const f2y = roundCoord(elbowY + u2y * fillet);

  return {
    vertices: [rp1, relbow, rp2],
    filletRadius: roundCoord(fillet),
    svgPath: `M ${rp1[0]} ${rp1[1]} L ${f1x} ${f1y} Q ${relbow[0]} ${relbow[1]} ${f2x} ${f2y} L ${rp2[0]} ${rp2[1]}`,
  };
}

function chooseOptimalElbowDirection(
  from: { id: string; x: number; y: number },
  to: { id: string; x: number; y: number },
  allStations: readonly { id: string; x: number; y: number }[]
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 1e-3 || ay < 1e-3 || Math.abs(ax - ay) < 1e-3) return false;

  const diagFirst = computeOctilinearPath(from.x, from.y, to.x, to.y, 0, false);
  const axisFirst = computeOctilinearPath(from.x, from.y, to.x, to.y, 0, true);

  const clearanceScore = (verts: Array<[number, number]>): number => {
    if (verts.length < 3) return Infinity;
    let minClearSq = Infinity;
    for (const st of allStations) {
      if (st.id === from.id || st.id === to.id) continue;
      const d1 = pointToSegmentDistSq(
        st.x,
        st.y,
        verts[0][0],
        verts[0][1],
        verts[1][0],
        verts[1][1]
      );
      const d2 = pointToSegmentDistSq(
        st.x,
        st.y,
        verts[1][0],
        verts[1][1],
        verts[2][0],
        verts[2][1]
      );
      const d = Math.min(d1, d2);
      if (d < minClearSq) minClearSq = d;
    }
    return minClearSq;
  };

  const diagClear = clearanceScore(diagFirst.vertices);
  const axisClear = clearanceScore(axisFirst.vertices);
  return axisClear > diagClear + 25;
}

function buildWeeklyRhythmSummary(rawGrid: Float64Array[]): MetroWeeklyRhythm {
  let maxCell = 0;
  let totalWeight = 0;
  const dayTotals = new Float64Array(7);

  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const v = rawGrid[d][h];
      if (v > maxCell) maxCell = v;
      dayTotals[d] += v;
      totalWeight += v;
    }
  }

  const weeklyGrid: number[][] = Array.from({ length: 7 }, (_, d) =>
    Array.from({ length: 24 }, (_, h) =>
      maxCell > 0 ? Number((rawGrid[d][h] / maxCell).toFixed(3)) : 0
    )
  );

  if (totalWeight <= 0) {
    return {
      weeklyGrid,
      busiestDayIndex: 0,
      busiestDayLabel: DAY_OF_WEEK_LABELS[0],
      peakHourStart: 8,
      peakHourWindow: 'No activity recorded',
      quietestWindow: '—',
      hasActivity: false,
    };
  }

  let busiestDayIndex = 0;
  for (let d = 1; d < 7; d++) {
    if (dayTotals[d] > dayTotals[busiestDayIndex]) {
      busiestDayIndex = d;
    }
  }

  // Find peak 2-hour window across all (day, hour) pairs
  let peakDay = busiestDayIndex;
  let peakHourStart = 8;
  let bestWindowSum = -1;
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 23; h++) {
      const sum2h = rawGrid[d][h] + rawGrid[d][h + 1];
      if (sum2h > bestWindowSum) {
        bestWindowSum = sum2h;
        peakDay = d;
        peakHourStart = h;
      }
    }
  }

  const h0 = String(peakHourStart).padStart(2, '0');
  const h1 = String(Math.min(24, peakHourStart + 2)).padStart(2, '0');
  const peakHourWindow = `${DAY_OF_WEEK_LABELS[peakDay]} ${h0}:00–${h1}:00`;

  // Find quietest daytime period (morning 6-12, afternoon 12-18, evening 18-23)
  const periods: Array<{ label: string; start: number; end: number }> = [
    { label: 'morning', start: 6, end: 12 },
    { label: 'afternoon', start: 12, end: 18 },
    { label: 'evening', start: 18, end: 23 },
  ];

  let quietDay = 6;
  let quietPeriod = 'morning';
  let minPeriodSum = Infinity;
  for (let d = 0; d < 7; d++) {
    for (const p of periods) {
      let s = 0;
      for (let h = p.start; h < p.end; h++) {
        s += rawGrid[d][h];
      }
      if (s < minPeriodSum) {
        minPeriodSum = s;
        quietDay = d;
        quietPeriod = p.label;
      }
    }
  }

  return {
    weeklyGrid,
    busiestDayIndex,
    busiestDayLabel: DAY_OF_WEEK_LABELS[busiestDayIndex],
    peakHourStart,
    peakHourWindow,
    quietestWindow: `${DAY_OF_WEEK_LABELS[quietDay]} ${quietPeriod}`,
    hasActivity: true,
  };
}

function placeCollisionAwareLabels(
  stations: MetroStation[],
  corridors: readonly MetroCorridor[]
): void {
  const anchors: Array<{
    id: MetroLabelAnchor;
    dx: number;
    dy: number;
    angleDeg: number;
    align: 'start' | 'end';
  }> = [
    { id: 'top-right', dx: 17, dy: -12, angleDeg: -35, align: 'start' },
    { id: 'bottom-right', dx: 17, dy: 21, angleDeg: 35, align: 'start' },
    { id: 'top-left', dx: -17, dy: -12, angleDeg: -145, align: 'end' },
    { id: 'bottom-left', dx: -17, dy: 21, angleDeg: 145, align: 'end' },
  ];

  // Precompute incident track angles for each station
  const incidentAngles = new Map<string, number[]>();
  const stationById = new Map(stations.map((s) => [s.id, s]));
  for (const cor of corridors) {
    const firstTrack = cor.tracks[0];
    if (!firstTrack || firstTrack.vertices.length < 2) continue;
    const verts = firstTrack.vertices;
    const sFrom = stationById.get(cor.fromId);
    const sTo = stationById.get(cor.toId);
    if (sFrom) {
      const aFrom =
        (Math.atan2(verts[1][1] - verts[0][1], verts[1][0] - verts[0][0]) * 180) /
        Math.PI;
      const arr = incidentAngles.get(sFrom.id) ?? [];
      arr.push(aFrom);
      incidentAngles.set(sFrom.id, arr);
    }
    if (sTo) {
      const last = verts.length - 1;
      const aTo =
        (Math.atan2(
          verts[last - 1][1] - verts[last][1],
          verts[last - 1][0] - verts[last][0]
        ) *
          180) /
        Math.PI;
      const arr = incidentAngles.get(sTo.id) ?? [];
      arr.push(aTo);
      incidentAngles.set(sTo.id, arr);
    }
  }

  // Place interchanges / busiest hubs first so they claim optimal corners
  const order = stations
    .map((s, idx) => ({ s, idx }))
    .sort((a, b) => {
      if (a.s.isInterchange !== b.s.isInterchange) {
        return a.s.isInterchange ? -1 : 1;
      }
      return b.s.visits - a.s.visits;
    });

  const placedBoxes: Array<[number, number, number, number]> = [];

  for (const { s } of order) {
    const estWidth = Math.min(148, Math.max(46, s.name.length * 7.2 + 10));
    const inc = incidentAngles.get(s.id) ?? [];

    let bestAnchor = anchors[0];
    let bestPenalty = Infinity;
    let bestBox: [number, number, number, number] = [0, 0, 0, 0];

    for (const cand of anchors) {
      const lx = s.x + cand.dx;
      const ly = s.y + cand.dy;
      const x0 = cand.align === 'start' ? lx : lx - estWidth;
      const x1 = cand.align === 'start' ? lx + estWidth : lx;
      const y0 = ly - 13;
      const y1 = ly + 5;
      const cx = (x0 + x1) * 0.5;
      const cy = (y0 + y1) * 0.5;

      let penalty = 0;

      // 1. Keep inside viewBox margins
      if (x0 < 22) penalty += (22 - x0) * 14;
      if (x1 > METRO_VIEWBOX_WIDTH - 22) {
        penalty += (x1 - (METRO_VIEWBOX_WIDTH - 22)) * 14;
      }
      if (y0 < 24) penalty += (24 - y0) * 14;
      if (y1 > METRO_VIEWBOX_HEIGHT - 24) {
        penalty += (y1 - (METRO_VIEWBOX_HEIGHT - 24)) * 14;
      }

      // 2. Avoid other station roundels
      for (const other of stations) {
        if (other.id === s.id) continue;
        const nearX = clamp(other.x, x0, x1);
        const nearY = clamp(other.y, y0, y1);
        const d = Math.hypot(other.x - nearX, other.y - nearY);
        if (d < 24) {
          penalty += (24 - d) * 18;
        }
      }

      // 3. Avoid already-placed label boxes
      for (const box of placedBoxes) {
        const ox = Math.min(x1, box[2]) - Math.max(x0, box[0]);
        const oy = Math.min(y1, box[3]) - Math.max(y0, box[1]);
        if (ox > -6 && oy > -4) {
          penalty += (ox + 6) * (oy + 4) * 0.45 + 140;
        }
      }

      // 4. Avoid incident tracks exiting in this quadrant
      for (const deg of inc) {
        const diff = Math.abs((((deg - cand.angleDeg) % 360) + 540) % 360 - 180);
        if (diff < 36) {
          penalty += (36 - diff) * 3.8;
        }
      }

      // 5. Avoid sitting directly atop any corridor track segment
      for (const cor of corridors) {
        const track = cor.tracks[0];
        if (!track) continue;
        for (let vi = 0; vi < track.vertices.length - 1; vi++) {
          const dSq = pointToSegmentDistSq(
            cx,
            cy,
            track.vertices[vi][0],
            track.vertices[vi][1],
            track.vertices[vi + 1][0],
            track.vertices[vi + 1][1]
          );
          if (dSq < 400) {
            penalty += (20 - Math.sqrt(dSq)) * 4.2;
          }
        }
      }

      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestAnchor = cand;
        bestBox = [x0, y0, x1, y1];
      }
    }

    const alignRight =
      bestAnchor.id === 'top-left' || bestAnchor.id === 'bottom-left';
    const minLx = alignRight ? estWidth + 16 : 16;
    const maxLx = alignRight
      ? METRO_VIEWBOX_WIDTH - 16
      : METRO_VIEWBOX_WIDTH - estWidth - 16;
    const clampedLx = clamp(
      s.x + bestAnchor.dx,
      minLx,
      Math.max(minLx, maxLx)
    );
    const clampedLy = clamp(s.y + bestAnchor.dy, 24, METRO_VIEWBOX_HEIGHT - 16);

    s.labelAnchor = bestAnchor.id;
    s.labelX = roundCoord(clampedLx);
    s.labelY = roundCoord(clampedLy);
    placedBoxes.push(bestBox);
  }
}

function layoutStationsDeterministically(
  stations: MetroStation[],
  originLat: number,
  originLng: number
): { ringCenter: [number, number]; zone1Radius: number; zone2Radius: number } {
  const n = stations.length;
  if (n === 0) {
    return {
      ringCenter: [METRO_VIEWBOX_WIDTH * 0.5, METRO_VIEWBOX_HEIGHT * 0.5],
      zone1Radius: 170,
      zone2Radius: 310,
    };
  }

  if (n === 1) {
    stations[0].x = METRO_VIEWBOX_WIDTH * 0.5;
    stations[0].y = METRO_VIEWBOX_HEIGHT * 0.5;
    return {
      ringCenter: [METRO_VIEWBOX_WIDTH * 0.5, METRO_VIEWBOX_HEIGHT * 0.5],
      zone1Radius: 160,
      zone2Radius: 300,
    };
  }

  const cosLat = Math.max(0.15, Math.cos(originLat * DEG_TO_RAD));
  const rawEast = new Float64Array(n);
  const rawNorth = new Float64Array(n);
  const radii: number[] = [];

  for (let i = 0; i < n; i++) {
    const e = (stations[i].lng - originLng) * METERS_PER_LAT_DEG * cosLat;
    const no = (stations[i].lat - originLat) * METERS_PER_LAT_DEG;
    rawEast[i] = e;
    rawNorth[i] = no;
    const r = Math.hypot(e, no);
    if (r > 1) radii.push(r);
  }

  // Gentle radial logarithmic compression preserving true compass bearing
  const radialScale = clamp(median(radii) || 2000, 400, 50_000);
  const px = new Float64Array(n);
  const py = new Float64Array(n);

  let minPx = Infinity;
  let maxPx = -Infinity;
  let minPy = Infinity;
  let maxPy = -Infinity;

  for (let i = 0; i < n; i++) {
    const r = Math.hypot(rawEast[i], rawNorth[i]);
    if (r > 1e-6) {
      const rPrime = Math.log1p(r / radialScale);
      const angle = Math.atan2(rawNorth[i], rawEast[i]);
      px[i] = rPrime * Math.cos(angle);
      // Invert Y so North is UP in SVG coordinates
      py[i] = -rPrime * Math.sin(angle);
    } else {
      px[i] = 0;
      py[i] = 0;
    }
    if (px[i] < minPx) minPx = px[i];
    if (px[i] > maxPx) maxPx = px[i];
    if (py[i] < minPy) minPy = py[i];
    if (py[i] > maxPy) maxPy = py[i];
  }

  const usableW = METRO_VIEWBOX_WIDTH - METRO_LAYOUT_MARGIN * 2;
  const usableH = METRO_VIEWBOX_HEIGHT - METRO_LAYOUT_MARGIN * 2;
  const spanX = maxPx - minPx;
  const spanY = maxPy - minPy;
  const midPx = (minPx + maxPx) * 0.5;
  const midPy = (minPy + maxPy) * 0.5;

  const scale =
    spanX < 1e-6 && spanY < 1e-6
      ? 1
      : Math.min(
          spanX > 1e-6 ? usableW / spanX : Infinity,
          spanY > 1e-6 ? usableH / spanY : Infinity
        );

  const origX = new Float64Array(n);
  const origY = new Float64Array(n);
  const curX = new Float64Array(n);
  const curY = new Float64Array(n);

  const cxBox = METRO_VIEWBOX_WIDTH * 0.5;
  const cyBox = METRO_VIEWBOX_HEIGHT * 0.5;

  for (let i = 0; i < n; i++) {
    origX[i] = clamp(
      cxBox + (px[i] - midPx) * scale,
      METRO_LAYOUT_MARGIN,
      METRO_VIEWBOX_WIDTH - METRO_LAYOUT_MARGIN
    );
    origY[i] = clamp(
      cyBox + (py[i] - midPy) * scale,
      METRO_LAYOUT_MARGIN,
      METRO_VIEWBOX_HEIGHT - METRO_LAYOUT_MARGIN
    );
    curX[i] = origX[i];
    curY[i] = origY[i];
  }

  // Deterministic 20-iteration minimum-distance separation pass
  // Use slightly wider pre-snap target so 20-unit grid snapping preserves >= 110 spacing
  const separationTarget = METRO_MIN_STATION_DIST + 16;
  const minXBound = METRO_LAYOUT_MARGIN;
  const maxXBound = METRO_VIEWBOX_WIDTH - METRO_LAYOUT_MARGIN;
  const minYBound = METRO_LAYOUT_MARGIN;
  const maxYBound = METRO_VIEWBOX_HEIGHT - METRO_LAYOUT_MARGIN;

  for (let iter = 0; iter < METRO_SEPARATION_ITERATIONS; iter++) {
    const fx = new Float64Array(n);
    const fy = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = curX[j] - curX[i];
        const dy = curY[j] - curY[i];
        const dist = Math.hypot(dx, dy);
        if (dist < separationTarget) {
          let ux: number;
          let uy: number;
          if (dist < 1e-4) {
            const deterministicAngle = i * 2.3999632297 + j * 0.7853981634;
            ux = Math.cos(deterministicAngle);
            uy = Math.sin(deterministicAngle);
          } else {
            ux = dx / dist;
            uy = dy / dist;
          }
          const push = (separationTarget - dist) * 0.54;
          fx[i] -= ux * push;
          fy[i] -= uy * push;
          fx[j] += ux * push;
          fy[j] += uy * push;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      // Gentle restoring damping toward projected direction
      const dampX = (origX[i] - curX[i]) * 0.04;
      const dampY = (origY[i] - curY[i]) * 0.04;
      curX[i] = clamp(curX[i] + fx[i] + dampX, minXBound, maxXBound);
      curY[i] = clamp(curY[i] + fy[i] + dampY, minYBound, maxYBound);
    }
  }

  // Light 20-unit grid snapping with guaranteed >= 110 minimum separation
  const gridMinX = Math.ceil(minXBound / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS;
  const gridMaxX = Math.floor(maxXBound / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS;
  const gridMinY = Math.ceil(minYBound / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS;
  const gridMaxY = Math.floor(maxYBound / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS;

  const minDistSq = METRO_MIN_STATION_DIST * METRO_MIN_STATION_DIST;
  const snappedX = new Float64Array(n);
  const snappedY = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    let gx = clamp(
      Math.round(curX[i] / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS,
      gridMinX,
      gridMaxX
    );
    let gy = clamp(
      Math.round(curY[i] / METRO_GRID_SNAP_UNITS) * METRO_GRID_SNAP_UNITS,
      gridMinY,
      gridMaxY
    );

    const isClear = (cx: number, cy: number): boolean => {
      for (let j = 0; j < i; j++) {
        const dx = cx - snappedX[j];
        const dy = cy - snappedY[j];
        if (dx * dx + dy * dy < minDistSq) return false;
      }
      return true;
    };

    if (!isClear(gx, gy)) {
      let bestGx = gx;
      let bestGy = gy;
      let bestScore = Infinity;
      let foundClear = false;

      for (let ring = 1; ring <= 14 && !foundClear; ring++) {
        for (let oy = -ring; oy <= ring; oy++) {
          for (let ox = -ring; ox <= ring; ox++) {
            if (Math.abs(ox) !== ring && Math.abs(oy) !== ring) continue;
            const tx = gx + ox * METRO_GRID_SNAP_UNITS;
            const ty = gy + oy * METRO_GRID_SNAP_UNITS;
            if (tx < gridMinX || tx > gridMaxX || ty < gridMinY || ty > gridMaxY) {
              continue;
            }
            if (!isClear(tx, ty)) continue;
            const distOrigSq = (tx - origX[i]) ** 2 + (ty - origY[i]) ** 2;
            if (distOrigSq < bestScore) {
              bestScore = distOrigSq;
              bestGx = tx;
              bestGy = ty;
              foundClear = true;
            }
          }
        }
      }

      gx = bestGx;
      gy = bestGy;
    }

    snappedX[i] = gx;
    snappedY[i] = gy;
    stations[i].x = gx;
    stations[i].y = gy;
  }

  // Compute concentric Zone 1 / Zone 2 ring geometry centered on projected origin
  const homeIdx = stations.findIndex(
    (s) => s.role === 'HOME' || s.category === 'home'
  );
  const ringCenter: [number, number] =
    homeIdx >= 0
      ? [stations[homeIdx].x, stations[homeIdx].y]
      : [
          clamp(
            roundCoord(cxBox + (0 - midPx) * scale),
            METRO_VIEWBOX_WIDTH * 0.34,
            METRO_VIEWBOX_WIDTH * 0.66
          ),
          clamp(
            roundCoord(cyBox + (0 - midPy) * scale),
            METRO_VIEWBOX_HEIGHT * 0.34,
            METRO_VIEWBOX_HEIGHT * 0.66
          ),
        ];

  let maxZone1R = 140;
  let maxZone2R = 260;
  for (const s of stations) {
    const r = Math.hypot(s.x - ringCenter[0], s.y - ringCenter[1]);
    if (s.zone === 1 && r + 28 > maxZone1R) maxZone1R = r + 28;
    if (r + 36 > maxZone2R) maxZone2R = r + 36;
  }

  const zone1Radius = Math.round(clamp(maxZone1R, 145, 225));
  const zone2Radius = Math.round(
    clamp(Math.max(maxZone2R, zone1Radius + 105), 270, 385)
  );

  return { ringCenter, zone1Radius, zone2Radius };
}

class PersonalMetroMapAccumulator {
  private readonly availableYearsSet = new Set<string>();
  private readonly matchedDays: NormalizedDayInput[] = [];
  private readonly rawWeeklyGrid: Float64Array[] = Array.from(
    { length: 7 },
    () => new Float64Array(24)
  );
  private readonly clusters: RawStationCluster[] = [];

  private readonly timeframe: MetroTimeframe;
  private readonly density: MetroDensity;
  private readonly clusterRadiusM: number;
  private readonly customPlaces?: MetroCustomPlacesInput;

  constructor(
    customPlaces?: MetroCustomPlacesInput,
    options: MetroMapBuildOptions = {}
  ) {
    this.timeframe = options.timeframe ?? 'all';
    this.density = options.density ?? 'standard';
    this.clusterRadiusM = options.clusterRadiusM ?? METRO_CLUSTER_RADIUS_M;
    this.customPlaces = customPlaces;
  }

  public ingestDay(day: NormalizedDayInput): void {
    const year = day.dateKey.slice(0, 4);
    if (/^\d{4}$/.test(year)) {
      this.availableYearsSet.add(year);
    }

    if (this.timeframe !== 'all' && year !== this.timeframe) {
      return;
    }

    this.matchedDays.push(day);

    // Accumulate 7x24 weekly spatial rhythm
    let accumulatedFromSegments = false;
    for (const seg of day.segments) {
      if (seg.kind !== 'ACTIVITY' || seg.mode === 'STILL') continue;
      if (seg.endTimeMs > seg.startTimeMs) {
        addIntervalToWeeklyGrid(this.rawWeeklyGrid, seg.startTimeMs, seg.endTimeMs, 1);
        accumulatedFromSegments = true;
      }
    }
    if (!accumulatedFromSegments && day.sampleCount >= 2) {
      const stride = Math.max(1, Math.floor(day.sampleCount / 160));
      let prev = day.getSampleAt(0);
      for (let i = stride; i < day.sampleCount; i += stride) {
        const curr = day.getSampleAt(i);
        if (prev.mode !== 'STILL' && curr.timestampMs > prev.timestampMs) {
          addIntervalToWeeklyGrid(
            this.rawWeeklyGrid,
            prev.timestampMs,
            curr.timestampMs,
            1
          );
        }
        prev = curr;
      }
    }

    // Cluster stationary stops within ~180m
    for (const visit of day.visits) {
      if (!isValidCoordinate(visit.lat, visit.lng)) continue;
      this.addVisitToCluster(visit, day);
    }
  }

  private addVisitToCluster(visit: PlaceVisit, day: NormalizedDayInput): void {
    let bestCluster: RawStationCluster | null = null;
    let bestDist = this.clusterRadiusM;

    for (const cluster of this.clusters) {
      const d = haversineMeters(visit.lat, visit.lng, cluster.lat, cluster.lng);
      if (d <= bestDist) {
        bestDist = d;
        bestCluster = cluster;
      }
    }

    const dwellMs = Math.max(
      60_000,
      Number.isFinite(visit.dwellDurationMs) && visit.dwellDurationMs > 0
        ? visit.dwellDurationMs
        : Math.max(60_000, visit.endTimeMs - visit.startTimeMs)
    );
    const coordKey = getCoordKey(visit.lat, visit.lng);
    const arrivalHour = extractLocalDowHour(visit.startTimeMs).hour;
    const departureHour = extractLocalDowHour(visit.endTimeMs).hour;
    const isOvernight =
      (arrivalHour >= 22 || arrivalHour <= 4 || departureHour <= 7) &&
      dwellMs >= 4 * 3_600_000;

    if (!bestCluster) {
      bestCluster = {
        index: this.clusters.length,
        sumLat: visit.lat,
        sumLng: visit.lng,
        lat: visit.lat,
        lng: visit.lng,
        visits: 1,
        totalDwellMs: dwellMs,
        overnightCount:
          (visit.intelligence?.overnightCount ?? 0) > 0 || isOvernight ? 1 : 0,
        hourCounts: new Uint32Array(24),
        nameCounts: new Map(),
        coordKeys: new Set([coordKey]),
        role: visit.intelligence?.roleBadge ?? null,
        semanticType: visit.semanticType,
        dayMap: new Map(),
      };
      this.clusters.push(bestCluster);
    } else {
      bestCluster.visits += 1;
      bestCluster.sumLat += visit.lat;
      bestCluster.sumLng += visit.lng;
      bestCluster.lat = bestCluster.sumLat / bestCluster.visits;
      bestCluster.lng = bestCluster.sumLng / bestCluster.visits;
      bestCluster.totalDwellMs += dwellMs;
      if ((visit.intelligence?.overnightCount ?? 0) > 0 || isOvernight) {
        bestCluster.overnightCount += 1;
      }
      bestCluster.coordKeys.add(coordKey);
      if (!bestCluster.role && visit.intelligence?.roleBadge) {
        bestCluster.role = visit.intelligence.roleBadge;
      } else if (visit.intelligence?.roleBadge === 'HOME') {
        bestCluster.role = 'HOME';
      }
      if (!bestCluster.semanticType && visit.semanticType) {
        bestCluster.semanticType = visit.semanticType;
      }
    }

    bestCluster.hourCounts[arrivalHour] += 1;
    if (!isGenericStationLabel(visit.name)) {
      const cleaned = cleanStationLabel(visit.name);
      if (cleaned) {
        bestCluster.nameCounts.set(
          cleaned,
          (bestCluster.nameCounts.get(cleaned) ?? 0) + 1
        );
      }
    }

    if (!bestCluster.dayMap.has(day.id)) {
      bestCluster.dayMap.set(day.id, {
        dayId: day.id,
        dateKey: day.dateKey,
        title: day.title,
        distanceM: day.distanceM,
      });
    }
  }

  public finalize(cacheKey: string): PersonalMetroMapResult {
    const availableYears = Array.from(this.availableYearsSet).sort((a, b) =>
      b.localeCompare(a)
    );
    const weeklyRhythm = buildWeeklyRhythmSummary(this.rawWeeklyGrid);
    const maxStations =
      this.density === 'compact'
        ? METRO_COMPACT_MAX_STATIONS
        : METRO_STANDARD_MAX_STATIONS;

    if (this.clusters.length === 0) {
      return {
        cacheKey,
        timeframe: this.timeframe,
        density: this.density,
        availableYears,
        viewBoxWidth: METRO_VIEWBOX_WIDTH,
        viewBoxHeight: METRO_VIEWBOX_HEIGHT,
        ringCenter: [METRO_VIEWBOX_WIDTH * 0.5, METRO_VIEWBOX_HEIGHT * 0.5],
        zone1Radius: 170,
        zone2Radius: 310,
        dayCount: this.matchedDays.length,
        totalCorridorTrips: 0,
        activeModes: [],
        stations: [],
        corridors: [],
        weeklyRhythm,
        efficiencyComparisons: [],
      };
    }

    const customIndex = indexCustomPlaces(this.customPlaces);

    // Resolve names, categories & scores for all clusters
    const scoredClusters = this.clusters.map((cluster) => {
      let customName: string | null = null;
      let customCategory: PlaceCategoryId | null = null;

      // Exact coordKey lookup first
      for (const ck of cluster.coordKeys) {
        if (!customName && customIndex.nicknames[ck]) {
          customName = customIndex.nicknames[ck];
        }
        if (!customCategory && customIndex.categories[ck]) {
          customCategory = customIndex.categories[ck];
        }
      }
      const centroidKey = getCoordKey(cluster.lat, cluster.lng);
      if (!customName && customIndex.nicknames[centroidKey]) {
        customName = customIndex.nicknames[centroidKey];
      }
      if (!customCategory && customIndex.categories[centroidKey]) {
        customCategory = customIndex.categories[centroidKey];
      }

      // Spatial proximity lookup within 180m for custom user places
      if (!customName || !customCategory) {
        let bestCustomDist = this.clusterRadiusM;
        for (const entry of customIndex.spatialEntries) {
          const d = haversineMeters(cluster.lat, cluster.lng, entry.lat, entry.lng);
          if (d <= bestCustomDist) {
            bestCustomDist = d;
            if (!customName && entry.nickname) customName = entry.nickname;
            if (!customCategory && entry.category) customCategory = entry.category;
          }
        }
      }

      // Most frequent non-generic visit name
      let topVisitName = '';
      let topVisitNameCount = -1;
      for (const [nm, cnt] of cluster.nameCounts.entries()) {
        if (
          cnt > topVisitNameCount ||
          (cnt === topVisitNameCount && nm.localeCompare(topVisitName) < 0)
        ) {
          topVisitNameCount = cnt;
          topVisitName = nm;
        }
      }

      // Geocode cache fallback
      let geocodeName = '';
      if (!customName && !topVisitName) {
        for (const ck of cluster.coordKeys) {
          if (customIndex.geocodeCache[ck]) {
            geocodeName = cleanStationLabel(customIndex.geocodeCache[ck]);
            break;
          }
        }
        if (!geocodeName && customIndex.geocodeCache[centroidKey]) {
          geocodeName = cleanStationLabel(customIndex.geocodeCache[centroidKey]);
        }
      }

      let inferredRole: PlaceRoleBadge | null = cluster.role;
      if (!inferredRole && customCategory === 'home') inferredRole = 'HOME';
      if (!inferredRole && customCategory === 'work') inferredRole = 'BASE';
      if (
        !inferredRole &&
        (cluster.semanticType?.toUpperCase().includes('HOME') ||
          cluster.overnightCount >= 2)
      ) {
        inferredRole = 'HOME';
      }

      const resolvedName =
        (customName ? cleanStationLabel(customName) : '') ||
        topVisitName ||
        geocodeName ||
        (inferredRole === 'HOME'
          ? 'Home'
          : inferredRole === 'BASE'
            ? 'Base'
            : `Hub ${cluster.index + 1}`);

      const category =
        customCategory ??
        inferCategoryFromVisit(resolvedName, inferredRole, cluster.semanticType);

      const totalDwellHours = Number((cluster.totalDwellMs / 3_600_000).toFixed(1));
      let peakHour = 9;
      let peakHourCount = -1;
      for (let h = 0; h < 24; h++) {
        if (cluster.hourCounts[h] > peakHourCount) {
          peakHourCount = cluster.hourCounts[h];
          peakHour = h;
        }
      }

      const anchorBonus =
        inferredRole === 'HOME' ? 12 : inferredRole === 'BASE' ? 6 : 0;
      const score =
        cluster.visits * 1.65 +
        Math.log1p(Math.max(0, totalDwellHours)) * 2.25 +
        anchorBonus;

      return {
        cluster,
        name: resolvedName,
        category,
        role: inferredRole,
        totalDwellHours,
        peakHour,
        score,
      };
    });

    // Deterministic top-N selection
    scoredClusters.sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
      if (b.cluster.visits !== a.cluster.visits) {
        return b.cluster.visits - a.cluster.visits;
      }
      if (b.totalDwellHours !== a.totalDwellHours) {
        return b.totalDwellHours - a.totalDwellHours;
      }
      if (a.cluster.lat !== b.cluster.lat) return a.cluster.lat - b.cluster.lat;
      return a.cluster.lng - b.cluster.lng;
    });

    const selected = scoredClusters.slice(0, maxStations);

    // Weighted centroid (Home or median station center) for Zone 1/2 & radial projection
    const homeCandidate = selected.find(
      (s) => s.role === 'HOME' || s.category === 'home'
    );
    const originLat = homeCandidate
      ? homeCandidate.cluster.lat
      : median(selected.map((s) => s.cluster.lat));
    const originLng = homeCandidate
      ? homeCandidate.cluster.lng
      : median(selected.map((s) => s.cluster.lng));

    const stationDistsM = selected.map((s) =>
      haversineMeters(originLat, originLng, s.cluster.lat, s.cluster.lng)
    );
    const sortedDists = stationDistsM.slice().sort((a, b) => a - b);
    const zone1ThresholdM = Math.max(
      1200,
      sortedDists[Math.min(sortedDists.length - 1, Math.floor(sortedDists.length * 0.62))] ??
        2000
    );

    const stations: MetroStation[] = selected.map((item, idx) => {
      const recentDays = Array.from(item.cluster.dayMap.values())
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
        .slice(0, 14);
      const distFromOrigin = stationDistsM[idx];
      const zone: 1 | 2 =
        item === homeCandidate || distFromOrigin <= zone1ThresholdM ? 1 : 2;

      return {
        id: `st-${idx + 1}`,
        name: item.name,
        category: item.category,
        role: item.role,
        isInterchange:
          item.role === 'HOME' ||
          item.role === 'BASE' ||
          item.category === 'home',
        lng: Number(item.cluster.lng.toFixed(6)),
        lat: Number(item.cluster.lat.toFixed(6)),
        visits: item.cluster.visits,
        totalDwellHours: item.totalDwellHours,
        peakHour: item.peakHour,
        recentDayIds: recentDays.map((d) => d.dayId),
        recentDays,
        zone,
        x: METRO_VIEWBOX_WIDTH * 0.5,
        y: METRO_VIEWBOX_HEIGHT * 0.5,
        degree: 0,
        labelAnchor: 'top-right',
        labelX: 0,
        labelY: 0,
      };
    });

    // Step 2: Corridor extraction & per-mode efficiency stats
    const rawCorridors = new Map<string, RawCorridorAcc>();

    const matchVisitToStation = (lat: number, lng: number): MetroStation | null => {
      let best: MetroStation | null = null;
      let bestD = this.clusterRadiusM;
      for (const st of stations) {
        const d = haversineMeters(lat, lng, st.lat, st.lng);
        if (d <= bestD) {
          bestD = d;
          best = st;
        }
      }
      return best;
    };

    for (const day of this.matchedDays) {
      if (day.visits.length < 2) continue;
      const orderedVisits = day.visits
        .slice()
        .sort((a, b) => a.startTimeMs - b.startTimeMs);

      let prevVisit: PlaceVisit | null = null;
      let prevStation: MetroStation | null = null;

      for (const visit of orderedVisits) {
        if (!isValidCoordinate(visit.lat, visit.lng)) continue;
        const st = matchVisitToStation(visit.lat, visit.lng);
        if (!st) continue;

        if (prevVisit && prevStation && prevStation.id !== st.id) {
          const fallbackDistM = haversineMeters(
            prevStation.lat,
            prevStation.lng,
            st.lat,
            st.lng
          );
          const metrics = inferLegMetrics(day, prevVisit, visit, fallbackDistM);
          if (metrics) {
            const fromId = prevStation.id < st.id ? prevStation.id : st.id;
            const toId = prevStation.id < st.id ? st.id : prevStation.id;
            const key = `${fromId}::${toId}`;

            let acc = rawCorridors.get(key);
            if (!acc) {
              acc = {
                id: key,
                fromId,
                toId,
                totalTrips: 0,
                dayIds: new Set(),
                dayDates: new Map(),
                fastestDayId: day.id,
                fastestDurationSec: metrics.durationSec,
                modes: new Map(),
              };
              rawCorridors.set(key, acc);
            }

            acc.totalTrips += 1;
            acc.dayIds.add(day.id);
            acc.dayDates.set(day.id, day.dateKey);
            if (metrics.durationSec < acc.fastestDurationSec) {
              acc.fastestDurationSec = metrics.durationSec;
              acc.fastestDayId = day.id;
            }

            const existingMode = acc.modes.get(metrics.mode);
            if (!existingMode) {
              acc.modes.set(metrics.mode, {
                trips: 1,
                totalDurationSec: metrics.durationSec,
                fastestDurationSec: metrics.durationSec,
                fastestDayId: day.id,
                totalDistanceKm: metrics.distanceKm,
              });
            } else {
              existingMode.trips += 1;
              existingMode.totalDurationSec += metrics.durationSec;
              existingMode.totalDistanceKm += metrics.distanceKm;
              if (metrics.durationSec < existingMode.fastestDurationSec) {
                existingMode.fastestDurationSec = metrics.durationSec;
                existingMode.fastestDayId = day.id;
              }
            }
          }
        }

        prevVisit = visit;
        prevStation = st;
      }
    }

    const allCorridorAccs = Array.from(rawCorridors.values());
    const strongCorridors = allCorridorAccs.filter((c) => c.totalTrips >= 2);
    const eligibleCorridors =
      strongCorridors.length > 0 ? strongCorridors : allCorridorAccs;

    eligibleCorridors.sort((a, b) => {
      if (b.totalTrips !== a.totalTrips) return b.totalTrips - a.totalTrips;
      return a.id.localeCompare(b.id);
    });

    const keptCorridorAccs = eligibleCorridors.slice(0, METRO_MAX_CORRIDORS);

    // Count station degrees & flag Interchanges (>= 3 incident corridors or Home/Base)
    const stationById = new Map(stations.map((s) => [s.id, s]));
    for (const cor of keptCorridorAccs) {
      const a = stationById.get(cor.fromId);
      const b = stationById.get(cor.toId);
      if (a) a.degree += 1;
      if (b) b.degree += 1;
    }
    for (const st of stations) {
      if (st.degree >= 3 || st.role === 'HOME' || st.role === 'BASE') {
        st.isInterchange = true;
      }
    }

    // Step 3: Deterministic radial-log projection + 20-iter separation + 20-unit grid snap
    const { ringCenter, zone1Radius, zone2Radius } = layoutStationsDeterministically(
      stations,
      originLat,
      originLng
    );

    // Step 4: Octilinear routing + parallel mode offsets (±5.5 SVG units)
    const activeModesSet = new Set<MetroTransitMode>();
    let totalCorridorTrips = 0;

    const corridors: MetroCorridor[] = keptCorridorAccs.map((acc) => {
      const fromSt = stationById.get(acc.fromId)!;
      const toSt = stationById.get(acc.toId)!;
      totalCorridorTrips += acc.totalTrips;

      const modeStats: MetroCorridorModeStat[] = Array.from(acc.modes.entries())
        .map(([mode, m]) => ({
          mode,
          label: METRO_MODE_LABELS[mode],
          trips: m.trips,
          avgDurationSec: Math.round(m.totalDurationSec / m.trips),
          fastestDurationSec: m.fastestDurationSec,
          fastestDayId: m.fastestDayId,
          avgDistanceKm: Number((m.totalDistanceKm / m.trips).toFixed(2)),
        }))
        .sort((a, b) => {
          if (b.trips !== a.trips) return b.trips - a.trips;
          return a.avgDurationSec - b.avgDurationSec;
        });

      const preferAxisFirst = chooseOptimalElbowDirection(fromSt, toSt, stations);

      // Up to 2 parallel tracks if both top modes represent >= 20% of corridor trips
      const hasSecondTrack =
        modeStats.length >= 2 &&
        modeStats[0].trips / acc.totalTrips >= 0.2 &&
        modeStats[1].trips / acc.totalTrips >= 0.2;

      const trackSpecs: Array<{ mode: MetroTransitMode; offset: number }> =
        hasSecondTrack
          ? [
              { mode: modeStats[0].mode, offset: -METRO_PARALLEL_OFFSET },
              { mode: modeStats[1].mode, offset: METRO_PARALLEL_OFFSET },
            ]
          : [{ mode: modeStats[0].mode, offset: 0 }];

      const tracks: MetroCorridorTrack[] = trackSpecs.map((spec, tIdx) => {
        activeModesSet.add(spec.mode);
        const routed = computeOctilinearPath(
          fromSt.x,
          fromSt.y,
          toSt.x,
          toSt.y,
          spec.offset,
          preferAxisFirst
        );
        return {
          id: `${acc.id}::${spec.mode}::${tIdx}`,
          corridorId: acc.id,
          mode: spec.mode,
          offsetUnits: spec.offset,
          vertices: routed.vertices,
          filletRadius: routed.filletRadius,
          svgPath: routed.svgPath,
        };
      });

      const sortedDayIds = Array.from(acc.dayIds).sort((a, b) =>
        (acc.dayDates.get(b) ?? b).localeCompare(acc.dayDates.get(a) ?? a)
      );

      return {
        id: acc.id,
        fromId: acc.fromId,
        toId: acc.toId,
        fromName: fromSt.name,
        toName: toSt.name,
        totalTrips: acc.totalTrips,
        dayIds: sortedDayIds,
        fastestDayId: acc.fastestDayId,
        fastestDurationSec: acc.fastestDurationSec,
        modeStats,
        tracks,
      };
    });

    // Collision-aware 4-corner label placement
    placeCollisionAwareLabels(stations, corridors);

    // Step 5: Top Multi-Mode Corridor Efficiency Insights (up to 5)
    const efficiencyComparisons: MetroEfficiencyComparison[] = corridors
      .map((cor) => {
        const eligibleModes = cor.modeStats.filter((m) => m.trips >= 2);
        if (eligibleModes.length < 2) return null;

        // Compare top 2 most-frequent qualifying modes
        const pair = eligibleModes.slice(0, 2);
        const sortedBySpeed = pair
          .slice()
          .sort((a, b) => a.avgDurationSec - b.avgDurationSec);
        const fasterMode = sortedBySpeed[0];
        const slowerMode = sortedBySpeed[1];
        const savedSec = Math.max(
          0,
          slowerMode.avgDurationSec - fasterMode.avgDurationSec
        );
        const savedLabel =
          savedSec >= 60
            ? `${formatCompactMinutes(savedSec)} faster`
            : savedSec >= 15
              ? `${savedSec}s faster`
              : 'Similar pace';

        const summaryLabel = `${fasterMode.label} ${formatCompactMinutes(
          fasterMode.avgDurationSec
        )} avg vs. ${slowerMode.label} ${formatCompactMinutes(
          slowerMode.avgDurationSec
        )} avg · ${savedLabel}`;

        return {
          corridorId: cor.id,
          fromId: cor.fromId,
          toId: cor.toId,
          fromName: cor.fromName,
          toName: cor.toName,
          totalTrips: cor.totalTrips,
          fasterMode,
          slowerMode,
          modes: eligibleModes.slice(0, 3),
          savedSec,
          fastestDayId: fasterMode.fastestDayId,
          summaryLabel,
        } satisfies MetroEfficiencyComparison;
      })
      .filter((item): item is MetroEfficiencyComparison => item !== null)
      .sort((a, b) => b.totalTrips - a.totalTrips)
      .slice(0, METRO_MAX_EFFICIENCY_COMPARISONS);

    const modeDisplayOrder: MetroTransitMode[] = [
      'WALK',
      'CYCLE',
      'BUS',
      'CAR',
      'TRAM',
      'TRAIN',
      'SUBWAY',
      'FLIGHT',
    ];
    const activeModes = modeDisplayOrder.filter((m) => activeModesSet.has(m));

    return {
      cacheKey,
      timeframe: this.timeframe,
      density: this.density,
      availableYears,
      viewBoxWidth: METRO_VIEWBOX_WIDTH,
      viewBoxHeight: METRO_VIEWBOX_HEIGHT,
      ringCenter,
      zone1Radius,
      zone2Radius,
      dayCount: this.matchedDays.length,
      totalCorridorTrips,
      activeModes,
      stations,
      corridors,
      weeklyRhythm,
      efficiencyComparisons,
    };
  }
}

function storeInMetroMemo(key: string, result: PersonalMetroMapResult): void {
  metroMapMemoCache.set(key, result);
  if (metroMapMemoCache.size > MAX_METRO_MEMO) {
    const oldest = metroMapMemoCache.keys().next().value;
    if (oldest !== undefined) {
      metroMapMemoCache.delete(oldest);
    }
  }
}

/**
 * Pure, deterministic, memoized Personal Metro Map & Weekly Spatial Rhythm builder.
 * Invoked lazily when the user opens the Metro Map studio.
 */
export function buildPersonalMetroMap(
  days: Iterable<Trip>,
  customPlaces?: MetroCustomPlacesInput,
  options: MetroMapBuildOptions = {}
): PersonalMetroMapResult {
  const datasetKey = options.datasetKey ?? 'default';
  const timeframe = options.timeframe ?? 'all';
  const density = options.density ?? 'standard';
  const cacheKey = getMetroMapCacheKey(datasetKey, timeframe, density, customPlaces);

  if (options.datasetKey) {
    const cached = metroMapMemoCache.get(cacheKey);
    if (cached) return cached;
  }

  const acc = new PersonalMetroMapAccumulator(customPlaces, options);
  for (const trip of days) {
    acc.ingestDay(normalizeTripDay(trip));
  }
  const result = acc.finalize(cacheKey);
  if (options.datasetKey) {
    storeInMetroMemo(cacheKey, result);
  }
  return result;
}

/**
 * Zero-bloat binary archive path for `.chronomap` files (decodes day slices
 * directly without inflating full Waypoint object arrays).
 */
export function buildPersonalMetroMapFromBinaryArchive(
  archive: ChronoMapBinaryArchive,
  customPlaces?: MetroCustomPlacesInput,
  options: MetroMapBuildOptions = {}
): PersonalMetroMapResult {
  const datasetKey = options.datasetKey ?? 'binary';
  const timeframe = options.timeframe ?? 'all';
  const density = options.density ?? 'standard';
  const cacheKey = getMetroMapCacheKey(datasetKey, timeframe, density, customPlaces);

  const cached = metroMapMemoCache.get(cacheKey);
  if (cached) return cached;

  const acc = new PersonalMetroMapAccumulator(customPlaces, options);

  for (let i = 0; i < archive.toc.length; i++) {
    const entry = archive.toc[i];
    const day = archive.decodeDaySlice(entry);
    if (!day) continue;
    acc.ingestDay({
      id: `day-${day.dateKey}`,
      dateKey: day.dateKey,
      title: day.title,
      distanceM: day.totalDistanceM,
      startTimeMs: day.dayStartMs,
      endTimeMs: day.dayEndMs,
      visits: day.stops,
      segments: day.segments,
      sampleCount: day.sampleCount,
      getSampleAt: (idx: number) => ({
        lat: day.lats[idx],
        lng: day.lngs[idx],
        timestampMs: day.dayStartMs + Math.round(day.timestampsOffsetSec[idx] * 1000),
        mode: MODE_INDEX_TO_MODE[day.modeIds[idx]] ?? 'STILL',
        cumDistM: day.cumDist[idx],
      }),
    });
  }

  const result = acc.finalize(cacheKey);
  storeInMetroMemo(cacheKey, result);
  return result;
}
