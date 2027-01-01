import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type {
  ActivitySubtype,
  PlaceVisit,
  TransportMode,
  Trip,
  TripSegment,
  Waypoint,
} from '../../types/timeline';
import { getCoordKey } from '../../utils/geocoder';
import { APP_VERSION } from '../../utils/settings';
import { UNLOCKED_ENTITLEMENT, hasAccess } from '../../utils/entitlements';
import {
  buildPersonalMetroMap,
  clearMetroMapCache,
  computeOctilinearPath,
  METRO_MIN_STATION_DIST,
  METRO_PARALLEL_OFFSET,
} from '../../workers/metroMapBuilder';

interface StopSpec {
  name: string;
  lat: number;
  lng: number;
  startHour: number;
  dwellMins: number;
  roleBadge?: 'HOME' | 'BASE' | 'TRANSFER';
}

interface LegSpec {
  mode: TransportMode;
  subtype?: ActivitySubtype;
  durationMins: number;
  distanceM: number;
}

function makeDayWithStopsAndLegs(params: {
  id: string;
  dateKey: string;
  stops: StopSpec[];
  legs: LegSpec[];
}): Trip {
  // Build deterministic local calendar day timestamp so local dow/hour match
  const [y, m, d] = params.dateKey.split('-').map(Number);
  const dayMidnightMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();

  const visits: PlaceVisit[] = [];
  const segments: TripSegment[] = [];
  const waypoints: Waypoint[] = [];

  let cursorMs = dayMidnightMs + (params.stops[0]?.startHour ?? 8) * 3_600_000;
  let cumDist = 0;

  for (let i = 0; i < params.stops.length; i++) {
    const s = params.stops[i];
    if (i === 0) {
      cursorMs = dayMidnightMs + s.startHour * 3_600_000;
    }
    const visitStart = cursorMs;
    const visitEnd = visitStart + s.dwellMins * 60_000;

    visits.push({
      id: `${params.id}-v-${i}`,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      startTimeMs: visitStart,
      endTimeMs: visitEnd,
      dwellDurationMs: visitEnd - visitStart,
      intelligence: s.roleBadge
        ? {
            clusterId: `cl-${i}`,
            totalVisits: 5,
            totalDwellMs: 36_000_000,
            overnightCount: s.roleBadge === 'HOME' ? 5 : 0,
            weekdayVisitCount: 5,
            roleBadge: s.roleBadge,
          }
        : undefined,
    });

    const wpIdxStart = waypoints.length;
    waypoints.push({
      lat: s.lat,
      lng: s.lng,
      timestampMs: visitStart,
      mode: 'STILL',
      speedKmh: 0,
      bearing: 0,
      cumulativeDistanceM: cumDist,
    });

    const leg = params.legs[i];
    if (leg && i + 1 < params.stops.length) {
      const nextStop = params.stops[i + 1];
      const legStart = visitEnd;
      const legEnd = legStart + leg.durationMins * 60_000;
      const segStartWp = waypoints.length;

      waypoints.push({
        lat: s.lat,
        lng: s.lng,
        timestampMs: legStart,
        mode: leg.mode,
        speedKmh: 28,
        bearing: 90,
        cumulativeDistanceM: cumDist,
      });
      cumDist += leg.distanceM;
      waypoints.push({
        lat: nextStop.lat,
        lng: nextStop.lng,
        timestampMs: legEnd,
        mode: leg.mode,
        speedKmh: 28,
        bearing: 90,
        cumulativeDistanceM: cumDist,
      });

      segments.push({
        id: `${params.id}-seg-${i}`,
        kind: 'ACTIVITY',
        mode: leg.mode,
        subtype: leg.subtype,
        startTimeMs: legStart,
        endTimeMs: legEnd,
        durationMs: legEnd - legStart,
        distanceM: leg.distanceM,
        avgSpeedKmh: (leg.distanceM / 1000) / Math.max(0.01, leg.durationMins / 60),
        maxSpeedKmh: 45,
        startWaypointIndex: segStartWp,
        endWaypointIndex: waypoints.length - 1,
        label: leg.subtype ?? leg.mode,
      });

      cursorMs = legEnd;
    } else {
      cursorMs = visitEnd;
      void wpIdxStart;
    }
  }

  const lats = waypoints.map((w) => w.lat);
  const lngs = waypoints.map((w) => w.lng);
  const startTimeMs = waypoints[0]?.timestampMs ?? dayMidnightMs;
  const endTimeMs = waypoints[waypoints.length - 1]?.timestampMs ?? dayMidnightMs + 3_600_000;

  return {
    id: params.id,
    dateKey: params.dateKey,
    title: `Day ${params.dateKey}`,
    startTimeMs,
    endTimeMs,
    durationMs: endTimeMs - startTimeMs,
    distanceM: cumDist,
    modes: Array.from(new Set(params.legs.map((l) => l.mode))),
    waypoints,
    segments,
    visits,
    bounds:
      lats.length > 0
        ? [
            [Math.min(...lngs), Math.min(...lats)],
            [Math.max(...lngs), Math.max(...lats)],
          ]
        : [
            [14.4, 50.0],
            [14.5, 50.1],
          ],
  };
}

function assertStrictlyOctilinearSegment(
  a: [number, number],
  b: [number, number]
): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  expect(Number.isFinite(dx)).toBe(true);
  expect(Number.isFinite(dy)).toBe(true);
  if (Math.hypot(dx, dy) < 1e-3) return;
  const deg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
  // Every segment must be an exact multiple of 45° (0°, 45°, 90°, 135°, 180°)
  const mod45 = deg % 45;
  const distToMultiple = Math.min(mod45, 45 - mod45);
  expect(distToMultiple).toBeLessThan(0.25);
}

describe('ChronoMap v4.4.0 — Hub Clustering, Top-N Selection & Interchanges', () => {
  it('merges stops within 180m, honors custom names/categories, caps density (10 vs 15), and flags interchanges', () => {
    clearMetroMapCache();

    // Base hub coordinates around Prague (each separated by > 800m)
    const hubs = Array.from({ length: 14 }, (_, idx) => ({
      name: idx === 0 ? 'Visited Place' : `Station ${idx + 1}`,
      lat: 50.06 + (idx % 4) * 0.014,
      lng: 14.38 + Math.floor(idx / 4) * 0.022,
    }));

    // Create days visiting Hub 0 (with ~75m jitter to test 180m merge) connected to Hubs 1, 2, 3, 4+
    const days: Trip[] = [];
    for (let d = 0; d < 12; d++) {
      const targetIdx = (d % 4) + 1; // Connects Hub 0 to Hubs 1, 2, 3, 4 repeatedly (>= 3 corridors -> interchange!)
      const jitterLat = (d % 2 === 0 ? 1 : -1) * 0.00045; // ~50m
      const jitterLng = (d % 3 === 0 ? 1 : -1) * 0.0005; // ~36m
      const dayKey = `2026-03-${String(d + 1).padStart(2, '0')}`;
      days.push(
        makeDayWithStopsAndLegs({
          id: `day-${dayKey}`,
          dateKey: dayKey,
          stops: [
            {
              name: hubs[0].name,
              lat: hubs[0].lat + jitterLat,
              lng: hubs[0].lng + jitterLng,
              startHour: 8,
              dwellMins: 60,
              roleBadge: 'HOME',
            },
            {
              name: hubs[targetIdx].name,
              lat: hubs[targetIdx].lat,
              lng: hubs[targetIdx].lng,
              startHour: 9,
              dwellMins: 90,
            },
            {
              name: hubs[5 + (d % 9)].name,
              lat: hubs[5 + (d % 9)].lat,
              lng: hubs[5 + (d % 9)].lng,
              startHour: 13,
              dwellMins: 40,
            },
          ],
          legs: [
            { mode: 'TRANSIT', subtype: 'SUBWAY', durationMins: 15, distanceM: 3200 },
            { mode: 'WALKING', subtype: 'WALKING', durationMins: 18, distanceM: 1400 },
          ],
        })
      );
    }

    const homeKey = getCoordKey(hubs[0].lat, hubs[0].lng);
    const customPlaces = {
      placeNicknames: { [homeKey]: 'Vinohrady Loft' },
      placeCategories: { [homeKey]: 'home' as const },
    };

    const compact = buildPersonalMetroMap(days, customPlaces, {
      datasetKey: 'cluster-test',
      timeframe: 'all',
      density: 'compact',
    });
    const standard = buildPersonalMetroMap(days, customPlaces, {
      datasetKey: 'cluster-test',
      timeframe: 'all',
      density: 'standard',
    });

    // Density caps: compact <= 10, standard <= 15 (all 14 merged hubs present)
    expect(compact.stations.length).toBe(10);
    expect(standard.stations.length).toBe(14);

    // Custom nickname & category honored, jittered stops merged into single hub (12 visits)
    const homeStation = standard.stations.find((s) => s.name === 'Vinohrady Loft');
    expect(homeStation).toBeDefined();
    expect(homeStation!.visits).toBe(12);
    expect(homeStation!.category).toBe('home');
    expect(homeStation!.isInterchange).toBe(true);
    expect(homeStation!.degree).toBeGreaterThanOrEqual(3);
    expect(homeStation!.zone).toBe(1);
    expect(homeStation!.recentDayIds.length).toBeGreaterThan(0);

    // Memoization hit returns identical reference for same (datasetKey, timeframe, density)
    const cachedHit = buildPersonalMetroMap(days, customPlaces, {
      datasetKey: 'cluster-test',
      timeframe: 'all',
      density: 'standard',
    });
    expect(cachedHit).toBe(standard);
  });
});

describe('ChronoMap v4.4.0 — Corridor Extraction & Multi-Mode Efficiency Stats', () => {
  it('computes accurate avgDurationSec, fastestDurationSec, fastestDayId per mode and time-saved insights', () => {
    clearMetroMapCache();

    const home = { name: 'Home', lat: 50.0755, lng: 14.4378 };
    const office = { name: 'Karlin Studio', lat: 50.0933, lng: 14.4522 };

    // 3 Car trips (18m, 14m, 22m -> avg 18m = 1080s, fastest 14m = 840s on 2026-04-02)
    // 3 Bus trips (26m, 24m, 31m -> avg 27m = 1620s, fastest 24m = 1440s on 2026-04-05)
    const days: Trip[] = [
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-01',
        dateKey: '2026-04-01',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'DRIVING', subtype: 'DRIVING', durationMins: 18, distanceM: 4800 }],
      }),
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-02',
        dateKey: '2026-04-02',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'DRIVING', subtype: 'DRIVING', durationMins: 14, distanceM: 4700 }],
      }),
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-03',
        dateKey: '2026-04-03',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'DRIVING', subtype: 'DRIVING', durationMins: 22, distanceM: 4900 }],
      }),
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-04',
        dateKey: '2026-04-04',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'TRANSIT', subtype: 'BUS', durationMins: 26, distanceM: 5100 }],
      }),
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-05',
        dateKey: '2026-04-05',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'TRANSIT', subtype: 'BUS', durationMins: 24, distanceM: 5000 }],
      }),
      makeDayWithStopsAndLegs({
        id: 'day-2026-04-06',
        dateKey: '2026-04-06',
        stops: [
          { ...home, startHour: 8, dwellMins: 30, roleBadge: 'HOME' },
          { ...office, startHour: 9, dwellMins: 120, roleBadge: 'BASE' },
        ],
        legs: [{ mode: 'TRANSIT', subtype: 'BUS', durationMins: 31, distanceM: 5200 }],
      }),
    ];

    const metro = buildPersonalMetroMap(days, undefined, {
      timeframe: '2026',
      density: 'standard',
    });

    expect(metro.corridors).toHaveLength(1);
    const cor = metro.corridors[0];
    expect(cor.totalTrips).toBe(6);
    expect(cor.fastestDurationSec).toBe(840);
    expect(cor.fastestDayId).toBe('day-2026-04-02');

    const carStat = cor.modeStats.find((m) => m.mode === 'CAR');
    const busStat = cor.modeStats.find((m) => m.mode === 'BUS');
    expect(carStat).toBeDefined();
    expect(busStat).toBeDefined();
    expect(carStat!.trips).toBe(3);
    expect(carStat!.avgDurationSec).toBe(1080); // 18m
    expect(carStat!.fastestDurationSec).toBe(840); // 14m
    expect(carStat!.fastestDayId).toBe('day-2026-04-02');

    expect(busStat!.trips).toBe(3);
    expect(busStat!.avgDurationSec).toBe(1620); // 27m
    expect(busStat!.fastestDurationSec).toBe(1440); // 24m
    expect(busStat!.fastestDayId).toBe('day-2026-04-05');

    // Parallel tracks (±5.5 SVG units) emitted since both modes >= 20% of trips
    expect(cor.tracks).toHaveLength(2);
    expect(cor.tracks.map((t) => t.offsetUnits)).toEqual([
      -METRO_PARALLEL_OFFSET,
      METRO_PARALLEL_OFFSET,
    ]);

    // Efficiency comparison generated with exact 9m savings
    expect(metro.efficiencyComparisons).toHaveLength(1);
    const comp = metro.efficiencyComparisons[0];
    expect(comp.fasterMode.mode).toBe('CAR');
    expect(comp.slowerMode.mode).toBe('BUS');
    expect(comp.savedSec).toBe(540); // 9m
    expect(comp.summaryLabel).toContain('Car 18m avg vs. Bus 27m avg');
    expect(comp.summaryLabel).toContain('9m faster');
  });
});

describe('ChronoMap v4.4.0 — Deterministic Octilinear Routing & Minimum Station Separation', () => {
  it('enforces strictly 0° / 45° / 90° segments, zero NaN, >= 110 unit spacing, and 100% deterministic layout', () => {
    clearMetroMapCache();

    // Test direct computeOctilinearPath across varied angles & parallel offsets
    const samplePairs: Array<[number, number, number, number]> = [
      [140, 160, 620, 440],
      [780, 180, 240, 560],
      [200, 300, 700, 300], // pure 0°
      [420, 140, 420, 580], // pure 90°
      [220, 220, 460, 460], // pure 45°
      [300, 520, 460, 200],
    ];
    for (const [x1, y1, x2, y2] of samplePairs) {
      for (const offset of [0, -METRO_PARALLEL_OFFSET, METRO_PARALLEL_OFFSET]) {
        const res = computeOctilinearPath(x1, y1, x2, y2, offset, false);
        expect(res.svgPath).not.toContain('NaN');
        for (let i = 0; i < res.vertices.length - 1; i++) {
          assertStrictlyOctilinearSegment(res.vertices[i], res.vertices[i + 1]);
        }
      }
    }

    // Build a dense 12-hub cluster (including tight downtown neighbors) to stress separation pass
    const denseHubs = Array.from({ length: 12 }, (_, i) => ({
      name: `Hub ${i + 1}`,
      lat: 50.08 + Math.cos(i * 0.55) * (0.002 + i * 0.0018),
      lng: 14.42 + Math.sin(i * 0.55) * (0.002 + i * 0.0022),
    }));

    const days: Trip[] = [];
    for (let i = 0; i < denseHubs.length; i++) {
      const next = (i + 1) % denseHubs.length;
      for (let rep = 0; rep < 2; rep++) {
        const dk = `2026-05-${String((i * 2 + rep) % 28 + 1).padStart(2, '0')}`;
        days.push(
          makeDayWithStopsAndLegs({
            id: `day-${i}-${rep}`,
            dateKey: dk,
            stops: [
              { ...denseHubs[i], startHour: 9, dwellMins: 45 },
              { ...denseHubs[next], startHour: 11, dwellMins: 45 },
            ],
            legs: [
              {
                mode: rep === 0 ? 'TRANSIT' : 'WALKING',
                subtype: rep === 0 ? 'TRAM' : 'WALKING',
                durationMins: 15,
                distanceM: 1800,
              },
            ],
          })
        );
      }
    }

    const runA = buildPersonalMetroMap(days, undefined, { density: 'standard' });
    const runB = buildPersonalMetroMap(days, undefined, { density: 'standard' });

    // 100% deterministic reproduction
    expect(runA.stations.map((s) => [s.id, s.x, s.y, s.labelAnchor])).toEqual(
      runB.stations.map((s) => [s.id, s.x, s.y, s.labelAnchor])
    );

    // Every pair of stations respects minimum 110-unit separation with zero NaN
    for (let i = 0; i < runA.stations.length; i++) {
      const a = runA.stations[i];
      expect(Number.isFinite(a.x)).toBe(true);
      expect(Number.isFinite(a.y)).toBe(true);
      for (let j = i + 1; j < runA.stations.length; j++) {
        const b = runA.stations[j];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        expect(dist).toBeGreaterThanOrEqual(METRO_MIN_STATION_DIST - 0.01);
      }
    }

    // Every corridor track segment is strictly 0° / 45° / 90° and has zero NaN
    expect(runA.corridors.length).toBeGreaterThan(0);
    for (const cor of runA.corridors) {
      for (const track of cor.tracks) {
        expect(track.svgPath).not.toContain('NaN');
        expect(track.vertices.length).toBeGreaterThanOrEqual(2);
        for (let vi = 0; vi < track.vertices.length - 1; vi++) {
          assertStrictlyOctilinearSegment(track.vertices[vi], track.vertices[vi + 1]);
        }
      }
    }
  });
});

describe('ChronoMap v4.4.0 — 7×24 Weekly Spatial Rhythm & Sparse/Empty Dataset Handling', () => {
  it('normalizes the 7x24 weekly rhythm grid to [0..1] and handles empty/single-day datasets gracefully', () => {
    clearMetroMapCache();

    // 1. Empty dataset
    const empty = buildPersonalMetroMap([], undefined, { density: 'standard' });
    expect(empty.stations).toHaveLength(0);
    expect(empty.corridors).toHaveLength(0);
    expect(empty.efficiencyComparisons).toHaveLength(0);
    expect(empty.weeklyRhythm.weeklyGrid).toHaveLength(7);
    for (const row of empty.weeklyRhythm.weeklyGrid) {
      expect(row).toHaveLength(24);
      expect(row.every((v) => v === 0)).toBe(true);
    }
    expect(empty.weeklyRhythm.hasActivity).toBe(false);

    // 2. Single-day single-station dataset (no corridors, valid station, valid rhythm)
    const singleStopDay = makeDayWithStopsAndLegs({
      id: 'day-2026-06-04',
      dateKey: '2026-06-04', // Thursday
      stops: [{ name: 'Old Town Cafe', lat: 50.087, lng: 14.421, startHour: 17, dwellMins: 60 }],
      legs: [],
    });
    const single = buildPersonalMetroMap([singleStopDay], undefined, {
      density: 'standard',
    });
    expect(single.stations).toHaveLength(1);
    expect(single.corridors).toHaveLength(0);
    expect(Number.isFinite(single.stations[0].x)).toBe(true);
    expect(Number.isFinite(single.stations[0].y)).toBe(true);

    // 3. Multi-day rhythm peak detection (Thursday 17:00-19:00 movement peak)
    const thursday1 = makeDayWithStopsAndLegs({
      id: 'day-2026-06-04-a',
      dateKey: '2026-06-04', // Thursday (dow = 3)
      stops: [
        { name: 'Office', lat: 50.09, lng: 14.45, startHour: 16, dwellMins: 60 },
        { name: 'Home', lat: 50.07, lng: 14.43, startHour: 18, dwellMins: 120 },
      ],
      legs: [{ mode: 'TRANSIT', subtype: 'SUBWAY', durationMins: 90, distanceM: 8000 }],
    });
    const monday1 = makeDayWithStopsAndLegs({
      id: 'day-2026-06-01',
      dateKey: '2026-06-01', // Monday (dow = 0)
      stops: [
        { name: 'Home', lat: 50.07, lng: 14.43, startHour: 8, dwellMins: 30 },
        { name: 'Office', lat: 50.09, lng: 14.45, startHour: 9, dwellMins: 60 },
      ],
      legs: [{ mode: 'WALKING', subtype: 'WALKING', durationMins: 20, distanceM: 1800 }],
    });

    const rhythmRes = buildPersonalMetroMap([thursday1, monday1], undefined, {
      density: 'standard',
    });
    const grid = rhythmRes.weeklyRhythm.weeklyGrid;
    expect(grid).toHaveLength(7);

    let maxVal = 0;
    for (const row of grid) {
      expect(row).toHaveLength(24);
      for (const v of row) {
        expect(Number.isFinite(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        if (v > maxVal) maxVal = v;
      }
    }
    expect(maxVal).toBe(1);
    expect(rhythmRes.weeklyRhythm.hasActivity).toBe(true);
    expect(rhythmRes.weeklyRhythm.busiestDayLabel).toBe('Thu');
    expect(rhythmRes.weeklyRhythm.peakHourWindow).toContain('Thu');
    expect(rhythmRes.corridors).toHaveLength(1);
  });

  it('preserves v4.4.0 version invariants, 100% unlocked entitlements, and zero backdrop-filter / external chart bloat', () => {
    expect(APP_VERSION).toBe('v4.4.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(hasAccess('print_studio_4k')).toBe(true);

    const pkgJson = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { version: string; dependencies: Record<string, string> };
    expect(pkgJson.version).toBe('4.4.0');
    expect(pkgJson.dependencies).not.toHaveProperty('d3');
    expect(pkgJson.dependencies).not.toHaveProperty('cytoscape');
    expect(pkgJson.dependencies).not.toHaveProperty('recharts');

    const modalSrc = readFileSync(
      resolve(process.cwd(), 'src/components/MetroMapModal.tsx'),
      'utf8'
    );
    expect(modalSrc).not.toContain('backdrop-blur');
    expect(modalSrc).not.toContain('backdrop-filter');
  });
});
