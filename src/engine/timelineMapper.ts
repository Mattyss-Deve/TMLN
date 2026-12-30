import type {
  ActivitySubtype,
  TimelineScaleMode,
  TransportMode,
  Trip,
} from '../types/timeline';
import { formatClock, formatDuration } from '../utils/format';
import { clamp } from '../utils/geo';

export const STORY_STOP_NODE_WIDTH = 0.035; // 3.5% fixed width per mid-day stop node
export const STORY_MAX_STOPS_TOTAL_WIDTH = 0.22; // Total mid-day stops never exceed 22%
export const STORY_MIN_MOVING_LEG_WIDTH = 0.08; // Every morning hop gets >= 8% breathable width

export type TimelineBlockKind = 'MOVING' | 'STOP';

export interface TimelineSegmentLayout {
  id: string;
  kind: TimelineBlockKind;
  startU: number; // 0..1 on scrubber bar
  endU: number; // 0..1 on scrubber bar
  widthU: number;
  startTimeMs: number;
  endTimeMs: number;
  durationSec: number;
  mode: TransportMode;
  subtype: ActivitySubtype;
  label: string;
  visitId?: string;
  color: string;
  startLineProgress: number;
  endLineProgress: number;
}

export interface TrimmedStaySummary {
  visitId?: string;
  placeName: string;
  edgeTimeMs: number;
  durationMs: number;
  summaryText: string;
  compactEdgeLabel: string;
}

export interface AdjacentChapterTarget {
  u: number;
  timeMs: number;
  segment: TimelineSegmentLayout;
  index: number;
}

export interface StoryTimelineMap {
  readonly mode: TimelineScaleMode;
  readonly tripId: string;
  readonly fullStartTimeMs: number;
  readonly fullEndTimeMs: number;
  readonly activeStartTimeMs: number;
  readonly activeEndTimeMs: number;
  readonly startSummary: TrimmedStaySummary | null;
  readonly endSummary: TrimmedStaySummary | null;
  readonly segments: readonly TimelineSegmentLayout[];
  readonly movingCount: number;
  readonly stopCount: number;
  storyProgressToWallTimeMs: (u: number) => number;
  wallTimeMsToStoryProgress: (tMs: number) => number;
  storyProgressToRouteProgress: (u: number) => number;
  getSegmentLayout: () => readonly TimelineSegmentLayout[];
  getSegmentAtProgress: (u: number) => TimelineSegmentLayout | null;
  resolveAdjacentChapterTarget: (
    currentU: number,
    delta: -1 | 1
  ) => AdjacentChapterTarget | null;
}

interface RawBlock {
  id: string;
  kind: TimelineBlockKind;
  startTimeMs: number;
  endTimeMs: number;
  mode: TransportMode;
  subtype: ActivitySubtype;
  label: string;
  visitId?: string;
}

function defaultSubtypeForMode(mode: TransportMode): ActivitySubtype {
  switch (mode) {
    case 'WALKING':
      return 'WALKING';
    case 'DRIVING':
      return 'DRIVING';
    case 'CYCLING':
      return 'CYCLING';
    case 'FLYING':
      return 'FLYING';
    case 'TRANSIT':
      return 'TRAIN';
    case 'STILL':
    default:
      return 'STILL';
  }
}

export function getStorySegmentColor(
  mode: TransportMode,
  subtype?: ActivitySubtype,
  isStop = false
): string {
  if (isStop || mode === 'STILL') return 'rgba(156, 163, 175, 0.42)';
  if (subtype === 'SUBWAY') return '#8b5cf6';
  if (mode === 'FLYING' || subtype === 'FLYING') return '#38BDF8';
  if (
    subtype === 'TRAM' ||
    subtype === 'TRAIN' ||
    (mode === 'TRANSIT' && subtype !== 'BUS')
  ) {
    return '#fbbf24';
  }
  if (mode === 'DRIVING' || subtype === 'BUS') return '#38BDF8';
  if (mode === 'CYCLING' || subtype === 'CYCLING') return '#22d3ee';
  return '#34d399';
}

function formatCompactHoursMins(durationMs: number): string {
  const totalMin = Math.max(1, Math.round(durationMs / 60_000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h >= 1) {
    return m >= 15 && h < 4 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${totalMin}m`;
}

function cleanPlaceTag(rawName: string | undefined, fallback: string): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return fallback;
  return trimmed.length > 18 ? `${trimmed.slice(0, 17).trimEnd()}…` : trimmed;
}

function shortLowerPlaceTag(rawName: string | undefined): string {
  const trimmed = (rawName || '').trim();
  if (!trimmed) return 'stay';
  const firstWord = trimmed.split(/[\s,·—–-]+/)[0] || trimmed;
  const clean = firstWord.length > 10 ? firstWord.slice(0, 10) : firstWord;
  return clean.toLowerCase();
}

function extractOrderedBlocks(trip: Trip): RawBlock[] {
  const raw: RawBlock[] = [];
  const fullStart = trip.startTimeMs;
  const fullEnd = Math.max(fullStart, trip.endTimeMs);

  const visitById = new Map(trip.visits.map((v) => [v.id, v]));

  if (trip.segments.length > 0) {
    const sorted = [...trip.segments].sort((a, b) => a.startTimeMs - b.startTimeMs);
    for (let i = 0; i < sorted.length; i++) {
      const seg = sorted[i];
      const s = clamp(seg.startTimeMs, fullStart, fullEnd);
      const e = clamp(seg.endTimeMs, s, fullEnd);
      if (e <= s && sorted.length > 1) continue;

      const isStop = seg.kind === 'VISIT' || seg.mode === 'STILL';
      const linkedVisit = seg.visitId ? visitById.get(seg.visitId) : undefined;
      raw.push({
        id: seg.id || `seg-${i}`,
        kind: isStop ? 'STOP' : 'MOVING',
        startTimeMs: s,
        endTimeMs: e,
        mode: isStop ? 'STILL' : seg.mode,
        subtype: isStop ? 'STILL' : seg.subtype ?? defaultSubtypeForMode(seg.mode),
        label: linkedVisit?.name || seg.label || (isStop ? 'Stop' : seg.mode),
        visitId: seg.visitId ?? linkedVisit?.id,
      });
    }
  } else if (trip.visits.length > 0) {
    // Derive alternating MOVING / STOP blocks cleanly from visits + day boundaries
    const sortedVisits = [...trip.visits].sort((a, b) => a.startTimeMs - b.startTimeMs);
    let cursor = fullStart;
    for (let i = 0; i < sortedVisits.length; i++) {
      const v = sortedVisits[i];
      const vs = clamp(v.startTimeMs, cursor, fullEnd);
      const ve = clamp(v.endTimeMs, vs, fullEnd);
      if (vs > cursor + 1000) {
        const moveMode = inferModeInWindow(trip, cursor, vs);
        raw.push({
          id: `move-${i}`,
          kind: 'MOVING',
          startTimeMs: cursor,
          endTimeMs: vs,
          mode: moveMode,
          subtype: defaultSubtypeForMode(moveMode),
          label: trip.title || 'Journey',
        });
      }
      raw.push({
        id: v.id || `visit-${i}`,
        kind: 'STOP',
        startTimeMs: vs,
        endTimeMs: ve,
        mode: 'STILL',
        subtype: 'STILL',
        label: v.name || 'Stop',
        visitId: v.id,
      });
      cursor = ve;
    }
    if (fullEnd > cursor + 1000) {
      const moveMode = inferModeInWindow(trip, cursor, fullEnd);
      raw.push({
        id: 'move-tail',
        kind: 'MOVING',
        startTimeMs: cursor,
        endTimeMs: fullEnd,
        mode: moveMode,
        subtype: defaultSubtypeForMode(moveMode),
        label: trip.title || 'Journey',
      });
    }
  }

  if (raw.length === 0) {
    const movingMode = trip.modes.find((m) => m !== 'STILL');
    const primaryMode: TransportMode =
      movingMode ?? (trip.modes.includes('STILL') ? 'STILL' : 'WALKING');
    raw.push({
      id: 'whole-day',
      kind: primaryMode === 'STILL' ? 'STOP' : 'MOVING',
      startTimeMs: fullStart,
      endTimeMs: fullEnd,
      mode: primaryMode,
      subtype: defaultSubtypeForMode(primaryMode),
      label: trip.title || 'Journey',
    });
  }

  // Coalesce consecutive STOP blocks & snap tiny micro-gaps seamlessly so timeline is contiguous
  const merged: RawBlock[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i];
    const prev = merged[merged.length - 1];
    if (prev && prev.kind === 'STOP' && cur.kind === 'STOP') {
      const prevDur = prev.endTimeMs - prev.startTimeMs;
      const curDur = cur.endTimeMs - cur.startTimeMs;
      prev.endTimeMs = Math.max(prev.endTimeMs, cur.endTimeMs);
      if (curDur > prevDur) {
        prev.label = cur.label;
        prev.visitId = cur.visitId ?? prev.visitId;
      }
      continue;
    }
    if (prev && cur.startTimeMs > prev.endTimeMs) {
      const gapMs = cur.startTimeMs - prev.endTimeMs;
      if (gapMs >= 60_000) {
        // Explicit gap > 1m becomes a STOP dwell unless it overlaps a visit
        const matchingVisit = trip.visits.find(
          (v) => v.startTimeMs <= cur.startTimeMs && v.endTimeMs >= prev.endTimeMs
        );
        if (prev.kind === 'STOP') {
          prev.endTimeMs = cur.startTimeMs;
        } else if (cur.kind === 'STOP') {
          cur.startTimeMs = prev.endTimeMs;
        } else {
          merged.push({
            id: matchingVisit ? `gap-${matchingVisit.id}` : `gap-stop-${i}`,
            kind: 'STOP',
            startTimeMs: prev.endTimeMs,
            endTimeMs: cur.startTimeMs,
            mode: 'STILL',
            subtype: 'STILL',
            label: matchingVisit?.name || 'Stop',
            visitId: matchingVisit?.id,
          });
        }
      } else {
        // Close sub-minute boundary seam
        cur.startTimeMs = prev.endTimeMs;
      }
    } else if (prev && cur.startTimeMs < prev.endTimeMs) {
      cur.startTimeMs = prev.endTimeMs;
      if (cur.endTimeMs < cur.startTimeMs) {
        cur.endTimeMs = cur.startTimeMs;
      }
    }
    merged.push({ ...cur });
  }

  return merged;
}

function inferModeInWindow(
  trip: Trip,
  startMs: number,
  endMs: number
): TransportMode {
  for (let i = 0; i < trip.waypoints.length; i++) {
    const wp = trip.waypoints[i];
    if (wp.timestampMs >= startMs && wp.timestampMs <= endMs && wp.mode !== 'STILL') {
      return wp.mode;
    }
  }
  return trip.modes.find((m) => m !== 'STILL') ?? 'WALKING';
}

/**
 * Water-filling allocator distributing `budget` across `durationsSec` proportional to
 * `sqrt(durationSec)` while guaranteeing every leg receives at least `minFloor`
 * (scaled down cleanly only if `count * minFloor > budget`).
 */
function allocateSqrtLegWidths(
  durationsSec: number[],
  budget: number,
  minFloor: number
): number[] {
  const n = durationsSec.length;
  if (n === 0 || budget <= 0) return [];
  const effectiveFloor = Math.min(minFloor, budget / n);
  const widths = new Array<number>(n).fill(0);
  const locked = new Array<boolean>(n).fill(false);
  const weights = durationsSec.map((d) => Math.sqrt(Math.max(1, d)));

  let remainingBudget = budget;
  let changed = true;

  while (changed) {
    changed = false;
    let weightSum = 0;
    for (let i = 0; i < n; i++) {
      if (!locked[i]) weightSum += weights[i];
    }
    if (weightSum <= 0) break;

    for (let i = 0; i < n; i++) {
      if (locked[i]) continue;
      const share = (weights[i] / weightSum) * remainingBudget;
      if (share < effectiveFloor - 1e-12) {
        widths[i] = effectiveFloor;
        locked[i] = true;
        remainingBudget = Math.max(0, remainingBudget - effectiveFloor);
        changed = true;
      }
    }
  }

  let finalWeightSum = 0;
  for (let i = 0; i < n; i++) {
    if (!locked[i]) finalWeightSum += weights[i];
  }
  for (let i = 0; i < n; i++) {
    if (!locked[i]) {
      widths[i] =
        finalWeightSum > 0
          ? (weights[i] / finalWeightSum) * remainingBudget
          : remainingBudget / Math.max(1, n);
    }
  }

  return widths;
}

function lookupLineProgressAtTime(
  timeMs: number,
  times?: Float64Array,
  lineProgress?: Float64Array,
  fallbackStartMs = 0,
  fallbackEndMs = 1
): number {
  if (times && lineProgress && times.length > 0 && times.length === lineProgress.length) {
    const count = times.length;
    if (timeMs <= times[0]) return clamp(lineProgress[0], 0, 1);
    if (timeMs >= times[count - 1]) return clamp(lineProgress[count - 1], 0, 1);
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (times[mid] <= timeMs) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const i1 = Math.min(count - 1, lo + 1);
    const span = times[i1] - times[lo];
    const alpha = span > 0 ? clamp((timeMs - times[lo]) / span, 0, 1) : 0;
    return clamp(lineProgress[lo] + (lineProgress[i1] - lineProgress[lo]) * alpha, 0, 1);
  }
  const span = Math.max(1, fallbackEndMs - fallbackStartMs);
  return clamp((timeMs - fallbackStartMs) / span, 0, 1);
}

/**
 * Builds the Non-Linear "Story-Time" (default) or Linear "24h Clock" timeline
 * mapper for a day/journey (`v4.1.0`):
 * - Trims leading/trailing static home/overnight stays in `'story'` mode and
 *   surfaces them as crisp edge metadata (`startSummary` / `endSummary`).
 * - Compresses every mid-day stop dwell to a fixed compact node (`3.5%`, capped at
 *   `22%` total) and allocates the remaining `78%–100%` across movement legs
 *   proportional to `sqrt(legDurationSec)` with an `>= 8%` breathable floor.
 * - Exports fast `O(1)`/`O(log K)` bidirectional converters & chapter navigation.
 */
export function buildStoryTimelineMap(
  trip: Trip,
  mode: TimelineScaleMode = 'story',
  bakedLookup?: { times: Float64Array; lineProgress: Float64Array }
): StoryTimelineMap {
  const fullStartTimeMs = trip.startTimeMs;
  const fullEndTimeMs = Math.max(fullStartTimeMs, trip.endTimeMs);

  const allBlocks = extractOrderedBlocks(trip);
  const hasAnyMoving = allBlocks.some((b) => b.kind === 'MOVING');

  let startSummary: TrimmedStaySummary | null = null;
  let endSummary: TrimmedStaySummary | null = null;
  let activeBlocks = allBlocks;

  if (mode === 'story' && hasAnyMoving) {
    let firstIdx = 0;
    let lastIdx = allBlocks.length - 1;

    // Trim leading motionless static stay at very start of day
    if (firstIdx < lastIdx && allBlocks[firstIdx].kind === 'STOP') {
      const lead = allBlocks[firstIdx];
      const durMs = Math.max(0, lead.endTimeMs - lead.startTimeMs);
      const place = cleanPlaceTag(lead.label, 'Home');
      startSummary = {
        visitId: lead.visitId,
        placeName: place,
        edgeTimeMs: lead.endTimeMs,
        durationMs: durMs,
        summaryText: `Left ${place} · ${formatClock(lead.endTimeMs)}`,
        compactEdgeLabel: formatClock(lead.endTimeMs),
      };
      firstIdx++;
    }

    // Trim trailing motionless static stay at very end of day
    if (lastIdx > firstIdx && allBlocks[lastIdx].kind === 'STOP') {
      const tail = allBlocks[lastIdx];
      const durMs = Math.max(0, tail.endTimeMs - tail.startTimeMs);
      const place = cleanPlaceTag(tail.label, 'Home');
      const compactDur = formatCompactHoursMins(durMs);
      const shortPlace = shortLowerPlaceTag(tail.label);
      endSummary = {
        visitId: tail.visitId,
        placeName: place,
        edgeTimeMs: tail.startTimeMs,
        durationMs: durMs,
        summaryText: `At ${place} · ${formatClock(tail.startTimeMs)} (${formatDuration(durMs)})`,
        compactEdgeLabel:
          durMs >= 15 * 60_000
            ? `${formatClock(tail.startTimeMs)} (+${compactDur} ${shortPlace})`
            : formatClock(tail.startTimeMs),
      };
      lastIdx--;
    }

    activeBlocks = allBlocks.slice(firstIdx, lastIdx + 1);
  }

  const activeStartTimeMs =
    activeBlocks.length > 0 ? activeBlocks[0].startTimeMs : fullStartTimeMs;
  const activeEndTimeMs =
    activeBlocks.length > 0
      ? Math.max(activeStartTimeMs, activeBlocks[activeBlocks.length - 1].endTimeMs)
      : fullEndTimeMs;

  // Compute segment widths `[startU, endU]`
  const widths = new Array<number>(activeBlocks.length).fill(0);

  if (mode === 'clock' || !hasAnyMoving) {
    const span = Math.max(1, activeEndTimeMs - activeStartTimeMs);
    for (let i = 0; i < activeBlocks.length; i++) {
      const b = activeBlocks[i];
      widths[i] = Math.max(0, b.endTimeMs - b.startTimeMs) / span;
    }
  } else {
    const movingIndices: number[] = [];
    const movingDurationsSec: number[] = [];
    const stopIndices: number[] = [];

    for (let i = 0; i < activeBlocks.length; i++) {
      const b = activeBlocks[i];
      if (b.kind === 'MOVING') {
        movingIndices.push(i);
        movingDurationsSec.push(Math.max(1, (b.endTimeMs - b.startTimeMs) / 1000));
      } else {
        stopIndices.push(i);
      }
    }

    const stopCount = stopIndices.length;
    const perStopWidth =
      stopCount > 0
        ? Math.min(STORY_STOP_NODE_WIDTH, STORY_MAX_STOPS_TOTAL_WIDTH / stopCount)
        : 0;
    const totalStopsWidth = stopCount * perStopWidth;
    const movingBudget = Math.max(0.001, 1.0 - totalStopsWidth);

    const movingWidths = allocateSqrtLegWidths(
      movingDurationsSec,
      movingBudget,
      STORY_MIN_MOVING_LEG_WIDTH
    );

    for (let k = 0; k < stopIndices.length; k++) {
      widths[stopIndices[k]] = perStopWidth;
    }
    for (let k = 0; k < movingIndices.length; k++) {
      widths[movingIndices[k]] = movingWidths[k];
    }
  }

  // Normalize widths strictly to sum = 1.0 and construct final immutable segment layout
  const rawSum = widths.reduce((acc, w) => acc + w, 0);
  const segments: TimelineSegmentLayout[] = [];
  let cursorU = 0;
  let movingCount = 0;
  let stopCount = 0;

  for (let i = 0; i < activeBlocks.length; i++) {
    const b = activeBlocks[i];
    const normW =
      rawSum > 0 ? widths[i] / rawSum : 1 / Math.max(1, activeBlocks.length);
    const startU = i === 0 ? 0 : cursorU;
    const endU = i === activeBlocks.length - 1 ? 1 : clamp(cursorU + normW, startU, 1);
    cursorU = endU;

    if (b.kind === 'MOVING') movingCount++;
    else stopCount++;

    segments.push({
      id: b.id,
      kind: b.kind,
      startU,
      endU,
      widthU: endU - startU,
      startTimeMs: b.startTimeMs,
      endTimeMs: b.endTimeMs,
      durationSec: Math.max(0, (b.endTimeMs - b.startTimeMs) / 1000),
      mode: b.mode,
      subtype: b.subtype,
      label: b.label,
      visitId: b.visitId,
      color: getStorySegmentColor(b.mode, b.subtype, b.kind === 'STOP'),
      startLineProgress: lookupLineProgressAtTime(
        b.startTimeMs,
        bakedLookup?.times,
        bakedLookup?.lineProgress,
        fullStartTimeMs,
        fullEndTimeMs
      ),
      endLineProgress: lookupLineProgressAtTime(
        b.endTimeMs,
        bakedLookup?.times,
        bakedLookup?.lineProgress,
        fullStartTimeMs,
        fullEndTimeMs
      ),
    });
  }

  // Pre-build 256-slot lookup bucket for strictly O(1) segment discovery by u
  const LUT_BUCKETS = 256;
  const bucketToSegIdx = new Uint16Array(LUT_BUCKETS + 1);
  let scanIdx = 0;
  for (let b = 0; b <= LUT_BUCKETS; b++) {
    const u = b / LUT_BUCKETS;
    while (scanIdx + 1 < segments.length && segments[scanIdx].endU < u) {
      scanIdx++;
    }
    bucketToSegIdx[b] = scanIdx;
  }

  const findSegmentIndexAtU = (u: number): number => {
    if (segments.length === 0) return -1;
    const clampedU = clamp(Number.isFinite(u) ? u : 0, 0, 1);
    let idx = bucketToSegIdx[Math.min(LUT_BUCKETS, Math.floor(clampedU * LUT_BUCKETS))];
    while (idx + 1 < segments.length && clampedU > segments[idx].endU) {
      idx++;
    }
    while (idx > 0 && clampedU < segments[idx].startU) {
      idx--;
    }
    return idx;
  };

  const storyProgressToWallTimeMs = (u: number): number => {
    if (segments.length === 0) return activeStartTimeMs;
    const clampedU = clamp(Number.isFinite(u) ? u : 0, 0, 1);
    if (clampedU <= 0) return activeStartTimeMs;
    if (clampedU >= 1) return activeEndTimeMs;

    const idx = findSegmentIndexAtU(clampedU);
    const seg = segments[idx];
    const localU =
      seg.widthU > 1e-12 ? clamp((clampedU - seg.startU) / seg.widthU, 0, 1) : 0;
    return seg.startTimeMs + (seg.endTimeMs - seg.startTimeMs) * localU;
  };

  const wallTimeMsToStoryProgress = (tMs: number): number => {
    if (segments.length === 0) return 0;
    if (!Number.isFinite(tMs) || tMs <= activeStartTimeMs) return 0;
    if (tMs >= activeEndTimeMs) return 1;

    // Binary search ordered segments by startTimeMs
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      if (segments[mid].startTimeMs <= tMs) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const seg = segments[lo];
    const spanMs = seg.endTimeMs - seg.startTimeMs;
    const localT = spanMs > 0 ? clamp((tMs - seg.startTimeMs) / spanMs, 0, 1) : 0;
    return clamp(seg.startU + seg.widthU * localT, 0, 1);
  };

  const storyProgressToRouteProgress = (u: number): number => {
    if (segments.length === 0) return 0;
    const clampedU = clamp(Number.isFinite(u) ? u : 0, 0, 1);
    const wallT = storyProgressToWallTimeMs(clampedU);
    if (bakedLookup) {
      return lookupLineProgressAtTime(
        wallT,
        bakedLookup.times,
        bakedLookup.lineProgress,
        fullStartTimeMs,
        fullEndTimeMs
      );
    }
    const idx = findSegmentIndexAtU(clampedU);
    const seg = segments[idx];
    const localU =
      seg.widthU > 1e-12 ? clamp((clampedU - seg.startU) / seg.widthU, 0, 1) : 0;
    return clamp(
      seg.startLineProgress + (seg.endLineProgress - seg.startLineProgress) * localU,
      0,
      1
    );
  };

  const getSegmentAtProgress = (u: number): TimelineSegmentLayout | null => {
    const idx = findSegmentIndexAtU(u);
    return idx >= 0 ? segments[idx] : null;
  };

  const resolveAdjacentChapterTarget = (
    currentU: number,
    delta: -1 | 1
  ): AdjacentChapterTarget | null => {
    if (segments.length === 0) return null;
    const clampedU = clamp(Number.isFinite(currentU) ? currentU : 0, 0, 1);
    const curIdx = findSegmentIndexAtU(clampedU);
    const eps = 0.008;

    if (delta === 1) {
      for (let i = Math.max(0, curIdx); i < segments.length; i++) {
        if (segments[i].startU > clampedU + eps) {
          return {
            u: segments[i].startU,
            timeMs: segments[i].startTimeMs,
            segment: segments[i],
            index: i,
          };
        }
      }
      const last = segments[segments.length - 1];
      return {
        u: 1,
        timeMs: activeEndTimeMs,
        segment: last,
        index: segments.length - 1,
      };
    }

    // delta === -1: jump to start of current chapter if > 1.5% into it, else previous chapter
    const curSeg = segments[curIdx];
    if (curSeg && clampedU - curSeg.startU > Math.max(eps, curSeg.widthU * 0.12)) {
      return {
        u: curSeg.startU,
        timeMs: curSeg.startTimeMs,
        segment: curSeg,
        index: curIdx,
      };
    }
    const prevIdx = Math.max(0, curIdx - 1);
    const prevSeg = segments[prevIdx];
    return {
      u: prevSeg.startU,
      timeMs: prevSeg.startTimeMs,
      segment: prevSeg,
      index: prevIdx,
    };
  };

  return {
    mode,
    tripId: trip.id,
    fullStartTimeMs,
    fullEndTimeMs,
    activeStartTimeMs,
    activeEndTimeMs,
    startSummary,
    endSummary,
    segments,
    movingCount,
    stopCount,
    storyProgressToWallTimeMs,
    wallTimeMsToStoryProgress,
    storyProgressToRouteProgress,
    getSegmentLayout: () => segments,
    getSegmentAtProgress,
    resolveAdjacentChapterTarget,
  };
}
