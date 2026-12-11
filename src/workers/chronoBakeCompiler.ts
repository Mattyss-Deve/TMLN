/// <reference lib="webworker" />
import type {
  ActivitySubtype,
  ChronoBakeCompileSummary,
  ChronoBakeProgress,
  ChronoBakeStageNumber,
  LifetimeStats,
  ModeBreakdownItem,
  PlaceIntelligence,
  PlaceRoleBadge,
  PlaceVisit,
  PrebakedBinaryDwellRange,
  SubwayPortalRecord,
  TimelineSchemaFormat,
  TopLocationItem,
  TransportMode,
  Trip,
  TripSegment,
  TripSummary,
  Waypoint,
} from '../types/timeline';
import {
  ChronoMapBinaryArchive,
  MODE_TO_MODE_INDEX,
  type ChronoMapArchiveGlobalMeta,
  type ChronoMapDayPayloadInput,
  type ChronoMapGlobalPlaceEntry,
} from '../utils/chronomapFormat';
import { formatDateKeyLabel } from '../utils/format';
import {
  clamp,
  computeBearing,
  computeBounds,
  haversineMeters,
  isValidCoordinate,
  lerp,
} from '../utils/geo';
import { APP_VERSION } from '../utils/settings';
import { saveChronoMapArchiveToIndexedDB } from '../utils/storage';
import {
  extractZipEntryText,
  readZipCentralDirectory,
} from '../utils/streamingZip';
import {
  computePolylineOverlapRatio,
  CORRIDOR_ANCHOR_RADIUS_M,
  CORRIDOR_MIN_DISTANCE_M,
  CORRIDOR_MIN_OVERLAP_RATIO,
  CORRIDOR_POINT_MATCH_RADIUS_M,
} from './corridorMatcher';
import {
  classifyActivitySubtype,
  detectTimelineSchema,
  parseGeoString,
  parseTimelineJson,
  simplifyPolylineRdp,
} from './timelineParser';

// Stage 2 constants
const DENSITY_CLUSTER_RADIUS_M = 12;
const MAX_GROUND_SPEED_KMH = 350;
const MAX_FLIGHT_SPEED_KMH = 1150;

// Stage 4 constants (aligned with animationController.ts)
const TARGET_ARC_STEP_M = 5;
const MAX_SPLINE_VERTICES_BUDGET = 4000;
const MAX_ANGULAR_VELOCITY_DEG_PER_SEC = 150;
const SMART_DWELL_THRESHOLD_MS = 120_000;
const SMART_DWELL_PLAYBACK_MS = 1_200;
const SMART_TURN_THRESHOLD_DEG = 35;
const SMART_TURN_SPEED_FACTOR = 0.65;
const SMART_STRAIGHT_MAX_CURVATURE_DEG = 12;
const SMART_STRAIGHT_MIN_SPEED_KMH = 35;

// Stage 5 constants
const PLACE_CLUSTER_RADIUS_M = 60;
const PLACE_GRID_DEG = 0.0006;
const TRANSFER_MAX_DWELL_MS = 5 * 60_000;
const OVERNIGHT_MIN_DWELL_MS = 3 * 60 * 60_000;
const CORRIDOR_ANCHOR_GRID_DEG = 0.0032; // ~355m latitude cell

const STAGE_LABELS: Record<ChronoBakeStageNumber, string> = {
  1: '1/6 Ingesting',
  2: '2/6 Kalman Denoising',
  3: '3/6 Transit Reconstruction',
  4: '4/6 Arc-Length & Physics Baking',
  5: '5/6 Place & Ghost Indexing',
  6: '6/6 Binary Packing',
};

const SUBTYPE_LABELS: Record<ActivitySubtype, string> = {
  SUBWAY: 'Subway',
  TRAM: 'Tram',
  BUS: 'Bus',
  TRAIN: 'Train',
  WALKING: 'Walk',
  RUNNING: 'Run',
  DRIVING: 'Driving',
  CYCLING: 'Cycling',
  FLYING: 'Flight',
  STILL: 'Stationary',
};

export type ChronoBakeProgressCallback = (progress: ChronoBakeProgress) => void;

export interface ChronoBakeCompileOptions {
  fileName?: string;
  rawBytes?: number;
  persistToIndexedDB?: boolean;
  onProgress?: ChronoBakeProgressCallback;
}

export interface ChronoBakeOutput {
  buffer: ArrayBuffer;
  summary: ChronoBakeCompileSummary;
}

interface RawSignalPoint {
  lat: number;
  lng: number;
  timestampMs: number;
  accuracyMeters: number;
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

function parseTimestampMsQuick(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n < 1e12 ? n * 1000 : n;
    }
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function extractRawSignalPoints(rawObj: Record<string, unknown>): RawSignalPoint[] {
  const signals = rawObj.rawSignals;
  if (!Array.isArray(signals) || signals.length === 0) return [];
  const out: RawSignalPoint[] = [];

  for (let i = 0; i < signals.length; i++) {
    const sig = signals[i];
    if (!sig || typeof sig !== 'object') continue;
    const rec = sig as Record<string, unknown>;
    const pos =
      rec.position && typeof rec.position === 'object'
        ? (rec.position as Record<string, unknown>)
        : null;
    if (!pos) continue;

    const accuracy =
      typeof pos.accuracyMeters === 'number' && Number.isFinite(pos.accuracyMeters)
        ? pos.accuracyMeters
        : 25;
    if (accuracy > 120) continue;

    const coord =
      parseGeoString(pos.LatLng ?? pos.latLng ?? pos.point) ??
      (typeof pos.latitude === 'number' && typeof pos.longitude === 'number'
        ? { lat: pos.latitude, lng: pos.longitude }
        : typeof pos.latitudeE7 === 'number' && typeof pos.longitudeE7 === 'number'
          ? { lat: pos.latitudeE7 / 1e7, lng: pos.longitudeE7 / 1e7 }
          : null);
    if (!coord || !isValidCoordinate(coord.lat, coord.lng)) continue;

    const ts = parseTimestampMsQuick(pos.timestamp ?? pos.timestampMs ?? rec.timestamp);
    if (ts === null) continue;

    out.push({
      lat: coord.lat,
      lng: coord.lng,
      timestampMs: ts,
      accuracyMeters: accuracy,
    });
  }

  out.sort((a, b) => a.timestampMs - b.timestampMs);
  return out;
}

function lowerBoundRawSignals(pts: RawSignalPoint[], targetMs: number): number {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pts[mid].timestampMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function enrichDayTripsWithRawSignals(
  dayTrips: Trip[],
  rawSignals: RawSignalPoint[]
): void {
  if (rawSignals.length === 0 || dayTrips.length === 0) return;

  for (const day of dayTrips) {
    let modified = false;
    const extraWaypoints: Waypoint[] = [];

    for (const seg of day.segments) {
      if (seg.kind !== 'ACTIVITY' || seg.mode === 'STILL') continue;
      const existingCount = seg.endWaypointIndex - seg.startWaypointIndex + 1;
      const durMin = seg.durationMs / 60_000;
      // Enrich sparse activities with high-accuracy rawSignals GPS points
      if (existingCount <= 4 || (durMin >= 4 && existingCount < durMin)) {
        const startIdx = lowerBoundRawSignals(rawSignals, seg.startTimeMs + 1000);
        for (let i = startIdx; i < rawSignals.length; i++) {
          const rs = rawSignals[i];
          if (rs.timestampMs >= seg.endTimeMs - 1000) break;
          extraWaypoints.push({
            lat: rs.lat,
            lng: rs.lng,
            timestampMs: rs.timestampMs,
            mode: seg.mode,
            speedKmh: seg.avgSpeedKmh,
            bearing: 0,
            cumulativeDistanceM: 0,
          });
          modified = true;
        }
      }
    }

    if (modified && extraWaypoints.length > 0) {
      const merged = [...day.waypoints, ...extraWaypoints].sort(
        (a, b) => a.timestampMs - b.timestampMs
      );
      let cum = 0;
      for (let i = 0; i < merged.length; i++) {
        if (i > 0) {
          const d = haversineMeters(
            merged[i - 1].lat,
            merged[i - 1].lng,
            merged[i].lat,
            merged[i].lng
          );
          cum += d;
          merged[i - 1].bearing =
            d >= 0.5
              ? computeBearing(
                  merged[i - 1].lat,
                  merged[i - 1].lng,
                  merged[i].lat,
                  merged[i].lng
                )
              : merged[i - 1].bearing;
        }
        merged[i].cumulativeDistanceM = cum;
      }
      day.waypoints = merged;
    }
  }
}

function isTakeoutTimelineJsonName(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower.endsWith('.json')) return false;
  if (lower.includes('__macosx/') || lower.includes('.ds_store')) return false;
  // Skip Google Photos Takeout sidecars
  if (
    lower.endsWith('.supplemental-metadata.json') ||
    /\.(jpe?g|png|heic|webp|gif|mp4|mov|avi|mkv)\.json$/i.test(lower)
  ) {
    return false;
  }
  return true;
}

function mergeDayTripsByDateKey(allDays: Trip[]): Trip[] {
  const byDate = new Map<string, Trip[]>();
  for (const d of allDays) {
    const list = byDate.get(d.dateKey);
    if (list) list.push(d);
    else byDate.set(d.dateKey, [d]);
  }

  const merged: Trip[] = [];
  const sortedKeys = Array.from(byDate.keys()).sort((a, b) => a.localeCompare(b));

  for (const key of sortedKeys) {
    const group = byDate.get(key)!;
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }
    group.sort((a, b) => a.startTimeMs - b.startTimeMs);
    const waypoints = group
      .flatMap((g) => g.waypoints)
      .sort((a, b) => a.timestampMs - b.timestampMs);
    const segments = group
      .flatMap((g) => g.segments)
      .sort((a, b) => a.startTimeMs - b.startTimeMs);
    const visits = group
      .flatMap((g) => g.visits)
      .sort((a, b) => a.startTimeMs - b.startTimeMs);
    const modeSet = new Set<TransportMode>();
    for (const g of group) {
      for (const m of g.modes) modeSet.add(m);
    }

    let cum = 0;
    for (let i = 0; i < waypoints.length; i++) {
      if (i > 0) {
        cum += haversineMeters(
          waypoints[i - 1].lat,
          waypoints[i - 1].lng,
          waypoints[i].lat,
          waypoints[i].lng
        );
      }
      waypoints[i].cumulativeDistanceM = cum;
    }

    const startTimeMs = waypoints[0]?.timestampMs ?? group[0].startTimeMs;
    const endTimeMs =
      waypoints[waypoints.length - 1]?.timestampMs ??
      group[group.length - 1].endTimeMs;

    merged.push({
      id: `day-${key}`,
      dateKey: key,
      title: group[0].title,
      startTimeMs,
      endTimeMs,
      durationMs: Math.max(1000, endTimeMs - startTimeMs),
      distanceM: cum,
      modes: Array.from(modeSet),
      waypoints,
      segments,
      visits,
      bounds: computeBounds(waypoints),
    });
  }

  return merged;
}

/**
 * Stage 1: Multi-Schema Streaming Ingestion.
 * Normalizes on-device Android/iOS Timeline JSON (`semanticSegments` + `rawSignals`),
 * legacy Takeout `timelineObjects`, `Records.json`, and multi-file `.zip` archives.
 */
export async function ingestTimelineInput(
  input: File | Blob | string | unknown,
  fileName: string,
  onStageProgress?: (fraction: number, detail: string) => void
): Promise<{
  dayTrips: Trip[];
  sourceSchema: TimelineSchemaFormat;
  totalInputRecords: number;
  initialFilteredSpikes: number;
  rawBytes: number;
}> {
  const allDays: Trip[] = [];
  let sourceSchema: TimelineSchemaFormat = 'UNKNOWN';
  let totalInputRecords = 0;
  let initialFilteredSpikes = 0;
  let rawBytes = 0;

  const parseJsonPayload = (raw: unknown) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const obj = raw as Record<string, unknown>;
    let schema = detectTimelineSchema(obj);

    // Support rawSignals-only On-Device exports by converting signals to locations
    if (schema === 'UNKNOWN' && Array.isArray(obj.rawSignals)) {
      const signals = extractRawSignalPoints(obj);
      if (signals.length > 0) {
        const synthetic = {
          locations: signals.map((s) => ({
            latitudeE7: Math.round(s.lat * 1e7),
            longitudeE7: Math.round(s.lng * 1e7),
            timestampMs: String(s.timestampMs),
          })),
        };
        const parsed = parseTimelineJson(synthetic);
        allDays.push(...parsed.dayTrips);
        sourceSchema = 'ON_DEVICE_TIMELINE';
        totalInputRecords += signals.length;
        initialFilteredSpikes += parsed.stats.filteredSpikes;
      }
      return;
    }

    if (schema === 'UNKNOWN') return;

    const parsed = parseTimelineJson(obj);
    if (schema === 'ON_DEVICE_TIMELINE' && Array.isArray(obj.rawSignals)) {
      const signals = extractRawSignalPoints(obj);
      enrichDayTripsWithRawSignals(parsed.dayTrips, signals);
    }

    allDays.push(...parsed.dayTrips);
    if (sourceSchema === 'UNKNOWN') {
      sourceSchema = schema;
    }
    totalInputRecords += parsed.stats.totalInputRecords;
    initialFilteredSpikes += parsed.stats.filteredSpikes;
  };

  if (typeof input === 'string') {
    rawBytes = new TextEncoder().encode(input).byteLength;
    onStageProgress?.(0.35, 'Decoding Timeline JSON...');
    const parsed = JSON.parse(input) as unknown;
    onStageProgress?.(0.75, 'Normalizing segments & signals...');
    parseJsonPayload(parsed);
  } else if (input instanceof Blob) {
    rawBytes = input.size;
    // Detect ZIP magic bytes (PK\x03\x04) or .zip extension
    const headBuf = await input.slice(0, Math.min(4, input.size)).arrayBuffer();
    const head = new Uint8Array(headBuf);
    const isZip =
      fileName.toLowerCase().endsWith('.zip') ||
      (head.length >= 4 &&
        head[0] === 0x50 &&
        head[1] === 0x4b &&
        head[2] === 0x03 &&
        head[3] === 0x04);

    if (isZip) {
      onStageProgress?.(0.1, 'Scanning ZIP Central Directory...');
      const entries = await readZipCentralDirectory(input);
      const jsonEntries = entries.filter(
        (e) => !e.isDirectory && isTakeoutTimelineJsonName(e.name)
      );
      if (jsonEntries.length === 0) {
        throw new Error(
          'No Google Timeline JSON files were found inside this .zip archive.'
        );
      }

      // Prioritize Timeline.json / Semantic Location History / Records.json
      jsonEntries.sort((a, b) => {
        const score = (n: string) => {
          const l = n.toLowerCase();
          if (l.endsWith('timeline.json')) return 0;
          if (l.includes('semantic location history')) return 1;
          if (l.endsWith('records.json')) return 2;
          return 3;
        };
        return score(a.name) - score(b.name);
      });

      for (let i = 0; i < jsonEntries.length; i++) {
        const entry = jsonEntries[i];
        onStageProgress?.(
          0.15 + (i / jsonEntries.length) * 0.8,
          `Streaming ${entry.name.split('/').pop() ?? entry.name} (${i + 1}/${jsonEntries.length})...`
        );
        try {
          const text = await extractZipEntryText(input, entry);
          const obj = JSON.parse(text) as unknown;
          parseJsonPayload(obj);
        } catch {
          // Ignore unrelated non-timeline JSON files inside a Takeout bundle
        }
      }
    } else {
      onStageProgress?.(0.25, `Reading ${fileName}...`);
      const text = await input.text();
      onStageProgress?.(0.65, 'Parsing Timeline JSON...');
      const obj = JSON.parse(text) as unknown;
      parseJsonPayload(obj);
    }
  } else {
    const serialized = JSON.stringify(input);
    rawBytes = new TextEncoder().encode(serialized).byteLength;
    onStageProgress?.(0.5, 'Normalizing Timeline object...');
    parseJsonPayload(input);
  }

  const mergedDays = mergeDayTripsByDateKey(allDays);
  if (mergedDays.length === 0) {
    throw new Error(
      'No valid Google Timeline days or segments were found in the selected file.'
    );
  }

  onStageProgress?.(1, `Ingested ${mergedDays.length} days`);
  return {
    dayTrips: mergedDays,
    sourceSchema,
    totalInputRecords,
    initialFilteredSpikes,
    rawBytes,
  };
}

/**
 * Stage 2: Velocity-Aware 2D Kalman Filter + Spatial Density Jitter Collapse.
 *
 * - Collapses indoor GPS starburst drift within `12m` clusters into rock-solid centroids.
 * - Applies a local tangent-plane constant-velocity 2D Kalman filter whose process
 *   and measurement covariances adapt to mode/velocity: tightening on walking/stationary
 *   segments while relaxing with a sharp-turn innovation gate on driving/transit
 *   segments so crisp `90°` corners and roundabouts survive intact.
 */
export function denoiseTrackKalmanAndDensity(
  waypoints: Waypoint[],
  clusterRadiusM = DENSITY_CLUSTER_RADIUS_M
): { waypoints: Waypoint[]; noisePointsRemoved: number } {
  const n = waypoints.length;
  if (n <= 2) {
    return { waypoints: waypoints.map((w) => ({ ...w })), noisePointsRemoved: 0 };
  }

  let noisePointsRemoved = 0;

  // Phase 2A: Impossible GPS teleportation spike filter
  const spikeFree: Waypoint[] = [waypoints[0]];
  for (let i = 1; i < n; i++) {
    const prev = spikeFree[spikeFree.length - 1];
    const curr = waypoints[i];
    const dtSec = Math.max(0.5, (curr.timestampMs - prev.timestampMs) / 1000);
    const distM = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
    const speedKmh = (distM / dtSec) * 3.6;
    const maxKmh =
      curr.mode === 'FLYING' || prev.mode === 'FLYING'
        ? MAX_FLIGHT_SPEED_KMH
        : MAX_GROUND_SPEED_KMH;

    // Reject single-point spike that jumps away and snaps back
    if (speedKmh > maxKmh && i + 1 < n) {
      const next = waypoints[i + 1];
      const dPrevNext = haversineMeters(prev.lat, prev.lng, next.lat, next.lng);
      const dtSkip = Math.max(0.5, (next.timestampMs - prev.timestampMs) / 1000);
      if ((dPrevNext / dtSkip) * 3.6 <= maxKmh) {
        noisePointsRemoved++;
        continue;
      }
    }
    spikeFree.push(curr);
  }

  // Phase 2B: Spatial Density Jitter Collapse (12m indoor GPS starburst clusters)
  const densityCleaned: Waypoint[] = [];
  let i = 0;
  while (i < spikeFree.length) {
    const start = spikeFree[i];
    let j = i;
    let sumLat = start.lat;
    let sumLng = start.lng;
    let count = 1;

    while (j + 1 < spikeFree.length) {
      const next = spikeFree[j + 1];
      if (next.mode !== start.mode) break;
      const dAnchor = haversineMeters(start.lat, start.lng, next.lat, next.lng);
      if (dAnchor > clusterRadiusM) break;
      const cLat = sumLat / count;
      const cLng = sumLng / count;
      if (haversineMeters(cLat, cLng, next.lat, next.lng) > clusterRadiusM) {
        break;
      }
      j++;
      sumLat += next.lat;
      sumLng += next.lng;
      count++;
    }

    const end = spikeFree[j];
    const dwellMs = Math.max(0, end.timestampMs - start.timestampMs);
    const netDispM = haversineMeters(start.lat, start.lng, end.lat, end.lng);
    const avgSpeedKmh = dwellMs > 0 ? (netDispM / 1000) / (dwellMs / 3_600_000) : 0;

    // Detect starburst oscillation: total path length inside 12m >> net displacement
    let clusterPathM = 0;
    for (let k = i; k < j; k++) {
      clusterPathM += haversineMeters(
        spikeFree[k].lat,
        spikeFree[k].lng,
        spikeFree[k + 1].lat,
        spikeFree[k + 1].lng
      );
    }
    const isStarburstOscillation =
      count >= 3 && clusterPathM > Math.max(6, netDispM * 1.45);

    const shouldCollapse =
      count >= 2 &&
      (start.mode === 'STILL' ||
        isStarburstOscillation ||
        (count >= 3 &&
          (netDispM < clusterRadiusM * 0.75 ||
            avgSpeedKmh < 2.2 ||
            dwellMs >= 18_000)) ||
        (count === 2 && netDispM < 1.5 && dwellMs >= 15_000));

    if (shouldCollapse) {
      // Robust centroid (median-trimmed average inside cluster)
      const cLat = sumLat / count;
      const cLng = sumLng / count;
      const stableBearing =
        densityCleaned.length > 0
          ? densityCleaned[densityCleaned.length - 1].bearing
          : start.bearing;
      const totalStatMs = Math.max(
        dwellMs,
        start.stationaryDurationMs ?? 0,
        end.stationaryDurationMs ?? 0
      );

      densityCleaned.push({
        ...start,
        lat: cLat,
        lng: cLng,
        speedKmh: 0,
        bearing: stableBearing,
        stationaryDurationMs: totalStatMs,
      });
      let emitted = 1;
      if (end.timestampMs > start.timestampMs) {
        densityCleaned.push({
          ...end,
          lat: cLat,
          lng: cLng,
          speedKmh: 0,
          bearing: stableBearing,
          stationaryDurationMs: totalStatMs,
        });
        emitted = 2;
      }
      noisePointsRemoved += Math.max(0, count - emitted);
      i = j + 1;
      continue;
    }

    densityCleaned.push({ ...start });
    i++;
  }

  // Phase 2C: Velocity-Aware 2D Kalman Filter in local tangent-plane meters
  const m = densityCleaned.length;
  if (m <= 2) {
    return { waypoints: densityCleaned, noisePointsRemoved };
  }

  const out: Waypoint[] = densityCleaned.map((w) => ({ ...w }));
  const refLat = out[0].lat;
  const refLng = out[0].lng;
  const mPerDegLat = 111_320;
  const mPerDegLng = 111_320 * Math.max(0.08, Math.cos((refLat * Math.PI) / 180));

  let runStart = 0;
  while (runStart < m) {
    const mode = out[runStart].mode;
    let runEnd = runStart;
    while (runEnd + 1 < m && out[runEnd + 1].mode === mode) {
      runEnd++;
    }

    const runLen = runEnd - runStart + 1;
    if (mode !== 'STILL' && mode !== 'FLYING' && runLen >= 3) {
      // Initialize 2D constant-velocity Kalman state at runStart
      let x = (out[runStart].lng - refLng) * mPerDegLng;
      let y = (out[runStart].lat - refLat) * mPerDegLat;
      let vx = 0;
      let vy = 0;
      let pPos = 4.0;
      let pVel = 9.0;

      for (let k = runStart + 1; k < runEnd; k++) {
        const prevWp = densityCleaned[k - 1];
        const currWp = densityCleaned[k];
        const nextWp = densityCleaned[k + 1];

        const dt = clamp((currWp.timestampMs - prevWp.timestampMs) / 1000, 0.2, 60);
        const zx = (currWp.lng - refLng) * mPerDegLng;
        const zy = (currWp.lat - refLat) * mPerDegLat;

        // Compute local turn angle & leg distances to protect crisp 90° corners & roundabouts
        const legIn = haversineMeters(prevWp.lat, prevWp.lng, currWp.lat, currWp.lng);
        const legOut = haversineMeters(currWp.lat, currWp.lng, nextWp.lat, nextWp.lng);
        let turnDeg = 0;
        if (legIn >= 4 && legOut >= 4) {
          const bIn = computeBearing(prevWp.lat, prevWp.lng, currWp.lat, currWp.lng);
          const bOut = computeBearing(currWp.lat, currWp.lng, nextWp.lat, nextWp.lng);
          turnDeg = Math.abs(shortestAngleDiffDeg(bIn, bOut));
        }

        const instSpeedMps = legIn / Math.max(0.25, dt);
        const isSharpCorner = turnDeg >= 32 && legIn >= 10 && legOut >= 10;
        const isFastMode =
          mode === 'DRIVING' || mode === 'TRANSIT' || mode === 'CYCLING' || instSpeedMps >= 4.5;

        // Adaptive covariance: tight on walking/slow jitter, relaxed on fast transit & corners
        let qAccel: number;
        let rMeas: number;
        if (isSharpCorner) {
          qAccel = 80.0;
          rMeas = 0.6;
        } else if (isFastMode) {
          qAccel = 6.5;
          rMeas = 4.5;
        } else {
          // Walking / slow movement: stronger smoothing against canyon drift
          qAccel = 0.45;
          rMeas = 22.0;
        }

        // Predict step
        const xPred = x + vx * dt;
        const yPred = y + vy * dt;
        pPos = pPos + pVel * dt * dt + 0.25 * qAccel * dt * dt * dt;
        pVel = pVel + qAccel * dt;

        // Innovation & Kalman gain
        const innovX = zx - xPred;
        const innovY = zy - yPred;
        let gainPos = pPos / (pPos + rMeas);
        if (isSharpCorner) {
          gainPos = Math.max(gainPos, 0.96);
        }

        x = xPred + gainPos * innovX;
        y = yPred + gainPos * innovY;

        const gainVel = clamp((gainPos / dt) * 0.45, 0.05, 0.85);
        vx = vx + gainVel * innovX;
        vy = vy + gainVel * innovY;
        pPos = (1 - gainPos) * pPos;
        pVel = Math.max(0.2, (1 - gainVel * dt * 0.25) * pVel);

        // Preserve exact endpoint if stationary anchor inside run
        if (currWp.stationaryDurationMs && currWp.stationaryDurationMs > 0) {
          x = zx;
          y = zy;
          vx = 0;
          vy = 0;
        }

        out[k].lng = refLng + x / mPerDegLng;
        out[k].lat = refLat + y / mPerDegLat;
      }
    }

    runStart = runEnd + 1;
  }

  // Phase 2D: Light collinear pruning on long straight runs (keeps corners intact)
  const finalWps: Waypoint[] = [];
  let segStart = 0;
  while (segStart < out.length) {
    const mode = out[segStart].mode;
    let segEnd = segStart;
    while (segEnd + 1 < out.length && out[segEnd + 1].mode === mode) {
      segEnd++;
    }
    const slice = out.slice(segStart, segEnd + 1);
    if (mode !== 'STILL' && slice.length > 6) {
      const simplified = simplifyPolylineRdp(slice, mode === 'WALKING' ? 2.2 : 1.8);
      noisePointsRemoved += Math.max(0, slice.length - simplified.length);
      for (const p of simplified) finalWps.push(p);
    } else {
      for (const p of slice) finalWps.push(p);
    }
    segStart = segEnd + 1;
  }

  // Recompute clean cumulative distances & speeds
  let cum = 0;
  for (let k = 0; k < finalWps.length; k++) {
    if (k > 0) {
      const prev = finalWps[k - 1];
      const curr = finalWps[k];
      const d = haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
      cum += d;
      const dtH = Math.max(1000, curr.timestampMs - prev.timestampMs) / 3_600_000;
      if (curr.mode !== 'STILL' && d >= 0.5) {
        curr.speedKmh = clamp((d / 1000) / dtH, 0, MAX_FLIGHT_SPEED_KMH);
        prev.bearing = computeBearing(prev.lat, prev.lng, curr.lat, curr.lng);
      }
    }
    finalWps[k].cumulativeDistanceM = cum;
  }

  return { waypoints: finalWps, noisePointsRemoved };
}

/**
 * Evaluates a smooth C1 Cubic Hermite curve with realistic trapezoidal/S-curve
 * transit velocity profile between two sparse transit/subway/flight endpoints.
 */
function synthesizeHermiteTransitCurve(
  p0: Waypoint,
  p1: Waypoint,
  prevPoint: Waypoint | null,
  nextPoint: Waypoint | null,
  isSubwayOrRail: boolean
): Waypoint[] {
  const chordDistM = haversineMeters(p0.lat, p0.lng, p1.lat, p1.lng);
  const spanMs = Math.max(2000, p1.timestampMs - p0.timestampMs);
  const steps =
    p0.mode === 'FLYING'
      ? clamp(Math.round(chordDistM / 8000), 12, 48)
      : clamp(Math.round(chordDistM / 45), 6, 44);

  const dLat = p1.lat - p0.lat;
  const dLng = p1.lng - p0.lng;
  const chordDeg = Math.hypot(dLat, dLng);
  if (chordDeg < 1e-8) {
    return [p0, p1];
  }

  // Entry & exit tangents derived from neighboring segments when available,
  // else gentle transit corridor bow so subterranean/rail conduits read cleanly.
  let m0Lat = dLat;
  let m0Lng = dLng;
  if (prevPoint) {
    const inLat = p0.lat - prevPoint.lat;
    const inLng = p0.lng - prevPoint.lng;
    const inLen = Math.hypot(inLat, inLng);
    if (inLen > 1e-7) {
      const scale = chordDeg * 0.55;
      m0Lat = (inLat / inLen) * scale * 0.45 + dLat * 0.55;
      m0Lng = (inLng / inLen) * scale * 0.45 + dLng * 0.55;
    }
  } else if (isSubwayOrRail && chordDistM >= 250) {
    // Subtle 4% corridor arc tangent for realistic underground curve
    m0Lat = dLat - dLng * 0.14;
    m0Lng = dLng + dLat * 0.14;
  }

  let m1Lat = dLat;
  let m1Lng = dLng;
  if (nextPoint) {
    const outLat = nextPoint.lat - p1.lat;
    const outLng = nextPoint.lng - p1.lng;
    const outLen = Math.hypot(outLat, outLng);
    if (outLen > 1e-7) {
      const scale = chordDeg * 0.55;
      m1Lat = (outLat / outLen) * scale * 0.45 + dLat * 0.55;
      m1Lng = (outLng / outLen) * scale * 0.45 + dLng * 0.55;
    }
  } else if (isSubwayOrRail && chordDistM >= 250) {
    m1Lat = dLat + dLng * 0.14;
    m1Lng = dLng - dLat * 0.14;
  }

  // Realistic velocity profile: smooth ramp-up (0..0.18), cruise (0.18..0.82), ramp-down (0.82..1)
  // Using blended S-curve u(s) = 0.65*s + 0.35*(3s^2 - 2s^3) -> strictly monotonic with smooth start/stop
  const pts: Waypoint[] = [];
  let prevLat = p0.lat;
  let prevLng = p0.lng;
  let cumDist = p0.cumulativeDistanceM;

  for (let s = 0; s <= steps; s++) {
    const tNorm = s / steps;
    const u = 0.65 * tNorm + 0.35 * (3 * tNorm * tNorm - 2 * tNorm * tNorm * tNorm);
    const u2 = u * u;
    const u3 = u2 * u;

    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;

    const lat = h00 * p0.lat + h10 * m0Lat + h01 * p1.lat + h11 * m1Lat;
    const lng = h00 * p0.lng + h10 * m0Lng + h01 * p1.lng + h11 * m1Lng;
    const timestampMs = Math.round(lerp(p0.timestampMs, p1.timestampMs, tNorm));

    if (s > 0) {
      cumDist += haversineMeters(prevLat, prevLng, lat, lng);
    }

    // Derivative du/dtNorm gives realistic acceleration/cruise/deceleration speed factor
    const duDt = 0.65 + 0.35 * (6 * tNorm - 6 * tNorm * tNorm);
    const avgKmh = (chordDistM / 1000) / (spanMs / 3_600_000);
    const speedKmh = clamp(avgKmh * duDt, 2, MAX_FLIGHT_SPEED_KMH);

    pts.push({
      lat,
      lng,
      timestampMs,
      mode: p0.mode === 'STILL' ? p1.mode : p0.mode,
      speedKmh,
      bearing:
        s > 0
          ? computeBearing(prevLat, prevLng, lat, lng)
          : computeBearing(p0.lat, p0.lng, p1.lat, p1.lng),
      cumulativeDistanceM: cumDist,
    });

    prevLat = lat;
    prevLng = lng;
  }

  return pts;
}

/**
 * Stage 3: Transit Corridor & Subway Gap Reconstruction.
 * Detects sparse 2-point jumps (`IN_SUBWAY`, `IN_TRAIN`, `IN_BUS`, `TRAM`, `FLYING`),
 * synthesizes smooth C1 Hermite transition curves with realistic velocity profiles,
 * and records exact subway portal entry/exit coordinates.
 */
export function reconstructTransitAndSubwayGaps(day: Trip): {
  waypoints: Waypoint[];
  subwayPortals: SubwayPortalRecord[];
  gapsReconstructed: number;
} {
  const wps = day.waypoints;
  if (wps.length < 2) {
    return { waypoints: wps, subwayPortals: [], gapsReconstructed: 0 };
  }

  // Build quick lookup from time range -> segment subtype
  const transitSegments = day.segments.filter(
    (s) =>
      s.kind === 'ACTIVITY' &&
      (s.mode === 'TRANSIT' ||
        s.mode === 'FLYING' ||
        s.subtype === 'SUBWAY' ||
        s.subtype === 'TRAIN' ||
        s.subtype === 'BUS' ||
        s.subtype === 'TRAM' ||
        s.subtype === 'FLYING')
  );

  const findTransitSegAt = (tMid: number): TripSegment | null => {
    for (let i = 0; i < transitSegments.length; i++) {
      const s = transitSegments[i];
      if (tMid >= s.startTimeMs && tMid <= s.endTimeMs) return s;
    }
    return null;
  };

  const out: Waypoint[] = [wps[0]];
  let gapsReconstructed = 0;

  for (let i = 0; i + 1 < wps.length; i++) {
    const a = wps[i];
    const b = wps[i + 1];
    const distM = haversineMeters(a.lat, a.lng, b.lat, b.lng);
    const tMid = (a.timestampMs + b.timestampMs) * 0.5;
    const transitSeg = findTransitSegAt(tMid);

    const isTransitPair =
      transitSeg !== null ||
      a.mode === 'TRANSIT' ||
      b.mode === 'TRANSIT' ||
      a.mode === 'FLYING' ||
      b.mode === 'FLYING';

    const gapThresholdM =
      transitSeg?.subtype === 'SUBWAY' ? 80 : a.mode === 'FLYING' ? 2000 : 140;

    if (isTransitPair && distM >= gapThresholdM && b.timestampMs > a.timestampMs) {
      const prevPt = i > 0 ? wps[i - 1] : null;
      const nextPt = i + 2 < wps.length ? wps[i + 2] : null;
      const isRail =
        transitSeg?.subtype === 'SUBWAY' ||
        transitSeg?.subtype === 'TRAIN' ||
        transitSeg?.subtype === 'TRAM' ||
        a.mode === 'TRANSIT';

      const curve = synthesizeHermiteTransitCurve(a, b, prevPt, nextPt, isRail);
      // Skip curve[0] since `a` is already at the tail of `out`
      for (let k = 1; k < curve.length; k++) {
        out.push(curve[k]);
      }
      gapsReconstructed++;
    } else {
      out.push(b);
    }
  }

  // Recompute monotonic cumulative distance & clean bearings
  let cum = 0;
  for (let i = 0; i < out.length; i++) {
    if (i > 0) {
      const d = haversineMeters(out[i - 1].lat, out[i - 1].lng, out[i].lat, out[i].lng);
      cum += d;
      if (d >= 0.5) {
        out[i - 1].bearing = computeBearing(
          out[i - 1].lat,
          out[i - 1].lng,
          out[i].lat,
          out[i].lng
        );
      }
    }
    out[i].cumulativeDistanceM = cum;
  }

  // Extract exact Subway Portal entry/exit coordinates for v2.9.0 subterranean conduit mode
  const subwayPortals: SubwayPortalRecord[] = [];
  for (const seg of transitSegments) {
    if (seg.subtype !== 'SUBWAY') continue;
    let entryIdx = -1;
    let exitIdx = -1;
    for (let i = 0; i < out.length; i++) {
      const t = out[i].timestampMs;
      if (t >= seg.startTimeMs && entryIdx === -1) {
        entryIdx = i;
      }
      if (t <= seg.endTimeMs) {
        exitIdx = i;
      }
    }
    if (entryIdx >= 0 && exitIdx >= entryIdx) {
      subwayPortals.push({
        segmentId: seg.id,
        entryIndex: entryIdx,
        exitIndex: exitIdx,
        entryLat: out[entryIdx].lat,
        entryLng: out[entryIdx].lng,
        exitLat: out[exitIdx].lat,
        exitLng: out[exitIdx].lng,
      });
    }
  }

  return { waypoints: out, subwayPortals, gapsReconstructed };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Stage 4: Uniform `5m` Arc-Length Resampling & Physics LUT Baking.
 * Resamples cleaned day geometry into uniform `5m` steps (bounded cleanly at
 * 4,000 samples on mega-days) and bakes all typed arrays for zero-overhead 120Hz playback.
 */
export function bakeDayToBinaryPayload(
  day: Trip,
  cleanedWaypoints: Waypoint[],
  subwayPortals: SubwayPortalRecord[]
): ChronoMapDayPayloadInput {
  const wps = cleanedWaypoints.length > 0 ? cleanedWaypoints : day.waypoints;
  const n = wps.length;

  let totalMovingDistM = 0;
  for (let i = 0; i + 1 < n; i++) {
    if (wps[i].mode !== 'STILL') {
      totalMovingDistM += haversineMeters(
        wps[i].lat,
        wps[i].lng,
        wps[i + 1].lat,
        wps[i + 1].lng
      );
    }
  }

  const arcStepM =
    totalMovingDistM > TARGET_ARC_STEP_M * MAX_SPLINE_VERTICES_BUDGET
      ? totalMovingDistM / MAX_SPLINE_VERTICES_BUDGET
      : TARGET_ARC_STEP_M;

  const timesList: number[] = [];
  const latsList: number[] = [];
  const lngsList: number[] = [];
  const speedsList: number[] = [];
  const modeList: number[] = [];

  for (let i = 0; i < n; i++) {
    const w0 = wps[i];
    if (i === n - 1) {
      timesList.push(w0.timestampMs);
      latsList.push(w0.lat);
      lngsList.push(w0.lng);
      speedsList.push(w0.mode === 'STILL' ? 0 : w0.speedKmh);
      modeList.push(MODE_TO_MODE_INDEX[w0.mode]);
      break;
    }

    const w1 = wps[i + 1];
    const spanMs = Math.max(0, w1.timestampMs - w0.timestampMs);
    const segDistM = haversineMeters(w0.lat, w0.lng, w1.lat, w1.lng);
    const dLat = Math.abs(w1.lat - w0.lat);
    const dLng = Math.abs(w1.lng - w0.lng);

    if (segDistM < 0.25 || (w0.mode === 'STILL' && w1.mode === 'STILL')) {
      timesList.push(w0.timestampMs);
      latsList.push(w0.lat);
      lngsList.push(w0.lng);
      speedsList.push(0);
      modeList.push(MODE_TO_MODE_INDEX[w0.mode]);
      continue;
    }

    const spanMode = w0.mode === 'STILL' ? w1.mode : w0.mode;
    const spanStartSpeed = w0.mode === 'STILL' ? w1.speedKmh : w0.speedKmh;

    const canSpline =
      w0.mode === w1.mode &&
      spanMs > 0 &&
      spanMs <= 5 * 60_000 &&
      dLat < 0.15 &&
      dLng < 0.15 &&
      segDistM >= arcStepM * 0.6;

    const wPrev =
      canSpline &&
      i > 0 &&
      wps[i - 1].mode === w0.mode &&
      haversineMeters(wps[i - 1].lat, wps[i - 1].lng, w0.lat, w0.lng) >= 0.5
        ? wps[i - 1]
        : w0;
    const wNext =
      canSpline &&
      i + 2 < n &&
      wps[i + 2].mode === w1.mode &&
      haversineMeters(w1.lat, w1.lng, wps[i + 2].lat, wps[i + 2].lng) >= 0.5
        ? wps[i + 2]
        : w1;

    const padLat = Math.max(0.00008, dLat * 0.25);
    const padLng = Math.max(0.00008, dLng * 0.25);
    const minLat = Math.min(w0.lat, w1.lat) - padLat;
    const maxLat = Math.max(w0.lat, w1.lat) + padLat;
    const minLng = Math.min(w0.lng, w1.lng) - padLng;
    const maxLng = Math.max(w0.lng, w1.lng) + padLng;

    const desiredSteps = Math.max(1, Math.round(segDistM / arcStepM));
    const fineSamples = canSpline ? clamp(desiredSteps * 2, 4, 48) : 1;

    const fineLats = new Float64Array(fineSamples + 1);
    const fineLngs = new Float64Array(fineSamples + 1);
    const fineArc = new Float64Array(fineSamples + 1);
    fineLats[0] = w0.lat;
    fineLngs[0] = w0.lng;
    fineArc[0] = 0;

    for (let f = 1; f <= fineSamples; f++) {
      const t = f / fineSamples;
      const lat =
        canSpline && f < fineSamples
          ? clamp(catmullRom(wPrev.lat, w0.lat, w1.lat, wNext.lat, t), minLat, maxLat)
          : lerp(w0.lat, w1.lat, t);
      const lng =
        canSpline && f < fineSamples
          ? clamp(catmullRom(wPrev.lng, w0.lng, w1.lng, wNext.lng, t), minLng, maxLng)
          : lerp(w0.lng, w1.lng, t);
      fineLats[f] = lat;
      fineLngs[f] = lng;
      fineArc[f] =
        fineArc[f - 1] +
        haversineMeters(fineLats[f - 1], fineLngs[f - 1], lat, lng);
    }

    const totalCurveLen = fineArc[fineSamples];
    const uniformSteps = Math.max(1, Math.round(totalCurveLen / arcStepM));
    let fineCursor = 0;

    for (let s = 0; s < uniformSteps; s++) {
      const frac = s / uniformSteps;
      const targetS = frac * totalCurveLen;
      while (fineCursor + 1 < fineSamples && fineArc[fineCursor + 1] < targetS) {
        fineCursor++;
      }

      let lat: number;
      let lng: number;
      if (s === 0 || totalCurveLen <= 1e-6) {
        lat = w0.lat;
        lng = w0.lng;
      } else {
        const arcSpan = fineArc[fineCursor + 1] - fineArc[fineCursor];
        const alpha =
          arcSpan > 1e-6 ? clamp((targetS - fineArc[fineCursor]) / arcSpan, 0, 1) : 0;
        lat = lerp(fineLats[fineCursor], fineLats[fineCursor + 1], alpha);
        lng = lerp(fineLngs[fineCursor], fineLngs[fineCursor + 1], alpha);
      }

      timesList.push(lerp(w0.timestampMs, w1.timestampMs, frac));
      latsList.push(lat);
      lngsList.push(lng);
      speedsList.push(lerp(spanStartSpeed, w1.speedKmh, frac));
      modeList.push(MODE_TO_MODE_INDEX[spanMode]);
    }
  }

  const count = timesList.length;
  const dayStartMs = count > 0 ? timesList[0] : day.startTimeMs;
  const dayEndMs = count > 0 ? timesList[count - 1] : day.endTimeMs;

  const lats = new Float64Array(latsList);
  const lngs = new Float64Array(lngsList);
  const cumDist = new Float32Array(count);
  const timestampsOffsetSec = new Float32Array(count);
  const dampedBearing = new Float32Array(count);
  const signedCurvature = new Float32Array(count);
  const speedsKmh = new Float32Array(speedsList);
  const modeIds = new Uint8Array(modeList);

  // Monotonic cumDist & timestampsOffsetSec
  let accDist = 0;
  for (let i = 0; i < count; i++) {
    if (i > 0) {
      accDist += haversineMeters(lats[i - 1], lngs[i - 1], lats[i], lngs[i]);
    }
    cumDist[i] = accDist;
    const sec = Math.max(0, (timesList[i] - dayStartMs) / 1000);
    timestampsOffsetSec[i] =
      i > 0 && sec < timestampsOffsetSec[i - 1] ? timestampsOffsetSec[i - 1] : sec;
  }

  // Angular-velocity-clamped tangent bearings
  let lastBearing = 0;
  let hasInitialBearing = false;
  for (let i = 0; i < count; i++) {
    if (modeIds[i] === MODE_TO_MODE_INDEX.STILL) {
      dampedBearing[i] = lastBearing;
      continue;
    }
    let rawB = lastBearing;
    if (i + 1 < count) {
      const d = haversineMeters(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
      if (d >= 0.5) {
        rawB = computeBearing(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
      }
    }
    if (!hasInitialBearing) {
      dampedBearing[i] = rawB;
      lastBearing = rawB;
      hasInitialBearing = true;
    } else {
      const dtSec = Math.max(
        0.05,
        i > 0 ? timestampsOffsetSec[i] - timestampsOffsetSec[i - 1] : 0.5
      );
      const maxDelta = MAX_ANGULAR_VELOCITY_DEG_PER_SEC * Math.min(2.0, dtSec);
      const diff = shortestAngleDiffDeg(lastBearing, rawB);
      const clampedStep = clamp(diff, -maxDelta, maxDelta);
      const nextB = (lastBearing + clampedStep + 360) % 360;
      dampedBearing[i] = nextB;
      lastBearing = nextB;
    }
  }

  // Signed curvature (-180..+180 deg) for 3D craft banking & Smart Pacing
  for (let i = 1; i + 1 < count; i++) {
    if (modeIds[i] === MODE_TO_MODE_INDEX.STILL) {
      signedCurvature[i] = 0;
      continue;
    }
    let p = i - 1;
    while (
      p > 0 &&
      modeIds[p] === modeIds[i] &&
      haversineMeters(lats[p], lngs[p], lats[i], lngs[i]) < 12
    ) {
      p--;
    }
    let q = i + 1;
    while (
      q + 1 < count &&
      modeIds[q] === modeIds[i] &&
      haversineMeters(lats[i], lngs[i], lats[q], lngs[q]) < 12
    ) {
      q++;
    }
    const dIn = haversineMeters(lats[p], lngs[p], lats[i], lngs[i]);
    const dOut = haversineMeters(lats[i], lngs[i], lats[q], lngs[q]);
    if (dIn >= 1 && dOut >= 1) {
      const bIn = computeBearing(lats[p], lngs[p], lats[i], lngs[i]);
      const bOut = computeBearing(lats[i], lngs[i], lats[q], lngs[q]);
      signedCurvature[i] = shortestAngleDiffDeg(bIn, bOut);
    }
  }

  // Monotonic Smart-Pace logarithmic time-warp LUT & stationary dwell ranges
  const dwellRanges: PrebakedBinaryDwellRange[] = [];
  const dwellTotalMs = new Float64Array(count);
  let smartLongDwellCount = 0;
  let idx = 0;
  while (idx + 1 < count) {
    const isStaticStep = (k: number) =>
      haversineMeters(lats[k], lngs[k], lats[k + 1], lngs[k + 1]) < 1.0;

    if (isStaticStep(idx)) {
      const runStart = idx;
      while (idx + 1 < count && isStaticStep(idx)) {
        idx++;
      }
      const runDurationMs = Math.max(0, timesList[idx] - timesList[runStart]);
      if (runDurationMs > SMART_DWELL_THRESHOLD_MS) {
        smartLongDwellCount++;
        dwellRanges.push({
          startIdx: runStart,
          endIdx: idx,
          durationMs: runDurationMs,
        });
        for (let k = runStart; k < idx; k++) {
          dwellTotalMs[k] = runDurationMs;
        }
      }
    } else {
      idx++;
    }
  }

  const smartPaceLut = new Float32Array(count);
  let smartTotalActiveWeightedMs = 0;
  if (count > 0) {
    smartPaceLut[0] = 0;
    for (let i = 0; i + 1 < count; i++) {
      const dtMs = Math.max(0, timesList[i + 1] - timesList[i]);
      let stepVirtualMs: number;
      if (dwellTotalMs[i] > SMART_DWELL_THRESHOLD_MS) {
        stepVirtualMs = (dtMs / dwellTotalMs[i]) * SMART_DWELL_PLAYBACK_MS;
      } else {
        const absCurv = Math.abs(signedCurvature[i]);
        let paceFactor = 1;
        if (absCurv > SMART_TURN_THRESHOLD_DEG) {
          paceFactor = SMART_TURN_SPEED_FACTOR;
        } else if (
          absCurv < SMART_STRAIGHT_MAX_CURVATURE_DEG &&
          speedsKmh[i] >= SMART_STRAIGHT_MIN_SPEED_KMH
        ) {
          const boost = Math.min(0.45, 0.18 * Math.log2(speedsKmh[i] / 25));
          paceFactor = 1 + Math.max(0.08, boost);
        }
        stepVirtualMs = dtMs / Math.max(0.25, paceFactor);
        smartTotalActiveWeightedMs += stepVirtualMs;
      }
      const nextSec = smartPaceLut[i] + stepVirtualMs / 1000;
      smartPaceLut[i + 1] = nextSec < smartPaceLut[i] ? smartPaceLut[i] : nextSec;
    }
  }

  // Remap segment indices & subway portal indices to uniform resampled sample indices
  const findSampleIndexAtMs = (targetMs: number): number => {
    if (count === 0) return 0;
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (timesList[mid] <= targetMs) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  const remappedSegments: TripSegment[] = day.segments.map((seg) => ({
    ...seg,
    startWaypointIndex: findSampleIndexAtMs(seg.startTimeMs),
    endWaypointIndex: findSampleIndexAtMs(seg.endTimeMs),
  }));

  const remappedPortals: SubwayPortalRecord[] = subwayPortals.map((portal) => {
    const matchingSeg = remappedSegments.find((s) => s.id === portal.segmentId);
    const entryIndex = matchingSeg
      ? matchingSeg.startWaypointIndex
      : clamp(portal.entryIndex, 0, Math.max(0, count - 1));
    const exitIndex = matchingSeg
      ? matchingSeg.endWaypointIndex
      : clamp(portal.exitIndex, entryIndex, Math.max(0, count - 1));
    return {
      ...portal,
      entryIndex,
      exitIndex,
      entryLat: count > 0 ? lats[entryIndex] : portal.entryLat,
      entryLng: count > 0 ? lngs[entryIndex] : portal.entryLng,
      exitLat: count > 0 ? lats[exitIndex] : portal.exitLat,
      exitLng: count > 0 ? lngs[exitIndex] : portal.exitLng,
    };
  });

  // Dominant transport mode by active distance
  const modeDist = new Map<TransportMode, number>();
  let activeDurationMs = 0;
  for (const seg of remappedSegments) {
    if (seg.kind === 'ACTIVITY' && seg.mode !== 'STILL') {
      activeDurationMs += seg.durationMs;
      modeDist.set(seg.mode, (modeDist.get(seg.mode) ?? 0) + seg.distanceM);
    }
  }
  let dominantMode: TransportMode = day.modes[0] ?? 'STILL';
  let maxModeDist = -1;
  for (const [m, dist] of modeDist) {
    if (dist > maxModeDist) {
      maxModeDist = dist;
      dominantMode = m;
    }
  }

  const totalDistanceM = count > 0 ? cumDist[count - 1] : day.distanceM;
  const activeDurationS =
    activeDurationMs > 0
      ? activeDurationMs / 1000
      : Math.max(1, (dayEndMs - dayStartMs) / 1000);

  return {
    dateKey: day.dateKey,
    dayStartMs,
    dayEndMs,
    title: day.title,
    totalDistanceM,
    activeDurationS,
    dominantMode,
    modes: day.modes,
    bounds: day.bounds,
    arcStepM,
    smartTotalActiveWeightedMs,
    smartLongDwellCount,
    lngs,
    lats,
    cumDist,
    timestampsOffsetSec,
    dampedBearing,
    signedCurvature,
    speedsKmh,
    modeIds,
    smartPaceLut,
    stops: day.visits.map((v) => ({ ...v })),
    segments: remappedSegments,
    subwayPortals: remappedPortals,
    corridorNeighborDayKeys: [],
    dwellRanges,
  };
}

function isVisitOvernight(startTimeMs: number, endTimeMs: number): boolean {
  const dwellMs = Math.max(0, endTimeMs - startTimeMs);
  if (dwellMs < OVERNIGHT_MIN_DWELL_MS) return false;
  const startDate = new Date(startTimeMs);
  const endDate = new Date(endTimeMs);
  const startHour = startDate.getHours();
  const endHour = endDate.getHours();
  const crossesMidnight =
    startDate.getFullYear() !== endDate.getFullYear() ||
    startDate.getMonth() !== endDate.getMonth() ||
    startDate.getDate() !== endDate.getDate();
  if (crossesMidnight && (startHour >= 18 || endHour <= 10)) return true;
  if (startHour >= 21 || startHour <= 4) return true;
  if (endHour <= 8 && dwellMs >= 4 * 60 * 60_000) return true;
  return false;
}

function isVisitWeekdayHub(startTimeMs: number, endTimeMs: number): boolean {
  const dwellMs = Math.max(0, endTimeMs - startTimeMs);
  if (dwellMs < 20 * 60_000) return false;
  const startDate = new Date(startTimeMs);
  const dow = startDate.getDay();
  if (dow < 1 || dow > 5) return false;
  const midHour = new Date((startTimeMs + endTimeMs) * 0.5).getHours();
  return midHour >= 7 && midHour <= 19;
}

interface CorridorSignature {
  dayIndex: number;
  dateKey: string;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  points: Array<{ lat: number; lng: number }>;
}

function extractCorridorSignature(
  day: ChronoMapDayPayloadInput,
  dayIndex: number
): CorridorSignature | null {
  const n = day.lats.length;
  if (n < 2 || day.totalDistanceM < CORRIDOR_MIN_DISTANCE_M) return null;

  let startIdx = 0;
  let endIdx = n - 1;
  for (let i = 0; i < n - 1; i++) {
    if (
      day.modeIds[i] !== MODE_TO_MODE_INDEX.STILL ||
      haversineMeters(day.lats[i], day.lngs[i], day.lats[i + 1], day.lngs[i + 1]) > 15
    ) {
      startIdx = i;
      break;
    }
  }
  for (let i = n - 1; i > startIdx; i--) {
    if (
      day.modeIds[i] !== MODE_TO_MODE_INDEX.STILL ||
      haversineMeters(day.lats[i - 1], day.lngs[i - 1], day.lats[i], day.lngs[i]) > 15
    ) {
      endIdx = i;
      break;
    }
  }
  if (endIdx <= startIdx) return null;
  const spanDist = day.cumDist[endIdx] - day.cumDist[startIdx];
  if (spanDist < CORRIDOR_MIN_DISTANCE_M) return null;

  // Sample 32 evenly spaced spatial checkpoints for fast corridor overlap
  const sampleCount = 32;
  const points: Array<{ lat: number; lng: number }> = new Array(sampleCount);
  const startDist = day.cumDist[startIdx];
  let cursor = startIdx;

  for (let s = 0; s < sampleCount; s++) {
    const targetDist = startDist + (s / (sampleCount - 1)) * spanDist;
    while (cursor + 1 < endIdx && day.cumDist[cursor + 1] < targetDist) {
      cursor++;
    }
    const segD = day.cumDist[cursor + 1] - day.cumDist[cursor];
    const alpha = segD > 1e-5 ? clamp((targetDist - day.cumDist[cursor]) / segD, 0, 1) : 0;
    points[s] = {
      lat: lerp(day.lats[cursor], day.lats[cursor + 1], alpha),
      lng: lerp(day.lngs[cursor], day.lngs[cursor + 1], alpha),
    };
  }

  return {
    dayIndex,
    dateKey: day.dateKey,
    startLat: day.lats[startIdx],
    startLng: day.lngs[startIdx],
    endLat: day.lats[endIdx],
    endLng: day.lngs[endIdx],
    points,
  };
}

/**
 * Stage 5: Single-Pass `60m` Spatial Hash Place Intelligence & Cross-Year
 * `Chrono-Ghost` Recurring Corridor Neighbor Indexing.
 */
export function indexGlobalPlacesAndCorridors(days: ChronoMapDayPayloadInput[]): {
  globalPlaces: ChronoMapGlobalPlaceEntry[];
  corridorIndex: Record<string, string[]>;
  corridorLinksCount: number;
} {
  // 5A. Single-pass 60m spatial hash for global cross-year visit streaks & badges
  interface PlaceCluster {
    id: string;
    name: string;
    centroidLat: number;
    centroidLng: number;
    latSum: number;
    lngSum: number;
    totalVisits: number;
    totalDwellMs: number;
    overnightCount: number;
    overnightDwellMs: number;
    weekdayVisitCount: number;
    weekdayDays: Set<string>;
    explicitHome: boolean;
    explicitWork: boolean;
    roleBadge: PlaceRoleBadge | null;
  }

  const clusters: PlaceCluster[] = [];
  const placeGrid = new Map<string, PlaceCluster[]>();
  const visitToCluster = new Map<PlaceVisit, PlaceCluster>();

  const cellCoords = (lat: number, lng: number): [number, number] => [
    Math.floor(lat / PLACE_GRID_DEG),
    Math.floor(lng / PLACE_GRID_DEG),
  ];

  const findCluster = (lat: number, lng: number): PlaceCluster | null => {
    const [gx, gy] = cellCoords(lat, lng);
    let best: PlaceCluster | null = null;
    let bestDist = PLACE_CLUSTER_RADIUS_M;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = placeGrid.get(`${gx + dx}:${gy + dy}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const c = bucket[k];
          const d = haversineMeters(lat, lng, c.centroidLat, c.centroidLng);
          if (d <= bestDist) {
            bestDist = d;
            best = c;
          }
        }
      }
    }
    return best;
  };

  for (const day of days) {
    for (const v of day.stops) {
      let c = findCluster(v.lat, v.lng);
      if (!c) {
        c = {
          id: `place-${clusters.length}`,
          name: v.name || 'Stop',
          centroidLat: v.lat,
          centroidLng: v.lng,
          latSum: 0,
          lngSum: 0,
          totalVisits: 0,
          totalDwellMs: 0,
          overnightCount: 0,
          overnightDwellMs: 0,
          weekdayVisitCount: 0,
          weekdayDays: new Set<string>(),
          explicitHome: false,
          explicitWork: false,
          roleBadge: null,
        };
        clusters.push(c);
        const [gx, gy] = cellCoords(v.lat, v.lng);
        const key = `${gx}:${gy}`;
        const bucket = placeGrid.get(key);
        if (bucket) bucket.push(c);
        else placeGrid.set(key, [c]);
      }

      c.latSum += v.lat;
      c.lngSum += v.lng;
      c.totalVisits += 1;
      c.centroidLat = c.latSum / c.totalVisits;
      c.centroidLng = c.lngSum / c.totalVisits;
      c.totalDwellMs += v.dwellDurationMs;

      if (
        v.name &&
        v.name !== 'Stop' &&
        v.name !== 'Pinned Place' &&
        (c.name === 'Stop' || c.name === 'Pinned Place')
      ) {
        c.name = v.name;
      }

      const sem = (v.semanticType ?? '').trim().toUpperCase();
      if (sem === 'HOME' || sem === 'INFERRED_HOME' || v.name === 'Home') {
        c.explicitHome = true;
      }
      if (sem === 'WORK' || sem === 'INFERRED_WORK' || v.name === 'Work') {
        c.explicitWork = true;
      }
      if (isVisitOvernight(v.startTimeMs, v.endTimeMs)) {
        c.overnightCount += 1;
        c.overnightDwellMs += v.dwellDurationMs;
      }
      if (isVisitWeekdayHub(v.startTimeMs, v.endTimeMs)) {
        c.weekdayVisitCount += 1;
        c.weekdayDays.add(day.dateKey);
      }

      visitToCluster.set(v, c);
    }
  }

  let topOvernight: PlaceCluster | null = null;
  for (const c of clusters) {
    if (
      c.overnightCount > 0 &&
      (!topOvernight || c.overnightDwellMs > topOvernight.overnightDwellMs)
    ) {
      topOvernight = c;
    }
  }

  for (const c of clusters) {
    if (c.explicitHome || c === topOvernight || c.overnightCount >= 2) {
      c.roleBadge = 'HOME';
    } else if (
      c.explicitWork ||
      c.weekdayDays.size >= 2 ||
      c.weekdayVisitCount >= 3 ||
      (c.totalVisits >= 3 && c.totalDwellMs / c.totalVisits >= 30 * 60_000)
    ) {
      c.roleBadge = 'BASE';
    } else {
      c.roleBadge = null;
    }
  }

  for (const day of days) {
    for (const v of day.stops) {
      const c = visitToCluster.get(v);
      const isBriefHop = v.dwellDurationMs < TRANSFER_MAX_DWELL_MS;
      if (c) {
        const roleBadge: PlaceRoleBadge | null =
          isBriefHop && c.roleBadge !== 'HOME' && c.roleBadge !== 'BASE'
            ? 'TRANSFER'
            : c.roleBadge;
        const intel: PlaceIntelligence = {
          clusterId: c.id,
          totalVisits: c.totalVisits,
          totalDwellMs: c.totalDwellMs,
          overnightCount: c.overnightCount,
          weekdayVisitCount: c.weekdayVisitCount,
          roleBadge,
        };
        v.intelligence = intel;
      }
    }
  }

  const globalPlaces: ChronoMapGlobalPlaceEntry[] = clusters
    .sort((a, b) => b.totalVisits - a.totalVisits || b.totalDwellMs - a.totalDwellMs)
    .slice(0, 250)
    .map((c) => ({
      clusterId: c.id,
      name: c.name,
      lat: c.centroidLat,
      lng: c.centroidLng,
      visitCount: c.totalVisits,
      totalDwellMs: c.totalDwellMs,
      roleBadge: c.roleBadge,
    }));

  // 5B. Spatial anchor grid indexing for Chrono-Ghost recurring corridors
  const signatures: CorridorSignature[] = [];
  const startGrid = new Map<string, CorridorSignature[]>();

  for (let i = 0; i < days.length; i++) {
    const sig = extractCorridorSignature(days[i], i);
    if (!sig) continue;
    signatures.push(sig);
    const gx = Math.floor(sig.startLat / CORRIDOR_ANCHOR_GRID_DEG);
    const gy = Math.floor(sig.startLng / CORRIDOR_ANCHOR_GRID_DEG);
    const key = `${gx}:${gy}`;
    const list = startGrid.get(key);
    if (list) list.push(sig);
    else startGrid.set(key, [sig]);
  }

  const corridorIndex: Record<string, string[]> = {};
  let corridorLinksCount = 0;

  for (const sig of signatures) {
    const gx = Math.floor(sig.startLat / CORRIDOR_ANCHOR_GRID_DEG);
    const gy = Math.floor(sig.startLng / CORRIDOR_ANCHOR_GRID_DEG);
    const neighbors = new Set<string>();

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = startGrid.get(`${gx + dx}:${gy + dy}`);
        if (!bucket) continue;
        for (const cand of bucket) {
          if (cand.dateKey === sig.dateKey) continue;
          const dStart = haversineMeters(
            sig.startLat,
            sig.startLng,
            cand.startLat,
            cand.startLng
          );
          if (dStart > CORRIDOR_ANCHOR_RADIUS_M) continue;
          const dEnd = haversineMeters(
            sig.endLat,
            sig.endLng,
            cand.endLat,
            cand.endLng
          );
          if (dEnd > CORRIDOR_ANCHOR_RADIUS_M) continue;

          const overlap = computePolylineOverlapRatio(
            sig.points,
            cand.points,
            CORRIDOR_POINT_MATCH_RADIUS_M
          );
          if (overlap >= CORRIDOR_MIN_OVERLAP_RATIO) {
            neighbors.add(cand.dateKey);
          }
        }
      }
    }

    if (neighbors.size > 0) {
      const sortedNeighbors = Array.from(neighbors).sort((a, b) =>
        b.localeCompare(a)
      );
      days[sig.dayIndex].corridorNeighborDayKeys = sortedNeighbors;
      corridorIndex[sig.dateKey] = sortedNeighbors;
      corridorLinksCount += sortedNeighbors.length;
    }
  }

  return { globalPlaces, corridorIndex, corridorLinksCount };
}

function buildArchiveLifetimeAndSummaries(
  days: ChronoMapDayPayloadInput[],
  globalPlaces: ChronoMapGlobalPlaceEntry[]
): {
  daySummaries: TripSummary[];
  yearMonths: string[];
  lifetimeStats: LifetimeStats;
  totalSamples: number;
  totalVisits: number;
  totalDistanceM: number;
} {
  const modeMap = new Map<ActivitySubtype, ModeBreakdownItem>();
  const yearMonthSet = new Set<string>();
  const daySummaries: TripSummary[] = [];

  let totalDistanceM = 0;
  let totalDurationMs = 0;
  let totalVisits = 0;
  let totalSamples = 0;

  for (const d of days) {
    const durMs = Math.max(1000, d.dayEndMs - d.dayStartMs);
    totalDistanceM += d.totalDistanceM;
    totalDurationMs += durMs;
    totalVisits += d.stops.length;
    totalSamples += d.lats.length;
    yearMonthSet.add(d.dateKey.slice(0, 7));

    const visitNames: string[] = [];
    const seenNames = new Set<string>();
    for (const s of d.stops) {
      if (s.name && !seenNames.has(s.name)) {
        seenNames.add(s.name);
        visitNames.push(s.name);
      }
    }

    daySummaries.push({
      id: `day-${d.dateKey}`,
      viewMode: 'DAY',
      dateKey: d.dateKey,
      dateLabel: formatDateKeyLabel(d.dateKey),
      yearMonth: d.dateKey.slice(0, 7),
      title: d.title,
      startTimeMs: d.dayStartMs,
      endTimeMs: d.dayEndMs,
      durationMs: durMs,
      distanceM: d.totalDistanceM,
      totalDistanceKm: Math.round((d.totalDistanceM / 1000) * 100) / 100,
      modes: d.modes,
      segmentCount: d.segments.length,
      visitCount: d.stops.length,
      visitNames,
    });

    for (const seg of d.segments) {
      if (seg.kind !== 'ACTIVITY') continue;
      const subtype = seg.subtype ?? classifyActivitySubtype(undefined, seg.mode);
      const existing = modeMap.get(subtype);
      if (existing) {
        existing.distanceM += seg.distanceM;
        existing.durationMs += seg.durationMs;
        existing.segmentCount += 1;
      } else {
        modeMap.set(subtype, {
          subtype,
          label: SUBTYPE_LABELS[subtype],
          mode: seg.mode,
          distanceM: seg.distanceM,
          durationMs: seg.durationMs,
          segmentCount: 1,
        });
      }
    }
  }

  const topLocations: TopLocationItem[] = globalPlaces.slice(0, 10).map((p) => ({
    coordKey: `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`,
    name: p.name,
    lat: p.lat,
    lng: p.lng,
    visitCount: p.visitCount,
    totalDwellMs: p.totalDwellMs,
  }));

  return {
    daySummaries,
    yearMonths: Array.from(yearMonthSet).sort((a, b) => b.localeCompare(a)),
    lifetimeStats: {
      totalDistanceM,
      totalDurationMs,
      totalTrips: days.length,
      totalDays: days.length,
      totalVisits,
      modeBreakdown: Array.from(modeMap.values()).sort(
        (a, b) => b.distanceM - a.distanceM
      ),
      topLocations,
    },
    totalSamples,
    totalVisits,
    totalDistanceM,
  };
}

/**
 * Full 6-Stage ChronoBake Compiler Engine Pipeline.
 * Transforms raw Google Timeline `.json` / `.zip` exports into a compact,
 * delta-quantized `.chronomap` binary archive with pre-baked 120Hz physics LUTs.
 */
export async function compileTimelineToChronoMap(
  input: File | Blob | string | unknown,
  options: ChronoBakeCompileOptions = {}
): Promise<ChronoBakeOutput> {
  const startPerfMs = performance.now();
  const sourceFileName = options.fileName || 'Timeline.json';
  const outFileName = `${sourceFileName.replace(/\.(json|zip|chronomap)$/i, '') || 'Timeline'}.chronomap`;

  let rawBytes = options.rawBytes ?? 0;
  let noisePointsRemoved = 0;
  let gapsReconstructed = 0;
  let daysCompiled = 0;
  let totalDays = 0;

  const emit = (
    stage: ChronoBakeStageNumber,
    percent: number,
    detail: string,
    compiledBytes = 0
  ) => {
    options.onProgress?.({
      stage,
      stageLabel: STAGE_LABELS[stage],
      detail,
      percent: clamp(Math.round(percent), 0, 100),
      daysCompiled,
      totalDays,
      noisePointsRemoved,
      gapsReconstructed,
      rawBytes,
      compiledBytes,
    });
  };

  // Stage 1: Multi-Schema Streaming Ingestion (0% -> 22%)
  emit(1, 2, `Opening ${sourceFileName}...`);
  const ingested = await ingestTimelineInput(input, sourceFileName, (frac, detail) => {
    emit(1, 2 + frac * 20, detail);
  });
  rawBytes = Math.max(rawBytes, ingested.rawBytes);
  noisePointsRemoved += ingested.initialFilteredSpikes;
  totalDays = ingested.dayTrips.length;

  // Stage 2: Velocity-Aware 2D Kalman + Spatial Density Jitter Collapse (22% -> 44%)
  emit(2, 23, `Denoising ${totalDays} days with 2D Kalman + 12m cluster collapse...`);
  const denoisedWaypointsByDay: Waypoint[][] = new Array(totalDays);
  for (let i = 0; i < totalDays; i++) {
    const res = denoiseTrackKalmanAndDensity(ingested.dayTrips[i].waypoints);
    denoisedWaypointsByDay[i] = res.waypoints;
    noisePointsRemoved += res.noisePointsRemoved;
    if (i % 15 === 0 || i === totalDays - 1) {
      emit(
        2,
        23 + ((i + 1) / totalDays) * 21,
        `Kalman denoising day ${i + 1}/${totalDays}...`
      );
    }
  }

  // Stage 3: Transit Corridor & Subway Gap Reconstruction (44% -> 60%)
  emit(3, 45, 'Reconstructing subway & transit corridors with C1 Hermite splines...');
  const reconstructedWaypointsByDay: Waypoint[][] = new Array(totalDays);
  const subwayPortalsByDay: SubwayPortalRecord[][] = new Array(totalDays);
  for (let i = 0; i < totalDays; i++) {
    const dayWithCleanWps: Trip = {
      ...ingested.dayTrips[i],
      waypoints: denoisedWaypointsByDay[i],
    };
    const res = reconstructTransitAndSubwayGaps(dayWithCleanWps);
    reconstructedWaypointsByDay[i] = res.waypoints;
    subwayPortalsByDay[i] = res.subwayPortals;
    gapsReconstructed += res.gapsReconstructed;
    if (i % 15 === 0 || i === totalDays - 1) {
      emit(
        3,
        45 + ((i + 1) / totalDays) * 15,
        `Reconstructing transit gaps (${i + 1}/${totalDays})...`
      );
    }
  }

  // Stage 4: Uniform 5m Arc-Length Resampling & Physics LUT Baking (60% -> 80%)
  emit(4, 61, 'Resampling 5m arc-length steps & baking physics LUTs...');
  const compiledDays: ChronoMapDayPayloadInput[] = new Array(totalDays);
  for (let i = 0; i < totalDays; i++) {
    compiledDays[i] = bakeDayToBinaryPayload(
      ingested.dayTrips[i],
      reconstructedWaypointsByDay[i],
      subwayPortalsByDay[i]
    );
    daysCompiled = i + 1;
    if (i % 12 === 0 || i === totalDays - 1) {
      emit(
        4,
        61 + ((i + 1) / totalDays) * 19,
        `Baking 5m physics buffers (${daysCompiled}/${totalDays})...`
      );
    }
  }

  // Stage 5: Global Cross-Year Place & Corridor Indexing (80% -> 92%)
  emit(5, 81, 'Running 60m spatial hash & Chrono-Ghost corridor indexing...');
  const { globalPlaces, corridorIndex, corridorLinksCount } =
    indexGlobalPlacesAndCorridors(compiledDays);
  emit(
    5,
    91,
    `Indexed ${globalPlaces.length} places & ${corridorLinksCount} ghost corridor links`
  );

  // Stage 6: Binary Packing & IndexedDB Persistence (92% -> 100%)
  emit(6, 93, 'Packing delta-quantized .chronomap binary archive...');
  const metaStats = buildArchiveLifetimeAndSummaries(compiledDays, globalPlaces);
  const compileDurationMs = Math.max(1, Math.round(performance.now() - startPerfMs));

  const globalMeta: ChronoMapArchiveGlobalMeta = {
    sourceFileName,
    sourceSchema: ingested.sourceSchema,
    compiledAtMs: Date.now(),
    compilerVersion: APP_VERSION.replace(/^v/i, ''),
    rawBytes,
    compiledBytes: 0,
    noisePointsRemoved,
    gapsReconstructed,
    compileDurationMs,
    yearMonths: metaStats.yearMonths,
    stats: {
      schema: 'CHRONOMAP_BINARY',
      totalInputRecords: ingested.totalInputRecords,
      totalWaypoints: metaStats.totalSamples,
      filteredSpikes: noisePointsRemoved,
      totalTrips: compiledDays.length,
      totalDays: compiledDays.length,
      totalVisits: metaStats.totalVisits,
      totalDistanceM: metaStats.totalDistanceM,
      parseDurationMs: compileDurationMs,
    },
    lifetimeStats: metaStats.lifetimeStats,
    daySummaries: metaStats.daySummaries,
    globalPlaces,
    corridorIndex,
  };

  const buffer = ChronoMapBinaryArchive.encode(compiledDays, globalMeta);
  const compiledBytes = buffer.byteLength;
  const compressionRatio =
    compiledBytes > 0 ? Number((rawBytes / compiledBytes).toFixed(2)) : 1;
  const percentSmaller =
    rawBytes > 0
      ? Number(clamp((1 - compiledBytes / rawBytes) * 100, 0, 99.9).toFixed(1))
      : 0;

  const summary: ChronoBakeCompileSummary = {
    fileName: outFileName,
    sourceFileName,
    sourceSchema: ingested.sourceSchema,
    daysCompiled,
    noisePointsRemoved,
    gapsReconstructed,
    rawBytes,
    compiledBytes,
    compressionRatio,
    percentSmaller,
    compileDurationMs,
    placeClustersCount: globalPlaces.length,
    corridorLinksCount,
  };

  if (options.persistToIndexedDB !== false && typeof indexedDB !== 'undefined') {
    emit(6, 97, 'Saving .chronomap archive to on-device cache...', compiledBytes);
    await saveChronoMapArchiveToIndexedDB(buffer, outFileName, summary);
  }

  emit(6, 100, 'ChronoBake compilation complete', compiledBytes);

  return { buffer, summary };
}

// ---------------------------------------------------------------------------
// Dedicated Web Worker Runtime Bridge (zero side effects under Node/Vitest)
// ---------------------------------------------------------------------------
export type ChronoBakeWorkerRequest =
  | {
      id: number;
      type: 'COMPILE_FILE';
      file: File | Blob;
      fileName: string;
      persistToIndexedDB?: boolean;
    }
  | {
      id: number;
      type: 'COMPILE_TEXT';
      text: string;
      fileName: string;
      persistToIndexedDB?: boolean;
    };

export type ChronoBakeWorkerResponse =
  | { id: number; type: 'PROGRESS'; progress: ChronoBakeProgress }
  | {
      id: number;
      type: 'COMPLETE';
      buffer: ArrayBuffer;
      summary: ChronoBakeCompileSummary;
    }
  | { id: number; type: 'ERROR'; message: string };

const isDedicatedWorker =
  typeof self !== 'undefined' &&
  typeof window === 'undefined' &&
  typeof (self as unknown as DedicatedWorkerGlobalScope).postMessage === 'function';

if (isDedicatedWorker) {
  const workerSelf = self as unknown as DedicatedWorkerGlobalScope;
  workerSelf.onmessage = async (event: MessageEvent<ChronoBakeWorkerRequest>) => {
    const req = event.data;
    if (!req) return;

    let lastEmitMs = 0;
    const onProgress: ChronoBakeProgressCallback = (progress) => {
      const now = performance.now();
      if (
        now - lastEmitMs >= 40 ||
        progress.percent >= 100 ||
        progress.percent <= 3
      ) {
        lastEmitMs = now;
        const msg: ChronoBakeWorkerResponse = {
          id: req.id,
          type: 'PROGRESS',
          progress,
        };
        workerSelf.postMessage(msg);
      }
    };

    try {
      const output =
        req.type === 'COMPILE_FILE'
          ? await compileTimelineToChronoMap(req.file, {
              fileName: req.fileName,
              rawBytes: req.file.size,
              persistToIndexedDB: req.persistToIndexedDB ?? true,
              onProgress,
            })
          : await compileTimelineToChronoMap(req.text, {
              fileName: req.fileName,
              persistToIndexedDB: req.persistToIndexedDB ?? true,
              onProgress,
            });

      const done: ChronoBakeWorkerResponse = {
        id: req.id,
        type: 'COMPLETE',
        buffer: output.buffer,
        summary: output.summary,
      };
      workerSelf.postMessage(done, [output.buffer]);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'ChronoBake compilation failed unexpectedly.';
      const failure: ChronoBakeWorkerResponse = {
        id: req.id,
        type: 'ERROR',
        message,
      };
      workerSelf.postMessage(failure);
    }
  };
}
