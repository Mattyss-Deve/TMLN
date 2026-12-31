import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ActivitySubtype, TransportMode, Trip, Waypoint } from '../../types/timeline';
import {
  buildCityVeinsFromTrips,
  clearCityVeinsCache,
  computeCoreClusterBounds,
  latToMercatorY,
  lngToMercatorX,
  VEINS_MAX_PULSES,
  VEINS_PULSE_STRIDE_FLOATS,
} from '../../workers/cityVeinsBuilder';
import {
  buildCityVeinsLineColorExpression,
  CITY_VEINS_PULSE_LAYER_ID,
  CityVeinsPulseWebGLLayer,
  isCityVeinsLightStyle,
} from '../cityVeinsPulseLayer';
import {
  formatHeartbeatHour,
  resolveHeartbeatPhaseLabel,
} from '../../components/CityVeinsDock';
import { APP_VERSION } from '../../utils/settings';

function makeLocalMs(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function buildLinearTrip(params: {
  id: string;
  dateKey: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  mode: TransportMode;
  subtype?: ActivitySubtype;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  steps?: number;
  visits?: Array<{ name: string; lat: number; lng: number; hour: number }>;
}): Trip {
  const steps = params.steps ?? 10;
  const startMs = makeLocalMs(params.year, params.month, params.day, params.hour, 0);
  const endMs = startMs + 20 * 60 * 1000;
  const waypoints: Waypoint[] = [];

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    waypoints.push({
      lat: params.startLat + (params.endLat - params.startLat) * f,
      lng: params.startLng + (params.endLng - params.startLng) * f,
      timestampMs: Math.round(startMs + (endMs - startMs) * f),
      mode: params.mode,
      speedKmh: params.mode === 'WALKING' ? 5 : params.mode === 'TRANSIT' ? 28 : 42,
      bearing: 90,
      cumulativeDistanceM: f * 600,
    });
  }

  const visits = (params.visits ?? []).map((v, idx) => {
    const vStart = makeLocalMs(params.year, params.month, params.day, v.hour, 15);
    return {
      id: `${params.id}-v-${idx}`,
      name: v.name,
      lat: v.lat,
      lng: v.lng,
      startTimeMs: vStart,
      endTimeMs: vStart + 45 * 60 * 1000,
      dwellDurationMs: 45 * 60 * 1000,
    };
  });

  return {
    id: params.id,
    dateKey: params.dateKey,
    title: params.id,
    startTimeMs: startMs,
    endTimeMs: endMs,
    durationMs: endMs - startMs,
    distanceM: 600,
    modes: [params.mode],
    waypoints,
    segments: [
      {
        id: `${params.id}-seg-0`,
        kind: 'ACTIVITY',
        mode: params.mode,
        subtype: params.subtype,
        startTimeMs: startMs,
        endTimeMs: endMs,
        durationMs: endMs - startMs,
        distanceM: 600,
        avgSpeedKmh: 20,
        maxSpeedKmh: 30,
        startWaypointIndex: 0,
        endWaypointIndex: waypoints.length - 1,
        label: params.mode,
      },
    ],
    visits,
    bounds: [
      [Math.min(params.startLng, params.endLng), Math.min(params.startLat, params.endLat)],
      [Math.max(params.startLng, params.endLng), Math.max(params.startLat, params.endLat)],
    ],
  };
}

describe('ChronoMap v4.2.0 — City Veins Arterial Network Builder (`cityVeinsBuilder`)', () => {
  it('merges repeated trips over the same street into 1 weighted edge with accurate count, dominantMode & 24h hourBins', () => {
    clearCityVeinsCache();
    expect(APP_VERSION).toBe('v4.2.0');

    // 4 trips over the exact same ~160m Prague street (3 TRANSIT at 08:00, 1 WALKING at 18:00)
    // Plus small ~4m GPS jitter that still hashes into the same ~45m directional bucket
    const trips: Trip[] = [
      buildLinearTrip({
        id: 'day-1',
        dateKey: '2026-03-01',
        year: 2026,
        month: 3,
        day: 1,
        hour: 8,
        mode: 'TRANSIT',
        subtype: 'TRAM',
        startLat: 50.0810,
        startLng: 14.4200,
        endLat: 50.0810,
        endLng: 14.4222,
        visits: [{ name: 'Café Savoy', lat: 50.081, lng: 14.4222, hour: 8 }],
      }),
      buildLinearTrip({
        id: 'day-2',
        dateKey: '2026-03-02',
        year: 2026,
        month: 3,
        day: 2,
        hour: 8,
        mode: 'TRANSIT',
        subtype: 'TRAM',
        startLat: 50.08103,
        startLng: 14.42002,
        endLat: 50.08102,
        endLng: 14.42222,
        visits: [{ name: 'Café Savoy', lat: 50.08105, lng: 14.42225, hour: 8 }],
      }),
      buildLinearTrip({
        id: 'day-3',
        dateKey: '2026-03-03',
        year: 2026,
        month: 3,
        day: 3,
        hour: 8,
        mode: 'TRANSIT',
        subtype: 'TRAM',
        startLat: 50.08098,
        startLng: 14.42001,
        endLat: 50.08099,
        endLng: 14.42219,
        visits: [{ name: 'Café Savoy', lat: 50.08101, lng: 14.42218, hour: 8 }],
      }),
      buildLinearTrip({
        id: 'day-4',
        dateKey: '2026-03-04',
        year: 2026,
        month: 3,
        day: 4,
        hour: 18,
        mode: 'WALKING',
        subtype: 'WALKING',
        startLat: 50.08101,
        startLng: 14.42003,
        endLat: 50.08101,
        endLng: 14.42221,
        visits: [{ name: 'Café Savoy', lat: 50.08102, lng: 14.4222, hour: 18 }],
      }),
    ];

    const net = buildCityVeinsFromTrips(trips, {
      datasetKey: 'dedup-test',
      timeframe: 'all',
      modeFilter: 'all',
    });

    // All 4 repeated traversals collapse into 1 crisp directional arterial edge
    expect(net.edgeCount).toBe(1);
    const edge = net.edges[0];
    expect(edge.count).toBe(4);
    expect(edge.dominantMode).toBe('TRANSIT');
    expect(edge.dominantSubtype).toBe('TRAM');
    expect(edge.modeCounts.TRANSIT).toBe(3);
    expect(edge.modeCounts.WALKING).toBe(1);
    expect(edge.hourBins.length).toBe(24);
    expect(edge.hourBins[8]).toBe(3);
    expect(edge.hourBins[18]).toBe(1);
    expect(edge.peakHour).toBe(8);
    expect(edge.weight).toBeCloseTo(1.0, 3);

    // Hub clustering merges the 4 visits within 80m into 1 recurring hub
    expect(net.hubs).toHaveLength(1);
    expect(net.hubs[0].name).toBe('Café Savoy');
    expect(net.hubs[0].visits).toBe(4);
    expect(net.hubs[0].peakHour).toBe(8);

    // Memoization returns exact cached object on repeat query
    const cachedNet = buildCityVeinsFromTrips(trips, {
      datasetKey: 'dedup-test',
      timeframe: 'all',
      modeFilter: 'all',
    });
    expect(cachedNet).toBe(net);
  });

  it('keeps coreBounds tightly framed on dense city cluster despite a 1,000 km outlier trip', () => {
    const densePraguePoints: Array<[number, number]> = [];
    for (let i = 0; i < 60; i++) {
      const angle = (i / 60) * Math.PI * 2;
      densePraguePoints.push([
        14.42 + Math.cos(angle) * 0.03,
        50.08 + Math.sin(angle) * 0.02,
      ]);
    }
    // Add a distant Paris / London outlier trip (~1,000 km west)
    const withOutlier: Array<[number, number]> = [
      ...densePraguePoints,
      [2.3522, 48.8566],
      [2.361, 48.86],
      [2.37, 48.865],
    ];

    const bounds = computeCoreClusterBounds(withOutlier);
    const [[west, south], [east, north]] = bounds;

    // Must remain anchored tightly around Prague (~14.35..14.50, ~50.04..50.12), NOT stretching to Paris (lng ~2.35)
    expect(west).toBeGreaterThan(14.3);
    expect(east).toBeLessThan(14.55);
    expect(south).toBeGreaterThan(50.0);
    expect(north).toBeLessThan(50.16);
  });

  it('normalizes 24h hourlyActivity (0..1), packs 12-float GPU pulse buffer, and filters by timeframe & mode', () => {
    clearCityVeinsCache();

    const trips: Trip[] = [
      buildLinearTrip({
        id: 't-2025-drive',
        dateKey: '2025-07-10',
        year: 2025,
        month: 7,
        day: 10,
        hour: 9,
        mode: 'DRIVING',
        startLat: 50.075,
        startLng: 14.41,
        endLat: 50.082,
        endLng: 14.43,
      }),
      buildLinearTrip({
        id: 't-2026-walk',
        dateKey: '2026-04-12',
        year: 2026,
        month: 4,
        day: 12,
        hour: 18,
        mode: 'WALKING',
        startLat: 50.085,
        startLng: 14.415,
        endLat: 50.088,
        endLng: 14.425,
      }),
      buildLinearTrip({
        id: 't-2026-transit',
        dateKey: '2026-05-03',
        year: 2026,
        month: 5,
        day: 3,
        hour: 18,
        mode: 'TRANSIT',
        subtype: 'SUBWAY',
        startLat: 50.07,
        startLng: 14.40,
        endLat: 50.09,
        endLng: 14.44,
      }),
    ];

    const allNet = buildCityVeinsFromTrips(trips, {
      datasetKey: 'filter-test',
      timeframe: 'all',
      modeFilter: 'all',
    });

    expect(allNet.availableYears).toEqual(['2026', '2025']);
    expect(allNet.dayCount).toBe(3);
    expect(allNet.hourlyActivity.length).toBe(24);
    const maxAct = Math.max(...Array.from(allNet.hourlyActivity));
    const minAct = Math.min(...Array.from(allNet.hourlyActivity));
    expect(maxAct).toBeCloseTo(1.0, 4);
    expect(minAct).toBeGreaterThanOrEqual(0);
    expect(allNet.hourlyActivity[18]).toBeGreaterThan(0);
    expect(allNet.hourlyActivity[9]).toBeGreaterThan(0);

    // Verify 12-float interleaved GPU pulse buffer layout
    expect(allNet.pulseCount).toBeGreaterThan(0);
    expect(allNet.pulseCount).toBeLessThanOrEqual(VEINS_MAX_PULSES);
    expect(allNet.pulseBuffer.length).toBe(
      allNet.pulseCount * VEINS_PULSE_STRIDE_FLOATS
    );
    expect(VEINS_PULSE_STRIDE_FLOATS).toBe(12);

    // Validate Mercator coordinate ranges & normalized attributes for every pulse
    for (let i = 0; i < allNet.pulseCount; i++) {
      const base = i * 12;
      const sx = allNet.pulseBuffer[base + 0];
      const sy = allNet.pulseBuffer[base + 1];
      const ex = allNet.pulseBuffer[base + 2];
      const ey = allNet.pulseBuffer[base + 3];
      const phase = allNet.pulseBuffer[base + 4];
      const speed = allNet.pulseBuffer[base + 5];
      const r = allNet.pulseBuffer[base + 6];
      const g = allNet.pulseBuffer[base + 7];
      const b = allNet.pulseBuffer[base + 8];
      const peakHour = allNet.pulseBuffer[base + 9];
      const hourSpread = allNet.pulseBuffer[base + 10];
      const sizeScale = allNet.pulseBuffer[base + 11];

      expect(sx).toBeGreaterThan(0);
      expect(sx).toBeLessThan(1);
      expect(sy).toBeGreaterThan(0);
      expect(sy).toBeLessThan(1);
      expect(ex).toBeGreaterThan(0);
      expect(ex).toBeLessThan(1);
      expect(ey).toBeGreaterThan(0);
      expect(ey).toBeLessThan(1);
      expect(phase).toBeGreaterThanOrEqual(0);
      expect(phase).toBeLessThan(1);
      expect(speed).toBeGreaterThan(0.1);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(peakHour).toBeGreaterThanOrEqual(0);
      expect(peakHour).toBeLessThanOrEqual(23);
      expect(hourSpread).toBeGreaterThan(1);
      expect(sizeScale).toBeGreaterThan(3);
    }

    // Exact Web Mercator center sanity check
    expect(lngToMercatorX(0)).toBeCloseTo(0.5, 6);
    expect(latToMercatorY(0)).toBeCloseTo(0.5, 6);

    // Timeframe filter: only 2025
    const net2025 = buildCityVeinsFromTrips(trips, {
      datasetKey: 'filter-test',
      timeframe: '2025',
      modeFilter: 'all',
    });
    expect(net2025.dayCount).toBe(1);
    expect(net2025.edges.every((e) => e.dominantMode === 'DRIVING')).toBe(true);

    // Mode filter: only walk
    const netWalk = buildCityVeinsFromTrips(trips, {
      datasetKey: 'filter-test',
      timeframe: 'all',
      modeFilter: 'walk',
    });
    expect(netWalk.edges.length).toBeGreaterThan(0);
    expect(netWalk.edges.every((e) => e.dominantMode === 'WALKING')).toBe(true);

    // Mode filter: only transit
    const netTransit = buildCityVeinsFromTrips(trips, {
      datasetKey: 'filter-test',
      timeframe: 'all',
      modeFilter: 'transit',
    });
    expect(netTransit.edges.length).toBeGreaterThan(0);
    expect(netTransit.edges.every((e) => e.dominantMode === 'TRANSIT')).toBe(true);
  });
});

describe('ChronoMap v4.2.0 — Zero-FBO Guard & Single-Draw-Call WebGL2 Pulse Layer', () => {
  it('verifies ZERO offscreen FBO blend/opacity properties or backdrop-filter in City Veins code', () => {
    const stripComments = (code: string) =>
      code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    const files = [
      resolve(__dirname, '../cityVeinsPulseLayer.ts'),
      resolve(__dirname, '../../components/CityVeinsDock.tsx'),
      resolve(__dirname, '../../components/MapCanvas.tsx'),
    ];

    const forbiddenProps = [
      'line-layer-blend',
      'line-layer-opacity',
      'fill-layer-blend',
      'fill-layer-opacity',
      'fill-extrusion-rounded-corner-distance',
      'fill-rounded-corner-distance',
      'backdrop-filter',
      'backdrop-blur',
    ];

    for (const filePath of files) {
      const clean = stripComments(readFileSync(filePath, 'utf8'));
      for (const prop of forbiddenProps) {
        expect(clean).not.toContain(prop);
      }
    }

    // Light vs dark palette helper checks
    expect(isCityVeinsLightStyle('DARK', 0.95)).toBe(false);
    expect(isCityVeinsLightStyle('lidar', 0.95)).toBe(false);
    expect(isCityVeinsLightStyle('DYNAMIC', 0.85)).toBe(false);
    expect(isCityVeinsLightStyle('DAYLIGHT', 0.0)).toBe(true);
    expect(isCityVeinsLightStyle('clay', 0.0)).toBe(true);
    expect(isCityVeinsLightStyle('SATELLITE', 0.0)).toBe(true);

    expect(Array.isArray(buildCityVeinsLineColorExpression(false))).toBe(true);
    expect(Array.isArray(buildCityVeinsLineColorExpression(true))).toBe(true);

    // Heartbeat readout formatting
    expect(formatHeartbeatHour(8.5)).toBe('08:30');
    expect(formatHeartbeatHour(18.25)).toBe('18:15');
    expect(resolveHeartbeatPhaseLabel(8.5)).toBe('Morning Rush');
    expect(resolveHeartbeatPhaseLabel(18.25)).toBe('Evening Flow');
  });

  it('issues 0 draw calls when inactive and strictly 1 gl.drawArrays(gl.POINTS) draw call when active', () => {
    expect(CITY_VEINS_PULSE_LAYER_ID).toBe('chronomap-veins-pulses');

    const drawCalls: Array<[number, number, number]> = [];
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
      useProgram: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      blendFunc: vi.fn(),
      depthMask: vi.fn(),
      uniform1f: vi.fn(),
      uniformMatrix4fv: vi.fn(),
      drawArrays: vi.fn((mode: number, first: number, count: number) => {
        drawCalls.push([mode, first, count]);
      }),
    };

    const triggerRepaint = vi.fn();
    const mockMap = {
      getCanvas: () => null,
      triggerRepaint,
    };

    const identity = new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ]);

    const layer = new CityVeinsPulseWebGLLayer();
    layer.onAdd(mockMap as never, mockGl as never);

    // Stage 10 pulses (120 floats)
    const buf = new Float32Array(10 * 12);
    layer.setPulseData(buf, 10);

    // Dormant when inactive -> 0 draw calls, 0 repaints
    layer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(layer.getLastFrameDrawCallCount()).toBe(0);
    expect(drawCalls).toHaveLength(0);
    expect(triggerRepaint).not.toHaveBeenCalled();

    // Activate & play -> strictly 1 single gl.POINTS draw call + triggers repaint
    layer.setActive(true);
    layer.setPlaying(true);
    layer.setHeartbeat(true, 8.5, false);
    triggerRepaint.mockClear();

    layer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(layer.getLastFrameDrawCallCount()).toBe(1);
    expect(drawCalls).toEqual([[mockGl.POINTS, 0, 10]]);
    expect(mockGl.bufferData).toHaveBeenCalledTimes(1);
    expect(triggerRepaint).toHaveBeenCalledTimes(1);

    // Second render reuses static VBO (no redundant bufferData upload) & pauses repaint when paused
    layer.setPlaying(false);
    triggerRepaint.mockClear();
    layer.render(mockGl as never, {
      defaultProjectionData: { mainMatrix: identity },
    } as never);
    expect(layer.getLastFrameDrawCallCount()).toBe(1);
    expect(mockGl.bufferData).toHaveBeenCalledTimes(1);
    expect(triggerRepaint).not.toHaveBeenCalled();

    layer.onRemove(mockMap as never, mockGl as never);
  });
});
