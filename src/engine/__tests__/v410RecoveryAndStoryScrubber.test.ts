import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  LINE_GRADIENT_MIN_INTERVAL_MS,
  LINE_GRADIENT_MIN_PROGRESS_DELTA,
  resolveEffectivePixelRatio,
  shouldEnableWebGLAntialias,
} from '../../components/MapCanvas';
import type { PlaceVisit, Trip } from '../../types/timeline';
import {
  APP_VERSION,
  BUILDING_3D_GROWTH_SPAN,
  BUILDING_3D_SOLID_OPACITY,
  DEFAULT_SETTINGS,
  MOBILE_PIXEL_RATIO_CEILINGS,
  resolveMobilePixelRatio,
} from '../../utils/settings';
import { AnimationController, SPEED_PRESETS } from '../animationController';
import {
  ALL_CRAFT_ARCHETYPES,
  bakeCraftSpritePixels,
  CRAFT_3D_LAYER_ID,
  CRAFT_SPRITE_SIZE,
  Craft3DWebGLLayer,
  MAX_CRAFT_DRAW_CALLS,
  resolveCraftArchetype,
} from '../craft3dLayer';
import {
  applySolarAtmospherePaletteToMap,
  computeSolarAtmospherePalette,
  createSolarSchedulerState,
  shouldPushSolarUpdate,
  SOLAR_ELEVATION_QUANTIZE_STEP_DEG,
  SOLAR_UPDATE_MIN_INTERVAL_MS,
  type UnifiedBaseLayerRegistry,
} from '../solarAtmosphere';
import {
  resolveFocusedStopVisitId,
  STOP_APPROACH_RADIUS_M,
  STOP_LABELS_LAYER_ID,
  StopLabelsManager,
} from '../stopLabelsLayer';
import {
  buildStoryTimelineMap,
  STORY_MAX_STOPS_TOTAL_WIDTH,
  STORY_MIN_MOVING_LEG_WIDTH,
  STORY_STOP_NODE_WIDTH,
} from '../timelineMapper';

function buildBusyMorningPlusHomeDay(): Trip {
  // 08:00 -> 11:00: 4 morning trips separated by 3 mid-day stops, then 12h trailing stay at Home (11:00 -> 23:00)
  const base = Date.UTC(2026, 5, 15, 8, 0, 0);
  const m = (mins: number) => base + mins * 60_000;

  const t0 = m(0); // 08:00 leave
  const t1 = m(5); // 08:05 arrive Metro Střížkov (5 min short walk!)
  const t2 = m(12); // 08:12 leave Metro Střížkov (7 min stop)
  const t3 = m(32); // 08:32 arrive Holešovice (20 min subway)
  const t4 = m(77); // 09:17 leave Café (45 min stop)
  const t5 = m(85); // 09:25 arrive Office (8 min walk)
  const t6 = m(145); // 10:25 leave Office (60 min stop)
  const t7 = m(180); // 11:00 arrive Home (35 min drive)
  const tEnd = m(180 + 12 * 60); // 23:00 (12h trailing stay at Home!)

  const visits: PlaceVisit[] = [
    {
      id: 'v-metro',
      name: 'Střížkov Station',
      lat: 50.126,
      lng: 14.489,
      startTimeMs: t1,
      endTimeMs: t2,
      dwellDurationMs: t2 - t1,
    },
    {
      id: 'v-cafe',
      name: 'Café Holešovice',
      lat: 50.108,
      lng: 14.442,
      startTimeMs: t3,
      endTimeMs: t4,
      dwellDurationMs: t4 - t3,
    },
    {
      id: 'v-office',
      name: 'Karlín Studio',
      lat: 50.094,
      lng: 14.451,
      startTimeMs: t5,
      endTimeMs: t6,
      dwellDurationMs: t6 - t5,
    },
    {
      id: 'v-home',
      name: 'Home',
      lat: 50.130,
      lng: 14.492,
      startTimeMs: t7,
      endTimeMs: tEnd,
      dwellDurationMs: tEnd - t7,
    },
  ];

  return {
    id: 'day-2026-06-15-busy-morning',
    dateKey: '2026-06-15',
    title: 'Busy Morning → Home',
    startTimeMs: t0,
    endTimeMs: tEnd,
    durationMs: tEnd - t0,
    distanceM: 14_500,
    modes: ['WALKING', 'TRANSIT', 'DRIVING', 'STILL'],
    waypoints: [
      { lat: 50.130, lng: 14.492, timestampMs: t0, mode: 'WALKING', speedKmh: 5, bearing: 200, cumulativeDistanceM: 0 },
      { lat: 50.126, lng: 14.489, timestampMs: t1, mode: 'STILL', speedKmh: 0, bearing: 200, cumulativeDistanceM: 480 },
      { lat: 50.126, lng: 14.489, timestampMs: t2, mode: 'TRANSIT', speedKmh: 48, bearing: 215, cumulativeDistanceM: 480 },
      { lat: 50.108, lng: 14.442, timestampMs: t3, mode: 'STILL', speedKmh: 0, bearing: 215, cumulativeDistanceM: 4800 },
      { lat: 50.108, lng: 14.442, timestampMs: t4, mode: 'WALKING', speedKmh: 5, bearing: 165, cumulativeDistanceM: 4800 },
      { lat: 50.094, lng: 14.451, timestampMs: t5, mode: 'STILL', speedKmh: 0, bearing: 165, cumulativeDistanceM: 5500 },
      { lat: 50.094, lng: 14.451, timestampMs: t6, mode: 'DRIVING', speedKmh: 42, bearing: 35, cumulativeDistanceM: 5500 },
      { lat: 50.130, lng: 14.492, timestampMs: t7, mode: 'STILL', speedKmh: 0, bearing: 35, cumulativeDistanceM: 14500 },
      { lat: 50.130, lng: 14.492, timestampMs: tEnd, mode: 'STILL', speedKmh: 0, bearing: 35, cumulativeDistanceM: 14500 },
    ],
    segments: [
      {
        id: 'leg-1',
        kind: 'ACTIVITY',
        mode: 'WALKING',
        subtype: 'WALKING',
        startTimeMs: t0,
        endTimeMs: t1,
        durationMs: t1 - t0,
        distanceM: 480,
        avgSpeedKmh: 5,
        maxSpeedKmh: 6,
        startWaypointIndex: 0,
        endWaypointIndex: 1,
        label: 'Walk to Střížkov',
      },
      {
        id: 'stop-1',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: t1,
        endTimeMs: t2,
        durationMs: t2 - t1,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 1,
        endWaypointIndex: 2,
        visitId: 'v-metro',
        label: 'Střížkov Station',
      },
      {
        id: 'leg-2',
        kind: 'ACTIVITY',
        mode: 'TRANSIT',
        subtype: 'SUBWAY',
        startTimeMs: t2,
        endTimeMs: t3,
        durationMs: t3 - t2,
        distanceM: 4320,
        avgSpeedKmh: 48,
        maxSpeedKmh: 65,
        startWaypointIndex: 2,
        endWaypointIndex: 3,
        label: 'Střížkov → Holešovice',
      },
      {
        id: 'stop-2',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: t3,
        endTimeMs: t4,
        durationMs: t4 - t3,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 3,
        endWaypointIndex: 4,
        visitId: 'v-cafe',
        label: 'Café Holešovice',
      },
      {
        id: 'leg-3',
        kind: 'ACTIVITY',
        mode: 'WALKING',
        subtype: 'WALKING',
        startTimeMs: t4,
        endTimeMs: t5,
        durationMs: t5 - t4,
        distanceM: 700,
        avgSpeedKmh: 5,
        maxSpeedKmh: 6,
        startWaypointIndex: 4,
        endWaypointIndex: 5,
        label: 'Walk to Karlín',
      },
      {
        id: 'stop-3',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: t5,
        endTimeMs: t6,
        durationMs: t6 - t5,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 5,
        endWaypointIndex: 6,
        visitId: 'v-office',
        label: 'Karlín Studio',
      },
      {
        id: 'leg-4',
        kind: 'ACTIVITY',
        mode: 'DRIVING',
        subtype: 'DRIVING',
        startTimeMs: t6,
        endTimeMs: t7,
        durationMs: t7 - t6,
        distanceM: 9000,
        avgSpeedKmh: 42,
        maxSpeedKmh: 62,
        startWaypointIndex: 6,
        endWaypointIndex: 7,
        label: 'Drive Home',
      },
      {
        id: 'stop-home-tail',
        kind: 'VISIT',
        mode: 'STILL',
        subtype: 'STILL',
        startTimeMs: t7,
        endTimeMs: tEnd,
        durationMs: tEnd - t7,
        distanceM: 0,
        avgSpeedKmh: 0,
        maxSpeedKmh: 0,
        startWaypointIndex: 7,
        endWaypointIndex: 8,
        visitId: 'v-home',
        label: 'Home',
      },
    ],
    visits,
    bounds: [
      [14.442, 50.094],
      [14.492, 50.130],
    ],
  };
}

describe('ChronoMap v4.1.0 — Story-Time Non-Linear Timeline Mapper (`timelineMapper`)', () => {
  it('trims 12h trailing home stay, gives >= 8% width to every morning leg, compresses stops <= 22%, and round-trips storyProgress <-> wallTimeMs monotonically', () => {
    expect(APP_VERSION).toBe('v4.2.0');
    expect(DEFAULT_SETTINGS.timelineScaleMode).toBe('story');
    expect(STORY_STOP_NODE_WIDTH).toBeCloseTo(0.035, 5);
    expect(STORY_MAX_STOPS_TOTAL_WIDTH).toBeCloseTo(0.22, 5);
    expect(STORY_MIN_MOVING_LEG_WIDTH).toBeCloseTo(0.08, 5);

    const trip = buildBusyMorningPlusHomeDay();
    const storyMap = buildStoryTimelineMap(trip, 'story');

    // Trailing 12h stay at Home MUST be trimmed out of the active scrubber bar
    expect(storyMap.endSummary).not.toBeNull();
    expect(storyMap.endSummary!.placeName).toBe('Home');
    expect(storyMap.endSummary!.durationMs).toBe(12 * 60 * 60_000);
    expect(storyMap.endSummary!.summaryText).toContain('At Home');
    expect(storyMap.endSummary!.compactEdgeLabel).toContain('+12h home');
    expect(storyMap.activeStartTimeMs).toBe(trip.startTimeMs);
    expect(storyMap.activeEndTimeMs).toBe(trip.segments[6].endTimeMs); // 11:00 arrival

    const layout = storyMap.getSegmentLayout();
    const movingLegs = layout.filter((s) => s.kind === 'MOVING');
    const midStops = layout.filter((s) => s.kind === 'STOP');

    expect(movingLegs).toHaveLength(4);
    expect(midStops).toHaveLength(3);

    // Every morning leg (even the short 5-minute walk!) MUST receive >= 8% breathable width
    for (const leg of movingLegs) {
      expect(leg.widthU).toBeGreaterThanOrEqual(0.08 - 1e-9);
    }
    // Longer 35-min drive stays wider than 5-min walk (sqrt proportionality)
    expect(movingLegs[3].widthU).toBeGreaterThan(movingLegs[0].widthU);

    // Mid-day stops are compressed to 3.5% each and <= 22% total
    const totalStopWidth = midStops.reduce((acc, s) => acc + s.widthU, 0);
    for (const s of midStops) {
      expect(s.widthU).toBeCloseTo(0.035, 4);
    }
    expect(totalStopWidth).toBeLessThanOrEqual(0.22 + 1e-9);

    // Full bar sums cleanly from 0 to 1 with zero overlaps or gaps
    expect(layout[0].startU).toBe(0);
    expect(layout[layout.length - 1].endU).toBe(1);
    for (let i = 1; i < layout.length; i++) {
      expect(layout[i].startU).toBeCloseTo(layout[i - 1].endU, 9);
    }

    // Strict monotonicity & round-trip accuracy across 200 samples
    let prevWallMs = -Infinity;
    for (let i = 0; i <= 200; i++) {
      const u = i / 200;
      const wallMs = storyMap.storyProgressToWallTimeMs(u);
      expect(wallMs).toBeGreaterThanOrEqual(prevWallMs);
      prevWallMs = wallMs;

      const roundTripU = storyMap.wallTimeMsToStoryProgress(wallMs);
      expect(roundTripU).toBeCloseTo(u, 6);

      const routeP = storyMap.storyProgressToRouteProgress(u);
      expect(routeP).toBeGreaterThanOrEqual(0);
      expect(routeP).toBeLessThanOrEqual(1);
    }

    // Optional 'clock' mode retains full 24h linear mapping without trimming
    const clockMap = buildStoryTimelineMap(trip, 'clock');
    expect(clockMap.endSummary).toBeNull();
    expect(clockMap.activeStartTimeMs).toBe(trip.startTimeMs);
    expect(clockMap.activeEndTimeMs).toBe(trip.endTimeMs);
    expect(clockMap.storyProgressToWallTimeMs(0.5)).toBeCloseTo(
      (trip.startTimeMs + trip.endTimeMs) / 2,
      -2
    );

    // AnimationController integrates Story-Time seeking cleanly while keeping authentic wall-clock time
    const controller = new AnimationController();
    controller.loadTrip(trip, false);
    expect(controller.getTimelineScaleMode()).toBe('story');

    controller.seekToStoryProgress(0.5);
    const midSnap = controller.getSnapshot()!;
    expect(midSnap.storyProgress).toBeCloseTo(0.5, 4);
    expect(midSnap.currentTimeMs).toBeGreaterThan(trip.startTimeMs);
    expect(midSnap.currentTimeMs).toBeLessThan(storyMap.activeEndTimeMs);
    expect(midSnap.timelineScaleMode).toBe('story');

    // Switching to 'clock' mode updates timelineScaleMode cleanly
    controller.setTimelineScaleMode('clock');
    expect(controller.getTimelineScaleMode()).toBe('clock');
    controller.setSpeedPreset(SPEED_PRESETS[5]);
    controller.destroy();
  });
});

describe('ChronoMap v4.1.0 — Zero-FBO, Sharp Architecture, Mobile DPR & Calm Visual Guards', () => {
  it('verifies MapCanvas.tsx and solarAtmosphere.ts contain ZERO offscreen FBO blend/opacity or rounded building corner properties', () => {
    const mapCanvasSrc = readFileSync(
      resolve(__dirname, '../../components/MapCanvas.tsx'),
      'utf8'
    );
    const solarSrc = readFileSync(
      resolve(__dirname, '../solarAtmosphere.ts'),
      'utf8'
    );
    const visualsSheetSrc = readFileSync(
      resolve(__dirname, '../../components/MapVisualsSheet.tsx'),
      'utf8'
    );

    // Strip comments to assert zero active property usages
    const stripComments = (code: string) =>
      code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const cleanMapCanvas = stripComments(mapCanvasSrc);
    const cleanSolar = stripComments(solarSrc);

    for (const forbidden of [
      'line-layer-blend',
      'line-layer-opacity',
      'fill-layer-blend',
      'fill-layer-opacity',
      'fill-extrusion-rounded-corner-distance',
      'fill-rounded-corner-distance',
    ]) {
      expect(cleanMapCanvas).not.toContain(forbidden);
      expect(cleanSolar).not.toContain(forbidden);
    }

    // Rounded Buildings toggle removed from MapVisualsSheet.tsx
    expect(visualsSheetSrc).not.toContain('roundedBuildings');

    // Smart mobile MSAA disable when dpr >= 1.5
    expect(shouldEnableWebGLAntialias(1.0)).toBe(true);
    expect(shouldEnableWebGLAntialias(1.25)).toBe(true);
    expect(shouldEnableWebGLAntialias(1.5)).toBe(false);
    expect(shouldEnableWebGLAntialias(2.75)).toBe(false);

    // Realistic mobile pixelRatio ceilings: Performance <= 1.35, Balanced <= 1.75, Ultra <= 2.15
    expect(MOBILE_PIXEL_RATIO_CEILINGS.PERFORMANCE).toBe(1.35);
    expect(MOBILE_PIXEL_RATIO_CEILINGS.BALANCED).toBe(1.75);
    expect(MOBILE_PIXEL_RATIO_CEILINGS.ULTRA).toBe(2.15);

    expect(resolveMobilePixelRatio(3.0, 'Performance')).toBe(1.35);
    expect(resolveMobilePixelRatio(3.0, 'Balanced')).toBe(1.75);
    expect(resolveMobilePixelRatio(3.0, 'Ultra')).toBe(2.15);
    expect(resolveEffectivePixelRatio(3.0, { preset: 'LOW', pixelRatioCap: 1.35 })).toBe(1.35);
    expect(resolveEffectivePixelRatio(3.0, { preset: 'HIGH', pixelRatioCap: 1.75 })).toBe(1.75);
    expect(resolveEffectivePixelRatio(3.0, { preset: 'VERY_HIGH', pixelRatioCap: 2.15 })).toBe(2.15);

    // 24Hz (>= 42ms) line-gradient throttle & 1Hz (>= 1.0 deg) solar scheduler
    expect(LINE_GRADIENT_MIN_INTERVAL_MS).toBeGreaterThanOrEqual(42);
    expect(LINE_GRADIENT_MIN_PROGRESS_DELTA).toBeCloseTo(0.0015, 5);
    expect(SOLAR_ELEVATION_QUANTIZE_STEP_DEG).toBe(1.0);
    expect(SOLAR_UPDATE_MIN_INTERVAL_MS).toBe(1000);
    expect(BUILDING_3D_GROWTH_SPAN).toBe(1.0);
    expect(BUILDING_3D_SOLID_OPACITY).toBe(0.98);

    // Solar scheduler blocks < 1.0 deg or < 1000ms updates
    const sched = createSolarSchedulerState();
    sched.lastStyle = 'DYNAMIC';
    sched.lastElevDeg = 10.0;
    sched.lastAzDeg = 150;
    sched.lastPushMs = 2000;
    expect(shouldPushSolarUpdate(sched, 'DYNAMIC', 10.8, 160, 3500)).toBe(false);
    expect(shouldPushSolarUpdate(sched, 'DYNAMIC', 11.2, 160, 2800)).toBe(false);
    expect(shouldPushSolarUpdate(sched, 'DYNAMIC', 11.0, 160, 3000)).toBe(true);

    // Playback solar palette application NEVER calls setLayoutProperty or mutates heights
    const dayPal = computeSolarAtmospherePalette({
      mapStyle: 'DAYLIGHT',
      solarElevationDeg: 45,
      solarAzimuthDeg: 205,
    });
    expect(dayPal.light.intensity).toBeCloseTo(0.52, 2);
    expect(dayPal.waterColor.toUpperCase()).toBe('#B8D4E8');
    expect(dayPal.parkColor.toUpperCase()).toBe('#D8E4D3');

    const duskPal = computeSolarAtmospherePalette({
      mapStyle: 'DYNAMIC',
      solarElevationDeg: 2.0,
      solarAzimuthDeg: 255,
    });
    expect(duskPal.light.color.toUpperCase()).toBe('#FFD4A3');
    expect(duskPal.light.intensity).toBeCloseTo(0.62, 2);

    const nightPal = computeSolarAtmospherePalette({
      mapStyle: 'DARK',
      solarElevationDeg: -14,
      solarAzimuthDeg: 225,
    });
    expect(nightPal.waterColor.toUpperCase()).toBe('#0A111F');
    expect(nightPal.buildingColors[0].toUpperCase()).toBe('#141926');

    const clayPal = computeSolarAtmospherePalette({
      mapStyle: 'clay',
      solarElevationDeg: 52,
      solarAzimuthDeg: 215,
    });
    expect(clayPal.landColor.toUpperCase()).toBe('#EAE4DA');
    expect(clayPal.light.intensity).toBeCloseTo(0.58, 2);

    const setLayoutSpy = vi.fn();
    const setPaintSpy = vi.fn();
    const mockMap = {
      getLayer: () => ({ id: 'x' }),
      setPaintProperty: setPaintSpy,
      setLayoutProperty: setLayoutSpy,
      setLight: vi.fn(),
      setSky: vi.fn(),
    };
    const reg: UnifiedBaseLayerRegistry = {
      backgroundIds: ['bg'],
      landFillIds: [],
      parkFillIds: [],
      waterFillIds: ['water'],
      waterLineIds: [],
      arterialRoadIds: [],
      secondaryRoadIds: [],
      minorRoadIds: [],
      roadCasingIds: [],
      baseBuildingFillIds: [],
      labelIds: [],
      minorPoiLayerIds: ['poi_label'],
    };
    applySolarAtmospherePaletteToMap(mockMap as never, duskPal, reg, {
      waterReflections: true,
      enable3D: true,
      applyPoiVisibility: false,
    });
    expect(setLayoutSpy).not.toHaveBeenCalled();
    expect(setPaintSpy.mock.calls.some(([, prop]) => prop === 'line-layer-blend')).toBe(false);
    expect(setPaintSpy.mock.calls.some(([, prop]) => prop === 'fill-extrusion-height')).toBe(false);
  });

  it('declutters stop markers to strictly ONE active floating pill (approached <= 180m, active dwell, or user-tapped)', () => {
    expect(STOP_APPROACH_RADIUS_M).toBe(180);
    const visits: PlaceVisit[] = [
      {
        id: 'v1',
        name: 'Café Savoy',
        lat: 50.0812,
        lng: 14.4076,
        startTimeMs: 1000,
        endTimeMs: 2000,
        dwellDurationMs: 1000,
      },
      {
        id: 'v2',
        name: 'Old Town Square',
        lat: 50.0875,
        lng: 14.4213,
        startTimeMs: 3000,
        endTimeMs: 4000,
        dwellDurationMs: 1000,
      },
    ];

    // Far from all stops, no dwell, no tap -> ZERO floating pills
    expect(resolveFocusedStopVisitId(visits, 50.11, 14.49, null, null)).toBeNull();
    // Approaching v1 within 180m (~60m away) -> focuses v1
    expect(resolveFocusedStopVisitId(visits, 50.0817, 14.4076, null, null)).toBe('v1');
    // Active dwell at v2 -> focuses v2
    expect(resolveFocusedStopVisitId(visits, 50.11, 14.49, 'v2', null)).toBe('v2');
    // User tapped v1 -> overrides active dwell to show tapped stop
    expect(resolveFocusedStopVisitId(visits, 50.0875, 14.4213, 'v2', 'v1')).toBe('v1');

    // Manager updates MapLibre filter ONLY when focused stop changes
    const setFilter = vi.fn();
    const mockMap = {
      getLayer: (id: string) => (id === STOP_LABELS_LAYER_ID ? { id } : undefined),
      setFilter,
    };
    const mgr = new StopLabelsManager();
    mgr.setFocusedStopId(mockMap as never, null);
    mgr.setFocusedStopId(mockMap as never, null); // redundant -> skipped
    expect(setFilter).toHaveBeenCalledTimes(1);
    mgr.setFocusedStopId(mockMap as never, 'v1');
    expect(setFilter).toHaveBeenCalledTimes(2);
    expect(setFilter).toHaveBeenLastCalledWith(STOP_LABELS_LAYER_ID, ['==', ['get', 'visitId'], 'v1']);
  });
});

describe('ChronoMap v4.1.0 — Single-Pass HiDPI Sculpted Craft Quad Renderer (`craft3dLayer`)', () => {
  it('uploads 256x256 mipmapped sprites ONCE, renders strictly <= 3 six-vertex quad draw calls with ZERO gl.GREATER X-ray pass, and updates pose in-place', () => {
    expect(CRAFT_3D_LAYER_ID).toBe('chronomap-3d-crafts');
    expect(CRAFT_SPRITE_SIZE).toBe(256);
    expect(MAX_CRAFT_DRAW_CALLS).toBe(3);

    // Verify 256x256 RGBA baking for all 5 archetypes + night halo
    for (const kind of [...ALL_CRAFT_ARCHETYPES, 'HALO_NIGHT'] as const) {
      const sprite = bakeCraftSpritePixels(kind);
      expect(sprite.width).toBe(256);
      expect(sprite.height).toBe(256);
      expect(sprite.data.length).toBe(256 * 256 * 4);
    }

    expect(resolveCraftArchetype('WALKING', 'WALKING', false, true)).toBe('BEACON');
    expect(resolveCraftArchetype('DRIVING', 'DRIVING', false, true)).toBe('TRANSIT');
    expect(resolveCraftArchetype('TRANSIT', 'TRAM', false, true)).toBe('RAIL');
    expect(resolveCraftArchetype('TRANSIT', 'SUBWAY', true, true)).toBe('SUBWAY');
    expect(resolveCraftArchetype('FLYING', 'FLYING', false, true)).toBe('AIRCRAFT');

    // Mock WebGL2 context to verify single-pass <= 3 quad draw calls & LINEAR_MIPMAP_LINEAR setup
    const drawCalls: Array<[number, number, number]> = [];
    const depthFuncCalls: number[] = [];
    const texParamCalls: Array<[number, number, number]> = [];
    let nextTexId = 1;

    const mockGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      TEXTURE_2D: 0x0de1,
      TEXTURE0: 0x84c0,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      CLAMP_TO_EDGE: 0x812f,
      LINEAR: 0x2601,
      LINEAR_MIPMAP_LINEAR: 0x2703,
      RGBA: 0x1908,
      UNSIGNED_BYTE: 0x1401,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      DEPTH_TEST: 0x0b71,
      CULL_FACE: 0x0b44,
      LEQUAL: 0x0203,
      GREATER: 0x0204,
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
      getUniformLocation: vi.fn((_p, name: string) => ({ name })),
      createVertexArray: vi.fn(() => ({})),
      bindVertexArray: vi.fn(),
      deleteVertexArray: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      createTexture: vi.fn(() => ({ id: nextTexId++ })),
      bindTexture: vi.fn(),
      deleteTexture: vi.fn(),
      texParameteri: vi.fn((t: number, p: number, v: number) => {
        texParamCalls.push([t, p, v]);
      }),
      texImage2D: vi.fn(),
      generateMipmap: vi.fn(),
      useProgram: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      depthFunc: vi.fn((fn: number) => {
        depthFuncCalls.push(fn);
      }),
      activeTexture: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform3f: vi.fn(),
      uniform3fv: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      drawArrays: vi.fn((mode: number, first: number, count: number) => {
        drawCalls.push([mode, first, count]);
      }),
    };

    const mockMap = {
      getZoom: () => 15.2,
      getCanvas: () => null,
      triggerRepaint: vi.fn(),
    };

    const layer = new Craft3DWebGLLayer();
    layer.onAdd(mockMap as never, mockGl as never);
    expect(layer.getLoadedTextureCount()).toBe(6); // 5 craft archetypes + HALO_NIGHT
    expect(
      texParamCalls.some(
        ([, pname, param]) =>
          pname === mockGl.TEXTURE_MIN_FILTER && param === mockGl.LINEAR_MIPMAP_LINEAR
      )
    ).toBe(true);
    expect(mockGl.generateMipmap).toHaveBeenCalledTimes(6);

    // Zero-allocation in-place pose update (Night + Chrono-Ghost active -> worst-case 3 draws)
    const poseBefore = layer.getCurrentPose();
    layer.updatePose({
      visible: true,
      lng: 14.4213,
      lat: 50.0875,
      altitudeM: 0,
      bearingDeg: 90,
      rollDeg: 10,
      pitchDeg: 0,
      mode: 'DRIVING',
      subtype: 'DRIVING',
      isSubway: false,
      brakeIntensity: 0.75,
      speedKmh: 45,
      enable3D: true,
      enabled3DCrafts: true,
      mapStyle: 'DARK',
      solarDarkness: 0.95,
      nowPerfMs: 1200,
      ghostVisible: true,
      ghostLng: 14.422,
      ghostLat: 50.088,
      ghostBearingDeg: 88,
      ghostMode: 'DRIVING',
      ghostProfile: 'BEST',
      ghostOvertakeShimmer: 0.4,
    });
    expect(layer.getCurrentPose()).toBe(poseBefore); // Exact same pre-allocated pose object!

    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);
    layer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);

    // Strictly <= 3 six-vertex quad draw calls (Night Halo + Craft + Ghost), ZERO gl.GREATER X-ray pass!
    expect(layer.getLastFrameDrawCallCount()).toBe(3);
    expect(layer.getLastFrameDrawCallCount()).toBeLessThanOrEqual(MAX_CRAFT_DRAW_CALLS);
    expect(drawCalls).toHaveLength(3);
    for (const [mode, first, count] of drawCalls) {
      expect(mode).toBe(mockGl.TRIANGLES);
      expect(first).toBe(0);
      expect(count).toBe(6);
    }
    expect(depthFuncCalls).not.toContain(mockGl.GREATER);

    // Daylight without Ghost -> strictly 1 single quad draw call!
    drawCalls.length = 0;
    layer.updatePose({
      ...layer.getCurrentPose(),
      mapStyle: 'DAYLIGHT',
      solarDarkness: 0,
      ghostVisible: false,
    });
    layer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(layer.getLastFrameDrawCallCount()).toBe(1);
    expect(drawCalls).toHaveLength(1);

    layer.onRemove(mockMap as never, mockGl as never);
    expect(layer.getLoadedTextureCount()).toBe(0);
  });
});
