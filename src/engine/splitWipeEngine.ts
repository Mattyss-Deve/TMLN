import type {
  MapStyleId,
  SplitCompareMode,
  Trip,
} from '../types/timeline';
import { clamp, haversineMeters, isValidCoordinate } from '../utils/geo';
import { simplifyPolylineMeters } from '../workers/cityVeinsBuilder';

export const SPLIT_MIN_PCT = 6;
export const SPLIT_MAX_PCT = 94;
export const SPLIT_DEFAULT_PCT = 50;

export const SPLIT_LEFT_ROUTE_SOURCE_ID = 'chronomap-split-left-route';
export const SPLIT_LEFT_ROUTE_LAYER_ID = 'chronomap-split-left-line';
export const SPLIT_RIGHT_ROUTE_SOURCE_ID = 'chronomap-split-right-route';
export const SPLIT_RIGHT_ROUTE_LAYER_ID = 'chronomap-split-right-line';

export const SPLIT_LEFT_DAY_COLOR = '#38BDF8';
export const SPLIT_RIGHT_DAY_COLOR = '#F59E0B';

export const SPLIT_STYLE_LABELS: Record<MapStyleId, string> = {
  DAYLIGHT: 'Day',
  DARK: 'Night',
  DYNAMIC: 'Dynamic',
  SATELLITE: 'Satellite',
  clay: 'Clay',
  lidar: 'LiDAR',
};

export const SPLIT_STYLE_ORDER: readonly MapStyleId[] = [
  'DAYLIGHT',
  'DARK',
  'DYNAMIC',
  'SATELLITE',
  'clay',
  'lidar',
] as const;

export const SPLIT_MODE_LABELS: Record<SplitCompareMode, string> = {
  styles: 'Styles',
  eras: 'Eras',
  days: 'Days',
};

/**
 * Clamps the draggable Split-Screen Wipe divider percentage strictly to `[6%, 94%]`.
 */
export function clampSplitPct(pct: number): number {
  if (!Number.isFinite(pct)) return SPLIT_DEFAULT_PCT;
  return clamp(pct, SPLIT_MIN_PCT, SPLIT_MAX_PCT);
}

/**
 * Picks a smart high-contrast default style for the Right pane based on the Left style.
 */
export function getDefaultContrastingStyle(leftStyle: MapStyleId): MapStyleId {
  switch (leftStyle) {
    case 'DARK':
      return 'clay';
    case 'DAYLIGHT':
      return 'DARK';
    case 'DYNAMIC':
      return 'clay';
    case 'SATELLITE':
      return 'DARK';
    case 'clay':
      return 'DARK';
    case 'lidar':
      return 'clay';
    default:
      return 'DARK';
  }
}

export function getMapStyleDisplayName(styleId: MapStyleId): string {
  return SPLIT_STYLE_LABELS[styleId] ?? styleId;
}

export interface SplitDaySummaryLike {
  id: string;
  dateKey: string;
  distanceM: number;
  durationMs?: number;
  title?: string;
}

export interface SplitEraBucket {
  id: string;
  label: string;
  /** Compact human-readable date span (e.g. `Jan–Jun` or `Jan 5–Jan 18`) for single-year halves. */
  rangeLabel?: string;
  timeframe: string; // '2025' | '2026' | 'all'
  dateRange?: [string, string]; // set for single-year First Half / Second Half fallback
  dayCount: number;
  totalDistanceM: number;
  dayIds: string[];
}

const MONTH_SHORT_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function formatCompactEraDateRange(
  dateRange?: [string, string]
): string | undefined {
  if (!dateRange) return undefined;
  const parse = (k: string): { y: number; m: number; d: number } | null => {
    const p = k.split('-');
    if (p.length !== 3) return null;
    const y = Number(p[0]);
    const m = Number(p[1]);
    const d = Number(p[2]);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return null;
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    return { y, m, d };
  };
  const start = parse(dateRange[0]);
  const end = parse(dateRange[1]);
  if (!start || !end) return undefined;
  const m0 = MONTH_SHORT_EN[start.m - 1];
  const m1 = MONTH_SHORT_EN[end.m - 1];
  if (dateRange[0] === dateRange[1]) {
    return `${m0} ${start.d}`;
  }
  if (start.m === end.m) {
    return `${m0} ${start.d}–${end.d}`;
  }
  return `${m0}–${m1}`;
}

export interface SplitEraResolution {
  kind: 'years' | 'halves';
  availableYears: string[];
  leftEra: SplitEraBucket;
  rightEra: SplitEraBucket;
}

/**
 * Resolves Era A (Left) vs Era B (Right) for Split-Screen Wipe:
 * - If the archive spans `>= 2` distinct calendar years, selects the two most
 *   recent distinct years (e.g., `2025` on Left vs `2026` on Right), with optional
 *   explicit year overrides if the user selects different years.
 * - If the archive spans a single year (or fewer), automatically splits recorded
 *   history chronologically into `First Half` (Left) vs `Second Half` (Right).
 */
export function resolveSplitEras(
  allDays: readonly SplitDaySummaryLike[],
  preferredLeftYear?: string | null,
  preferredRightYear?: string | null
): SplitEraResolution {
  const valid = allDays.filter((d) => Boolean(d && d.dateKey));
  const yearsMap = new Map<string, SplitDaySummaryLike[]>();

  for (let i = 0; i < valid.length; i++) {
    const d = valid[i];
    const yr = d.dateKey.slice(0, 4);
    if (/^\d{4}$/.test(yr)) {
      let bucket = yearsMap.get(yr);
      if (!bucket) {
        bucket = [];
        yearsMap.set(yr, bucket);
      }
      bucket.push(d);
    }
  }

  const availableYears = Array.from(yearsMap.keys()).sort((a, b) =>
    b.localeCompare(a)
  );

  if (availableYears.length >= 2) {
    const defaultRightYear = availableYears[0];
    const defaultLeftYear = availableYears[1];

    const leftYear =
      preferredLeftYear && yearsMap.has(preferredLeftYear)
        ? preferredLeftYear
        : defaultLeftYear;
    const rightYear =
      preferredRightYear && yearsMap.has(preferredRightYear)
        ? preferredRightYear
        : defaultRightYear;

    const buildYearBucket = (yr: string): SplitEraBucket => {
      const list = yearsMap.get(yr) ?? [];
      let dist = 0;
      for (const item of list) dist += item.distanceM || 0;
      return {
        id: `year-${yr}`,
        label: yr,
        timeframe: yr,
        dayCount: list.length,
        totalDistanceM: dist,
        dayIds: list.map((d) => d.id),
      };
    };

    return {
      kind: 'years',
      availableYears,
      leftEra: buildYearBucket(leftYear),
      rightEra: buildYearBucket(rightYear),
    };
  }

  // Single-year fallback: chronological First Half vs Second Half
  const sortedAsc = valid
    .slice()
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  const n = sortedAsc.length;
  const splitIdx = n <= 1 ? n : Math.floor(n / 2);
  const firstSlice = sortedAsc.slice(0, Math.max(1, splitIdx));
  const secondSlice = n <= 1 ? firstSlice : sortedAsc.slice(splitIdx);

  const buildHalfBucket = (
    id: string,
    label: string,
    slice: SplitDaySummaryLike[]
  ): SplitEraBucket => {
    let dist = 0;
    for (const item of slice) dist += item.distanceM || 0;
    const dateRange: [string, string] | undefined =
      slice.length > 0
        ? [slice[0].dateKey, slice[slice.length - 1].dateKey]
        : undefined;
    return {
      id,
      label,
      rangeLabel: formatCompactEraDateRange(dateRange),
      timeframe: 'all',
      dateRange,
      dayCount: slice.length,
      totalDistanceM: dist,
      dayIds: slice.map((d) => d.id),
    };
  };

  return {
    kind: 'halves',
    availableYears,
    leftEra: buildHalfBucket('era-first-half', 'First Half', firstSlice),
    rightEra: buildHalfBucket('era-second-half', 'Second Half', secondSlice),
  };
}

/**
 * Picks a sensible default Right comparison day different from `activeDayId`
 * (preferring the next longest recorded day).
 */
export function pickDefaultRightDay<T extends SplitDaySummaryLike>(
  allDays: readonly T[],
  activeDayId: string | null | undefined
): T | null {
  const candidates = allDays.filter((d) => d.id !== activeDayId);
  if (candidates.length === 0) return allDays[0] ?? null;
  const sorted = candidates
    .slice()
    .sort((a, b) => {
      if (b.distanceM !== a.distanceM) return b.distanceM - a.distanceM;
      return b.dateKey.localeCompare(a.dateKey);
    });
  return sorted[0] ?? null;
}

/**
 * Builds a clean static GeoJSON FeatureCollection for a single day's route
 * (updated ONLY when the compared day changes — NEVER inside RAF).
 */
export function buildSplitDayRouteGeoJson(
  trip: Trip | null,
  colorHex: string
): GeoJSON.FeatureCollection {
  if (!trip || !trip.waypoints || trip.waypoints.length < 2) {
    return { type: 'FeatureCollection', features: [] };
  }

  const wps = trip.waypoints;
  const features: GeoJSON.Feature[] = [];
  let run: Array<{ lng: number; lat: number; t: number }> = [];

  const flushRun = () => {
    if (run.length < 2) return;
    const simplified = simplifyPolylineMeters(run, 14);
    if (simplified.length < 2) return;
    features.push({
      type: 'Feature',
      properties: {
        dayId: trip.id,
        dateKey: trip.dateKey,
        routeColor: colorHex,
      },
      geometry: {
        type: 'LineString',
        coordinates: simplified.map((p) => [p.lng, p.lat]),
      },
    });
  };

  for (let i = 0; i < wps.length; i++) {
    const wp = wps[i];
    if (!isValidCoordinate(wp.lat, wp.lng)) continue;
    if (run.length > 0) {
      const prev = run[run.length - 1];
      if (haversineMeters(prev.lat, prev.lng, wp.lat, wp.lng) > 18_000) {
        flushRun();
        run = [];
      }
    }
    run.push({ lng: wp.lng, lat: wp.lat, t: wp.timestampMs });
  }
  flushRun();

  return { type: 'FeatureCollection', features };
}

/**
 * Merges two `[[west, south], [east, north]]` bounding boxes cleanly.
 */
export function combineBounds(
  a?: [[number, number], [number, number]] | null,
  b?: [[number, number], [number, number]] | null
): [[number, number], [number, number]] | null {
  if (!a && !b) return null;
  if (!a) return b!;
  if (!b) return a;
  return [
    [Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1])],
    [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1])],
  ];
}
