import { describe, expect, it, vi } from 'vitest';
import {
  computeScrubberAbsoluteProgress,
  computeScrubberNextProgress,
  INLINE_SPEED_PRESETS,
  isFineScrubEngaged,
  resolveAdjacentStopTarget,
  SCRUBBER_FINE_SCALE,
  SCRUBBER_FINE_THRESHOLD_PX,
} from '../../components/PlaybackDock';
import { BUILDING_3D_ZOOM_PRESETS } from '../../components/MapVisualsSheet';
import type { Trip } from '../../types/timeline';
import {
  APP_VERSION,
  BUILDING_3D_FADE_ABOVE,
  BUILDING_3D_FADE_BELOW,
  BUILDING_3D_MIN_HEIGHT_SCALE,
  BUILDING_3D_SOURCE_MINZOOM,
  computeBuilding3DHeightScale,
  computeBuilding3DOpacity,
  computeBuilding3DTransitionProgress,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
  DEFAULT_GRAPHICS,
  DEFAULT_SETTINGS,
} from '../../utils/settings';
import {
  BASE_PYRAMID_MARGIN_TILES,
  computePyramidCorridorTiles,
  DESTINATION_ANCHOR_BUFFER_TILES,
  lngLatToTile,
  MAX_RAM_TILE_ENTRIES,
  precacheCorridorTiles,
  TILE_CACHE_NAME,
} from '../../utils/tileCache';
import {
  AnimationController,
  applyRotationPitchRelief,
  computeLookaheadTangentBearings,
  computeRotationPitchReliefFactor,
  computeRotationReliefPaddingRatio,
  prebakeTripTimeline,
  resolveStabilizedCameraTargets,
  ROTATION_PADDING_TOP_NORMAL_RATIO,
  ROTATION_PADDING_TOP_RELIEF_RATIO,
  ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG,
  ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC,
  shouldLockCameraBearing,
  STATIONARY_BEARING_LOCK_SPEED_MPS,
  stepPhaseLockedCameraInPlace,
  TANGENT_LOOKAHEAD_METERS,
} from '../animationController';
import { createSpringCameraState } from '../springCamera';

function createMockCacheStorage() {
  const store = new Map<string, Response>();
  const cache: Cache = {
    match: vi.fn(async (req: RequestInfo | URL) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      const found = store.get(key);
      return found ? found.clone() : undefined;
    }),
    put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      store.set(key, res.clone());
    }),
    keys: vi.fn(async () => Array.from(store.keys()).map((u) => new Request(u))),
    delete: vi.fn(async (req: RequestInfo | URL) => {
      const key =
        typeof req === 'string'
          ? req
          : req instanceof URL
            ? req.toString()
            : req.url;
      return store.delete(key);
    }),
    add: vi.fn(async () => undefined),
    addAll: vi.fn(async () => undefined),
    matchAll: vi.fn(async () => []),
  };
  const storage: CacheStorage = {
    open: vi.fn(async (name: string) => {
      expect(name).toBe(TILE_CACHE_NAME);
      return cache;
    }),
    has: vi.fn(async () => true),
    delete: vi.fn(async () => true),
    keys: vi.fn(async () => [TILE_CACHE_NAME]),
    match: vi.fn(async () => undefined),
  };
  return { store, cache, storage };
}

function buildMultiStopTrip(): Trip {
  const t0 = Date.UTC(2026, 4, 15, 8, 0, 0);
  const tStop1 = t0 + 30 * 60_000;
  const tStop1End = tStop1 + 25 * 60_000;
  const tStop2 = t0 + 120 * 60_000;
  const tStop2End = tStop2 + 45 * 60_000;
  const tStop3 = t0 + 210 * 60_000;
  const tEnd = t0 + 240 * 60_000;

  return {
    id: 'trip-v350-stops',
    dateKey: '2026-05-15',
    title: 'Střížkov → Holešovice → Karlín',
    startTimeMs: t0,
    endTimeMs: tEnd,
    durationMs: tEnd - t0,
    distanceM: 9400,
    modes: ['WALKING', 'TRANSIT', 'STILL'],
    waypoints: [
      { lat: 50.126, lng: 14.489, timestampMs: t0, mode: 'TRANSIT', speedKmh: 45, bearing: 210, cumulativeDistanceM: 0 },
      { lat: 50.108, lng: 14.442, timestampMs: tStop1, mode: 'STILL', speedKmh: 0, bearing: 210, cumulativeDistanceM: 3800 },
      { lat: 50.108, lng: 14.442, timestampMs: tStop1End, mode: 'WALKING', speedKmh: 5, bearing: 175, cumulativeDistanceM: 3800 },
      { lat: 50.094, lng: 14.451, timestampMs: tStop2, mode: 'STILL', speedKmh: 0, bearing: 160, cumulativeDistanceM: 6100 },
      { lat: 50.094, lng: 14.451, timestampMs: tStop2End, mode: 'TRANSIT', speedKmh: 38, bearing: 220, cumulativeDistanceM: 6100 },
      { lat: 50.082, lng: 14.421, timestampMs: tStop3, mode: 'STILL', speedKmh: 0, bearing: 220, cumulativeDistanceM: 9400 },
      { lat: 50.082, lng: 14.421, timestampMs: tEnd, mode: 'STILL', speedKmh: 0, bearing: 220, cumulativeDistanceM: 9400 },
    ],
    segments: [
      {
        id: 's1',
        kind: 'ACTIVITY',
        mode: 'TRANSIT',
        subtype: 'SUBWAY',
        startTimeMs: t0,
        endTimeMs: tStop1,
        durationMs: tStop1 - t0,
        distanceM: 3800,
        avgSpeedKmh: 45,
        maxSpeedKmh: 65,
        startWaypointIndex: 0,
        endWaypointIndex: 1,
        label: 'Střížkov → Holešovice',
      },
      {
        id: 'v1',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: tStop1,
        endTimeMs: tStop1End,
        durationMs: tStop1End - tStop1,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 1,
        endWaypointIndex: 2,
        visitId: 'visit-1',
        label: 'Holešovice Station',
      },
      {
        id: 's2',
        kind: 'ACTIVITY',
        mode: 'WALKING',
        subtype: 'WALKING',
        startTimeMs: tStop1End,
        endTimeMs: tStop2,
        durationMs: tStop2 - tStop1End,
        distanceM: 2300,
        avgSpeedKmh: 5,
        maxSpeedKmh: 6,
        startWaypointIndex: 2,
        endWaypointIndex: 3,
        label: 'Walk to Karlín',
      },
      {
        id: 'v2',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: tStop2,
        endTimeMs: tStop2End,
        durationMs: tStop2End - tStop2,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 3,
        endWaypointIndex: 4,
        visitId: 'visit-2',
        label: 'Karlín Square',
      },
      {
        id: 's3',
        kind: 'ACTIVITY',
        mode: 'TRANSIT',
        subtype: 'TRAM',
        startTimeMs: tStop2End,
        endTimeMs: tStop3,
        durationMs: tStop3 - tStop2End,
        distanceM: 3300,
        avgSpeedKmh: 38,
        maxSpeedKmh: 50,
        startWaypointIndex: 4,
        endWaypointIndex: 5,
        label: 'Tram to Old Town',
      },
      {
        id: 'v3',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: tStop3,
        endTimeMs: tEnd,
        durationMs: tEnd - tStop3,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 5,
        endWaypointIndex: 6,
        visitId: 'visit-3',
        label: 'Old Town Square',
      },
    ],
    visits: [
      {
        id: 'visit-1',
        name: 'Holešovice Station',
        lat: 50.108,
        lng: 14.442,
        startTimeMs: tStop1,
        endTimeMs: tStop1End,
        dwellDurationMs: tStop1End - tStop1,
      },
      {
        id: 'visit-2',
        name: 'Karlín Square',
        lat: 50.094,
        lng: 14.451,
        startTimeMs: tStop2,
        endTimeMs: tStop2End,
        dwellDurationMs: tStop2End - tStop2,
      },
      {
        id: 'visit-3',
        name: 'Old Town Square',
        lat: 50.082,
        lng: 14.421,
        startTimeMs: tStop3,
        endTimeMs: tEnd,
        dwellDurationMs: tEnd - tStop3,
      },
    ],
    bounds: [
      [14.421, 50.082],
      [14.489, 50.126],
    ],
  };
}

describe('ChronoMap v3.5.0 — Tile Cache Priority Ordering & 2,200 RAM LRU', () => {
  it('enforces priority order: Base Pyramid (z11-13, 3-tile margin) -> Start/End Destination 3-tile blocks -> Chronological Corridor', async () => {
    expect(APP_VERSION).toBe('v3.5.0');
    expect(MAX_RAM_TILE_ENTRIES).toBe(2200);
    expect(BASE_PYRAMID_MARGIN_TILES).toBe(3);
    expect(DESTINATION_ANCHOR_BUFFER_TILES).toBe(3);

    // 14 km west-to-east journey so Start, Mid, and End are separated by many z14 tiles
    const start = { lat: 50.0875, lng: 14.28 };
    const mid = { lat: 50.0875, lng: 14.42 };
    const end = { lat: 50.0875, lng: 14.56 };
    const longStop = { lat: 50.095, lng: 14.39, dwellDurationMs: 3_600_000 };

    const plan = computePyramidCorridorTiles([start, mid, end], undefined, [longStop]);

    // 1. Base Pyramid covers z11, z12, z13 with 3-tile margin
    expect(plan.tier1.every((t) => t.z >= 11 && t.z <= 13)).toBe(true);
    expect(plan.tier1.some((t) => t.z === 11)).toBe(true);
    expect(plan.tier1.some((t) => t.z === 12)).toBe(true);
    expect(plan.tier1.some((t) => t.z === 13)).toBe(true);

    // 2. Destination Anchors contain full 7x7 (3-tile radius) blocks around Start, End, and longest stop
    const startTile = lngLatToTile(start.lng, start.lat, 14);
    const endTile = lngLatToTile(end.lng, end.lat, 14);
    const midTile = lngLatToTile(mid.lng, mid.lat, 14);
    const stopTile = lngLatToTile(longStop.lng, longStop.lat, 14);

    const destKeys = new Set(plan.destinationTiles.map((t) => `${t.z}/${t.x}/${t.y}`));
    const tier2Keys = plan.tier2.map((t) => `${t.z}/${t.x}/${t.y}`);

    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = -3; dy <= 3; dy++) {
        expect(destKeys.has(`14/${startTile.x + dx}/${startTile.y + dy}`)).toBe(true);
        expect(destKeys.has(`14/${endTile.x + dx}/${endTile.y + dy}`)).toBe(true);
        expect(destKeys.has(`14/${stopTile.x + dx}/${stopTile.y + dy}`)).toBe(true);
      }
    }

    // End Destination 3-tile block MUST precede mid-corridor tiles in tier2
    const endIdx = tier2Keys.indexOf(`14/${endTile.x}/${endTile.y}`);
    const midIdx = tier2Keys.indexOf(`14/${midTile.x}/${midTile.y}`);
    expect(endIdx).toBeGreaterThanOrEqual(0);
    expect(midIdx).toBeGreaterThan(endIdx);

    // 3. Verify live fetch order in precacheCorridorTiles (concurrency=1 for deterministic fetch order)
    const fetchOrder: string[] = [];
    const mockFetch = vi.fn(async (url: string) => {
      fetchOrder.push(url);
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });
    const { storage } = createMockCacheStorage();
    const template = 'https://tiles.openfreemap.org/planet/test/{z}/{x}/{y}.pbf';

    const progress = await precacheCorridorTiles([start, mid, end], 'DARK', undefined, {
      visits: [longStop],
      styleSources: {
        'openfreemap-3d': { type: 'vector', tiles: [template] },
      },
      fetchFn: mockFetch as unknown as typeof fetch,
      cacheStorage: storage,
      ramCache: new Map<string, ArrayBuffer>(),
      concurrency: 1,
      timeoutMs: 10_000,
    });

    expect(progress.tier1Total).toBeGreaterThan(0);
    expect(progress.destinationTotal).toBeGreaterThanOrEqual(98); // at least Start 49 + End 49

    const lastBasePyramidIdx = fetchOrder.reduce(
      (maxIdx, u, i) => (/\/(11|12|13)\//.test(u) ? i : maxIdx),
      -1
    );
    const firstZ14Idx = fetchOrder.findIndex((u) => /\/14\//.test(u));
    const endDestFetchIdx = fetchOrder.indexOf(
      `https://tiles.openfreemap.org/planet/test/14/${endTile.x}/${endTile.y}.pbf`
    );
    const midCorridorFetchIdx = fetchOrder.indexOf(
      `https://tiles.openfreemap.org/planet/test/14/${midTile.x}/${midTile.y}.pbf`
    );

    expect(lastBasePyramidIdx).toBeLessThan(firstZ14Idx);
    expect(endDestFetchIdx).toBeGreaterThanOrEqual(firstZ14Idx);
    expect(endDestFetchIdx).toBeLessThan(midCorridorFetchIdx);
  });
});

describe('ChronoMap v3.5.0 — Deterministic 3D Building Zoom Cutoff & Governor Alignment', () => {
  it('evaluates strictly 0 below threshold - 0.15, smoothly ramps across [t-0.15, t+0.20], and reaches 1.0 above threshold + 0.20', () => {
    expect(BUILDING_3D_SOURCE_MINZOOM).toBe(14.0);
    expect(DEFAULT_BUILDING_3D_MIN_ZOOM).toBe(14.4);
    expect(DEFAULT_SETTINGS.building3dMinZoom).toBe(14.4);
    expect(DEFAULT_GRAPHICS.performanceOverlay).toBe(false);
    expect(BUILDING_3D_FADE_BELOW).toBeCloseTo(0.15, 4);
    expect(BUILDING_3D_FADE_ABOVE).toBeCloseTo(0.20, 4);
    expect(BUILDING_3D_ZOOM_PRESETS.map((p) => p.zoom)).toEqual([14.8, 14.4, 14.0]);

    for (const preset of BUILDING_3D_ZOOM_PRESETS) {
      const t = preset.zoom;
      const fadeStart = t - 0.15;
      const fadeEnd = t + 0.20;

      // Strictly 0 below threshold - 0.15
      expect(computeBuilding3DTransitionProgress(fadeStart - 0.5, t)).toBe(0);
      expect(computeBuilding3DTransitionProgress(fadeStart, t)).toBe(0);
      expect(computeBuilding3DOpacity(fadeStart, t, 0.92)).toBe(0);
      expect(computeBuilding3DHeightScale(fadeStart, t)).toBe(0);

      // Midpoint smoothly inside (0, 1) and height scale between 0.15 and 1.0
      const midZ = (fadeStart + fadeEnd) / 2;
      expect(computeBuilding3DTransitionProgress(midZ, t)).toBeCloseTo(0.5, 4);
      expect(computeBuilding3DOpacity(midZ, t, 0.92)).toBeCloseTo(0.46, 4);
      expect(computeBuilding3DHeightScale(midZ, t)).toBeCloseTo(
        BUILDING_3D_MIN_HEIGHT_SCALE + 0.5 * (1 - BUILDING_3D_MIN_HEIGHT_SCALE),
        4
      );

      // Strictly 1.0 at and above threshold + 0.20
      expect(computeBuilding3DTransitionProgress(fadeEnd, t)).toBe(1);
      expect(computeBuilding3DTransitionProgress(fadeEnd + 1.0, t)).toBe(1);
      expect(computeBuilding3DOpacity(fadeEnd, t, 0.92)).toBeCloseTo(0.92, 4);
      expect(computeBuilding3DHeightScale(fadeEnd, t)).toBe(1);

      // Camera Velocity Governor stays cleanly separated from the transition edge
      const scenicCam = createSpringCameraState();
      const scenic = resolveStabilizedCameraTargets(
        scenicCam,
        {
          speedKmh: 16,
          mode: 'WALKING',
          enable3D: true,
          isDrone: false,
          speedPreset: { kind: 'MULTIPLIER', multiplier: 10, label: '10x' },
          effectiveMultiplier: 10,
          activeSegmentKind: 'ACTIVITY',
          activeSegmentDistanceM: 1200,
          building3dMinZoom: t,
        },
        1000
      );
      expect(scenic.zoom).toBeGreaterThanOrEqual(15.0);
      expect(scenic.zoom).toBeLessThanOrEqual(15.4);
      expect(scenic.zoom).toBeGreaterThan(fadeEnd);

      const fastCam = createSpringCameraState();
      const fast = resolveStabilizedCameraTargets(
        fastCam,
        {
          speedKmh: 55,
          mode: 'TRANSIT',
          enable3D: true,
          isDrone: false,
          speedPreset: { kind: 'MULTIPLIER', multiplier: 60, label: '60x' },
          effectiveMultiplier: 60,
          activeSegmentKind: 'ACTIVITY',
          activeSegmentDistanceM: 5000,
          building3dMinZoom: t,
        },
        1000
      );
      expect(fast.band).toBe('FAST_TRANSIT');
      expect(fast.zoom).toBeGreaterThanOrEqual(13.0);
      expect(fast.zoom).toBeLessThanOrEqual(13.7);
      expect(fast.zoom).toBeLessThan(fadeStart);
    }
  });
});

describe('ChronoMap v3.5.0 — 140m Tangent Smoothing, Stationary Lock & Rotation Pitch-Relief', () => {
  it('suppresses GPS zigzag noise via 140m forward chord tangent and locks bearing below 1.5 m/s or at stops', () => {
    expect(TANGENT_LOOKAHEAD_METERS).toBe(140);
    expect(STATIONARY_BEARING_LOCK_SPEED_MPS).toBe(1.5);

    // Build a 400m north-bound route (true bearing = 0°) with ±6m east-west GPS zigzag every 10m
    const count = 41;
    const lats = new Float64Array(count);
    const lngs = new Float64Array(count);
    const cumDistM = new Float64Array(count);
    const modeIndices = new Uint8Array(count); // 0 = WALKING
    const rawBearings = new Float64Array(count);

    for (let i = 0; i < count; i++) {
      lats[i] = 50.08 + (i * 10) / 111_320;
      const zigzagM = i % 2 === 0 ? -6 : 6;
      lngs[i] = 14.42 + zigzagM / (111_320 * Math.cos((50.08 * Math.PI) / 180));
      cumDistM[i] = i * 10;
      modeIndices[i] = 0;
      rawBearings[i] = i % 2 === 0 ? 50 : 310; // ±50° noisy vertex-to-vertex angles
    }

    const smoothed = computeLookaheadTangentBearings(
      lats,
      lngs,
      cumDistM,
      modeIndices,
      rawBearings,
      5,
      TANGENT_LOOKAHEAD_METERS
    );

    // Along the main corridor (0..250m), 140m forward chord stays within ±6° of true North (0°)
    for (let i = 0; i <= 25; i++) {
      const errFromNorth = Math.abs(((smoothed[i] + 180) % 360) - 180);
      expect(errFromNorth).toBeLessThan(6);
    }

    // Stationary bearing lock: locked when speed < 1.5 m/s (< 5.4 km/h), STILL mode, or inside activeVisit
    expect(shouldLockCameraBearing(0, 'STILL', false)).toBe(true);
    expect(shouldLockCameraBearing(4.0, 'WALKING', false)).toBe(true); // 1.11 m/s < 1.5 m/s
    expect(shouldLockCameraBearing(5.3, 'WALKING', false)).toBe(true); // 1.47 m/s < 1.5 m/s
    expect(shouldLockCameraBearing(20, 'DRIVING', true)).toBe(true); // active visit forces lock
    expect(shouldLockCameraBearing(5.5, 'WALKING', false)).toBe(false); // 1.53 m/s >= 1.5 m/s
    expect(shouldLockCameraBearing(40, 'DRIVING', false)).toBe(false);

    // Pre-baked timeline populates smoothedBearings and controller exposes cameraBearing + isBearingLocked
    const trip = buildMultiStopTrip();
    const baked = prebakeTripTimeline(trip);
    expect(baked.smoothedBearings).toBeInstanceOf(Float64Array);
    expect(baked.smoothedBearings.length).toBe(baked.count);

    const controller = new AnimationController();
    controller.loadTrip(trip, false);
    const movingFrame = controller.seekDeterministicProgress(0.05);
    expect(movingFrame?.isBearingLocked).toBe(false);
    expect(Number.isFinite(movingFrame?.cameraBearing)).toBe(true);

    const stopFrame = controller.seekDeterministicProgress(0.16); // Inside Visit 1
    expect(stopFrame?.activeVisit?.id).toBe('visit-1');
    expect(stopFrame?.isBearingLocked).toBe(true);
    controller.destroy();
  });

  it('engages Rotation Pitch-Relief above 28°/sec, easing pitch toward 40° and relaxing padding 22% -> 10%', () => {
    expect(ROTATION_PITCH_RELIEF_THRESHOLD_DEG_PER_SEC).toBe(28);
    expect(ROTATION_PITCH_RELIEF_TARGET_PITCH_DEG).toBe(40);
    expect(ROTATION_PADDING_TOP_NORMAL_RATIO).toBeCloseTo(0.22, 4);
    expect(ROTATION_PADDING_TOP_RELIEF_RATIO).toBeCloseTo(0.10, 4);

    // Below 28°/sec -> zero relief
    expect(computeRotationPitchReliefFactor(0)).toBe(0);
    expect(computeRotationPitchReliefFactor(28)).toBe(0);
    expect(applyRotationPitchRelief(52, 0, true)).toBeCloseTo(52, 3);
    expect(computeRotationReliefPaddingRatio(0, 0)).toBeCloseTo(0.22, 3);

    // Sharp turn / 180° reversal (> 28°/sec -> full relief)
    expect(computeRotationPitchReliefFactor(69)).toBeCloseTo(0.5, 2);
    expect(computeRotationPitchReliefFactor(120)).toBe(1);
    expect(applyRotationPitchRelief(52, 1, true)).toBeCloseTo(40, 3);
    expect(computeRotationReliefPaddingRatio(0, 1)).toBeCloseTo(0.10, 3);
    expect(applyRotationPitchRelief(52, 1, false)).toBe(0);

    // Dynamic stepPhaseLockedCameraInPlace eases pitch down during a 180° turn and restores after
    const cam = createSpringCameraState();
    let now = 1000;
    stepPhaseLockedCameraInPlace(
      cam,
      { lng: 14.42, lat: 50.08, zoom: 15.2, pitch: 52, bearing: 0 },
      now
    );

    // Execute sharp 180° reversal
    let minPitchDuringTurn = 52;
    for (let i = 0; i < 30; i++) {
      now += 32;
      const out = stepPhaseLockedCameraInPlace(
        cam,
        { lng: 14.42, lat: 50.08, zoom: 15.2, pitch: 52, bearing: 180 },
        now
      );
      if (out.pitch < minPitchDuringTurn) minPitchDuringTurn = out.pitch;
    }
    expect(minPitchDuringTurn).toBeLessThan(48);

    // Hold steady bearing 180° -> pitch smoothly restores back toward 52°
    for (let i = 0; i < 120; i++) {
      now += 32;
      stepPhaseLockedCameraInPlace(
        cam,
        { lng: 14.42, lat: 50.08, zoom: 15.2, pitch: 52, bearing: 180 },
        now
      );
    }
    expect(cam.pitch.value).toBeGreaterThan(50.5);
  });
});

describe('ChronoMap v3.5.0 — Reworked Bottom Scrubber, Fine Scrub & Stop Navigation', () => {
  it('maps pointer coordinates to exact [0,1] progress and applies 0.25x Fine Scrub dampening above 40px upward drag', () => {
    expect(SCRUBBER_FINE_THRESHOLD_PX).toBe(40);
    expect(SCRUBBER_FINE_SCALE).toBe(0.25);
    expect(INLINE_SPEED_PRESETS.map((p) => p.label)).toEqual([
      '1x',
      '10x',
      '60x',
      'Fit 30s',
      'Fit 60s',
    ]);

    // Track left=40, width=400
    expect(computeScrubberAbsoluteProgress(40, 40, 400)).toBe(0);
    expect(computeScrubberAbsoluteProgress(240, 40, 400)).toBeCloseTo(0.5, 5);
    expect(computeScrubberAbsoluteProgress(440, 40, 400)).toBe(1);
    expect(computeScrubberAbsoluteProgress(0, 40, 400)).toBe(0);
    expect(computeScrubberAbsoluteProgress(600, 40, 400)).toBe(1);

    // Fine scrub triggers strictly when pointer is > 40px above track center
    expect(isFineScrubEngaged(700, 680)).toBe(false); // 20px up
    expect(isFineScrubEngaged(700, 660)).toBe(false); // exactly 40px up
    expect(isFineScrubEngaged(700, 659)).toBe(true); // 41px up -> Fine Scrub ON

    // Normal drag seeks directly to absolute progress
    expect(computeScrubberNextProgress(0.2, 40, 400, false, 0.75)).toBeCloseTo(0.75, 5);

    // Fine scrub dampens horizontal delta by 0.25x: +40px on 400px track = +0.10 * 0.25 = +0.025
    expect(computeScrubberNextProgress(0.5, 40, 400, true, 0.9)).toBeCloseTo(0.525, 5);
    expect(computeScrubberNextProgress(0.5, -80, 400, true, 0.1)).toBeCloseTo(0.45, 5);
  });

  it('jumps cleanly between stops with Prev Stop and Next Stop navigation', () => {
    const trip = buildMultiStopTrip();

    // Starting at t=start -> Next Stop jumps to Visit 1 (Holešovice Station)
    const next1 = resolveAdjacentStopTarget(trip, trip.startTimeMs, 1);
    expect(next1?.stopIndex).toBe(0);
    expect(next1?.label).toBe('Holešovice Station');
    expect(next1?.timeMs).toBe(trip.visits[0].startTimeMs);

    // From Visit 1 -> Next Stop jumps to Visit 2 (Karlín Square)
    const next2 = resolveAdjacentStopTarget(trip, trip.visits[0].startTimeMs, 1);
    expect(next2?.stopIndex).toBe(1);
    expect(next2?.label).toBe('Karlín Square');

    // From Visit 2 -> Next Stop jumps to Visit 3 (Old Town Square)
    const next3 = resolveAdjacentStopTarget(trip, trip.visits[1].startTimeMs, 1);
    expect(next3?.stopIndex).toBe(2);
    expect(next3?.label).toBe('Old Town Square');

    // From Visit 3 -> Next Stop settles at trip end (progress 1)
    const nextEnd = resolveAdjacentStopTarget(trip, trip.visits[2].startTimeMs, 1);
    expect(nextEnd?.progress).toBe(1);

    // Stepping backward: from Visit 3 -> Prev Stop jumps to Visit 2
    const prev2 = resolveAdjacentStopTarget(trip, trip.visits[2].startTimeMs, -1);
    expect(prev2?.stopIndex).toBe(1);
    expect(prev2?.label).toBe('Karlín Square');

    // From Visit 2 -> Prev Stop jumps to Visit 1
    const prev1 = resolveAdjacentStopTarget(trip, trip.visits[1].startTimeMs, -1);
    expect(prev1?.stopIndex).toBe(0);
    expect(prev1?.label).toBe('Holešovice Station');

    // From Visit 1 -> Prev Stop settles at trip start (progress 0)
    const prevStart = resolveAdjacentStopTarget(trip, trip.visits[0].startTimeMs, -1);
    expect(prevStart?.progress).toBe(0);
  });
});
