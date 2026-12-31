import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TransportMode, Trip, Waypoint } from '../../types/timeline';
import { APP_VERSION, DEFAULT_SETTINGS } from '../../utils/settings';
import {
  computeGlobeOverviewTileCoords,
  precacheGlobeOverviewTiles,
  resetGlobeOverviewWarmupCache,
  type RamTileCache,
} from '../../utils/tileCache';
import {
  buildGlobeAtlasFromTrips,
  clearGlobeAtlasCache,
  GLOBE_ARC_SLERP_SEGMENTS,
  interpolateGreatCircleSlerp,
  splitGeodesicAtAntimeridian,
} from '../../workers/globeAtlasBuilder';
import { CityVeinsPulseWebGLLayer } from '../cityVeinsPulseLayer';
import {
  computeOrbitalDiveDurationMs,
  executeOrbitalDive,
  ORBITAL_DIVE_CURVE,
  ORBITAL_DIVE_LANDING_PITCH_3D,
  ORBITAL_DIVE_LANDING_ZOOM,
  ORBITAL_DIVE_MAX_DURATION_MS,
  ORBITAL_DIVE_MIN_DURATION_MS,
  ORBITAL_DIVE_SPEED,
} from '../orbitalDiveController';
import {
  buildGlobeAwareSkySpec,
  computeSolarAtmospherePalette,
  getGlobeAtmosphereSpec,
  GLOBE_ATMOSPHERE_BLEND_EXPRESSION,
} from '../solarAtmosphere';
import {
  buildSolarDateForUtcHour,
  buildSolarTerminatorGeoJson,
  computeSubsolarAngularDeltaDeg,
  computeSubsolarPoint,
  solveTerminatorLatitudeDeg,
  TERMINATOR_EQUINOX_MIN_DECL_DEG,
  TERMINATOR_POLE_CLAMP_DEG,
} from '../solarTerminator';
import { formatUtcHourLabel } from '../../components/GlobeAtlasDock';

function makeTrip(params: {
  id: string;
  dateKey: string;
  title?: string;
  distanceM: number;
  modes?: TransportMode[];
  stops: Array<{ name: string; lat: number; lng: number }>;
  waypoints?: Array<{ lat: number; lng: number; mode?: TransportMode; speedKmh?: number }>;
}): Trip {
  const startMs = Date.parse(`${params.dateKey}T08:00:00Z`);
  const endMs = startMs + 3_600_000;
  const rawWps =
    params.waypoints ??
    params.stops.map((s) => ({
      lat: s.lat,
      lng: s.lng,
      mode: (params.modes?.[0] ?? 'DRIVING') as TransportMode,
      speedKmh: 60,
    }));

  const waypoints: Waypoint[] = rawWps.map((w, idx) => ({
    lat: w.lat,
    lng: w.lng,
    timestampMs: startMs + idx * 60_000,
    mode: w.mode ?? params.modes?.[0] ?? 'DRIVING',
    speedKmh: w.speedKmh ?? 60,
    bearing: 90,
    cumulativeDistanceM: (params.distanceM * idx) / Math.max(1, rawWps.length - 1),
  }));

  const lngs = waypoints.map((w) => w.lng);
  const lats = waypoints.map((w) => w.lat);

  return {
    id: params.id,
    dateKey: params.dateKey,
    title: params.title ?? params.dateKey,
    startTimeMs: startMs,
    endTimeMs: endMs,
    durationMs: endMs - startMs,
    distanceM: params.distanceM,
    modes: params.modes ?? ['DRIVING'],
    waypoints,
    segments: [],
    visits: params.stops.map((s, idx) => ({
      id: `${params.id}-stop-${idx}`,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      startTimeMs: startMs + idx * 600_000,
      endTimeMs: startMs + idx * 600_000 + 300_000,
      dwellDurationMs: 300_000,
    })),
    bounds: [
      [Math.min(...lngs), Math.min(...lats)],
      [Math.max(...lngs), Math.max(...lats)],
    ],
  };
}

describe('ChronoMap v4.3.0 — Antimeridian-Proof Solar Terminator (`solarTerminator`)', () => {
  it('computes accurate subsolar declination & longitude bounds across solstices & equinoxes with zero NaN', () => {
    expect(APP_VERSION).toBe('v4.3.0');
    expect(DEFAULT_SETTINGS.globeProjection).toBe(true);

    const testDates = [
      new Date('2026-06-21T12:00:00Z'), // June solstice (~+23.4°)
      new Date('2026-12-21T12:00:00Z'), // December solstice (~-23.4°)
      new Date('2026-03-20T14:46:00Z'), // Vernal equinox (~0°, must clamp away from 0° by >= 0.05°)
      new Date('2026-09-23T00:05:00Z'), // Autumnal equinox (~0°)
      new Date('2026-06-21T00:00:00Z'), // Antimeridian noon (~±180°)
      new Date('2026-06-21T06:00:00Z'), // +90°E
      new Date('2026-06-21T18:00:00Z'), // -90°W
    ];

    for (const dt of testDates) {
      const sub = computeSubsolarPoint(dt);
      expect(Number.isFinite(sub.declinationDeg)).toBe(true);
      expect(Number.isFinite(sub.subsolarLngDeg)).toBe(true);
      expect(Math.abs(sub.declinationDeg)).toBeGreaterThanOrEqual(
        TERMINATOR_EQUINOX_MIN_DECL_DEG
      );
      expect(Math.abs(sub.declinationDeg)).toBeLessThanOrEqual(23.44);
      expect(sub.subsolarLngDeg).toBeGreaterThanOrEqual(-180);
      expect(sub.subsolarLngDeg).toBeLessThanOrEqual(180);
    }

    // Check solstice signs & magnitudes
    const june = computeSubsolarPoint(new Date('2026-06-21T12:00:00Z'));
    const dec = computeSubsolarPoint(new Date('2026-12-21T12:00:00Z'));
    expect(june.rawDeclinationDeg).toBeGreaterThan(23.0);
    expect(dec.rawDeclinationDeg).toBeLessThan(-23.0);
    expect(Math.abs(june.subsolarLngDeg)).toBeLessThan(3);

    // Check 06:00 UTC -> ~+90°E and 18:00 UTC -> ~-90°W
    const morning = computeSubsolarPoint(new Date('2026-06-21T06:00:00Z'));
    const evening = computeSubsolarPoint(new Date('2026-06-21T18:00:00Z'));
    expect(morning.subsolarLngDeg).toBeGreaterThan(85);
    expect(morning.subsolarLngDeg).toBeLessThan(95);
    expect(evening.subsolarLngDeg).toBeLessThan(-85);
    expect(evening.subsolarLngDeg).toBeGreaterThan(-95);
  });

  it('emits 4 features with strictly monotonic -180 -> +180 sweeps (121 vertices) and zero antimeridian self-intersection', () => {
    const dates = [
      new Date('2026-06-21T00:00:00Z'),
      new Date('2026-12-21T12:00:00Z'),
      new Date('2026-03-20T14:46:00Z'),
      new Date('2026-09-23T06:00:00Z'),
    ];

    for (const dt of dates) {
      const { subsolar, geojson } = buildSolarTerminatorGeoJson(dt);
      expect(geojson.features).toHaveLength(4);

      const kinds = geojson.features.map((f) => f.properties?.kind);
      expect(kinds).toEqual([
        'civil-veil',
        'nautical-veil',
        'night-core',
        'terminator-rim',
      ]);

      // Terminator rim must sweep strictly monotonically from -180 to +180 in 3° steps (121 vertices)
      const rim = geojson.features[3];
      expect(rim.geometry.type).toBe('LineString');
      const rimCoords = (rim.geometry as GeoJSON.LineString).coordinates;
      expect(rimCoords).toHaveLength(121);
      expect(rimCoords[0][0]).toBe(-180);
      expect(rimCoords[rimCoords.length - 1][0]).toBe(180);

      for (let i = 0; i < rimCoords.length; i++) {
        const [lng, lat] = rimCoords[i];
        expect(Number.isFinite(lng)).toBe(true);
        expect(Number.isFinite(lat)).toBe(true);
        expect(Math.abs(lat)).toBeLessThanOrEqual(TERMINATOR_POLE_CLAMP_DEG);
        if (i > 0) {
          expect(lng).toBeGreaterThan(rimCoords[i - 1][0]);
        }
      }

      // Verify all 3 polygon night hemispheres close cleanly along the dark pole without NaN
      const expectedDarkPole =
        subsolar.declinationDeg >= 0
          ? -TERMINATOR_POLE_CLAMP_DEG
          : TERMINATOR_POLE_CLAMP_DEG;

      for (let p = 0; p < 3; p++) {
        const feat = geojson.features[p];
        expect(feat.geometry.type).toBe('Polygon');
        const ring = (feat.geometry as GeoJSON.Polygon).coordinates[0];
        // Ring starts & ends at exact same vertex
        expect(ring[0]).toEqual(ring[ring.length - 1]);
        // First 121 vertices sweep monotonically -180 -> +180
        for (let i = 1; i < 121; i++) {
          expect(ring[i][0]).toBeGreaterThan(ring[i - 1][0]);
        }
        // Dark-pole closing vertices sit on expectedDarkPole and sweep +180 -> -180
        expect(ring[121][1]).toBe(expectedDarkPole);
        expect(ring[ring.length - 2][0]).toBe(-180);
        expect(ring[ring.length - 2][1]).toBe(expectedDarkPole);
      }
    }

    // Verify exact spherical trig at summer solstice noon (+23.44° decl, alpha = -12° -> -78.56°)
    const latAtNoon = solveTerminatorLatitudeDeg(0, 0, 23.44, -12);
    expect(latAtNoon).toBeCloseTo(-78.56, 1);

    // Angular delta gate & UTC hour scrubber
    const t0 = buildSolarDateForUtcHour(Date.UTC(2026, 5, 21), 12.0);
    const t1 = buildSolarDateForUtcHour(Date.UTC(2026, 5, 21), 12.5);
    const delta = computeSubsolarAngularDeltaDeg(
      computeSubsolarPoint(t0),
      computeSubsolarPoint(t1)
    );
    expect(delta).toBeGreaterThan(7);
    expect(formatUtcHourLabel(14.5)).toBe('14:30 UTC');
  });
});

describe('ChronoMap v4.3.0 — Offline Life Constellation & Geodesic Arc Atlas (`globeAtlasBuilder`)', () => {
  it('clusters regional hubs (~15 km), enforces > 35 km geodesic arc threshold, and tracks lifetime totals', () => {
    clearGlobeAtlasCache();

    const trips: Trip[] = [
      // Day 1: Intra-Prague stops (< 15 km apart -> merge into 1 Prague pin, 0 intercity arcs)
      makeTrip({
        id: 'day-2026-01-05',
        dateKey: '2026-01-05',
        distanceM: 18_500,
        modes: ['TRANSIT', 'WALKING'],
        stops: [
          { name: 'Prague Old Town', lat: 50.0875, lng: 14.4213 },
          { name: 'Prague Vinohrady', lat: 50.0755, lng: 14.4378 },
        ],
      }),
      // Day 2: Intercity Prague -> Vienna rail (~252 km > 35 km -> 2 pins + 1 intercity arc)
      makeTrip({
        id: 'day-2026-02-14',
        dateKey: '2026-02-14',
        distanceM: 255_000,
        modes: ['TRANSIT'],
        stops: [
          { name: 'Prague Old Town', lat: 50.088, lng: 14.422 },
          { name: 'Vienna Central', lat: 48.1851, lng: 16.3765 },
        ],
      }),
      // Day 3: Repeat Prague -> Vienna (increments arc count to 2) + Flight Vienna -> Tokyo
      makeTrip({
        id: 'day-2026-04-02',
        dateKey: '2026-04-02',
        distanceM: 9_400_000,
        modes: ['TRANSIT', 'FLYING'],
        stops: [
          { name: 'Prague Old Town', lat: 50.087, lng: 14.421 },
          { name: 'Vienna Central', lat: 48.186, lng: 16.377 },
          { name: 'Tokyo Shibuya', lat: 35.6595, lng: 139.7004 },
        ],
      }),
    ];

    const atlas = buildGlobeAtlasFromTrips(trips, { datasetKey: 'atlas-test' });

    expect(atlas.totalPlaces).toBe(3); // Prague, Vienna, Tokyo
    expect(atlas.totalDays).toBe(3);
    expect(atlas.totalKm).toBeCloseTo((18_500 + 255_000 + 9_400_000) / 1000, 0);

    // Home centroid should be Prague (highest dayCount = 3)
    expect(atlas.pins[0].name).toBe('Prague Old Town');
    expect(atlas.pins[0].dayCount).toBe(3);
    expect(atlas.pins[0].dayIds).toHaveLength(3);
    expect(atlas.homeCentroid[0]).toBeCloseTo(14.42, 1);
    expect(atlas.homeCentroid[1]).toBeCloseTo(50.08, 1);
    expect(atlas.farthestKmFromHome).toBeGreaterThan(8500);

    // Geodesic arcs: Prague-Vienna (count >= 2) and Vienna-Tokyo (flight = true)
    expect(atlas.arcs.length).toBeGreaterThanOrEqual(2);
    const flightArc = atlas.arcs.find((a) => a.isFlight);
    expect(flightArc).toBeDefined();
    expect(flightArc!.distanceKm).toBeGreaterThan(8000);

    const pvArc = atlas.arcs.find(
      (a) =>
        (a.fromName.includes('Prague') && a.toName.includes('Vienna')) ||
        (a.fromName.includes('Vienna') && a.toName.includes('Prague'))
    );
    expect(pvArc).toBeDefined();
    expect(pvArc!.count).toBeGreaterThanOrEqual(2);

    // Memoization returns exact cached object
    const cached = buildGlobeAtlasFromTrips(trips, { datasetKey: 'atlas-test' });
    expect(cached).toBe(atlas);
  });

  it('splits trans-Pacific Great-Circle SLERP arcs cleanly at the ±180° antimeridian', () => {
    // Tokyo (139.7°E, 35.7°N) -> San Francisco (-122.4°W, 37.8°N) crosses ±180° Pacific antimeridian
    const slerp = interpolateGreatCircleSlerp(
      139.7,
      35.7,
      -122.4,
      37.8,
      GLOBE_ARC_SLERP_SEGMENTS
    );
    expect(slerp).toHaveLength(GLOBE_ARC_SLERP_SEGMENTS + 1);

    const parts = splitGeodesicAtAntimeridian(slerp);
    expect(parts.length).toBe(2);

    // Verify no segment inside any split part ever jumps backwards > 180° in longitude
    for (const part of parts) {
      expect(part.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < part.length; i++) {
        expect(Math.abs(part[i][0] - part[i - 1][0])).toBeLessThanOrEqual(30);
      }
    }

    // Verify builder emits a MultiLineString for a trans-Pacific flight
    clearGlobeAtlasCache();
    const pacificTrip = makeTrip({
      id: 'day-pacific',
      dateKey: '2026-05-10',
      distanceM: 8_300_000,
      modes: ['FLYING'],
      stops: [
        { name: 'Tokyo', lat: 35.68, lng: 139.76 },
        { name: 'San Francisco', lat: 37.77, lng: -122.42 },
      ],
    });
    const atlas = buildGlobeAtlasFromTrips([pacificTrip], { datasetKey: 'pacific-test' });
    expect(atlas.arcsGeoJson.features).toHaveLength(1);
    expect(atlas.arcsGeoJson.features[0].geometry.type).toBe('MultiLineString');
  });
});

describe('ChronoMap v4.3.0 — 2-Phase Space-to-Street Orbital Dive (`orbitalDiveController`)', () => {
  it('scales adaptive dive duration cleanly within [1400ms, 2500ms] based on angular distance', () => {
    const localMs = computeOrbitalDiveDurationMs(14.42, 50.08, 14.43, 50.09);
    const regionalMs = computeOrbitalDiveDurationMs(14.42, 50.08, 2.35, 48.85);
    const intercontinentalMs = computeOrbitalDiveDurationMs(14.42, 50.08, 139.7, 35.68);
    const antipodalMs = computeOrbitalDiveDurationMs(0, 0, 180, 0);

    expect(localMs).toBeGreaterThanOrEqual(ORBITAL_DIVE_MIN_DURATION_MS);
    expect(regionalMs).toBeGreaterThan(localMs);
    expect(intercontinentalMs).toBeGreaterThan(regionalMs);
    expect(antipodalMs).toBeLessThanOrEqual(ORBITAL_DIVE_MAX_DURATION_MS);
  });

  it('triggers parallel corridor pre-caching at t=0ms, runs curved flyTo, and cancels cleanly on user touch', () => {
    const listeners = new Map<string, Set<(ev: { originalEvent?: unknown }) => void>>();
    const flyTo = vi.fn();
    const stop = vi.fn();
    const mockMap = {
      getCenter: () => ({ lng: 10, lat: 45 }),
      flyTo,
      stop,
      on: (ev: string, fn: (e: { originalEvent?: unknown }) => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      off: (ev: string, fn: (e: { originalEvent?: unknown }) => void) => {
        listeners.get(ev)?.delete(fn);
      },
      getStyle: () => ({ sources: {} }),
    };

    const precacheSpy = vi.fn(async () => ({
      completed: 10,
      total: 10,
      cachedHits: 10,
      downloaded: 0,
      percent: 100,
    }));
    const onComplete = vi.fn();
    const onCancel = vi.fn();

    const trip = makeTrip({
      id: 'day-dive',
      dateKey: '2026-06-01',
      distanceM: 12_000,
      stops: [{ name: 'Prague', lat: 50.0875, lng: 14.4213 }],
      waypoints: [
        { lat: 50.0875, lng: 14.4213 },
        { lat: 50.092, lng: 14.43 },
      ],
    });

    const handle = executeOrbitalDive({
      map: mockMap,
      trip,
      mapStyle: 'DARK',
      enable3D: true,
      autoPlay: true,
      precacheFn: precacheSpy,
      onComplete,
      onCancel,
    });

    // 1. Parallel tile precache fires immediately at t = 0ms
    expect(precacheSpy).toHaveBeenCalledTimes(1);

    // 2. Cinema-weighted flyTo parameters match spec
    expect(flyTo).toHaveBeenCalledTimes(1);
    const flyOpts = flyTo.mock.calls[0][0] as Record<string, unknown>;
    expect(flyOpts.zoom).toBe(ORBITAL_DIVE_LANDING_ZOOM);
    expect(flyOpts.pitch).toBe(ORBITAL_DIVE_LANDING_PITCH_3D);
    expect(flyOpts.curve).toBe(ORBITAL_DIVE_CURVE);
    expect(flyOpts.speed).toBe(ORBITAL_DIVE_SPEED);
    expect(flyOpts.essential).toBe(true);
    expect(handle.durationMs).toBeGreaterThanOrEqual(ORBITAL_DIVE_MIN_DURATION_MS);
    expect(handle.durationMs).toBeLessThanOrEqual(ORBITAL_DIVE_MAX_DURATION_MS);

    // 3. Normal moveend completes cleanly
    for (const fn of Array.from(listeners.get('moveend') ?? [])) {
      fn({});
    }
    expect(onComplete).toHaveBeenCalledWith({ tripId: 'day-dive', autoPlay: true });
    expect(onCancel).not.toHaveBeenCalled();

    // 4. User touch/drag interrupts an active dive immediately without fighting fingers
    const onComplete2 = vi.fn();
    const onCancel2 = vi.fn();
    executeOrbitalDive({
      map: mockMap,
      trip,
      mapStyle: 'DARK',
      enable3D: true,
      autoPlay: false,
      precacheFn: precacheSpy,
      onComplete: onComplete2,
      onCancel: onCancel2,
    });
    for (const fn of Array.from(listeners.get('dragstart') ?? [])) {
      fn({ originalEvent: { type: 'pointerdown' } });
    }
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onCancel2).toHaveBeenCalledTimes(1);
    expect(onComplete2).not.toHaveBeenCalled();
  });
});

describe('ChronoMap v4.3.0 — Zero-FBO Invariants, Globe Overview Tiles & Custom Layer Guards', () => {
  it('enforces ZERO FBO blend/opacity properties, ZERO backdrop-filter, and ZERO map.setFog across v4.3.0 modules', () => {
    const stripComments = (code: string) =>
      code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const files = [
      resolve(__dirname, '../solarTerminator.ts'),
      resolve(__dirname, '../solarAtmosphere.ts'),
      resolve(__dirname, '../orbitalDiveController.ts'),
      resolve(__dirname, '../../workers/globeAtlasBuilder.ts'),
      resolve(__dirname, '../../components/GlobeAtlasDock.tsx'),
      resolve(__dirname, '../../components/MapCanvas.tsx'),
    ];

    const forbidden = [
      'line-layer-blend',
      'line-layer-opacity',
      'fill-layer-blend',
      'fill-layer-opacity',
      'fill-extrusion-rounded-corner-distance',
      'fill-rounded-corner-distance',
      'backdrop-filter',
      'backdrop-blur',
      '.setFog(',
    ];

    for (const filePath of files) {
      const clean = stripComments(readFileSync(filePath, 'utf8'));
      for (const token of forbidden) {
        expect(clean).not.toContain(token);
      }
    }

    // Verify Globe atmosphere rim tints & zoom-interpolated atmosphere-blend
    expect(getGlobeAtmosphereSpec('DAYLIGHT').spaceColor).toBe('#04060B');
    expect(getGlobeAtmosphereSpec('DAYLIGHT').limbColor).toBe('#3B82D6');
    expect(getGlobeAtmosphereSpec('DARK').limbColor).toBe('#1D3C6E');
    expect(getGlobeAtmosphereSpec('clay').limbColor).toBe('#DFD8CC');
    expect(getGlobeAtmosphereSpec('SATELLITE').limbColor).toBe('#4B8BE0');

    const dayPal = computeSolarAtmospherePalette({
      mapStyle: 'DAYLIGHT',
      solarElevationDeg: 45,
      solarAzimuthDeg: 180,
    });
    const globeSky = buildGlobeAwareSkySpec(dayPal, true);
    expect(globeSky['atmosphere-blend']).toEqual(GLOBE_ATMOSPHERE_BLEND_EXPRESSION);
  });

  it('pre-warms exactly 21 global overview tiles (z=0,1,2) into L1 RAM LRU cache', async () => {
    resetGlobeOverviewWarmupCache();
    const coords = computeGlobeOverviewTileCoords();
    expect(coords).toHaveLength(21);
    expect(coords.filter((c) => c.z === 0)).toHaveLength(1);
    expect(coords.filter((c) => c.z === 1)).toHaveLength(4);
    expect(coords.filter((c) => c.z === 2)).toHaveLength(16);

    const ramCache: RamTileCache = new Map();
    const mockFetch = vi.fn(async () => {
      const bytes = new Uint8Array([1, 2, 3, 4]);
      return new Response(bytes, { status: 200 });
    });

    const res = await precacheGlobeOverviewTiles(
      {
        openmaptiles: {
          type: 'vector',
          tiles: ['https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf'],
        },
      },
      {
        fetchFn: mockFetch as unknown as typeof fetch,
        ramCache,
      }
    );

    expect(res.total).toBe(21);
    expect(res.downloaded).toBe(21);
    expect(ramCache.size).toBe(21);
  });

  it('guards street-level custom WebGL layers to skip rendering when zoom < 7.2 (curved 3D Earth)', () => {
    const drawArrays = vi.fn();
    const mockGl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      COMPILE_STATUS: 0x8b81,
      LINK_STATUS: 0x8b82,
      ARRAY_BUFFER: 0x8892,
      STATIC_DRAW: 0x88e4,
      FLOAT: 0x1406,
      BLEND: 0x0be2,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 0x0303,
      DEPTH_TEST: 0x0b71,
      POINTS: 0x0000,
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
      deleteBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      useProgram: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      uniform1f: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      drawArrays,
    };

    let currentZoom = 2.5;
    const mockMap = {
      getCanvas: () => null,
      getZoom: () => currentZoom,
      triggerRepaint: vi.fn(),
    };
    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);

    const veinsLayer = new CityVeinsPulseWebGLLayer();
    veinsLayer.onAdd(mockMap as never, mockGl as never);
    veinsLayer.setPulseData(new Float32Array(5 * 12), 5);
    veinsLayer.setActive(true);
    veinsLayer.setPlaying(false);

    // At orbital zoom (2.5 < 7.2) -> strictly 0 draw calls
    veinsLayer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(drawArrays).not.toHaveBeenCalled();

    // At street zoom (13.0 >= 7.2) -> draws normally
    currentZoom = 13.0;
    veinsLayer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(drawArrays).toHaveBeenCalledTimes(1);

    veinsLayer.onRemove(mockMap as never, mockGl as never);
  });
});
