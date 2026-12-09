import type {
  CorridorMatchResult,
  CorridorMatchSummary,
  GhostMode,
  GhostPaceTable,
  GhostProfileKind,
  TransportMode,
  Trip,
  Waypoint,
} from '../types/timeline';
import { clamp, haversineMeters } from '../utils/geo';

export const CORRIDOR_MIN_DISTANCE_M = 1200; // 1.2 km minimum recurring corridor length
export const CORRIDOR_ANCHOR_RADIUS_M = 350; // Start & end anchor proximity (m)
export const CORRIDOR_MIN_OVERLAP_RATIO = 0.72; // >= 72% spatial overlap required
export const CORRIDOR_POINT_MATCH_RADIUS_M = 140; // Tube radius for polyline overlap (m)
export const GHOST_LUT_STEPS = 1000; // 1,000-step monotonic spatial-progress -> elapsed LUT

const MODE_LIST: TransportMode[] = [
  'WALKING',
  'DRIVING',
  'CYCLING',
  'TRANSIT',
  'FLYING',
  'STILL',
];

const MODE_TO_INDEX: Record<TransportMode, number> = {
  WALKING: 0,
  DRIVING: 1,
  CYCLING: 2,
  TRANSIT: 3,
  FLYING: 4,
  STILL: 5,
};

interface ActiveSpan {
  startIdx: number;
  endIdx: number;
  startTimeMs: number;
  endTimeMs: number;
  totalDistM: number;
}

interface ResampledPoint {
  lat: number;
  lng: number;
}

/**
 * Extracts the active moving corridor span (trimming leading/trailing stationary
 * stays) from a trip's waypoint array so matching anchors align cleanly on movement.
 */
function findActiveCorridorSpan(trip: Trip): ActiveSpan | null {
  const wps = trip.waypoints;
  if (wps.length < 2) return null;

  let startIdx = 0;
  let endIdx = wps.length - 1;

  for (let i = 0; i < wps.length - 1; i++) {
    if (
      wps[i].mode !== 'STILL' ||
      haversineMeters(wps[i].lat, wps[i].lng, wps[i + 1].lat, wps[i + 1].lng) > 15
    ) {
      startIdx = i;
      break;
    }
  }

  for (let i = wps.length - 1; i > startIdx; i--) {
    if (
      wps[i].mode !== 'STILL' ||
      haversineMeters(wps[i - 1].lat, wps[i - 1].lng, wps[i].lat, wps[i].lng) > 15
    ) {
      endIdx = i;
      break;
    }
  }

  if (endIdx <= startIdx) return null;

  let totalDistM = 0;
  for (let i = startIdx; i < endIdx; i++) {
    totalDistM += haversineMeters(
      wps[i].lat,
      wps[i].lng,
      wps[i + 1].lat,
      wps[i + 1].lng
    );
  }
  if (totalDistM < CORRIDOR_MIN_DISTANCE_M) return null;

  return {
    startIdx,
    endIdx,
    startTimeMs: wps[startIdx].timestampMs,
    endTimeMs: wps[endIdx].timestampMs,
    totalDistM,
  };
}

/**
 * Evenly resamples a waypoint slice `[startIdx .. endIdx]` into `sampleCount`
 * spatial checkpoints along cumulative path distance.
 */
function resampleSpanSpatially(
  wps: Waypoint[],
  startIdx: number,
  endIdx: number,
  sampleCount: number
): ResampledPoint[] {
  const count = endIdx - startIdx + 1;
  if (count < 2) return [];

  const cum = new Float64Array(count);
  cum[0] = 0;
  for (let i = 1; i < count; i++) {
    const a = wps[startIdx + i - 1];
    const b = wps[startIdx + i];
    cum[i] = cum[i - 1] + haversineMeters(a.lat, a.lng, b.lat, b.lng);
  }
  const total = cum[count - 1];
  if (total <= 1) return [];

  const pts: ResampledPoint[] = new Array(sampleCount);
  let cursor = 0;
  for (let s = 0; s < sampleCount; s++) {
    const targetDist = (s / (sampleCount - 1)) * total;
    while (cursor + 1 < count - 1 && cum[cursor + 1] < targetDist) {
      cursor++;
    }
    const segLen = cum[cursor + 1] - cum[cursor];
    const alpha = segLen > 1e-6 ? clamp((targetDist - cum[cursor]) / segLen, 0, 1) : 0;
    const p0 = wps[startIdx + cursor];
    const p1 = wps[startIdx + cursor + 1];
    pts[s] = {
      lat: p0.lat + (p1.lat - p0.lat) * alpha,
      lng: p0.lng + (p1.lng - p0.lng) * alpha,
    };
  }
  return pts;
}

/**
 * Fast approximate planar distance (meters) for tight inner-loop spatial overlap
 * checks around mid-latitudes (within <0.2% of Haversine over city distances).
 */
function fastMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
  cosLat: number
): number {
  const dy = (lat2 - lat1) * 111_320;
  const dx = (lng2 - lng1) * 111_320 * cosLat;
  return Math.hypot(dx, dy);
}

/**
 * Computes symmetric spatial overlap ratio (`0..1`) between two resampled
 * polylines using `CORRIDOR_POINT_MATCH_RADIUS_M` tolerance.
 */
export function computePolylineOverlapRatio(
  polyA: ResampledPoint[],
  polyB: ResampledPoint[],
  radiusMeters = CORRIDOR_POINT_MATCH_RADIUS_M
): number {
  if (polyA.length < 2 || polyB.length < 2) return 0;
  const cosLat = Math.cos((polyA[0].lat * Math.PI) / 180);

  let coveredA = 0;
  for (let i = 0; i < polyA.length; i++) {
    const a = polyA[i];
    let matched = false;
    for (let j = 0; j < polyB.length; j++) {
      if (fastMeters(a.lat, a.lng, polyB[j].lat, polyB[j].lng, cosLat) <= radiusMeters) {
        matched = true;
        break;
      }
    }
    if (matched) coveredA++;
  }

  let coveredB = 0;
  for (let j = 0; j < polyB.length; j++) {
    const b = polyB[j];
    let matched = false;
    for (let i = 0; i < polyA.length; i++) {
      if (fastMeters(b.lat, b.lng, polyA[i].lat, polyA[i].lng, cosLat) <= radiusMeters) {
        matched = true;
        break;
      }
    }
    if (matched) coveredB++;
  }

  return Math.min(coveredA / polyA.length, coveredB / polyB.length);
}

/**
 * Finds the best same-direction trimmed sub-corridor `[candStartIdx .. candEndIdx]`
 * inside `candidate.waypoints` whose start and end anchors fall within `350m` of
 * `targetStart` and `targetEnd`.
 */
function findCandidateSubCorridor(
  candWps: Waypoint[],
  targetStart: { lat: number; lng: number },
  targetEnd: { lat: number; lng: number },
  anchorRadiusM = CORRIDOR_ANCHOR_RADIUS_M
): { startIdx: number; endIdx: number; distM: number } | null {
  if (candWps.length < 2) return null;
  const cosLat = Math.cos((targetStart.lat * Math.PI) / 180);

  // Collect candidate start clusters (local minima within anchorRadiusM of targetStart)
  const startCandidates: number[] = [];
  let inStartZone = false;
  let bestStartIdx = -1;
  let bestStartDist = Infinity;

  for (let i = 0; i < candWps.length - 1; i++) {
    const d = fastMeters(
      candWps[i].lat,
      candWps[i].lng,
      targetStart.lat,
      targetStart.lng,
      cosLat
    );
    if (d <= anchorRadiusM) {
      if (!inStartZone || d < bestStartDist) {
        bestStartDist = d;
        bestStartIdx = i;
      }
      inStartZone = true;
    } else if (inStartZone) {
      if (bestStartIdx >= 0) startCandidates.push(bestStartIdx);
      inStartZone = false;
      bestStartIdx = -1;
      bestStartDist = Infinity;
    }
  }
  if (inStartZone && bestStartIdx >= 0) {
    startCandidates.push(bestStartIdx);
  }
  if (startCandidates.length === 0) return null;

  // Collect candidate end clusters (local minima within anchorRadiusM of targetEnd)
  const endCandidates: number[] = [];
  let inEndZone = false;
  let bestEndIdx = -1;
  let bestEndDist = Infinity;

  for (let i = 1; i < candWps.length; i++) {
    const d = fastMeters(
      candWps[i].lat,
      candWps[i].lng,
      targetEnd.lat,
      targetEnd.lng,
      cosLat
    );
    if (d <= anchorRadiusM) {
      if (!inEndZone || d < bestEndDist) {
        bestEndDist = d;
        bestEndIdx = i;
      }
      inEndZone = true;
    } else if (inEndZone) {
      if (bestEndIdx >= 0) endCandidates.push(bestEndIdx);
      inEndZone = false;
      bestEndIdx = -1;
      bestEndDist = Infinity;
    }
  }
  if (inEndZone && bestEndIdx >= 0) {
    endCandidates.push(bestEndIdx);
  }
  if (endCandidates.length === 0) return null;

  // Pick the tightest valid same-direction pair (startIdx < endIdx) with dist >= 1.2 km
  let bestPair: { startIdx: number; endIdx: number; distM: number; spanMs: number } | null =
    null;

  for (let s = 0; s < startCandidates.length; s++) {
    const si = startCandidates[s];
    for (let e = 0; e < endCandidates.length; e++) {
      const ei = endCandidates[e];
      if (ei <= si) continue;
      const spanMs = candWps[ei].timestampMs - candWps[si].timestampMs;
      if (spanMs <= 10_000) continue;

      let distM = 0;
      for (let k = si; k < ei; k++) {
        distM += haversineMeters(
          candWps[k].lat,
          candWps[k].lng,
          candWps[k + 1].lat,
          candWps[k + 1].lng
        );
      }
      if (distM < CORRIDOR_MIN_DISTANCE_M) continue;

      if (!bestPair || spanMs < bestPair.spanMs) {
        bestPair = { startIdx: si, endIdx: ei, distM, spanMs };
      }
    }
  }

  return bestPair
    ? { startIdx: bestPair.startIdx, endIdx: bestPair.endIdx, distM: bestPair.distM }
    : null;
}

/**
 * Pre-allocates a `1,000`-step monotonic spatial-progress-to-elapsed-time lookup
 * table (`Float64Array(1001)`) for a matched historical corridor run.
 */
export function buildGhostPaceTable(
  candTrip: Trip,
  startIdx: number,
  endIdx: number,
  kind: GhostProfileKind,
  label: string,
  overlapRatio: number,
  targetStartTimeMs: number,
  targetEndTimeMs: number,
  runCount = 1
): GhostPaceTable {
  const wps = candTrip.waypoints;
  const count = Math.max(2, endIdx - startIdx + 1);
  const cumDist = new Float64Array(count);
  cumDist[0] = 0;

  for (let i = 1; i < count; i++) {
    const prev = wps[startIdx + i - 1];
    const curr = wps[startIdx + i];
    cumDist[i] = cumDist[i - 1] + haversineMeters(prev.lat, prev.lng, curr.lat, curr.lng);
  }

  const totalDistM = Math.max(1, cumDist[count - 1]);
  const t0 = wps[startIdx].timestampMs;
  const totalDurationMs = Math.max(1, wps[endIdx].timestampMs - t0);

  const steps = GHOST_LUT_STEPS;
  const elapsedMsAtProgress = new Float64Array(steps + 1);
  const modeAtProgress = new Uint8Array(steps + 1);

  let cursor = 0;
  for (let k = 0; k <= steps; k++) {
    const targetDist = (k / steps) * totalDistM;
    while (cursor + 1 < count - 1 && cumDist[cursor + 1] < targetDist) {
      cursor++;
    }
    const segDist = cumDist[cursor + 1] - cumDist[cursor];
    const alpha =
      segDist > 1e-6 ? clamp((targetDist - cumDist[cursor]) / segDist, 0, 1) : 0;
    const wp0 = wps[startIdx + cursor];
    const wp1 = wps[startIdx + cursor + 1];

    let elapsed =
      wp0.timestampMs - t0 + (wp1.timestampMs - wp0.timestampMs) * alpha;
    if (k > 0 && elapsed < elapsedMsAtProgress[k - 1]) {
      elapsed = elapsedMsAtProgress[k - 1];
    }
    elapsedMsAtProgress[k] = elapsed;

    const chosenMode = wp0.mode !== 'STILL' ? wp0.mode : wp1.mode;
    modeAtProgress[k] = MODE_TO_INDEX[chosenMode];
  }

  return {
    kind,
    label,
    sourceTripId: candTrip.id,
    sourceDateKey: candTrip.dateKey,
    totalDurationMs,
    distanceM: totalDistM,
    overlapRatio,
    runCount,
    targetStartTimeMs,
    targetEndTimeMs,
    steps,
    elapsedMsAtProgress,
    modeAtProgress,
  };
}

/**
 * Averages multiple matched `GhostPaceTable` runs element-wise into a single
 * monotonic `1,000`-step Average Pace ghost table (unlocked on Free tier).
 */
function buildAverageGhostTable(
  tables: GhostPaceTable[],
  targetStartTimeMs: number,
  targetEndTimeMs: number
): GhostPaceTable | null {
  if (tables.length === 0) return null;
  const steps = GHOST_LUT_STEPS;
  const elapsedMsAtProgress = new Float64Array(steps + 1);
  const modeAtProgress = new Uint8Array(steps + 1);
  const modeCounts = new Uint16Array(MODE_LIST.length);

  for (let k = 0; k <= steps; k++) {
    let sumElapsed = 0;
    modeCounts.fill(0);
    for (let r = 0; r < tables.length; r++) {
      sumElapsed += tables[r].elapsedMsAtProgress[k];
      const mIdx = tables[r].modeAtProgress[k];
      if (mIdx < modeCounts.length) {
        modeCounts[mIdx]++;
      }
    }
    let avgElapsed = sumElapsed / tables.length;
    if (k > 0 && avgElapsed < elapsedMsAtProgress[k - 1]) {
      avgElapsed = elapsedMsAtProgress[k - 1];
    }
    elapsedMsAtProgress[k] = avgElapsed;

    let bestMode = 0;
    let bestCount = -1;
    for (let m = 0; m < modeCounts.length; m++) {
      if (modeCounts[m] > bestCount) {
        bestCount = modeCounts[m];
        bestMode = m;
      }
    }
    modeAtProgress[k] = bestMode;
  }

  let avgDist = 0;
  let avgOverlap = 0;
  for (let r = 0; r < tables.length; r++) {
    avgDist += tables[r].distanceM;
    avgOverlap += tables[r].overlapRatio;
  }

  return {
    kind: 'AVG',
    label: `Avg (${tables.length} ${tables.length === 1 ? 'run' : 'runs'})`,
    sourceTripId: tables[0].sourceTripId,
    sourceDateKey: tables[0].sourceDateKey,
    totalDurationMs: elapsedMsAtProgress[steps],
    distanceM: avgDist / tables.length,
    overlapRatio: avgOverlap / tables.length,
    runCount: tables.length,
    targetStartTimeMs,
    targetEndTimeMs,
    steps,
    elapsedMsAtProgress,
    modeAtProgress,
  };
}

function boundingBoxesOverlap(
  a: [[number, number], [number, number]],
  b: [[number, number], [number, number]],
  padDeg = 0.005
): boolean {
  return !(
    a[1][0] + padDeg < b[0][0] ||
    b[1][0] + padDeg < a[0][0] ||
    a[1][1] + padDeg < b[0][1] ||
    b[1][1] + padDeg < a[0][1]
  );
}

/**
 * Offline Recurring Corridor Matcher:
 * Scans cached historical trips (`distance >= 1.2 km`) to locate matching
 * corridors whose start/end anchors lie within `350m` and whose polyline has
 * `>= 72%` symmetric spatial overlap (supporting both full same-direction runs
 * and trimmed sub-corridors). Ranks matches into **Average Pace** (Free),
 * **Personal Best (Fastest)** (Pro), and **Previous Run** (Pro).
 */
export function matchRecurringCorridors(
  targetTrip: Trip,
  candidateTrips: Iterable<Trip>
): CorridorMatchResult {
  const empty: CorridorMatchResult = {
    targetTripId: targetTrip.id,
    matchCount: 0,
    matches: [],
    avgGhost: null,
    bestGhost: null,
    prevGhost: null,
  };

  if (targetTrip.distanceM < CORRIDOR_MIN_DISTANCE_M) {
    return empty;
  }

  const targetSpan = findActiveCorridorSpan(targetTrip);
  if (!targetSpan) return empty;

  const targetStart = targetTrip.waypoints[targetSpan.startIdx];
  const targetEnd = targetTrip.waypoints[targetSpan.endIdx];
  const targetSampled = resampleSpanSpatially(
    targetTrip.waypoints,
    targetSpan.startIdx,
    targetSpan.endIdx,
    64
  );
  if (targetSampled.length < 2) return empty;

  interface MatchedEntry {
    summary: CorridorMatchSummary;
    table: GhostPaceTable;
    trip: Trip;
  }

  const matchedEntries: MatchedEntry[] = [];

  for (const cand of candidateTrips) {
    if (
      cand.id === targetTrip.id ||
      cand.dateKey === targetTrip.dateKey ||
      cand.distanceM < CORRIDOR_MIN_DISTANCE_M ||
      cand.waypoints.length < 2
    ) {
      continue;
    }

    if (!boundingBoxesOverlap(targetTrip.bounds, cand.bounds)) {
      continue;
    }

    const sub = findCandidateSubCorridor(
      cand.waypoints,
      targetStart,
      targetEnd,
      CORRIDOR_ANCHOR_RADIUS_M
    );
    if (!sub) continue;

    const candSampled = resampleSpanSpatially(
      cand.waypoints,
      sub.startIdx,
      sub.endIdx,
      72
    );
    const overlapRatio = computePolylineOverlapRatio(
      targetSampled,
      candSampled,
      CORRIDOR_POINT_MATCH_RADIUS_M
    );
    if (overlapRatio < CORRIDOR_MIN_OVERLAP_RATIO) continue;

    const candSpanMs = Math.max(1, cand.endTimeMs - cand.startTimeMs);
    const startProg = clamp(
      (cand.waypoints[sub.startIdx].timestampMs - cand.startTimeMs) / candSpanMs,
      0,
      1
    );
    const endProg = clamp(
      (cand.waypoints[sub.endIdx].timestampMs - cand.startTimeMs) / candSpanMs,
      startProg,
      1
    );
    const durationMs = Math.max(
      1,
      cand.waypoints[sub.endIdx].timestampMs - cand.waypoints[sub.startIdx].timestampMs
    );

    const table = buildGhostPaceTable(
      cand,
      sub.startIdx,
      sub.endIdx,
      'BEST',
      cand.dateKey,
      overlapRatio,
      targetSpan.startTimeMs,
      targetSpan.endTimeMs,
      1
    );

    matchedEntries.push({
      trip: cand,
      table,
      summary: {
        tripId: cand.id,
        dateKey: cand.dateKey,
        title: cand.title,
        durationMs,
        distanceM: sub.distM,
        overlapRatio: Number(overlapRatio.toFixed(3)),
        subCorridorStartProgress: Number(startProg.toFixed(3)),
        subCorridorEndProgress: Number(endProg.toFixed(3)),
      },
    });
  }

  if (matchedEntries.length === 0) return empty;

  // Sort summaries by fastest duration ascending
  const byFastest = [...matchedEntries].sort(
    (a, b) => a.summary.durationMs - b.summary.durationMs
  );
  const fastest = byFastest[0];
  const bestGhost: GhostPaceTable = {
    ...fastest.table,
    kind: 'BEST',
    label: `Best · ${fastest.summary.dateKey}`,
    runCount: matchedEntries.length,
  };

  // Previous run: most recent date before targetTrip.dateKey, else most recent overall
  const olderRuns = matchedEntries
    .filter((m) => m.summary.dateKey < targetTrip.dateKey)
    .sort((a, b) => b.summary.dateKey.localeCompare(a.summary.dateKey));
  const recentFallback = [...matchedEntries].sort((a, b) =>
    b.summary.dateKey.localeCompare(a.summary.dateKey)
  );
  const prevEntry = olderRuns[0] ?? recentFallback[0];
  const prevGhost: GhostPaceTable = {
    ...prevEntry.table,
    kind: 'PREV',
    label: `Prev · ${prevEntry.summary.dateKey}`,
    runCount: matchedEntries.length,
  };

  const avgGhost = buildAverageGhostTable(
    matchedEntries.map((m) => m.table),
    targetSpan.startTimeMs,
    targetSpan.endTimeMs
  );

  return {
    targetTripId: targetTrip.id,
    matchCount: matchedEntries.length,
    matches: byFastest.map((m) => m.summary),
    avgGhost,
    bestGhost,
    prevGhost,
  };
}

/**
 * O(1) zero-allocation linear interpolation querying the ghost's elapsed time
 * (ms) at a given normalized spatial progress `p ∈ [0, 1]`.
 */
export function queryGhostElapsedMsAtProgress(
  table: GhostPaceTable,
  spatialProgress: number
): number {
  const p = clamp(Number.isFinite(spatialProgress) ? spatialProgress : 0, 0, 1);
  const steps = table.steps;
  const fIdx = p * steps;
  const i0 = Math.min(steps - 1, Math.floor(fIdx));
  const frac = fIdx - i0;
  const lut = table.elapsedMsAtProgress;
  return lut[i0] + (lut[i0 + 1] - lut[i0]) * frac;
}

/**
 * O(1) constant-time (10 binary search iterations over 1,001 entries, zero
 * allocations) inverse query returning the ghost's exact spatial progress
 * `p_ghost ∈ [0, 1]` at the active elapsed time `activeElapsedMs`.
 */
export function queryGhostProgressAtElapsedMs(
  table: GhostPaceTable,
  activeElapsedMs: number
): number {
  const lut = table.elapsedMsAtProgress;
  const steps = table.steps;
  if (activeElapsedMs <= lut[0]) return 0;
  if (activeElapsedMs >= lut[steps]) return 1;

  let lo = 0;
  let hi = steps;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lut[mid] <= activeElapsedMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const i0 = Math.min(lo, steps - 1);
  const t0 = lut[i0];
  const t1 = lut[i0 + 1];
  const span = t1 - t0;
  const frac = span > 1e-6 ? clamp((activeElapsedMs - t0) / span, 0, 1) : 0;
  return clamp((i0 + frac) / steps, 0, 1);
}

/**
 * O(1) zero-allocation transport mode lookup for the ghost craft at spatial
 * progress `p_ghost ∈ [0, 1]`.
 */
export function queryGhostModeAtProgress(
  table: GhostPaceTable,
  spatialProgress: number
): TransportMode {
  const idx = clamp(Math.round(spatialProgress * table.steps), 0, table.steps);
  const modeIdx = table.modeAtProgress[idx] ?? 0;
  return MODE_LIST[modeIdx] ?? 'WALKING';
}

/**
 * O(1) real-time split delta in seconds:
 * `deltaSeconds = (activeElapsedMs - ghostElapsedAtSameProgress) / 1000`.
 * Negative (`-01:24`) = active player is AHEAD of ghost (emerald).
 * Positive (`+00:38`) = active player is BEHIND ghost (amber).
 */
export function computeGhostSplitDeltaSeconds(
  activeElapsedMs: number,
  table: GhostPaceTable,
  activeSpatialProgress: number
): number {
  const ghostElapsedMs = queryGhostElapsedMsAtProgress(table, activeSpatialProgress);
  return (activeElapsedMs - ghostElapsedMs) / 1000;
}

/**
 * Formats a live split delta into crisp fixed-width tabular readout:
 * `-01:24` (ahead) or `+00:38` (behind).
 */
export function formatSplitDelta(deltaSeconds: number): string {
  const safe = Number.isFinite(deltaSeconds) ? deltaSeconds : 0;
  const sign = safe <= 0 ? '-' : '+';
  const absSec = Math.round(Math.abs(safe));
  const hours = Math.floor(absSec / 3600);
  const mins = Math.floor((absSec % 3600) / 60);
  const secs = absSec % 60;
  if (hours > 0) {
    return `${sign}${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${sign}${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Enforces Free vs Pro Ghost profile access:
 * - Free tier: `OFF` and `AVG` (Average Pace).
 * - Pro / 7-Day Trial: unlocks `BEST` (Personal Best) and `PREV` (Previous Run).
 */
export function selectGhostTableForMode(
  matchResult: CorridorMatchResult | null,
  mode: GhostMode,
  isPro: boolean
): GhostPaceTable | null {
  if (!matchResult || matchResult.matchCount === 0 || mode === 'OFF') {
    return null;
  }
  if (mode === 'AVG') {
    return matchResult.avgGhost;
  }
  if (!isPro) {
    return matchResult.avgGhost;
  }
  if (mode === 'BEST') {
    return matchResult.bestGhost ?? matchResult.avgGhost;
  }
  if (mode === 'PREV') {
    return matchResult.prevGhost ?? matchResult.bestGhost ?? matchResult.avgGhost;
  }
  return null;
}
