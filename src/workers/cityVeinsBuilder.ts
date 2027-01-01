import type {
  ActivitySubtype,
  CityVeinsEdge,
  CityVeinsHub,
  CityVeinsModeFilter,
  CityVeinsNetworkResult,
  CityVeinsTimeframe,
  PlaceVisit,
  TransportMode,
  Trip,
} from '../types/timeline';
import {
  ChronoMapBinaryArchive,
  MODE_INDEX_TO_MODE,
} from '../utils/chronomapFormat';
import { clamp, haversineMeters, isValidCoordinate } from '../utils/geo';

export const VEINS_DP_TOLERANCE_M = 18;
export const VEINS_MAX_SPAN_M = 220;
export const VEINS_MIN_SPAN_M = 4;
export const VEINS_MAX_JUMP_M = 12_000;
export const VEINS_CELL_SIZE_M = 45;
export const VEINS_HUB_CLUSTER_RADIUS_M = 80;
export const VEINS_MAX_EDGES = 4500;
export const VEINS_MAX_HUBS = 18;
export const VEINS_MAX_PULSES = 420;
export const VEINS_PULSE_STRIDE_FLOATS = 12;

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_LAT_DEG = 111_320;
const LAT_CELL_DEG = VEINS_CELL_SIZE_M / METERS_PER_LAT_DEG;
const MAX_MEMO_ENTRIES = 24;

interface PolyPoint {
  lng: number;
  lat: number;
  t: number;
}

interface EdgeBucket {
  key: string;
  lng0: number;
  lat0: number;
  lng1: number;
  lat1: number;
  distM: number;
  count: number;
  modeCounts: Record<TransportMode, number>;
  subtypeCounts: Partial<Record<ActivitySubtype, number>>;
  hourBins: Uint16Array;
}

interface HubCluster {
  sumLat: number;
  sumLng: number;
  lat: number;
  lng: number;
  visits: number;
  hourCounts: Uint16Array;
  nameCounts: Map<string, number>;
}

export interface CityVeinsBuildOptions {
  datasetKey?: string;
  timeframe?: CityVeinsTimeframe;
  modeFilter?: CityVeinsModeFilter;
  dateRange?: [string, string];
  maxEdges?: number;
  maxHubs?: number;
  maxPulses?: number;
}

const networkMemoCache = new Map<string, CityVeinsNetworkResult>();

export function clearCityVeinsCache(): void {
  networkMemoCache.clear();
}

export function getCityVeinsCacheKey(
  datasetKey: string,
  timeframe: CityVeinsTimeframe,
  modeFilter: CityVeinsModeFilter,
  dateRange?: [string, string]
): string {
  const rangePart = dateRange ? `|${dateRange[0]}..${dateRange[1]}` : '';
  return `${datasetKey}|${timeframe}|${modeFilter}${rangePart}`;
}

/**
 * Exact Web Mercator `[0, 1]` X projection matching `maplibregl.MercatorCoordinate`.
 */
export function lngToMercatorX(lng: number): number {
  return (180 + clamp(lng, -180, 180)) / 360;
}

/**
 * Exact Web Mercator `[0, 1]` Y projection matching `maplibregl.MercatorCoordinate`.
 */
export function latToMercatorY(lat: number): number {
  const clamped = clamp(lat, -85.051129, 85.051129);
  const sin = Math.sin(clamped * DEG_TO_RAD);
  return 0.5 - (0.25 * Math.log((1 + sin) / (1 - sin))) / Math.PI;
}

export function matchesCityVeinsModeFilter(
  mode: TransportMode,
  filter: CityVeinsModeFilter
): boolean {
  if (mode === 'STILL' || mode === 'FLYING') return false;
  switch (filter) {
    case 'all':
      return true;
    case 'transit':
      return mode === 'TRANSIT';
    case 'walk':
      return mode === 'WALKING' || mode === 'CYCLING';
    case 'drive':
      return mode === 'DRIVING';
    default:
      return true;
  }
}

function defaultSubtypeForMode(mode: TransportMode): ActivitySubtype {
  switch (mode) {
    case 'WALKING':
      return 'WALKING';
    case 'CYCLING':
      return 'CYCLING';
    case 'DRIVING':
      return 'DRIVING';
    case 'TRANSIT':
      return 'TRAIN';
    case 'FLYING':
      return 'FLYING';
    case 'STILL':
    default:
      return 'STILL';
  }
}

function resolveColorKey(
  mode: TransportMode,
  subtype: ActivitySubtype
): 'walk' | 'drive' | 'rail' | 'subway' {
  if (subtype === 'SUBWAY') return 'subway';
  if (subtype === 'BUS') return 'drive';
  if (subtype === 'TRAM' || subtype === 'TRAIN' || mode === 'TRANSIT') {
    return 'rail';
  }
  if (mode === 'DRIVING') return 'drive';
  return 'walk';
}

function colorKeyToRgb(
  colorKey: 'walk' | 'drive' | 'rail' | 'subway',
  weight: number
): [number, number, number] {
  let r: number;
  let g: number;
  let b: number;
  switch (colorKey) {
    case 'walk':
      // Emerald #34D399
      r = 0.204;
      g = 0.827;
      b = 0.6;
      break;
    case 'drive':
      // Cyan #38BDF8
      r = 0.22;
      g = 0.741;
      b = 0.973;
      break;
    case 'rail':
      // Amber #FBBF24
      r = 0.984;
      g = 0.749;
      b = 0.141;
      break;
    case 'subway':
    default:
      // Violet #A78BFA
      r = 0.655;
      g = 0.545;
      b = 0.98;
      break;
  }

  // Warm champagne-white boost on highest-weight primary arteries
  if (weight > 0.76) {
    const blend = clamp((weight - 0.76) / 0.24, 0, 1) * 0.58;
    r = r + (0.992 - r) * blend;
    g = g + (0.949 - g) * blend;
    b = b + (0.855 - b) * blend;
  }

  return [r, g, b];
}

/**
 * Fast iterative Douglas-Peucker simplification in local flat-meter space
 * (`~18m` default tolerance) to strip GPS jitter while keeping real roads smooth.
 */
export function simplifyPolylineMeters(
  points: readonly PolyPoint[],
  toleranceM = VEINS_DP_TOLERANCE_M
): PolyPoint[] {
  const n = points.length;
  if (n <= 2) return points.slice();

  const refLat = points[Math.floor(n * 0.5)].lat;
  const cosLat = Math.max(0.15, Math.cos(refLat * DEG_TO_RAD));
  const tolSq = toleranceM * toleranceM;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: number[] = [0, n - 1];

  while (stack.length >= 2) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end - start <= 1) continue;

    const p0 = points[start];
    const p1 = points[end];
    const dx = (p1.lng - p0.lng) * METERS_PER_LAT_DEG * cosLat;
    const dy = (p1.lat - p0.lat) * METERS_PER_LAT_DEG;
    const segLenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = points[i];
      const px = (p.lng - p0.lng) * METERS_PER_LAT_DEG * cosLat;
      const py = (p.lat - p0.lat) * METERS_PER_LAT_DEG;

      let distSq: number;
      if (segLenSq < 1e-6) {
        distSq = px * px + py * py;
      } else {
        const proj = clamp((px * dx + py * dy) / segLenSq, 0, 1);
        const cx = px - proj * dx;
        const cy = py - proj * dy;
        distSq = cx * cx + cy * cy;
      }

      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }

    if (maxIdx !== -1 && maxDistSq > tolSq) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx);
      stack.push(maxIdx, end);
    }
  }

  const out: PolyPoint[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function quantizeDirectionalCell(lat: number, lng: number): [number, number] {
  const gy = Math.floor(lat / LAT_CELL_DEG);
  const bandLat = (gy + 0.5) * LAT_CELL_DEG;
  const cosLat = Math.max(0.15, Math.cos(bandLat * DEG_TO_RAD));
  const lngCellDeg = LAT_CELL_DEG / cosLat;
  const gx = Math.floor(lng / lngCellDeg);
  return [gx, gy];
}

function extractHour0To23(timestampMs: number): number {
  if (!Number.isFinite(timestampMs)) return 12;
  const h = new Date(timestampMs).getHours();
  return h >= 0 && h <= 23 ? h : 12;
}

function createEmptyModeCounts(): Record<TransportMode, number> {
  return {
    WALKING: 0,
    DRIVING: 0,
    CYCLING: 0,
    TRANSIT: 0,
    FLYING: 0,
    STILL: 0,
  };
}

function isGenericStopName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (/^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  return lower === 'stop' || lower === 'visited place' || lower === 'unknown place';
}

/**
 * Computes outlier-resistant `coreBounds` around the densest 85% of traversed points
 * using spatial median distance sorting + Tukey IQR fence so a single 1,000 km outlier
 * trip never zooms the camera out to an entire continent.
 */
export function computeCoreClusterBounds(
  points: ReadonlyArray<readonly [number, number]>
): [[number, number], [number, number]] {
  const n = points.length;
  if (n === 0) {
    return [
      [14.35, 50.04],
      [14.49, 50.12],
    ];
  }

  if (n <= 2) {
    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const [lng, lat] of points) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return padBounds(minLng, minLat, maxLng, maxLat);
  }

  const lngs = new Float64Array(n);
  const lats = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lngs[i] = points[i][0];
    lats[i] = points[i][1];
  }
  lngs.sort();
  lats.sort();

  const medLng = lngs[Math.floor(n * 0.5)];
  const medLat = lats[Math.floor(n * 0.5)];

  // Sort sample indices by distance from spatial median
  const dists = new Float64Array(n);
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    dists[i] = haversineMeters(medLat, medLng, points[i][1], points[i][0]);
    order[i] = i;
  }
  order.sort((a, b) => dists[a] - dists[b]);

  // Intersect closest 85th-percentile core with Tukey IQR outlier fence
  const p85Count = Math.max(1, Math.ceil(n * 0.85));
  const q1Dist = dists[order[Math.floor(n * 0.25)]];
  const q3Dist = dists[order[Math.floor(n * 0.75)]];
  const iqr = Math.max(0, q3Dist - q1Dist);
  const iqrFenceM = Math.max(8_000, q3Dist + 2.5 * iqr);

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let kept = 0;

  for (let i = 0; i < p85Count; i++) {
    const idx = order[i];
    if (n >= 8 && kept >= 2 && dists[idx] > iqrFenceM) {
      break;
    }
    const [lng, lat] = points[idx];
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    kept++;
  }

  if (kept === 0) {
    const [lng, lat] = points[order[0]];
    return padBounds(lng, lat, lng, lat);
  }

  return padBounds(minLng, minLat, maxLng, maxLat);
}

function padBounds(
  minLng: number,
  minLat: number,
  maxLng: number,
  maxLat: number
): [[number, number], [number, number]] {
  const minSpan = 0.012;
  if (maxLng - minLng < minSpan) {
    const pad = (minSpan - (maxLng - minLng)) * 0.5;
    minLng -= pad;
    maxLng += pad;
  }
  if (maxLat - minLat < minSpan) {
    const pad = (minSpan - (maxLat - minLat)) * 0.5;
    minLat -= pad;
    maxLat += pad;
  }
  return [
    [clamp(minLng, -180, 180), clamp(minLat, -85, 85)],
    [clamp(maxLng, -180, 180), clamp(maxLat, -85, 85)],
  ];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class CityVeinsAccumulator {
  private readonly edgeBuckets = new Map<string, EdgeBucket>();
  private readonly hubClusters: HubCluster[] = [];
  private readonly rawHourlyActivity = new Float64Array(24);
  private readonly samplePoints: [number, number][] = [];
  private readonly yearsSet = new Set<string>();
  private dayCount = 0;

  private readonly timeframe: CityVeinsTimeframe;
  private readonly modeFilter: CityVeinsModeFilter;
  private readonly dateRange?: [string, string];
  private readonly maxEdges: number;
  private readonly maxHubs: number;
  private readonly maxPulses: number;
  private readonly cacheKey: string;

  constructor(
    options: Omit<Required<CityVeinsBuildOptions>, 'dateRange'> & {
      dateRange?: [string, string];
    }
  ) {
    this.timeframe = options.timeframe;
    this.modeFilter = options.modeFilter;
    this.dateRange = options.dateRange;
    this.maxEdges = options.maxEdges;
    this.maxHubs = options.maxHubs;
    this.maxPulses = options.maxPulses;
    this.cacheKey = getCityVeinsCacheKey(
      options.datasetKey,
      options.timeframe,
      options.modeFilter,
      options.dateRange
    );
  }

  public registerYear(dateKey: string): boolean {
    const year = dateKey.slice(0, 4);
    if (/^\d{4}$/.test(year)) {
      this.yearsSet.add(year);
    }
    if (this.dateRange) {
      if (dateKey < this.dateRange[0] || dateKey > this.dateRange[1]) {
        return false;
      }
    } else if (this.timeframe !== 'all' && year !== this.timeframe) {
      return false;
    }
    this.dayCount++;
    return true;
  }

  public ingestPolyline(
    rawPoints: readonly PolyPoint[],
    mode: TransportMode,
    subtype: ActivitySubtype
  ): void {
    if (!matchesCityVeinsModeFilter(mode, this.modeFilter)) return;
    if (rawPoints.length < 2) return;

    const simplified = simplifyPolylineMeters(rawPoints, VEINS_DP_TOLERANCE_M);
    if (simplified.length < 2) return;

    for (let i = 0; i < simplified.length - 1; i++) {
      const a = simplified[i];
      const b = simplified[i + 1];
      if (!isValidCoordinate(a.lat, a.lng) || !isValidCoordinate(b.lat, b.lng)) {
        continue;
      }

      const spanM = haversineMeters(a.lat, a.lng, b.lat, b.lng);
      if (spanM < VEINS_MIN_SPAN_M || spanM > VEINS_MAX_JUMP_M) {
        continue;
      }

      const steps = spanM > VEINS_MAX_SPAN_M ? Math.ceil(spanM / VEINS_MAX_SPAN_M) : 1;
      const subDistM = spanM / steps;

      for (let s = 0; s < steps; s++) {
        const t0 = s / steps;
        const t1 = (s + 1) / steps;
        const lng0 = a.lng + (b.lng - a.lng) * t0;
        const lat0 = a.lat + (b.lat - a.lat) * t0;
        const lng1 = a.lng + (b.lng - a.lng) * t1;
        const lat1 = a.lat + (b.lat - a.lat) * t1;
        const midT = a.t + (b.t - a.t) * ((t0 + t1) * 0.5);

        const [gx0, gy0] = quantizeDirectionalCell(lat0, lng0);
        const [gx1, gy1] = quantizeDirectionalCell(lat1, lng1);
        const key = `${gx0}:${gy0}->${gx1}:${gy1}`;
        const hour = extractHour0To23(midT);

        let bucket = this.edgeBuckets.get(key);
        if (!bucket) {
          bucket = {
            key,
            lng0,
            lat0,
            lng1,
            lat1,
            distM: subDistM,
            count: 0,
            modeCounts: createEmptyModeCounts(),
            subtypeCounts: {},
            hourBins: new Uint16Array(24),
          };
          this.edgeBuckets.set(key, bucket);
        }

        bucket.count += 1;
        bucket.modeCounts[mode] = (bucket.modeCounts[mode] ?? 0) + 1;
        bucket.subtypeCounts[subtype] = (bucket.subtypeCounts[subtype] ?? 0) + 1;
        if (bucket.hourBins[hour] < 65535) {
          bucket.hourBins[hour] += 1;
        }

        this.rawHourlyActivity[hour] += subDistM;

        // Collect bounded representative points for median/IQR coreBounds
        if (this.samplePoints.length < 18_000) {
          this.samplePoints.push([(lng0 + lng1) * 0.5, (lat0 + lat1) * 0.5]);
        }
      }
    }
  }

  public ingestVisit(visit: Pick<PlaceVisit, 'name' | 'lat' | 'lng' | 'startTimeMs' | 'endTimeMs'>): void {
    if (!isValidCoordinate(visit.lat, visit.lng)) return;

    let matched: HubCluster | null = null;
    for (let i = 0; i < this.hubClusters.length; i++) {
      const c = this.hubClusters[i];
      if (
        haversineMeters(c.lat, c.lng, visit.lat, visit.lng) <=
        VEINS_HUB_CLUSTER_RADIUS_M
      ) {
        matched = c;
        break;
      }
    }

    if (!matched) {
      matched = {
        sumLat: 0,
        sumLng: 0,
        lat: visit.lat,
        lng: visit.lng,
        visits: 0,
        hourCounts: new Uint16Array(24),
        nameCounts: new Map<string, number>(),
      };
      this.hubClusters.push(matched);
    }

    matched.visits += 1;
    matched.sumLat += visit.lat;
    matched.sumLng += visit.lng;
    matched.lat = matched.sumLat / matched.visits;
    matched.lng = matched.sumLng / matched.visits;

    const cleanName = visit.name?.trim();
    if (cleanName) {
      matched.nameCounts.set(cleanName, (matched.nameCounts.get(cleanName) ?? 0) + 1);
    }

    const startHour = extractHour0To23(visit.startTimeMs);
    if (matched.hourCounts[startHour] < 65535) {
      matched.hourCounts[startHour] += 1;
    }

    if (this.samplePoints.length < 18_000) {
      this.samplePoints.push([visit.lng, visit.lat]);
    }
  }

  public finalize(): CityVeinsNetworkResult {
    const availableYears = Array.from(this.yearsSet).sort((a, b) =>
      b.localeCompare(a)
    );

    // 1. Sort buckets by count descending and cap to top maxEdges
    const sortedBuckets = Array.from(this.edgeBuckets.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, this.maxEdges);

    const maxEdgeCount = sortedBuckets.length > 0 ? sortedBuckets[0].count : 1;
    const logDenom = Math.max(1e-6, Math.log1p(maxEdgeCount));

    const edges: CityVeinsEdge[] = [];
    const edgeFeatures: GeoJSON.Feature[] = [];

    for (let i = 0; i < sortedBuckets.length; i++) {
      const b = sortedBuckets[i];

      let dominantMode: TransportMode = 'WALKING';
      let bestModeCount = -1;
      for (const m of ['WALKING', 'DRIVING', 'CYCLING', 'TRANSIT', 'FLYING', 'STILL'] as const) {
        if (b.modeCounts[m] > bestModeCount) {
          bestModeCount = b.modeCounts[m];
          dominantMode = m;
        }
      }

      let dominantSubtype: ActivitySubtype = defaultSubtypeForMode(dominantMode);
      let bestSubCount = -1;
      for (const [sub, cnt] of Object.entries(b.subtypeCounts) as Array<
        [ActivitySubtype, number]
      >) {
        if (cnt > bestSubCount) {
          bestSubCount = cnt;
          dominantSubtype = sub;
        }
      }

      let peakHour = 12;
      let peakHourVal = -1;
      for (let h = 0; h < 24; h++) {
        if (b.hourBins[h] > peakHourVal) {
          peakHourVal = b.hourBins[h];
          peakHour = h;
        }
      }

      const weight = clamp(Math.log1p(b.count) / logDenom, 0.08, 1.0);
      const colorKey = resolveColorKey(dominantMode, dominantSubtype);

      const edge: CityVeinsEdge = {
        id: b.key,
        lng0: b.lng0,
        lat0: b.lat0,
        lng1: b.lng1,
        lat1: b.lat1,
        count: b.count,
        weight: Number(weight.toFixed(4)),
        dominantMode,
        dominantSubtype,
        modeCounts: { ...b.modeCounts },
        hourBins: b.hourBins,
        peakHour,
      };
      edges.push(edge);

      edgeFeatures.push({
        type: 'Feature',
        properties: {
          id: edge.id,
          count: edge.count,
          weight: edge.weight,
          mode: edge.dominantMode,
          subtype: edge.dominantSubtype,
          colorKey,
          peakHour: edge.peakHour,
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [edge.lng0, edge.lat0],
            [edge.lng1, edge.lat1],
          ],
        },
      });
    }

    // 2. Normalize 24-hour global activity curve (`0..1`)
    const hourlyActivity = new Float32Array(24);
    let maxHourRaw = 0;
    for (let h = 0; h < 24; h++) {
      if (this.rawHourlyActivity[h] > maxHourRaw) {
        maxHourRaw = this.rawHourlyActivity[h];
      }
    }
    if (maxHourRaw > 0) {
      for (let h = 0; h < 24; h++) {
        hourlyActivity[h] = clamp(this.rawHourlyActivity[h] / maxHourRaw, 0, 1);
      }
    }

    // 3. Finalize top recurring hubs
    const sortedHubs = this.hubClusters
      .sort((a, b) => b.visits - a.visits)
      .slice(0, this.maxHubs);

    const maxHubVisits = sortedHubs.length > 0 ? sortedHubs[0].visits : 1;
    const hubLogDenom = Math.max(1e-6, Math.log1p(maxHubVisits));
    const hubs: CityVeinsHub[] = [];
    const hubFeatures: GeoJSON.Feature[] = [];

    for (let i = 0; i < sortedHubs.length; i++) {
      const c = sortedHubs[i];
      let bestName = `Hub ${i + 1}`;
      let bestScore = -1;
      for (const [name, cnt] of c.nameCounts.entries()) {
        const score = cnt * (isGenericStopName(name) ? 0.25 : 1.0);
        if (score > bestScore) {
          bestScore = score;
          bestName = name;
        }
      }

      let peakHour = 12;
      let maxH = 0;
      for (let h = 0; h < 24; h++) {
        if (c.hourCounts[h] > maxH) {
          maxH = c.hourCounts[h];
          peakHour = h;
        }
      }

      const hourWeights = new Float32Array(24);
      if (maxH > 0) {
        for (let h = 0; h < 24; h++) {
          hourWeights[h] = clamp(c.hourCounts[h] / maxH, 0, 1);
        }
      }

      const hub: CityVeinsHub = {
        id: `hub-${i + 1}`,
        name: bestName,
        lng: Number(c.lng.toFixed(6)),
        lat: Number(c.lat.toFixed(6)),
        visits: c.visits,
        peakHour,
        hourWeights,
      };
      hubs.push(hub);

      const hubWeight = clamp(Math.log1p(hub.visits) / hubLogDenom, 0.25, 1.0);
      hubFeatures.push({
        type: 'Feature',
        properties: {
          id: hub.id,
          name: hub.name,
          visits: hub.visits,
          peakHour: hub.peakHour,
          weight: Number(hubWeight.toFixed(3)),
        },
        geometry: {
          type: 'Point',
          coordinates: [hub.lng, hub.lat],
        },
      });
    }

    // 4. Core-cluster outlier-resistant bounds (median + 85th percentile + IQR)
    const coreBounds = computeCoreClusterBounds(this.samplePoints);

    // 5. Pack up to 420 GPU pulse seeds (`12` floats per pulse)
    const { pulseBuffer, pulseCount } = packGpuPulseBuffer(
      edges,
      this.maxPulses
    );

    return {
      cacheKey: this.cacheKey,
      timeframe: this.timeframe,
      modeFilter: this.modeFilter,
      availableYears,
      dayCount: this.dayCount,
      edgeCount: edges.length,
      maxEdgeCount,
      edges,
      edgesGeoJson: { type: 'FeatureCollection', features: edgeFeatures },
      hubsGeoJson: { type: 'FeatureCollection', features: hubFeatures },
      hubs,
      hourlyActivity,
      coreBounds,
      pulseBuffer,
      pulseCount,
    };
  }
}

function packGpuPulseBuffer(
  edges: readonly CityVeinsEdge[],
  maxPulses: number
): { pulseBuffer: Float32Array; pulseCount: number } {
  if (edges.length === 0 || maxPulses <= 0) {
    return { pulseBuffer: new Float32Array(0), pulseCount: 0 };
  }

  const targetCount = Math.min(
    maxPulses,
    Math.max(edges.length, Math.min(maxPulses, edges.length * 3))
  );
  const rand = mulberry32(0x420c17 + edges.length * 31);

  interface PulseSeed {
    edge: CityVeinsEdge;
    peakHour: number;
  }

  const seeds: PulseSeed[] = [];

  // Pass 1: Guarantee coverage across all active hours (0..23)
  for (let h = 0; h < 24 && seeds.length < targetCount; h++) {
    let bestEdge: CityVeinsEdge | null = null;
    let bestScore = 0;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const hc = e.hourBins[h];
      if (hc > 0) {
        const score = hc * (0.5 + e.weight);
        if (score > bestScore) {
          bestScore = score;
          bestEdge = e;
        }
      }
    }
    if (bestEdge) {
      seeds.push({ edge: bestEdge, peakHour: h });
    }
  }

  // Pass 2: Weighted sampling proportional to traffic weight (`weight^1.35`)
  const cumulative = new Float64Array(edges.length);
  let totalW = 0;
  for (let i = 0; i < edges.length; i++) {
    totalW += Math.pow(edges[i].weight, 1.35) + 0.05;
    cumulative[i] = totalW;
  }

  const pickWeightedEdge = (): CityVeinsEdge => {
    const r = rand() * totalW;
    let lo = 0;
    let hi = edges.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cumulative[mid] < r) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return edges[lo];
  };

  const pickEdgeHour = (edge: CityVeinsEdge): number => {
    let sum = 0;
    for (let h = 0; h < 24; h++) sum += edge.hourBins[h];
    if (sum <= 0) return edge.peakHour;
    let r = rand() * sum;
    for (let h = 0; h < 24; h++) {
      r -= edge.hourBins[h];
      if (r <= 0) return h;
    }
    return edge.peakHour;
  };

  while (seeds.length < targetCount) {
    const edge = pickWeightedEdge();
    seeds.push({ edge, peakHour: pickEdgeHour(edge) });
  }

  const pulseCount = seeds.length;
  const pulseBuffer = new Float32Array(pulseCount * VEINS_PULSE_STRIDE_FLOATS);

  for (let i = 0; i < pulseCount; i++) {
    const { edge, peakHour } = seeds[i];
    const startMercX = lngToMercatorX(edge.lng0);
    const startMercY = latToMercatorY(edge.lat0);
    const endMercX = lngToMercatorX(edge.lng1);
    const endMercY = latToMercatorY(edge.lat1);

    const phase = (i / pulseCount + rand() * 0.37) % 1.0;
    const modeSpeedBoost =
      edge.dominantMode === 'DRIVING'
        ? 1.15
        : edge.dominantMode === 'TRANSIT'
          ? 1.08
          : 0.82;
    const speed = clamp(
      (0.18 + edge.weight * 0.24 + rand() * 0.08) * modeSpeedBoost,
      0.14,
      0.56
    );

    const colorKey = resolveColorKey(edge.dominantMode, edge.dominantSubtype);
    const [r, g, b] = colorKeyToRgb(colorKey, edge.weight);
    const hourSpread = 1.8 + rand() * 0.8;
    const sizeScale = 4.8 + edge.weight * 6.4;

    const base = i * VEINS_PULSE_STRIDE_FLOATS;
    pulseBuffer[base + 0] = startMercX;
    pulseBuffer[base + 1] = startMercY;
    pulseBuffer[base + 2] = endMercX;
    pulseBuffer[base + 3] = endMercY;
    pulseBuffer[base + 4] = phase;
    pulseBuffer[base + 5] = speed;
    pulseBuffer[base + 6] = r;
    pulseBuffer[base + 7] = g;
    pulseBuffer[base + 8] = b;
    pulseBuffer[base + 9] = peakHour;
    pulseBuffer[base + 10] = hourSpread;
    pulseBuffer[base + 11] = sizeScale;
  }

  return { pulseBuffer, pulseCount };
}

function resolveOptions(
  options?: CityVeinsBuildOptions
): Omit<Required<CityVeinsBuildOptions>, 'dateRange'> & {
  dateRange?: [string, string];
} {
  return {
    datasetKey: options?.datasetKey ?? 'default',
    timeframe: options?.timeframe ?? 'all',
    modeFilter: options?.modeFilter ?? 'all',
    dateRange: options?.dateRange,
    maxEdges: options?.maxEdges ?? VEINS_MAX_EDGES,
    maxHubs: options?.maxHubs ?? VEINS_MAX_HUBS,
    maxPulses: options?.maxPulses ?? VEINS_MAX_PULSES,
  };
}

function saveMemo(key: string, result: CityVeinsNetworkResult): CityVeinsNetworkResult {
  if (networkMemoCache.size >= MAX_MEMO_ENTRIES) {
    const oldest = networkMemoCache.keys().next().value;
    if (oldest !== undefined) {
      networkMemoCache.delete(oldest);
    }
  }
  networkMemoCache.set(key, result);
  return result;
}

/**
 * Pure-TypeScript arterial network aggregator over in-memory `Trip[]` days,
 * memoized by `(datasetKey, timeframe, modeFilter)`.
 */
export function buildCityVeinsFromTrips(
  trips: Iterable<Trip>,
  options?: CityVeinsBuildOptions,
  useMemoCache = true
): CityVeinsNetworkResult {
  const opts = resolveOptions(options);
  const cacheKey = getCityVeinsCacheKey(
    opts.datasetKey,
    opts.timeframe,
    opts.modeFilter,
    opts.dateRange
  );
  if (useMemoCache) {
    const cached = networkMemoCache.get(cacheKey);
    if (cached) return cached;
  }

  const acc = new CityVeinsAccumulator(opts);

  for (const trip of trips) {
    if (!trip) continue;
    const includeDay = acc.registerYear(trip.dateKey);
    if (!includeDay) continue;

    // Ingest visits for recurring City Hubs
    for (let v = 0; v < trip.visits.length; v++) {
      acc.ingestVisit(trip.visits[v]);
    }

    const wps = trip.waypoints;
    if (!wps || wps.length < 2) continue;

    // Prefer structured activity segments (preserves exact subtype e.g. SUBWAY/TRAM/BUS)
    const activitySegs = trip.segments.filter(
      (s) => s.kind === 'ACTIVITY' && s.mode !== 'STILL' && s.mode !== 'FLYING'
    );

    if (activitySegs.length > 0) {
      for (let s = 0; s < activitySegs.length; s++) {
        const seg = activitySegs[s];
        if (!matchesCityVeinsModeFilter(seg.mode, opts.modeFilter)) continue;
        const startIdx = Math.max(0, seg.startWaypointIndex);
        const endIdx = Math.min(wps.length - 1, seg.endWaypointIndex);
        if (endIdx <= startIdx) continue;

        const pts: PolyPoint[] = [];
        for (let i = startIdx; i <= endIdx; i++) {
          pts.push({
            lng: wps[i].lng,
            lat: wps[i].lat,
            t: wps[i].timestampMs,
          });
        }
        acc.ingestPolyline(
          pts,
          seg.mode,
          seg.subtype ?? defaultSubtypeForMode(seg.mode)
        );
      }
    } else {
      // Fallback: walk contiguous same-mode waypoint runs
      let runMode: TransportMode = wps[0].mode;
      let pts: PolyPoint[] = [{ lng: wps[0].lng, lat: wps[0].lat, t: wps[0].timestampMs }];

      for (let i = 1; i < wps.length; i++) {
        const wp = wps[i];
        if (wp.mode !== runMode) {
          if (pts.length >= 2) {
            acc.ingestPolyline(pts, runMode, defaultSubtypeForMode(runMode));
          }
          runMode = wp.mode;
          pts = [{ lng: wp.lng, lat: wp.lat, t: wp.timestampMs }];
        } else {
          pts.push({ lng: wp.lng, lat: wp.lat, t: wp.timestampMs });
        }
      }
      if (pts.length >= 2) {
        acc.ingestPolyline(pts, runMode, defaultSubtypeForMode(runMode));
      }
    }
  }

  const result = acc.finalize();
  return useMemoCache ? saveMemo(cacheKey, result) : result;
}

/**
 * Zero-overhead binary-archive arterial network aggregator over `.chronomap` archives,
 * memoized by `(datasetKey, timeframe, modeFilter)`.
 */
export function buildCityVeinsFromBinaryArchive(
  archive: ChronoMapBinaryArchive,
  options?: CityVeinsBuildOptions,
  useMemoCache = true
): CityVeinsNetworkResult {
  const opts = resolveOptions(options);
  const cacheKey = getCityVeinsCacheKey(
    opts.datasetKey,
    opts.timeframe,
    opts.modeFilter,
    opts.dateRange
  );
  if (useMemoCache) {
    const cached = networkMemoCache.get(cacheKey);
    if (cached) return cached;
  }

  const acc = new CityVeinsAccumulator(opts);

  for (let dIdx = 0; dIdx < archive.toc.length; dIdx++) {
    const tocEntry = archive.toc[dIdx];
    const includeDay = acc.registerYear(tocEntry.dateKey);
    if (!includeDay) continue;

    const day = archive.decodeDaySlice(tocEntry);
    if (!day) continue;

    for (let v = 0; v < day.stops.length; v++) {
      acc.ingestVisit(day.stops[v]);
    }

    if (day.sampleCount < 2) continue;

    // Map segments by time range for accurate subtype attribution (SUBWAY/TRAM/BUS)
    const activitySegs = day.segments.filter(
      (s) => s.kind === 'ACTIVITY' && s.mode !== 'STILL' && s.mode !== 'FLYING'
    );

    const resolveSubtypeAtTime = (
      tsMs: number,
      fallbackMode: TransportMode
    ): ActivitySubtype => {
      for (let s = 0; s < activitySegs.length; s++) {
        const seg = activitySegs[s];
        if (tsMs >= seg.startTimeMs && tsMs <= seg.endTimeMs && seg.subtype) {
          return seg.subtype;
        }
      }
      return defaultSubtypeForMode(fallbackMode);
    };

    let runMode: TransportMode = MODE_INDEX_TO_MODE[day.modeIds[0]] ?? 'STILL';
    let pts: PolyPoint[] = [
      {
        lng: day.lngs[0],
        lat: day.lats[0],
        t: day.dayStartMs + day.timestampsOffsetSec[0] * 1000,
      },
    ];

    for (let i = 1; i < day.sampleCount; i++) {
      const m = MODE_INDEX_TO_MODE[day.modeIds[i]] ?? 'STILL';
      const t = day.dayStartMs + day.timestampsOffsetSec[i] * 1000;
      if (m !== runMode) {
        if (pts.length >= 2) {
          const midT = pts[Math.floor(pts.length * 0.5)].t;
          acc.ingestPolyline(pts, runMode, resolveSubtypeAtTime(midT, runMode));
        }
        runMode = m;
        pts = [{ lng: day.lngs[i], lat: day.lats[i], t }];
      } else {
        pts.push({ lng: day.lngs[i], lat: day.lats[i], t });
      }
    }

    if (pts.length >= 2) {
      const midT = pts[Math.floor(pts.length * 0.5)].t;
      acc.ingestPolyline(pts, runMode, resolveSubtypeAtTime(midT, runMode));
    }
  }

  const result = acc.finalize();
  return useMemoCache ? saveMemo(cacheKey, result) : result;
}
