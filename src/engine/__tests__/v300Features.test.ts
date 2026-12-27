import { describe, expect, it, vi } from 'vitest';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import type { CameraKeyframe, Trip, Waypoint } from '../../types/timeline';
import { sanitizeSettingsForEntitlement } from '../../utils/entitlements';
import { haversineMeters } from '../../utils/geo';
import { APP_VERSION, DEFAULT_SETTINGS } from '../../utils/settings';
import { precacheCorridorTiles, TILE_CACHE_NAME } from '../../utils/tileCache';
import {
  computeGhostSplitDeltaSeconds,
  CORRIDOR_MIN_DISTANCE_M,
  CORRIDOR_MIN_OVERLAP_RATIO,
  formatSplitDelta,
  GHOST_LUT_STEPS,
  matchRecurringCorridors,
  queryGhostElapsedMsAtProgress,
  queryGhostProgressAtElapsedMs,
  selectGhostTableForMode,
} from '../../workers/corridorMatcher';
import { parseTimelineText } from '../../workers/timelineParser';
import { AnimationController } from '../animationController';
import {
  compileCameraSpline,
  createMutableCameraPose,
  evaluateCameraSplineInPlace,
  extractKeyframeViewpoints,
  FREE_MAX_KEYFRAMES,
  generateAutoDirectorKeyframes,
  unwrapBearings,
} from '../keyframeSpline';
import {
  buildSpaceTimeMonolithSpecs,
  computeSpaceTimeAltitudeM,
  SPACE_TIME_BASE_ALTITUDE_M,
  SPACE_TIME_CUBE_LAYER_ID,
  SPACE_TIME_MIN_DWELL_MS,
  SPACE_TIME_PEAK_ALTITUDE_M,
  SpaceTimeCubeWebGLLayer,
} from '../spaceTimeCubeLayer';

function buildSyntheticCommuteTrip(options: {
  id: string;
  dateKey: string;
  startTimeMs: number;
  durationMs: number;
  latOffset?: number;
  lngOffset?: number;
  prependPrefixLeg?: boolean;
  appendSuffixLeg?: boolean;
  mode?: Waypoint['mode'];
}): Trip {
  const latOff = options.latOffset ?? 0;
  const lngOff = options.lngOffset ?? 0;
  const mode = options.mode ?? 'DRIVING';
  const points: Array<{ lat: number; lng: number; t: number }> = [];

  // Optional prefix leg before the shared corridor (tests trimmed sub-corridor matching)
  const prefixMs = options.prependPrefixLeg ? 10 * 60_000 : 0;
  if (options.prependPrefixLeg) {
    for (let i = 0; i < 6; i++) {
      const f = i / 6;
      points.push({
        lat: 50.060 + f * (50.075 - 50.060),
        lng: 14.395 + f * (14.410 - 14.395),
        t: options.startTimeMs + f * prefixMs,
      });
    }
  }

  // Core ~3.2 km recurring city commute corridor from (50.075, 14.410) -> (50.104, 14.410)
  const coreStartMs = options.startTimeMs + prefixMs;
  const coreSteps = 32;
  for (let i = 0; i <= coreSteps; i++) {
    const f = i / coreSteps;
    const lat = 50.075 + f * 0.029 + latOff;
    const lng = 14.410 + Math.sin(f * Math.PI) * 0.0012 + lngOff;
    points.push({
      lat,
      lng,
      t: coreStartMs + f * options.durationMs,
    });
  }

  // Optional suffix leg after the shared corridor
  if (options.appendSuffixLeg) {
    const suffixStartMs = coreStartMs + options.durationMs;
    const suffixMs = 8 * 60_000;
    for (let i = 1; i <= 5; i++) {
      const f = i / 5;
      points.push({
        lat: 50.104 + f * 0.014,
        lng: 14.410 + f * 0.015,
        t: suffixStartMs + f * suffixMs,
      });
    }
  }

  let cumDist = 0;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  const waypoints: Waypoint[] = points.map((p, idx) => {
    if (idx > 0) {
      cumDist += haversineMeters(
        points[idx - 1].lat,
        points[idx - 1].lng,
        p.lat,
        p.lng
      );
    }
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    minLng = Math.min(minLng, p.lng);
    maxLng = Math.max(maxLng, p.lng);
    return {
      lat: p.lat,
      lng: p.lng,
      timestampMs: p.t,
      mode,
      speedKmh: 28,
      bearing: 0,
      cumulativeDistanceM: cumDist,
    };
  });

  const endTimeMs = points[points.length - 1].t;

  return {
    id: options.id,
    dateKey: options.dateKey,
    title: `Commute ${options.dateKey}`,
    startTimeMs: options.startTimeMs,
    endTimeMs,
    durationMs: endTimeMs - options.startTimeMs,
    distanceM: cumDist,
    modes: [mode],
    waypoints,
    segments: [
      {
        id: `${options.id}-seg-0`,
        kind: 'ACTIVITY',
        mode,
        subtype: mode === 'DRIVING' ? 'DRIVING' : 'CYCLING',
        startTimeMs: options.startTimeMs,
        endTimeMs,
        durationMs: endTimeMs - options.startTimeMs,
        distanceM: cumDist,
        avgSpeedKmh: 28,
        maxSpeedKmh: 36,
        startWaypointIndex: 0,
        endWaypointIndex: waypoints.length - 1,
        label: 'Commute',
      },
    ],
    visits: [],
    bounds: [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
  };
}

describe('v3.4.0 Version & Build Metadata', () => {
  it('exposes semantic version v3.4.0', () => {
    expect(APP_VERSION).toBe('v3.4.0');
  });
});

describe('v3.0.0 Chrono-Ghost Pace Racing & Recurring Corridor Duel', () => {
  it('detects recurring corridors (>=1.2km, <=350m anchors, >=72% overlap) including trimmed sub-corridors and rejects unrelated routes', () => {
    const activeDay = buildSyntheticCommuteTrip({
      id: 'day-2026-03-10',
      dateKey: '2026-03-10',
      startTimeMs: Date.UTC(2026, 2, 10, 8, 0, 0),
      durationMs: 12 * 60_000, // 12 min
    });
    expect(activeDay.distanceM).toBeGreaterThan(CORRIDOR_MIN_DISTANCE_M);

    // Faster personal best run with slight GPS jitter (~25m)
    const fastHistorical = buildSyntheticCommuteTrip({
      id: 'day-2026-03-04',
      dateKey: '2026-03-04',
      startTimeMs: Date.UTC(2026, 2, 4, 8, 5, 0),
      durationMs: 10 * 60_000, // 10 min (Personal Best)
      latOffset: 0.00018,
      lngOffset: 0.00015,
    });

    // Previous slower run embedded inside a longer day (trimmed sub-corridor!)
    const prevLongDay = buildSyntheticCommuteTrip({
      id: 'day-2026-03-09',
      dateKey: '2026-03-09',
      startTimeMs: Date.UTC(2026, 2, 9, 7, 50, 0),
      durationMs: 14 * 60_000, // 14 min on shared sub-corridor
      prependPrefixLeg: true,
      appendSuffixLeg: true,
    });

    // Completely unrelated trip in another part of the city
    const unrelatedDay = buildSyntheticCommuteTrip({
      id: 'day-2026-03-08',
      dateKey: '2026-03-08',
      startTimeMs: Date.UTC(2026, 2, 8, 9, 0, 0),
      durationMs: 11 * 60_000,
      latOffset: 0.12,
      lngOffset: 0.18,
    });

    const result = matchRecurringCorridors(activeDay, [
      activeDay,
      fastHistorical,
      prevLongDay,
      unrelatedDay,
    ]);

    expect(result.matchCount).toBe(2);
    expect(result.matches.every((m) => m.overlapRatio >= CORRIDOR_MIN_OVERLAP_RATIO)).toBe(true);
    expect(result.bestGhost).not.toBeNull();
    expect(result.prevGhost).not.toBeNull();
    expect(result.avgGhost).not.toBeNull();

    // Ranking verification: Personal Best is the 10-min run; Previous Run is 2026-03-09
    expect(result.bestGhost!.sourceTripId).toBe('day-2026-03-04');
    expect(result.bestGhost!.totalDurationMs).toBeCloseTo(10 * 60_000, -3);
    expect(result.prevGhost!.sourceTripId).toBe('day-2026-03-09');
    expect(result.avgGhost!.totalDurationMs).toBeCloseTo(12 * 60_000, -3);

    // Pre-allocated 1,000-step monotonic Float64Array LUT
    expect(result.avgGhost!.steps).toBe(GHOST_LUT_STEPS);
    expect(result.avgGhost!.elapsedMsAtProgress).toBeInstanceOf(Float64Array);
    expect(result.avgGhost!.elapsedMsAtProgress.length).toBe(GHOST_LUT_STEPS + 1);
    for (let k = 1; k <= GHOST_LUT_STEPS; k++) {
      expect(result.avgGhost!.elapsedMsAtProgress[k]).toBeGreaterThanOrEqual(
        result.avgGhost!.elapsedMsAtProgress[k - 1]
      );
    }

    // v3.4.0: AVG, BEST, and PREV ghost modes are all unconditionally unlocked
    expect(selectGhostTableForMode(result, 'AVG', false)?.kind).toBe('AVG');
    expect(selectGhostTableForMode(result, 'BEST', false)?.kind).toBe('BEST');
    expect(selectGhostTableForMode(result, 'BEST', true)?.kind).toBe('BEST');
    expect(selectGhostTableForMode(result, 'PREV', true)?.kind).toBe('PREV');
    expect(selectGhostTableForMode(result, 'OFF', true)).toBeNull();
  });

  it('performs O(1) ghost split-delta interpolation and tracks live overtake crossings in AnimationController', () => {
    const activeDay = buildSyntheticCommuteTrip({
      id: 'active-run',
      dateKey: '2026-03-11',
      startTimeMs: Date.UTC(2026, 2, 11, 8, 0, 0),
      durationMs: 12 * 60_000, // 720s
    });
    const fasterGhostDay = buildSyntheticCommuteTrip({
      id: 'fast-ghost',
      dateKey: '2026-03-05',
      startTimeMs: Date.UTC(2026, 2, 5, 8, 0, 0),
      durationMs: 10 * 60_000, // 600s
    });

    const match = matchRecurringCorridors(activeDay, [fasterGhostDay]);
    const bestTable = match.bestGhost!;

    // At 50% spatial progress: ghost elapsed ~300s, active elapsed 360s -> +60s (+01:00 behind)
    const ghostMidMs = queryGhostElapsedMsAtProgress(bestTable, 0.5);
    expect(ghostMidMs).toBeCloseTo(300_000, -3);

    const behindDelta = computeGhostSplitDeltaSeconds(360_000, bestTable, 0.5);
    expect(behindDelta).toBeCloseTo(60, 0);
    expect(formatSplitDelta(behindDelta)).toBe('+01:00');

    // If active reaches 50% in 216s -> -84s (-01:24 ahead!)
    const aheadDelta = computeGhostSplitDeltaSeconds(216_000, bestTable, 0.5);
    expect(aheadDelta).toBeCloseTo(-84, 0);
    expect(formatSplitDelta(aheadDelta)).toBe('-01:24');

    // Inverse lookup: at 300s elapsed, ghost is at ~50% spatial progress
    const pGhost = queryGhostProgressAtElapsedMs(bestTable, 300_000);
    expect(pGhost).toBeCloseTo(0.5, 2);

    // Wire into AnimationController and verify live zero-alloc ghost telemetry fields
    const ctrl = new AnimationController();
    ctrl.loadTrip(activeDay, false);
    ctrl.setGhostTable(bestTable);
    const midSnap = ctrl.seekDeterministicProgress(0.5);
    expect(midSnap).not.toBeNull();
    expect(midSnap!.ghostActive).toBe(true);
    expect(midSnap!.ghostProgress).toBeGreaterThan(0.55); // Faster ghost is further ahead
    expect(midSnap!.ghostDeltaSeconds).toBeGreaterThan(45); // Player is behind faster ghost
    ctrl.destroy();
  });
});

describe('v3.0.0 3D Space-Time Cube Mode (Vertical Time-Extrusion)', () => {
  it('maps normalized trip clock time [0..1] linearly & monotonically from 35m to 560m', () => {
    expect(computeSpaceTimeAltitudeM(0)).toBe(SPACE_TIME_BASE_ALTITUDE_M);
    expect(computeSpaceTimeAltitudeM(1)).toBe(SPACE_TIME_PEAK_ALTITUDE_M);
    expect(computeSpaceTimeAltitudeM(0.5)).toBeCloseTo(
      (SPACE_TIME_BASE_ALTITUDE_M + SPACE_TIME_PEAK_ALTITUDE_M) / 2,
      6
    );
    // Clamped cleanly outside [0, 1]
    expect(computeSpaceTimeAltitudeM(-0.5)).toBe(SPACE_TIME_BASE_ALTITUDE_M);
    expect(computeSpaceTimeAltitudeM(1.5)).toBe(SPACE_TIME_PEAK_ALTITUDE_M);

    let prevAlt = -Infinity;
    for (let i = 0; i <= 100; i++) {
      const alt = computeSpaceTimeAltitudeM(i / 100);
      expect(alt).toBeGreaterThan(prevAlt);
      prevAlt = alt;
    }
  });

  it('extrudes 3D Glass Dwell Monoliths strictly for stops >= 3 min with height proportional to dwell duration', () => {
    const startMs = Date.UTC(2026, 2, 10, 8, 0, 0);
    const endMs = Date.UTC(2026, 2, 10, 18, 0, 0); // 10h day

    const trip: Trip = {
      id: 'cube-trip',
      dateKey: '2026-03-10',
      title: 'Cube Test Day',
      startTimeMs: startMs,
      endTimeMs: endMs,
      durationMs: endMs - startMs,
      distanceM: 5000,
      modes: ['WALKING'],
      waypoints: [],
      segments: [],
      bounds: [
        [14.4, 50.07],
        [14.44, 50.1],
      ],
      visits: [
        {
          id: 'brief-stop',
          name: 'Quick Transfer',
          lat: 50.08,
          lng: 14.41,
          startTimeMs: startMs + 60 * 60_000,
          endTimeMs: startMs + 62 * 60_000,
          dwellDurationMs: 2 * 60_000, // < 3 min -> excluded
        },
        {
          id: 'short-cafe',
          name: 'Espresso Bar',
          lat: 50.085,
          lng: 14.42,
          startTimeMs: startMs + 2 * 3600_000,
          endTimeMs: startMs + 2.5 * 3600_000,
          dwellDurationMs: 30 * 60_000, // 30 min
        },
        {
          id: 'long-office',
          name: 'Design Studio',
          lat: 50.09,
          lng: 14.43,
          startTimeMs: startMs + 4 * 3600_000,
          endTimeMs: startMs + 7 * 3600_000,
          dwellDurationMs: 180 * 60_000, // 3 hours (6x longer dwell)
        },
      ],
    };

    const specs = buildSpaceTimeMonolithSpecs(trip);
    expect(specs.length).toBe(2);
    expect(specs.every((s) => s.dwellDurationMs >= SPACE_TIME_MIN_DWELL_MS)).toBe(true);
    expect(specs[0].visitId).toBe('short-cafe');
    expect(specs[1].visitId).toBe('long-office');

    // Extrudes from street level (0m) up to departure altitude
    expect(specs[0].baseAltitudeM).toBe(0);
    expect(specs[0].topAltitudeM).toBeGreaterThan(specs[0].arrivalAltitudeM);

    // Dwell extrusion delta is strictly proportional to dwell duration (6x ratio)
    const ratio = specs[1].dwellHeightDeltaM / specs[0].dwellHeightDeltaM;
    expect(ratio).toBeCloseTo(6.0, 5);

    // Layer metadata & Pro entitlement sanitization
    const layer = new SpaceTimeCubeWebGLLayer();
    expect(layer.id).toBe(SPACE_TIME_CUBE_LAYER_ID);
    expect(layer.renderingMode).toBe('3d');

    const proCubeSettings = {
      ...DEFAULT_SETTINGS,
      graphics: { ...DEFAULT_SETTINGS.graphics, spaceTimeCube: true },
    };
    expect(sanitizeSettingsForEntitlement(proCubeSettings, false).graphics.spaceTimeCube).toBe(
      true
    );
    expect(sanitizeSettingsForEntitlement(proCubeSettings, true).graphics.spaceTimeCube).toBe(
      true
    );
  });
});

describe('v3.0.0 DJI-Style Cinematic Camera Keyframes & Bezier Flight Paths', () => {
  it('unwraps 360° bearings via shortest-angle [-180°, +180°] and interpolates 350° -> 10° smoothly through 0°', () => {
    const unwrappedForward = unwrapBearings([350, 10, 35]);
    expect(unwrappedForward[0]).toBe(350);
    expect(unwrappedForward[1]).toBe(370); // +20° instead of -340°
    expect(unwrappedForward[2]).toBe(395);

    const unwrappedBackward = unwrapBearings([10, 350, 320]);
    expect(unwrappedBackward[0]).toBe(10);
    expect(unwrappedBackward[1]).toBe(-10); // -20° instead of +340°
    expect(unwrappedBackward[2]).toBe(-40);

    const kfs: CameraKeyframe[] = [
      {
        id: 'kf-1',
        progress: 0,
        lng: 14.4,
        lat: 50.08,
        zoom: 16,
        pitch: 60,
        bearing: 350,
        speedMultiplier: 1,
        orbitDegPerSec: 0,
      },
      {
        id: 'kf-2',
        progress: 1,
        lng: 14.42,
        lat: 50.09,
        zoom: 14,
        pitch: 45,
        bearing: 10,
        speedMultiplier: 1.5,
        orbitDegPerSec: 0,
      },
    ];

    const spline = compileCameraSpline(kfs);
    const pose = createMutableCameraPose();

    expect(evaluateCameraSplineInPlace(spline, 0.5, 0, pose)).toBe(true);
    // Halfway between 350° and 10° MUST be 0°/360° (NOT 180°!)
    const distFromNorth = Math.min(pose.bearing, 360 - pose.bearing);
    expect(distFromNorth).toBeLessThan(0.5);
    expect(pose.unwrappedBearing).toBeCloseTo(360, 1);
  });

  it('maintains C1 derivative continuity across interior multi-keyframe knots with zero-allocation evaluation', () => {
    const kfs: CameraKeyframe[] = [
      {
        id: 'k0',
        progress: 0.0,
        lng: 14.40,
        lat: 50.08,
        zoom: 16.4,
        pitch: 64,
        bearing: 340,
        speedMultiplier: 0.8,
        orbitDegPerSec: 0,
      },
      {
        id: 'k1',
        progress: 0.4,
        lng: 14.415,
        lat: 50.088,
        zoom: 15.0,
        pitch: 56,
        bearing: 20,
        speedMultiplier: 1.3,
        orbitDegPerSec: 0,
      },
      {
        id: 'k2',
        progress: 0.75,
        lng: 14.428,
        lat: 50.082,
        zoom: 16.0,
        pitch: 60,
        bearing: 110,
        speedMultiplier: 0.7,
        orbitDegPerSec: 18,
      },
      {
        id: 'k3',
        progress: 1.0,
        lng: 14.418,
        lat: 50.085,
        zoom: 13.0,
        pitch: 42,
        bearing: 210,
        speedMultiplier: 1.0,
        orbitDegPerSec: 0,
      },
    ];

    const spline = compileCameraSpline(kfs);
    const eps = 1e-5;
    const poseLeft = createMutableCameraPose();
    const poseKnot = createMutableCameraPose();
    const poseRight = createMutableCameraPose();

    for (const knotP of [0.4, 0.75]) {
      evaluateCameraSplineInPlace(spline, knotP - eps, 0, poseLeft);
      evaluateCameraSplineInPlace(spline, knotP, 0, poseKnot);
      evaluateCameraSplineInPlace(spline, knotP + eps, 0, poseRight);

      // Left and right first derivatives must match (C1 continuous)
      const leftDLng = (poseKnot.lng - poseLeft.lng) / eps;
      const rightDLng = (poseRight.lng - poseKnot.lng) / eps;
      expect(leftDLng).toBeCloseTo(rightDLng, 2);

      const leftDZoom = (poseKnot.zoom - poseLeft.zoom) / eps;
      const rightDZoom = (poseRight.zoom - poseKnot.zoom) / eps;
      expect(leftDZoom).toBeCloseTo(rightDZoom, 1);

      const leftDBearing = (poseKnot.unwrappedBearing - poseLeft.unwrappedBearing) / eps;
      const rightDBearing = (poseRight.unwrappedBearing - poseKnot.unwrappedBearing) / eps;
      expect(leftDBearing).toBeCloseTo(rightDBearing, 1);
    }
  });

  it('generates a 4-keyframe Auto-Director cinema sequence and feeds viewpoints into tileCache pre-staging', async () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const day1 = parsed.dayTrips[0];
    const autoKfs = generateAutoDirectorKeyframes(day1, true);

    expect(FREE_MAX_KEYFRAMES).toBe(2);
    expect(autoKfs.length).toBe(4);
    expect(autoKfs[0].progress).toBe(0);
    expect(autoKfs[3].progress).toBe(1);
    // Hero stop keyframe includes 360° orbit
    expect(autoKfs[2].orbitDegPerSec).toBeGreaterThan(0);

    // Feed keyframe viewpoints into tileCache.ts pre-staging
    const viewpoints = extractKeyframeViewpoints(autoKfs);
    expect(viewpoints.length).toBe(4);

    const store = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (req: RequestInfo | URL) => {
        const key = typeof req === 'string' ? req : req.toString();
        return store.get(key)?.clone();
      }),
      put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
        const key = typeof req === 'string' ? req : req.toString();
        store.set(key, res.clone());
      }),
      keys: vi.fn(async () => Array.from(store.keys()).map((u) => new Request(u))),
      delete: vi.fn(async () => true),
      add: vi.fn(async () => undefined),
      addAll: vi.fn(async () => undefined),
      matchAll: vi.fn(async () => []),
    } as unknown as Cache;

    const storage = {
      open: vi.fn(async (name: string) => {
        expect(name).toBe(TILE_CACHE_NAME);
        return cache;
      }),
      has: vi.fn(async () => true),
      delete: vi.fn(async () => true),
      keys: vi.fn(async () => [TILE_CACHE_NAME]),
      match: vi.fn(async () => undefined),
    } as unknown as CacheStorage;

    const baseFetch = vi.fn(async () => new Response('pbf', { status: 200 }));
    const res = await precacheCorridorTiles(
      [{ lat: day1.waypoints[0].lat, lng: day1.waypoints[0].lng }],
      'DAYLIGHT',
      undefined,
      {
        styleSources: {
          'openfreemap-3d': {
            type: 'vector',
            tiles: ['https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf'],
          },
        },
        keyframeViewpoints: viewpoints,
        fetchFn: baseFetch as unknown as typeof fetch,
        cacheStorage: storage,
      }
    );

    expect(res.total).toBeGreaterThan(0);
    expect(res.downloaded).toBe(res.total);
    expect(store.size).toBeGreaterThan(0);
  });
});
