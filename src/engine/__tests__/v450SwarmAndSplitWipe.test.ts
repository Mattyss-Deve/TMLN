import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type * as maplibregl from 'maplibre-gl';
import type { Trip, Waypoint } from '../../types/timeline';
import {
  createSwarmPosePool,
  evaluateSwarmAtTime,
  formatSwarmClock,
  getSwarmPresetDays,
  stageTimeSwarm,
  SWARM_PALETTE,
  SWARM_TAIL_SAMPLES,
  type SwarmDayCandidate,
} from '../timeSwarmEngine';
import {
  bakeSwarmCraftSprite,
  SWARM_SPRITE_SIZE,
  SWARM_TAIL_VBO_BYTES,
  SwarmCraftsWebGLLayer,
} from '../swarmLayer';
import {
  buildSplitDayRouteGeoJson,
  clampSplitPct,
  combineBounds,
  getDefaultContrastingStyle,
  pickDefaultRightDay,
  resolveSplitEras,
  SPLIT_MAX_PCT,
  SPLIT_MIN_PCT,
} from '../splitWipeEngine';
import {
  buildSecondarySplitMapOptions,
  disposeSplitCompareMap,
} from '../../components/SplitWipeOverlay';
import {
  buildCityVeinsFromTrips,
  clearCityVeinsCache,
} from '../../workers/cityVeinsBuilder';
import { hasAccess, UNLOCKED_ENTITLEMENT } from '../../utils/entitlements';
import { APP_VERSION } from '../../utils/settings';

function makeLocalMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0
): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function makeSwarmTrip(params: {
  id: string;
  dateKey: string;
  year: number;
  month: number;
  day: number;
  startHour: number;
  endHour: number;
  startLng: number;
  startLat: number;
  endLng: number;
  endLat: number;
  distanceM?: number;
  stationaryPrefixHours?: number;
}): Trip {
  const moveStartMs = makeLocalMs(
    params.year,
    params.month,
    params.day,
    params.startHour,
    0
  );
  const moveEndMs = makeLocalMs(
    params.year,
    params.month,
    params.day,
    params.endHour,
    0
  );

  const waypoints: Waypoint[] = [];
  if (params.stationaryPrefixHours && params.stationaryPrefixHours > 0) {
    const idleStartMs =
      moveStartMs - params.stationaryPrefixHours * 3600 * 1000;
    waypoints.push({
      lat: params.startLat,
      lng: params.startLng,
      timestampMs: idleStartMs,
      mode: 'STILL',
      speedKmh: 0,
      bearing: 90,
      cumulativeDistanceM: 0,
    });
  }

  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    waypoints.push({
      lat: params.startLat + (params.endLat - params.startLat) * f,
      lng: params.startLng + (params.endLng - params.startLng) * f,
      timestampMs: Math.round(moveStartMs + (moveEndMs - moveStartMs) * f),
      mode: 'DRIVING',
      speedKmh: 36,
      bearing: 90,
      cumulativeDistanceM: f * (params.distanceM ?? 4000),
    });
  }

  const startMs = waypoints[0].timestampMs;
  const endMs = waypoints[waypoints.length - 1].timestampMs;

  return {
    id: params.id,
    dateKey: params.dateKey,
    title: params.id,
    startTimeMs: startMs,
    endTimeMs: endMs,
    durationMs: endMs - startMs,
    distanceM: params.distanceM ?? 4000,
    modes: ['DRIVING'],
    waypoints,
    segments: [
      {
        id: `${params.id}-seg`,
        kind: 'ACTIVITY',
        mode: 'DRIVING',
        startTimeMs: moveStartMs,
        endTimeMs: moveEndMs,
        durationMs: moveEndMs - moveStartMs,
        distanceM: params.distanceM ?? 4000,
        avgSpeedKmh: 36,
        maxSpeedKmh: 48,
        startWaypointIndex: params.stationaryPrefixHours ? 1 : 0,
        endWaypointIndex: waypoints.length - 1,
        label: 'Driving',
      },
    ],
    visits: [],
    bounds: [
      [
        Math.min(params.startLng, params.endLng),
        Math.min(params.startLat, params.endLat),
      ],
      [
        Math.max(params.startLng, params.endLng),
        Math.max(params.startLat, params.endLat),
      ],
    ],
  };
}

describe('ChronoMap v4.5.0 — Multi-Day Time Swarm Engine (`timeSwarmEngine`)', () => {
  const sampleDays: SwarmDayCandidate[] = [
    // Week of Mon 2026-03-02 .. Sun 2026-03-08 (4 days)
    { id: 'd-1', dateKey: '2026-03-02', distanceM: 12_000 },
    { id: 'd-2', dateKey: '2026-03-04', distanceM: 45_000 },
    { id: 'd-3', dateKey: '2026-03-06', distanceM: 8_000 },
    { id: 'd-4', dateKey: '2026-03-08', distanceM: 31_000 },
    // Isolated day in another week
    { id: 'd-solo', dateKey: '2026-02-11', distanceM: 60_000 },
    // Newer week
    { id: 'd-5', dateKey: '2026-03-10', distanceM: 22_000 },
    { id: 'd-6', dateKey: '2026-03-12', distanceM: 52_000 },
    { id: 'd-7', dateKey: '2026-03-14', distanceM: 18_000 },
  ];

  it('selects accurate smart presets (`week`, `recent5`, `busiest5`, `custom`) with clean week fallback', () => {
    // 1. 'week' selects same Mon-Sun calendar week around activeDayId
    const weekDays = getSwarmPresetDays(sampleDays, 'd-2', 'week');
    expect(weekDays.map((d) => d.id)).toEqual(['d-1', 'd-2', 'd-3', 'd-4']);

    // 2. 'week' falls back to up to 7 most recent days when anchor week has < 2 days
    const fallbackWeek = getSwarmPresetDays(sampleDays, 'd-solo', 'week');
    expect(fallbackWeek).toHaveLength(7);
    expect(fallbackWeek[0].dateKey).toBe('2026-03-02');
    expect(fallbackWeek[6].dateKey).toBe('2026-03-14');

    // 3. 'recent5' selects the 5 most recent active days
    const recent5 = getSwarmPresetDays(sampleDays, 'd-1', 'recent5');
    expect(recent5).toHaveLength(5);
    expect(recent5.map((d) => d.id)).toEqual(['d-3', 'd-4', 'd-5', 'd-6', 'd-7']);

    // 4. 'busiest5' selects top 5 longest-distance days
    const busiest5 = getSwarmPresetDays(sampleDays, 'd-1', 'busiest5');
    expect(busiest5).toHaveLength(5);
    expect(busiest5.map((d) => d.id)).toEqual([
      'd-solo',
      'd-6',
      'd-2',
      'd-4',
      'd-5',
    ]);

    // 5. 'custom' respects 2..7 user-selected days
    const custom = getSwarmPresetDays(sampleDays, 'd-1', 'custom', [
      'd-7',
      'd-1',
      'd-solo',
    ]);
    expect(custom.map((d) => d.id)).toEqual(['d-solo', 'd-1', 'd-7']);
  });

  it('trims active-hours window (±300s), exposes curated 7-color palette, and evaluates poses + 15-min comet tails with zero allocation', () => {
    expect(SWARM_PALETTE.map((p) => p.hex)).toEqual([
      '#38BDF8',
      '#F59E0B',
      '#34D399',
      '#FB7185',
      '#A78BFA',
      '#E2E8F0',
      '#F97316',
    ]);

    const t1 = makeSwarmTrip({
      id: 'day-mon',
      dateKey: '2026-03-02',
      year: 2026,
      month: 3,
      day: 2,
      startHour: 8,
      endHour: 9,
      startLng: 14.40,
      startLat: 50.08,
      endLng: 14.46,
      endLat: 50.08,
      stationaryPrefixHours: 6, // Idle from 02:00 to 08:00 should be trimmed!
    });
    const t2 = makeSwarmTrip({
      id: 'day-tue',
      dateKey: '2026-03-03',
      year: 2026,
      month: 3,
      day: 3,
      startHour: 9,
      endHour: 11,
      startLng: 14.42,
      startLat: 50.07,
      endLng: 14.42,
      endLat: 50.11,
    });

    const staged = stageTimeSwarm([t1, t2]);
    expect(staged.members).toHaveLength(2);
    expect(staged.members[0].colorHex).toBe('#38BDF8');
    expect(staged.members[1].colorHex).toBe('#F59E0B');

    // Active window should trim overnight stillness: earliest move 08:00 - 5m = 07:55, latest move 11:00 + 5m = 11:05
    expect(staged.activeStartSec).toBe(8 * 3600 - 300);
    expect(staged.activeEndSec).toBe(11 * 3600 + 300);
    expect(formatSwarmClock(staged.activeStartSec)).toBe('07:55');
    expect(formatSwarmClock(staged.activeEndSec)).toBe('11:05');

    // Static GeoJSON tagged cleanly with dayId and swarmColor
    expect(staged.staticRoutesGeoJSON.features.length).toBeGreaterThanOrEqual(2);
    expect(staged.staticRoutesGeoJSON.features[0].properties?.dayId).toBe('day-mon');
    expect(staged.staticRoutesGeoJSON.features[0].properties?.swarmColor).toBe('#38BDF8');

    // Pre-allocated pool reuse check (strictly zero allocation during evaluation)
    const pool = createSwarmPosePool();
    const tailLngRef0 = pool[0].tailLngs;
    const tailLatRef0 = pool[0].tailLats;

    // Evaluate at 08:30 (halfway through t1, before t2 starts at 09:00)
    const movingAt0830 = evaluateSwarmAtTime(staged, 8.5 * 3600, pool);
    expect(movingAt0830).toBe(1);
    expect(pool[0].visible).toBe(true);
    expect(pool[0].isMoving).toBe(true);
    expect(pool[0].lng).toBeCloseTo(14.43, 3);
    expect(pool[0].lat).toBeCloseTo(50.08, 4);
    expect(pool[1].visible).toBe(true);
    expect(pool[1].isMoving).toBe(false);

    // Same TypedArray instances retained (zero allocations)
    expect(pool[0].tailLngs).toBe(tailLngRef0);
    expect(pool[0].tailLats).toBe(tailLatRef0);

    // 16 evenly spaced trailing comet samples over [08:15, 08:30] -> lng 14.415 -> 14.430
    expect(pool[0].tailCount).toBe(SWARM_TAIL_SAMPLES);
    expect(pool[0].tailLngs[0]).toBeCloseTo(14.415, 3);
    expect(pool[0].tailLngs[SWARM_TAIL_SAMPLES - 1]).toBeCloseTo(14.43, 3);
    for (let k = 1; k < SWARM_TAIL_SAMPLES; k++) {
      expect(pool[0].tailLngs[k]).toBeGreaterThanOrEqual(pool[0].tailLngs[k - 1]);
    }
  });
});

describe('ChronoMap v4.5.0 — 2-Draw-Call WebGL2 Swarm Layer (`swarmLayer`)', () => {
  function createMockGl() {
    const drawCalls: Array<{ mode: number; count: number }> = [];
    const subDataSizes: number[] = [];
    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      DYNAMIC_DRAW: 0x88e8,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      LINEAR: 0x2601,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      DEPTH_TEST: 0x0b71,
      POINTS: 0x0000,
      TRIANGLES: 0x0004,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      bufferSubData: vi.fn((_target: number, _offset: number, data: ArrayBufferView) => {
        subDataSizes.push(data.byteLength);
      }),
      deleteBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      generateMipmap: vi.fn(),
      deleteTexture: vi.fn(),
      activeTexture: vi.fn(),
      useProgram: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      uniform1f: vi.fn(),
      uniform1i: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      drawArrays: vi.fn((mode: number, _first: number, count: number) => {
        drawCalls.push({ mode, count });
      }),
    };
    return { gl: gl as unknown as WebGL2RenderingContext, drawCalls, subDataSizes };
  }

  it('draws 0 calls when inactive or zoom < 7.2, and strictly <= 2 draw calls (< 4 KB VBO) when active', () => {
    expect(SWARM_TAIL_VBO_BYTES).toBeLessThan(4096);
    const sprite = bakeSwarmCraftSprite();
    expect(sprite.width).toBe(SWARM_SPRITE_SIZE);
    expect(sprite.height).toBe(SWARM_SPRITE_SIZE);
    expect(sprite.data.byteLength).toBe(SWARM_SPRITE_SIZE * SWARM_SPRITE_SIZE * 4);

    let mockZoom = 12.5;
    const mockMap = {
      getZoom: () => mockZoom,
      triggerRepaint: vi.fn(),
      getCanvas: () => null,
    } as unknown as maplibregl.Map;

    const { gl, drawCalls, subDataSizes } = createMockGl();
    const layer = new SwarmCraftsWebGLLayer();
    layer.onAdd(mockMap, gl);

    const t1 = makeSwarmTrip({
      id: 'd1',
      dateKey: '2026-03-02',
      year: 2026,
      month: 3,
      day: 2,
      startHour: 8,
      endHour: 9,
      startLng: 14.4,
      startLat: 50.08,
      endLng: 14.45,
      endLat: 50.08,
    });
    const staged = stageTimeSwarm([t1]);
    const pool = createSwarmPosePool();
    evaluateSwarmAtTime(staged, 8.5 * 3600, pool);
    layer.setPoses(pool, staged.members.length, false);

    const renderOpts = {
      defaultProjectionData: { mainMatrix: new Float32Array(16) },
    } as unknown as maplibregl.CustomRenderMethodInput;

    // 1. Inactive -> 0 draw calls
    layer.render(gl, renderOpts);
    expect(layer.getLastFrameDrawCallCount()).toBe(0);
    expect(drawCalls).toHaveLength(0);

    // 2. Active but zoom < 7.2 -> 0 draw calls
    layer.setActive(true);
    mockZoom = 6.5;
    layer.render(gl, renderOpts);
    expect(layer.getLastFrameDrawCallCount()).toBe(0);

    // 3. Active at zoom 12.5 -> exactly 2 draw calls (POINTS comet tail + TRIANGLES craft quad)
    mockZoom = 12.5;
    layer.render(gl, renderOpts);
    expect(layer.getLastFrameDrawCallCount()).toBe(2);
    expect(drawCalls).toHaveLength(2);
    expect(drawCalls[0].mode).toBe(0x0000); // gl.POINTS
    expect(drawCalls[1].mode).toBe(0x0004); // gl.TRIANGLES
    expect(drawCalls[1].count).toBe(6); // 1 craft * 6 vertices
    expect(subDataSizes[0]).toBeLessThan(4096);

    layer.onRemove(mockMap, gl);
  });
});

describe('ChronoMap v4.5.0 — Live Split-Screen Wipe Logic & Clean Disposal', () => {
  it('resolves multi-year eras (`2025` vs `2026`) AND single-year `First Half` vs `Second Half` fallback with memoized cityVeinsBuilder', () => {
    // 1. Multi-year archive (2024, 2025, 2026) defaults to 2025 (Left) vs 2026 (Right)
    const multiYearDays = [
      { id: 'y24-1', dateKey: '2024-06-10', distanceM: 10_000 },
      { id: 'y25-1', dateKey: '2025-04-05', distanceM: 15_000 },
      { id: 'y25-2', dateKey: '2025-09-12', distanceM: 25_000 },
      { id: 'y26-1', dateKey: '2026-01-14', distanceM: 32_000 },
    ];
    const multiRes = resolveSplitEras(multiYearDays);
    expect(multiRes.kind).toBe('years');
    expect(multiRes.availableYears).toEqual(['2026', '2025', '2024']);
    expect(multiRes.leftEra.label).toBe('2025');
    expect(multiRes.leftEra.dayCount).toBe(2);
    expect(multiRes.leftEra.totalDistanceM).toBe(40_000);
    expect(multiRes.rightEra.label).toBe('2026');
    expect(multiRes.rightEra.dayCount).toBe(1);

    // 2. Single-year archive falls back cleanly to chronological First Half vs Second Half
    const singleYearDays = [
      { id: 'd1', dateKey: '2026-01-05', distanceM: 8_000 },
      { id: 'd2', dateKey: '2026-01-18', distanceM: 12_000 },
      { id: 'd3', dateKey: '2026-02-04', distanceM: 16_000 },
      { id: 'd4', dateKey: '2026-03-19', distanceM: 24_000 },
    ];
    const halfRes = resolveSplitEras(singleYearDays);
    expect(halfRes.kind).toBe('halves');
    expect(halfRes.leftEra.label).toBe('First Half');
    expect(halfRes.leftEra.dateRange).toEqual(['2026-01-05', '2026-01-18']);
    expect(halfRes.leftEra.dayCount).toBe(2);
    expect(halfRes.rightEra.label).toBe('Second Half');
    expect(halfRes.rightEra.dateRange).toEqual(['2026-02-04', '2026-03-19']);
    expect(halfRes.rightEra.dayCount).toBe(2);

    // Verify cityVeinsBuilder honors dateRange accurately for First Half vs Second Half
    clearCityVeinsCache();
    const trips = [
      makeSwarmTrip({
        id: 'd1',
        dateKey: '2026-01-05',
        year: 2026,
        month: 1,
        day: 5,
        startHour: 8,
        endHour: 9,
        startLng: 14.40,
        startLat: 50.08,
        endLng: 14.42,
        endLat: 50.08,
      }),
      makeSwarmTrip({
        id: 'd4',
        dateKey: '2026-03-19',
        year: 2026,
        month: 3,
        day: 19,
        startHour: 14,
        endHour: 15,
        startLng: 14.44,
        startLat: 50.09,
        endLng: 14.46,
        endLat: 50.09,
      }),
    ];
    const firstNet = buildCityVeinsFromTrips(trips, {
      datasetKey: 'split-test',
      timeframe: 'all',
      modeFilter: 'all',
      dateRange: halfRes.leftEra.dateRange,
    });
    const secondNet = buildCityVeinsFromTrips(trips, {
      datasetKey: 'split-test',
      timeframe: 'all',
      modeFilter: 'all',
      dateRange: halfRes.rightEra.dateRange,
    });
    expect(firstNet.dayCount).toBe(1);
    expect(secondNet.dayCount).toBe(1);
    expect(firstNet.edgeCount).toBeGreaterThan(0);
    expect(secondNet.edgeCount).toBeGreaterThan(0);
  });

  it('clamps divider percentages strictly to [6, 94], picks contrasting styles & right day, and disposes secondary map cleanly', () => {
    expect(clampSplitPct(-20)).toBe(SPLIT_MIN_PCT);
    expect(clampSplitPct(0)).toBe(SPLIT_MIN_PCT);
    expect(clampSplitPct(50)).toBe(50);
    expect(clampSplitPct(99.9)).toBe(SPLIT_MAX_PCT);
    expect(clampSplitPct(Number.NaN)).toBe(50);

    expect(getDefaultContrastingStyle('DARK')).toBe('clay');
    expect(getDefaultContrastingStyle('clay')).toBe('DARK');
    expect(getDefaultContrastingStyle('DAYLIGHT')).toBe('DARK');

    const picked = pickDefaultRightDay(
      [
        { id: 'a', dateKey: '2026-03-01', distanceM: 50_000 },
        { id: 'b', dateKey: '2026-03-02', distanceM: 12_000 },
        { id: 'c', dateKey: '2026-03-03', distanceM: 28_000 },
      ],
      'a'
    );
    expect(picked?.id).toBe('c');

    const tripA = makeSwarmTrip({
      id: 'a',
      dateKey: '2026-03-01',
      year: 2026,
      month: 3,
      day: 1,
      startHour: 8,
      endHour: 9,
      startLng: 14.40,
      startLat: 50.08,
      endLng: 14.42,
      endLat: 50.09,
    });
    const geoA = buildSplitDayRouteGeoJson(tripA, '#38BDF8');
    expect(geoA.features).toHaveLength(1);
    expect(geoA.features[0].properties?.routeColor).toBe('#38BDF8');

    const merged = combineBounds(
      [
        [14.3, 50.0],
        [14.4, 50.1],
      ],
      [
        [14.35, 50.05],
        [14.5, 50.2],
      ]
    );
    expect(merged).toEqual([
      [14.3, 50.0],
      [14.5, 50.2],
    ]);

    // Lean mobile GPU secondary map options check
    const opts = buildSecondarySplitMapOptions(
      {} as HTMLElement,
      'clay',
      { center: [14.42, 50.08], zoom: 13, bearing: 0, pitch: 40 },
      3.0
    ) as unknown as Record<string, unknown>;
    expect(opts.pixelRatio).toBe(1.35);
    expect(opts.antialias).toBe(false);
    expect(opts.maxTileCacheSize).toBe(2000);
    expect(opts.interactive).toBe(false);
    expect(opts.fadeDuration).toBe(0);
    const tx = opts.transformRequest as (u: string, rt?: string) => { url: string };
    expect(
      tx('https://tiles.openfreemap.org/planet/14/8848/5551.pbf', 'Tile').url
    ).toMatch(/^chronomap:\/\//);

    // Secondary map disposal guarantees primaryMap.off('move', fn) AND compareMap.remove()
    const offSpy = vi.fn();
    const removeSpy = vi.fn();
    const moveCb = vi.fn();
    disposeSplitCompareMap({ off: offSpy }, moveCb, { remove: removeSpy });
    expect(offSpy).toHaveBeenCalledWith('move', moveCb);
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('ChronoMap v4.5.0 — Architecture, Zero-FBO & Version Invariants', () => {
  it('enforces v5.0.0 / versionCode 34, 100% unlocked entitlements, zero FBO properties, and zero backdrop-filter blur', () => {
    expect(APP_VERSION).toBe('v5.0.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(hasAccess('print_studio_4k')).toBe(true);

    const pkgJson = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { version: string; dependencies: Record<string, string> };
    expect(pkgJson.version).toBe('5.0.0');
    expect(Object.keys(pkgJson.dependencies).sort()).toEqual([
      '@capacitor/android',
      '@capacitor/core',
      '@capacitor/haptics',
      'lucide-react',
      'maplibre-gl',
      'react',
      'react-dom',
    ]);

    const gradleSrc = readFileSync(
      resolve(process.cwd(), 'android/app/build.gradle'),
      'utf8'
    );
    expect(gradleSrc).toContain('versionCode 34');
    expect(gradleSrc).toContain('versionName "5.0.0"');
    expect(gradleSrc).toContain('chronomap-debug.keystore');
    expect(gradleSrc).toContain('com.android.billingclient:billing:8.3.0');

    const filesToAudit = [
      'src/engine/timeSwarmEngine.ts',
      'src/engine/swarmLayer.ts',
      'src/engine/splitWipeEngine.ts',
      'src/components/TimeSwarmDock.tsx',
      'src/components/SplitWipeOverlay.tsx',
      'src/components/SplitWipeDock.tsx',
    ];
    for (const relPath of filesToAudit) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(src).not.toContain('layer-blend');
      expect(src).not.toContain('layer-opacity');
      expect(src).not.toContain('fill-extrusion-rounded-corner-distance');
      expect(src).not.toContain('fill-rounded-corner-distance');
      expect(src).not.toContain('setTerrain(');
      expect(src).not.toContain('setFog(');
      expect(src).not.toContain('backdrop-filter');
      expect(src).not.toContain('backdrop-blur');
    }
  });
});
