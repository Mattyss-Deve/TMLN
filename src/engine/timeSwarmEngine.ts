import type {
  SwarmPresetId,
  SwarmSpeedPresetId,
  Trip,
} from '../types/timeline';
import { MODE_INDEX_TO_MODE } from '../utils/chronomapFormat';
import {
  clamp,
  computeBearing,
  haversineMeters,
  isValidCoordinate,
  lerp,
  lerpAngle,
} from '../utils/geo';
import {
  computeCoreClusterBounds,
  simplifyPolylineMeters,
} from '../workers/cityVeinsBuilder';

export const SWARM_MIN_DAYS = 2;
export const SWARM_MAX_DAYS = 7;
export const SWARM_TAIL_SAMPLES = 16;
export const SWARM_TAIL_WINDOW_SEC = 900; // 15 minutes
export const SWARM_ACTIVE_PAD_SEC = 300; // 5 minutes before earliest / after latest movement
export const SWARM_ROUTE_SIMPLIFY_M = 18;
export const SECONDS_PER_DAY = 86_400;

export interface SwarmPaletteEntry {
  name: string;
  hex: string;
  rgb: readonly [number, number, number];
}

/**
 * Curated 7-Color Architectural Palette for Multi-Day Time Swarm:
 * Cyan, Amber, Emerald, Coral, Violet, Silver, Tangerine —
 * pre-normalized `[r, g, b]` floats for zero-allocation WebGL2 uploads.
 */
export const SWARM_PALETTE: readonly SwarmPaletteEntry[] = [
  { name: 'Cyan', hex: '#38BDF8', rgb: [0x38 / 255, 0xbd / 255, 0xf8 / 255] },
  { name: 'Amber', hex: '#F59E0B', rgb: [0xf5 / 255, 0x9e / 255, 0x0b / 255] },
  { name: 'Emerald', hex: '#34D399', rgb: [0x34 / 255, 0xd3 / 255, 0x99 / 255] },
  { name: 'Coral', hex: '#FB7185', rgb: [0xfb / 255, 0x71 / 255, 0x85 / 255] },
  { name: 'Violet', hex: '#A78BFA', rgb: [0xa7 / 255, 0x8b / 255, 0xfa / 255] },
  { name: 'Silver', hex: '#E2E8F0', rgb: [0xe2 / 255, 0xe8 / 255, 0xf0 / 255] },
  { name: 'Tangerine', hex: '#F97316', rgb: [0xf9 / 255, 0x73 / 255, 0x16 / 255] },
] as const;

export interface SwarmSpeedPresetMeta {
  id: SwarmSpeedPresetId;
  label: string;
  multiplier: number | null; // null => Fit 30s across [activeStartSec, activeEndSec]
  fitSeconds?: number;
}

export const SWARM_SPEED_PRESETS: readonly SwarmSpeedPresetMeta[] = [
  { id: 'fit30s', label: 'Fit 30s', multiplier: null, fitSeconds: 30 },
  { id: '60x', label: '60x', multiplier: 60 },
  { id: '180x', label: '180x', multiplier: 180 },
  { id: '360x', label: '360x', multiplier: 360 },
] as const;

export function resolveSwarmClockRateSecPerRealSec(
  presetId: SwarmSpeedPresetId,
  activeStartSec: number,
  activeEndSec: number
): number {
  const span = Math.max(600, activeEndSec - activeStartSec);
  switch (presetId) {
    case '60x':
      return 60;
    case '180x':
      return 180;
    case '360x':
      return 360;
    case 'fit30s':
    default:
      return span / 30;
  }
}

export interface SwarmDayCandidate {
  id: string;
  dateKey: string;
  distanceM: number;
  title?: string;
}

function parseDateKeyLocal(dateKey: string): Date | null {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return null;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function toDateKeyLocal(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatSwarmDayChip(dateKey: string): string {
  const d = parseDateKeyLocal(dateKey);
  if (!d) return dateKey;
  const weekday = d.toLocaleDateString('en-US', { weekday: 'short' });
  return `${weekday} ${d.getDate()}`;
}

export function formatSwarmClock(clockSec: number): string {
  const clamped = clamp(
    Number.isFinite(clockSec) ? clockSec : 0,
    0,
    SECONDS_PER_DAY - 1
  );
  const totalMin = Math.floor(clamped / 60);
  const hh = Math.floor(totalMin / 60) % 24;
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * Selects 2 to 7 days for Multi-Day Time Swarm using 1-tap smart presets or
 * custom selection:
 * - `'week'` (Default): Up to 7 recorded days from the same Mon–Sun calendar week
 *   as `activeDayId`, falling back cleanly to the 7 most recent active days if
 *   that week has fewer than 2 days.
 * - `'recent5'`: The 5 most recent active days.
 * - `'busiest5'`: Top 5 longest-distance days across the archive.
 * - `'custom'`: Any user-selected set of 2 to 7 day IDs.
 */
export function getSwarmPresetDays<T extends SwarmDayCandidate>(
  allDays: readonly T[],
  activeDayId: string | null | undefined,
  preset: SwarmPresetId = 'week',
  customDayIds?: readonly string[]
): T[] {
  if (!allDays || allDays.length === 0) return [];

  // Deduplicate by id while preserving candidate metadata
  const uniqueDays: T[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < allDays.length; i++) {
    const d = allDays[i];
    if (!d || seen.has(d.id)) continue;
    seen.add(d.id);
    uniqueDays.push(d);
  }

  if (uniqueDays.length === 1) return [uniqueDays[0]];

  const sortChronoAsc = (arr: T[]): T[] =>
    arr.slice().sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  const recentMostFirst = uniqueDays
    .slice()
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));

  if (preset === 'recent5') {
    return sortChronoAsc(recentMostFirst.slice(0, 5));
  }

  if (preset === 'busiest5') {
    const byDistance = uniqueDays
      .slice()
      .sort((a, b) => {
        if (b.distanceM !== a.distanceM) return b.distanceM - a.distanceM;
        return b.dateKey.localeCompare(a.dateKey);
      })
      .slice(0, 5);
    return byDistance;
  }

  if (preset === 'custom' && customDayIds && customDayIds.length > 0) {
    const byId = new Map<string, T>();
    for (const d of uniqueDays) {
      byId.set(d.id, d);
      byId.set(d.dateKey, d);
    }
    const picked: T[] = [];
    const pickedIds = new Set<string>();
    for (const id of customDayIds) {
      const match = byId.get(id);
      if (match && !pickedIds.has(match.id)) {
        pickedIds.add(match.id);
        picked.push(match);
        if (picked.length >= SWARM_MAX_DAYS) break;
      }
    }
    if (picked.length >= SWARM_MIN_DAYS) {
      return sortChronoAsc(picked);
    }
    // If custom has only 1 valid day, top up with most recent non-duplicate
    for (const candidate of recentMostFirst) {
      if (!pickedIds.has(candidate.id)) {
        pickedIds.add(candidate.id);
        picked.push(candidate);
        if (picked.length >= SWARM_MIN_DAYS) break;
      }
    }
    return sortChronoAsc(picked);
  }

  // Default `'week'`: Mon–Sun calendar week containing activeDayId
  const anchor =
    (activeDayId
      ? uniqueDays.find((d) => d.id === activeDayId || d.dateKey === activeDayId)
      : undefined) ?? recentMostFirst[0];

  const anchorDate = anchor ? parseDateKeyLocal(anchor.dateKey) : null;
  if (anchorDate) {
    // ISO Monday = 0 .. Sunday = 6
    const isoDow = (anchorDate.getDay() + 6) % 7;
    const monday = new Date(
      anchorDate.getFullYear(),
      anchorDate.getMonth(),
      anchorDate.getDate() - isoDow
    );
    const sunday = new Date(
      monday.getFullYear(),
      monday.getMonth(),
      monday.getDate() + 6
    );
    const mondayKey = toDateKeyLocal(monday);
    const sundayKey = toDateKeyLocal(sunday);

    const sameWeek = uniqueDays.filter(
      (d) => d.dateKey >= mondayKey && d.dateKey <= sundayKey
    );
    if (sameWeek.length >= SWARM_MIN_DAYS) {
      return sortChronoAsc(sameWeek).slice(0, SWARM_MAX_DAYS);
    }
  }

  // Fallback cleanly to up to 7 most recent active days
  return sortChronoAsc(recentMostFirst.slice(0, SWARM_MAX_DAYS));
}

export interface SwarmPresetResolutionMeta {
  effectivePreset: SwarmPresetId;
  usedWeekFallback: boolean;
  displayLabel: string;
}

/**
 * Resolves accurate display labeling for the active Time Swarm preset,
 * detecting when the active calendar week has `< 2` days so the UI never
 * misleadingly shows "This Week" when it fell back to recent days.
 */
export function resolveSwarmPresetMeta<T extends SwarmDayCandidate>(
  allDays: readonly T[],
  activeDayId: string | null | undefined,
  requestedPreset: SwarmPresetId
): SwarmPresetResolutionMeta {
  if (requestedPreset === 'recent5') {
    return { effectivePreset: 'recent5', usedWeekFallback: false, displayLabel: 'Recent 5' };
  }
  if (requestedPreset === 'busiest5') {
    return { effectivePreset: 'busiest5', usedWeekFallback: false, displayLabel: 'Busiest 5' };
  }
  if (requestedPreset === 'custom') {
    return { effectivePreset: 'custom', usedWeekFallback: false, displayLabel: 'Custom' };
  }

  const recentMostFirst = allDays
    .slice()
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  const anchor =
    (activeDayId
      ? allDays.find((d) => d.id === activeDayId || d.dateKey === activeDayId)
      : undefined) ?? recentMostFirst[0];
  const anchorDate = anchor ? parseDateKeyLocal(anchor.dateKey) : null;
  if (anchorDate) {
    const isoDow = (anchorDate.getDay() + 6) % 7;
    const monday = new Date(
      anchorDate.getFullYear(),
      anchorDate.getMonth(),
      anchorDate.getDate() - isoDow
    );
    const sunday = new Date(
      monday.getFullYear(),
      monday.getMonth(),
      monday.getDate() + 6
    );
    const mondayKey = toDateKeyLocal(monday);
    const sundayKey = toDateKeyLocal(sunday);
    const sameWeekCount = allDays.filter(
      (d) => d.dateKey >= mondayKey && d.dateKey <= sundayKey
    ).length;
    if (sameWeekCount >= SWARM_MIN_DAYS) {
      return {
        effectivePreset: 'week',
        usedWeekFallback: false,
        displayLabel: 'This Week',
      };
    }
  }

  return {
    effectivePreset: 'recent5',
    usedWeekFallback: true,
    displayLabel: 'Recent Days',
  };
}

export interface StagedSwarmMember {
  index: number;
  dayId: string;
  dateKey: string;
  title: string;
  chipLabel: string;
  distanceM: number;
  colorHex: string;
  colorName: string;
  colorRgb: readonly [number, number, number];
  sampleCount: number;
  timesSec: Float64Array; // seconds since local midnight (0..86400), non-decreasing
  lngs: Float64Array;
  lats: Float64Array;
  bearings: Float64Array;
  movingMask: Uint8Array; // 1 = moving, 0 = stationary
  firstSec: number;
  lastSec: number;
}

export interface StagedTimeSwarm {
  cacheKey: string;
  members: StagedSwarmMember[];
  activeStartSec: number;
  activeEndSec: number;
  staticRoutesGeoJSON: GeoJSON.FeatureCollection;
  coreBounds: [[number, number], [number, number]];
}

export interface SwarmCraftPose {
  memberIndex: number;
  dayId: string;
  colorHex: string;
  r: number;
  g: number;
  b: number;
  lng: number;
  lat: number;
  bearing: number;
  isMoving: boolean;
  visible: boolean;
  tailCount: number;
  tailLngs: Float64Array; // length SWARM_TAIL_SAMPLES (16)
  tailLats: Float64Array; // length SWARM_TAIL_SAMPLES (16)
}

/**
 * Pre-allocates mutable pose structs once outside the playback loop so
 * `evaluateSwarmAtTime` performs strictly ZERO heap allocations per frame.
 */
export function createSwarmPosePool(count = SWARM_MAX_DAYS): SwarmCraftPose[] {
  const pool: SwarmCraftPose[] = [];
  for (let i = 0; i < count; i++) {
    const pal = SWARM_PALETTE[i % SWARM_PALETTE.length];
    pool.push({
      memberIndex: i,
      dayId: '',
      colorHex: pal.hex,
      r: pal.rgb[0],
      g: pal.rgb[1],
      b: pal.rgb[2],
      lng: 0,
      lat: 0,
      bearing: 0,
      isMoving: false,
      visible: false,
      tailCount: SWARM_TAIL_SAMPLES,
      tailLngs: new Float64Array(SWARM_TAIL_SAMPLES),
      tailLats: new Float64Array(SWARM_TAIL_SAMPLES),
    });
  }
  return pool;
}

function resolveDayMidnightMs(trip: Trip): number {
  const local = parseDateKeyLocal(trip.dateKey);
  if (local) return local.getTime();
  const base = Number.isFinite(trip.startTimeMs) ? trip.startTimeMs : Date.now();
  const d = new Date(base);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/**
 * Stages 1..7 `Trip` days into pre-allocated typed lookup buffers, computes
 * the tight active-hours window `[activeStartSec, activeEndSec]` (±300s),
 * builds one static ~18m-simplified `staticRoutesGeoJSON`, and computes
 * outlier-resistant IQR-filtered `coreBounds`.
 */
export function stageTimeSwarm(trips: readonly Trip[]): StagedTimeSwarm {
  const capped = trips.slice(0, SWARM_MAX_DAYS);
  const members: StagedSwarmMember[] = [];
  const routeFeatures: GeoJSON.Feature[] = [];
  const coreSamplePoints: [number, number][] = [];

  let earliestMoveSec = Infinity;
  let latestMoveSec = -Infinity;
  let earliestAnySec = Infinity;
  let latestAnySec = -Infinity;

  for (let idx = 0; idx < capped.length; idx++) {
    const trip = capped[idx];
    if (!trip) continue;
    const pal = SWARM_PALETTE[idx % SWARM_PALETTE.length];
    const midnightMs = resolveDayMidnightMs(trip);

    // Extract timed samples (preferring prebakedBinary when available for dense smoothness)
    const rawTimes: number[] = [];
    const rawLngs: number[] = [];
    const rawLats: number[] = [];
    const rawBearings: number[] = [];
    const rawMoving: number[] = [];

    const bin = trip.prebakedBinary;
    if (bin && bin.sampleCount >= 2) {
      const stride = Math.max(1, Math.ceil(bin.sampleCount / 1400));
      let lastSec = -1;
      for (let i = 0; i < bin.sampleCount; i++) {
        if (i % stride !== 0 && i !== bin.sampleCount - 1) continue;
        const lat = bin.lats[i];
        const lng = bin.lngs[i];
        if (!isValidCoordinate(lat, lng)) continue;
        const absMs = trip.startTimeMs + bin.timestampsOffsetSec[i] * 1000;
        let sec = clamp((absMs - midnightMs) * 0.001, 0, SECONDS_PER_DAY);
        if (sec < lastSec) sec = lastSec;
        lastSec = sec;

        const mode = MODE_INDEX_TO_MODE[bin.modeIds[i]] ?? 'STILL';
        const speedKmh = bin.speedsKmh[i] ?? 0;
        const isMoving = mode !== 'STILL' && speedKmh >= 1.2 ? 1 : 0;

        rawTimes.push(sec);
        rawLngs.push(lng);
        rawLats.push(lat);
        rawBearings.push(Number.isFinite(bin.dampedBearing[i]) ? bin.dampedBearing[i] : 0);
        rawMoving.push(isMoving);
      }
    } else if (trip.waypoints && trip.waypoints.length > 0) {
      const wps = trip.waypoints;
      let lastSec = -1;
      for (let i = 0; i < wps.length; i++) {
        const wp = wps[i];
        if (!isValidCoordinate(wp.lat, wp.lng)) continue;
        let sec = clamp((wp.timestampMs - midnightMs) * 0.001, 0, SECONDS_PER_DAY);
        if (sec < lastSec) sec = lastSec;
        lastSec = sec;

        let isMoving = wp.mode !== 'STILL' && wp.speedKmh >= 1.2 ? 1 : 0;
        if (!isMoving && wp.mode !== 'STILL' && i > 0) {
          const prev = wps[i - 1];
          const dt = (wp.timestampMs - prev.timestampMs) * 0.001;
          if (dt > 0 && haversineMeters(prev.lat, prev.lng, wp.lat, wp.lng) > 8) {
            isMoving = 1;
          }
        }

        let brg = Number.isFinite(wp.bearing) ? wp.bearing : 0;
        if (i + 1 < wps.length && !Number.isFinite(wp.bearing)) {
          brg = computeBearing(wp.lat, wp.lng, wps[i + 1].lat, wps[i + 1].lng);
        }

        rawTimes.push(sec);
        rawLngs.push(wp.lng);
        rawLats.push(wp.lat);
        rawBearings.push(brg);
        rawMoving.push(isMoving);
      }
    }

    const n = rawTimes.length;
    const timesSec = new Float64Array(n);
    const lngs = new Float64Array(n);
    const lats = new Float64Array(n);
    const bearings = new Float64Array(n);
    const movingMask = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      timesSec[i] = rawTimes[i];
      lngs[i] = rawLngs[i];
      lats[i] = rawLats[i];
      bearings[i] = rawBearings[i];
      movingMask[i] = rawMoving[i];

      if (timesSec[i] < earliestAnySec) earliestAnySec = timesSec[i];
      if (timesSec[i] > latestAnySec) latestAnySec = timesSec[i];

      if (movingMask[i] === 1) {
        if (timesSec[i] < earliestMoveSec) earliestMoveSec = timesSec[i];
        if (timesSec[i] > latestMoveSec) latestMoveSec = timesSec[i];
      }
    }

    // Refine bearings from consecutive moved samples when bearings are zero/missing
    for (let i = 0; i < n - 1; i++) {
      if (
        movingMask[i] === 1 &&
        haversineMeters(lats[i], lngs[i], lats[i + 1], lngs[i + 1]) > 3
      ) {
        bearings[i] = computeBearing(lats[i], lngs[i], lats[i + 1], lngs[i + 1]);
      } else if (i > 0 && movingMask[i] === 0) {
        bearings[i] = bearings[i - 1];
      }
    }
    if (n >= 2) {
      bearings[n - 1] = bearings[n - 2];
    }

    members.push({
      index: members.length,
      dayId: trip.id,
      dateKey: trip.dateKey,
      title: trip.title,
      chipLabel: formatSwarmDayChip(trip.dateKey),
      distanceM: trip.distanceM,
      colorHex: pal.hex,
      colorName: pal.name,
      colorRgb: pal.rgb,
      sampleCount: n,
      timesSec,
      lngs,
      lats,
      bearings,
      movingMask,
      firstSec: n > 0 ? timesSec[0] : 0,
      lastSec: n > 0 ? timesSec[n - 1] : 0,
    });

    // Build simplified ~18m static polyline(s) splitting across huge flight/teleport jumps (> 18 km)
    if (n >= 2) {
      let run: Array<{ lng: number; lat: number; t: number }> = [
        { lng: lngs[0], lat: lats[0], t: timesSec[0] },
      ];
      const flushRun = () => {
        if (run.length < 2) return;
        const simplified = simplifyPolylineMeters(run, SWARM_ROUTE_SIMPLIFY_M);
        if (simplified.length < 2) return;
        const coords: [number, number][] = [];
        for (let k = 0; k < simplified.length; k++) {
          const pt: [number, number] = [simplified[k].lng, simplified[k].lat];
          coords.push(pt);
          if (coreSamplePoints.length < 8000) {
            coreSamplePoints.push(pt);
          }
        }
        routeFeatures.push({
          type: 'Feature',
          properties: {
            dayId: trip.id,
            dateKey: trip.dateKey,
            swarmColor: pal.hex,
          },
          geometry: {
            type: 'LineString',
            coordinates: coords,
          },
        });
      };

      for (let i = 1; i < n; i++) {
        const jumpM = haversineMeters(lats[i - 1], lngs[i - 1], lats[i], lngs[i]);
        if (jumpM > 18_000) {
          flushRun();
          run = [{ lng: lngs[i], lat: lats[i], t: timesSec[i] }];
        } else {
          run.push({ lng: lngs[i], lat: lats[i], t: timesSec[i] });
        }
      }
      flushRun();
    } else if (n === 1) {
      coreSamplePoints.push([lngs[0], lats[0]]);
    }
  }

  let activeStartSec: number;
  let activeEndSec: number;
  if (Number.isFinite(earliestMoveSec) && Number.isFinite(latestMoveSec)) {
    activeStartSec = clamp(earliestMoveSec - SWARM_ACTIVE_PAD_SEC, 0, SECONDS_PER_DAY);
    activeEndSec = clamp(latestMoveSec + SWARM_ACTIVE_PAD_SEC, 0, SECONDS_PER_DAY);
  } else if (Number.isFinite(earliestAnySec) && Number.isFinite(latestAnySec)) {
    activeStartSec = clamp(earliestAnySec - SWARM_ACTIVE_PAD_SEC, 0, SECONDS_PER_DAY);
    activeEndSec = clamp(latestAnySec + SWARM_ACTIVE_PAD_SEC, 0, SECONDS_PER_DAY);
  } else {
    activeStartSec = 7 * 3600;
    activeEndSec = 21 * 3600;
  }

  if (activeEndSec - activeStartSec < 600) {
    const mid = (activeStartSec + activeEndSec) * 0.5;
    activeStartSec = clamp(mid - 300, 0, SECONDS_PER_DAY - 600);
    activeEndSec = clamp(activeStartSec + 600, 600, SECONDS_PER_DAY);
  }

  const coreBounds = computeCoreClusterBounds(coreSamplePoints);
  const cacheKey = members.map((m) => m.dayId).join('|');

  return {
    cacheKey,
    members,
    activeStartSec,
    activeEndSec,
    staticRoutesGeoJSON: {
      type: 'FeatureCollection',
      features: routeFeatures,
    },
    coreBounds,
  };
}

// Module-level scratch struct for strictly zero-allocation binary-search interpolation
const _sampleScratch = {
  lng: 0,
  lat: 0,
  bearing: 0,
  isMoving: false,
};

function sampleMemberAtSecIntoScratch(
  member: StagedSwarmMember,
  sec: number
): void {
  const n = member.sampleCount;
  if (n <= 0) {
    _sampleScratch.lng = 0;
    _sampleScratch.lat = 0;
    _sampleScratch.bearing = 0;
    _sampleScratch.isMoving = false;
    return;
  }

  const times = member.timesSec;
  if (n === 1 || sec <= times[0]) {
    _sampleScratch.lng = member.lngs[0];
    _sampleScratch.lat = member.lats[0];
    _sampleScratch.bearing = member.bearings[0];
    _sampleScratch.isMoving = sec >= times[0] && member.movingMask[0] === 1;
    return;
  }

  const last = n - 1;
  if (sec >= times[last]) {
    _sampleScratch.lng = member.lngs[last];
    _sampleScratch.lat = member.lats[last];
    _sampleScratch.bearing = member.bearings[last];
    _sampleScratch.isMoving = false;
    return;
  }

  // O(log N) binary search for greatest index lo such that times[lo] <= sec
  let lo = 0;
  let hi = last;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= sec) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const t0 = times[lo];
  const t1 = times[hi];
  const dt = t1 - t0;
  const f = dt > 1e-6 ? clamp((sec - t0) / dt, 0, 1) : 0;

  _sampleScratch.lng = lerp(member.lngs[lo], member.lngs[hi], f);
  _sampleScratch.lat = lerp(member.lats[lo], member.lats[hi], f);
  _sampleScratch.bearing = lerpAngle(member.bearings[lo], member.bearings[hi], f);
  // Moving if either bounding sample is moving AND segment gap isn't a multi-hour dwell
  const movedSeg =
    (member.movingMask[lo] === 1 || member.movingMask[hi] === 1) &&
    dt <= 1800;
  _sampleScratch.isMoving = movedSeg;
}

/**
 * Zero-allocation evaluator: interpolates all staged swarm members at `clockSec`
 * (`0..86400`) via `O(log N)` binary search into pre-allocated `outPoses`,
 * sampling `16` evenly spaced trailing points over `[clockSec - 900, clockSec]`
 * for each craft's luminous comet tail.
 *
 * Returns the number of members currently moving at `clockSec`.
 */
export function evaluateSwarmAtTime(
  stagedSwarm: StagedTimeSwarm,
  clockSec: number,
  outPoses: SwarmCraftPose[]
): number {
  const safeClock = clamp(
    Number.isFinite(clockSec) ? clockSec : stagedSwarm.activeStartSec,
    0,
    SECONDS_PER_DAY
  );
  const memberCount = Math.min(stagedSwarm.members.length, outPoses.length);
  let movingCount = 0;

  for (let i = 0; i < memberCount; i++) {
    const member = stagedSwarm.members[i];
    const pose = outPoses[i];
    pose.memberIndex = i;
    pose.dayId = member.dayId;
    pose.colorHex = member.colorHex;
    pose.r = member.colorRgb[0];
    pose.g = member.colorRgb[1];
    pose.b = member.colorRgb[2];

    if (member.sampleCount <= 0) {
      pose.visible = false;
      pose.isMoving = false;
      pose.tailCount = 0;
      continue;
    }

    sampleMemberAtSecIntoScratch(member, safeClock);
    pose.lng = _sampleScratch.lng;
    pose.lat = _sampleScratch.lat;
    pose.bearing = _sampleScratch.bearing;
    pose.isMoving = _sampleScratch.isMoving;
    pose.visible = true;
    if (pose.isMoving) {
      movingCount += 1;
    }

    // Sample 16 evenly spaced trailing points over [clockSec - 900, clockSec]
    // k = 0 is oldest (clockSec - 900), k = 15 is current head (clockSec)
    const tailN = SWARM_TAIL_SAMPLES;
    pose.tailCount = tailN;
    const denom = tailN - 1;
    for (let k = 0; k < tailN; k++) {
      const fracFromOldest = k / denom;
      const sampleSec = Math.max(
        0,
        safeClock - SWARM_TAIL_WINDOW_SEC * (1 - fracFromOldest)
      );
      sampleMemberAtSecIntoScratch(member, sampleSec);
      pose.tailLngs[k] = _sampleScratch.lng;
      pose.tailLats[k] = _sampleScratch.lat;
    }
  }

  // Mark unused slots in pool invisible
  for (let i = memberCount; i < outPoses.length; i++) {
    outPoses[i].visible = false;
    outPoses[i].isMoving = false;
    outPoses[i].tailCount = 0;
  }

  return movingCount;
}
