import { describe, expect, it } from 'vitest';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import {
  AnimationController,
  prebakeTripTimeline,
} from '../../engine/animationController';
import type { ChronoBakeProgress, Waypoint } from '../../types/timeline';
import {
  CHRONOMAP_FORMAT_VERSION,
  CHRONOMAP_HEADER_BYTES,
  CHRONOMAP_MAGIC,
  ChronoMapBinaryArchive,
  decodeDaySlice,
  decodeDeltaInt32Stream,
  encodeDeltaInt32Stream,
} from '../../utils/chronomapFormat';
import { haversineMeters } from '../../utils/geo';
import {
  compileTimelineToChronoMap,
  denoiseTrackKalmanAndDensity,
} from '../chronoBakeCompiler';

describe('ChronoBake v3.1.0 Multi-Schema Ingestion & 6-Stage Compiler', () => {
  it('ingests on-device semanticSegments + rawSignals AND legacy Takeout timelineObjects cleanly', async () => {
    // 1. On-Device Android/iOS Timeline JSON (semanticSegments + rawSignals + IN_SUBWAY gap)
    const onDeviceJson = {
      semanticSegments: [
        {
          startTime: '2025-05-10T07:30:00.000+02:00',
          endTime: '2025-05-10T08:15:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              semanticType: 'HOME',
              placeName: 'Home Base',
              placeLocation: { latLng: '50.0755°, 14.4378°' },
            },
          },
        },
        {
          startTime: '2025-05-10T08:15:00.000+02:00',
          endTime: '2025-05-10T08:25:00.000+02:00',
          activity: {
            start: { latLng: '50.0755°, 14.4378°' },
            end: { latLng: '50.0875°, 14.4213°' },
            distanceMeters: 1780,
            topCandidate: { type: 'IN_SUBWAY' },
          },
        },
        {
          startTime: '2025-05-10T08:25:00.000+02:00',
          endTime: '2025-05-10T09:10:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              semanticType: 'WORK',
              placeName: 'Old Town Office',
              placeLocation: { latLng: '50.0875°, 14.4213°' },
            },
          },
        },
      ],
      rawSignals: [
        {
          position: {
            LatLng: '50.0785°, 14.4335°',
            timestamp: '2025-05-10T08:17:30.000+02:00',
            accuracyMeters: 14,
          },
        },
        {
          position: {
            LatLng: '50.0830°, 14.4270°',
            timestamp: '2025-05-10T08:21:00.000+02:00',
            accuracyMeters: 16,
          },
        },
      ],
    };

    const stagesSeen = new Set<number>();
    const onDeviceOut = await compileTimelineToChronoMap(JSON.stringify(onDeviceJson), {
      fileName: 'Timeline.json',
      persistToIndexedDB: false,
      onProgress: (p: ChronoBakeProgress) => {
        stagesSeen.add(p.stage);
      },
    });

    expect(stagesSeen.has(1)).toBe(true);
    expect(stagesSeen.has(2)).toBe(true);
    expect(stagesSeen.has(3)).toBe(true);
    expect(stagesSeen.has(4)).toBe(true);
    expect(stagesSeen.has(5)).toBe(true);
    expect(stagesSeen.has(6)).toBe(true);

    expect(onDeviceOut.summary.sourceSchema).toBe('ON_DEVICE_TIMELINE');
    expect(onDeviceOut.summary.daysCompiled).toBe(1);
    expect(onDeviceOut.summary.gapsReconstructed).toBeGreaterThanOrEqual(1);

    const onDeviceArchive = ChronoMapBinaryArchive.fromBuffer(onDeviceOut.buffer);
    const decodedOnDevice = onDeviceArchive.decodeDaySlice('2025-05-10');
    expect(decodedOnDevice).not.toBeNull();
    expect(decodedOnDevice!.subwayPortals.length).toBe(1);
    expect(decodedOnDevice!.subwayPortals[0].exitIndex).toBeGreaterThan(
      decodedOnDevice!.subwayPortals[0].entryIndex
    );
    expect(decodedOnDevice!.stops.length).toBe(2);
    expect(decodedOnDevice!.stops[0].intelligence?.roleBadge).toBe('HOME');

    // 2. Legacy Google Takeout Semantic Location History (`timelineObjects`)
    const legacyTakeoutJson = {
      timelineObjects: [
        {
          placeVisit: {
            location: {
              latitudeE7: 500755000,
              longitudeE7: 144378000,
              name: 'Takeout Home',
              semanticType: 'TYPE_HOME',
            },
            duration: {
              startTimestamp: '2024-06-01T07:00:00.000Z',
              endTimestamp: '2024-06-01T08:00:00.000Z',
            },
          },
        },
        {
          activitySegment: {
            startLocation: { latitudeE7: 500755000, longitudeE7: 144378000 },
            endLocation: { latitudeE7: 500920000, longitudeE7: 144020000 },
            duration: {
              startTimestamp: '2024-06-01T08:00:00.000Z',
              endTimestamp: '2024-06-01T08:18:00.000Z',
            },
            distance: 3150,
            activityType: 'IN_TRAIN',
          },
        },
        {
          placeVisit: {
            location: {
              latitudeE7: 500920000,
              longitudeE7: 144020000,
              name: 'Prague Station',
            },
            duration: {
              startTimestamp: '2024-06-01T08:18:00.000Z',
              endTimestamp: '2024-06-01T08:21:00.000Z',
            },
          },
        },
      ],
    };

    const legacyOut = await compileTimelineToChronoMap(
      JSON.stringify(legacyTakeoutJson),
      {
        fileName: '2024_JUNE.json',
        persistToIndexedDB: false,
      }
    );

    expect(legacyOut.summary.sourceSchema).toBe('SEMANTIC_HISTORY');
    expect(legacyOut.summary.daysCompiled).toBe(1);
    expect(legacyOut.summary.gapsReconstructed).toBeGreaterThanOrEqual(1);

    const legacyArchive = ChronoMapBinaryArchive.fromBuffer(legacyOut.buffer);
    const decodedLegacy = legacyArchive.decodeDaySlice('2024-06-01');
    expect(decodedLegacy).not.toBeNull();
    expect(decodedLegacy!.sampleCount).toBeGreaterThan(20);
    // Brief 3-minute station stop gets TRANSFER role badge from Stage 5
    const stationStop = decodedLegacy!.stops.find((s) => s.name === 'Prague Station');
    expect(stationStop?.intelligence?.roleBadge).toBe('TRANSFER');
  });
});

describe('Stage 2: Velocity-Aware 2D Kalman + 12m Spatial Density Jitter Collapse', () => {
  it('collapses indoor GPS starburst drift within 12m clusters into a rock-solid centroid', () => {
    const centerLat = 50.0875;
    const centerLng = 14.4213;
    const baseMs = Date.parse('2025-05-10T10:00:00.000Z');

    // 14 noisy starburst points bouncing +/- 7 meters around an indoor cafe
    const offsetsM: Array<[number, number]> = [
      [0, 0],
      [6, -4],
      [-5, 6],
      [7, 5],
      [-6, -5],
      [4, 7],
      [-7, 2],
      [5, -6],
      [-3, 5],
      [6, 1],
      [-5, -4],
      [2, 6],
      [-4, 3],
      [1, -2],
    ];

    const mPerDegLat = 111_320;
    const mPerDegLng = 111_320 * Math.cos((centerLat * Math.PI) / 180);

    const starburst: Waypoint[] = offsetsM.map(([dx, dy], idx) => ({
      lat: centerLat + dy / mPerDegLat,
      lng: centerLng + dx / mPerDegLng,
      timestampMs: baseMs + idx * 10_000,
      mode: 'WALKING',
      speedKmh: 1.5,
      bearing: (idx * 73) % 360,
      cumulativeDistanceM: idx * 7,
    }));

    const result = denoiseTrackKalmanAndDensity(starburst, 12);

    // Must collapse 14 indoor starburst points down to 2 clean anchor points
    expect(result.waypoints.length).toBeLessThanOrEqual(2);
    expect(result.noisePointsRemoved).toBeGreaterThanOrEqual(12);

    // Centroid stays tightly locked to true center (< 3m error)
    const errM = haversineMeters(
      centerLat,
      centerLng,
      result.waypoints[0].lat,
      result.waypoints[0].lng
    );
    expect(errM).toBeLessThan(3);
  });

  it('preserves crisp 90° driving corners without rounding off the apex', () => {
    const originLat = 50.08;
    const originLng = 14.42;
    const baseMs = Date.parse('2025-05-10T11:00:00.000Z');
    const mPerDegLat = 111_320;
    const mPerDegLng = 111_320 * Math.cos((originLat * Math.PI) / 180);

    // Drive East 150m in 30m steps, make a crisp 90° turn North, drive 150m North
    const pathMeters: Array<[number, number]> = [
      [0, 0],
      [30, 0],
      [60, 0],
      [90, 0],
      [120, 0],
      [150, 0], // Exact 90° corner apex (index 5)
      [150, 30],
      [150, 60],
      [150, 90],
      [150, 120],
      [150, 150],
    ];

    const cornerLat = originLat;
    const cornerLng = originLng + 150 / mPerDegLng;

    const wps: Waypoint[] = pathMeters.map(([x, y], idx) => ({
      lat: originLat + y / mPerDegLat,
      lng: originLng + x / mPerDegLng,
      timestampMs: baseMs + idx * 3_000, // 10 m/s = 36 km/h
      mode: 'DRIVING',
      speedKmh: 36,
      bearing: idx < 5 ? 90 : 0,
      cumulativeDistanceM: idx * 30,
    }));

    const result = denoiseTrackKalmanAndDensity(wps, 12);

    // Find closest filtered point to the exact 90° corner apex
    let minApexErrorM = Infinity;
    for (const p of result.waypoints) {
      const d = haversineMeters(cornerLat, cornerLng, p.lat, p.lng);
      if (d < minApexErrorM) minApexErrorM = d;
    }

    // Velocity-aware Kalman sharp-turn gate must keep corner error < 2.5m
    expect(minApexErrorM).toBeLessThan(2.5);
    expect(result.waypoints.length).toBeGreaterThanOrEqual(3);
  });
});

describe('Binary .chronomap Format & O(1) Single-Day Slice Round-Trip', () => {
  it('round-trips delta-quantized Int32 coordinate streams within <= 1e-6 degrees', () => {
    const sampleCoords = new Float64Array([
      14.4213456,
      14.4214012,
      14.4219876,
      14.4191234,
      -122.4194155,
      139.6917064,
    ]);
    const encoded = encodeDeltaInt32Stream(sampleCoords);
    const decoded = decodeDeltaInt32Stream(encoded.bytes, sampleCoords.length);

    expect(decoded.values.length).toBe(sampleCoords.length);
    expect(decoded.deltas.length).toBe(sampleCoords.length);
    for (let i = 0; i < sampleCoords.length; i++) {
      expect(Math.abs(decoded.values[i] - sampleCoords[i])).toBeLessThanOrEqual(1e-6);
      expect(decoded.deltas[i]).toBe(encoded.deltas[i]);
    }
  });

  it('encodes multi-day Prague demo, slices any single day in O(1), and preserves physics LUTs & 120Hz fast-path', async () => {
    const demoText = createPragueDemoTimelineJson();
    const compiled = await compileTimelineToChronoMap(demoText, {
      fileName: 'PragueDemo.json',
      persistToIndexedDB: false,
    });

    // Verify 24-byte binary header magic "CHRM", version 1, and TOC bounds
    expect(ChronoMapBinaryArchive.isChronoMapBuffer(compiled.buffer)).toBe(true);
    const hdrView = new DataView(compiled.buffer);
    const magic = String.fromCharCode(
      hdrView.getUint8(0),
      hdrView.getUint8(1),
      hdrView.getUint8(2),
      hdrView.getUint8(3)
    );
    expect(magic).toBe(CHRONOMAP_MAGIC);
    expect(hdrView.getUint16(4, true)).toBe(CHRONOMAP_FORMAT_VERSION);

    const archive = ChronoMapBinaryArchive.fromBuffer(compiled.buffer);
    expect(archive.dayCount).toBe(3);
    expect(archive.toc.length).toBe(3);
    expect(archive.tocByteOffset).toBeGreaterThanOrEqual(CHRONOMAP_HEADER_BYTES);

    // Pick Day 2 out of the 3-day archive and verify O(1) slice extraction speed & integrity
    const targetEntry = archive.toc[1];
    const t0 = performance.now();
    const decodedDay = decodeDaySlice(compiled.buffer, targetEntry);
    const decodeMs = performance.now() - t0;

    expect(decodeMs).toBeLessThan(15); // Typically < 1 ms even under CI load
    expect(decodedDay.dateKey).toBe(targetEntry.dateKey);
    expect(decodedDay.sampleCount).toBeGreaterThan(20);
    expect(decodedDay.lngs.length).toBe(decodedDay.sampleCount);
    expect(decodedDay.lats.length).toBe(decodedDay.sampleCount);
    expect(decodedDay.lngDeltas.length).toBe(decodedDay.sampleCount);
    expect(decodedDay.latDeltas.length).toBe(decodedDay.sampleCount);

    // Verify Int32 delta cumulative sum matches Float64 decoded coordinates <= 1e-6 deg
    let accLng = decodedDay.lngDeltas[0];
    let accLat = decodedDay.latDeltas[0];
    let maxLngErr = 0;
    let maxLatErr = 0;
    for (let i = 0; i < decodedDay.sampleCount; i++) {
      if (i > 0) {
        accLng = (accLng + decodedDay.lngDeltas[i]) | 0;
        accLat = (accLat + decodedDay.latDeltas[i]) | 0;
      }
      const errLng = Math.abs(accLng / 1e6 - decodedDay.lngs[i]);
      const errLat = Math.abs(accLat / 1e6 - decodedDay.lats[i]);
      if (errLng > maxLngErr) maxLngErr = errLng;
      if (errLat > maxLatErr) maxLatErr = errLat;
    }
    expect(maxLngErr).toBeLessThanOrEqual(1e-6);
    expect(maxLatErr).toBeLessThanOrEqual(1e-6);

    // Verify monotonic pre-baked physics LUTs: cumDist, timestampsOffsetSec, smartPaceLut
    let nonMonotonicCumDist = 0;
    let nonMonotonicTime = 0;
    let nonMonotonicSmartPace = 0;
    let invalidBearing = 0;
    let invalidCurvature = 0;
    for (let i = 1; i < decodedDay.sampleCount; i++) {
      if (decodedDay.cumDist[i] < decodedDay.cumDist[i - 1]) nonMonotonicCumDist++;
      if (decodedDay.timestampsOffsetSec[i] < decodedDay.timestampsOffsetSec[i - 1]) {
        nonMonotonicTime++;
      }
      if (decodedDay.smartPaceLut[i] < decodedDay.smartPaceLut[i - 1]) {
        nonMonotonicSmartPace++;
      }
      if (decodedDay.dampedBearing[i] < 0 || decodedDay.dampedBearing[i] > 360) {
        invalidBearing++;
      }
      if (
        decodedDay.signedCurvature[i] < -180 ||
        decodedDay.signedCurvature[i] > 180
      ) {
        invalidCurvature++;
      }
    }
    expect(nonMonotonicCumDist).toBe(0);
    expect(nonMonotonicTime).toBe(0);
    expect(nonMonotonicSmartPace).toBe(0);
    expect(invalidBearing).toBe(0);
    expect(invalidCurvature).toBe(0);

    // Verify zero-overhead visualizer fast-path into AnimationController
    const hydratedTrip = archive.decodeDayAsTrip(targetEntry.dateKey);
    expect(hydratedTrip).not.toBeNull();
    expect(hydratedTrip!.prebakedBinary).toBeDefined();

    const baked = prebakeTripTimeline(hydratedTrip!);
    expect(baked.count).toBe(decodedDay.sampleCount);
    expect(baked.lats).toBe(hydratedTrip!.prebakedBinary!.lats);
    expect(baked.lngs).toBe(hydratedTrip!.prebakedBinary!.lngs);
    expect(baked.route.hasGeometry).toBe(true);

    const controller = new AnimationController();
    const route = controller.loadTrip(hydratedTrip!, false);
    expect(route?.hasGeometry).toBe(true);
    const midFrame = controller.seekDeterministicProgress(0.5);
    expect(midFrame).not.toBeNull();
    expect(Number.isFinite(midFrame!.lat)).toBe(true);
    expect(Number.isFinite(midFrame!.lng)).toBe(true);
    controller.destroy();
  });

  it('bakes Stage 5 Chrono-Ghost recurring corridor neighbor indices across matching days', async () => {
    // Two different days along the exact same 2.2 km Prague corridor
    const buildDaySegments = (dateStr: string) => {
      const pts = [];
      for (let i = 0; i <= 10; i++) {
        const lat = 50.075 + i * 0.002;
        const lng = 14.42 + i * 0.0004;
        const mins = String(i * 2).padStart(2, '0');
        pts.push({
          point: `${lat.toFixed(5)}°, ${lng.toFixed(5)}°`,
          time: `${dateStr}T08:${mins}:00.000+02:00`,
        });
      }
      return [
        {
          startTime: `${dateStr}T08:00:00.000+02:00`,
          endTime: `${dateStr}T08:20:00.000+02:00`,
          timelinePath: pts,
        },
        {
          startTime: `${dateStr}T08:00:00.000+02:00`,
          endTime: `${dateStr}T08:20:00.000+02:00`,
          activity: {
            start: { latLng: '50.07500°, 14.42000°' },
            end: { latLng: '50.09500°, 14.42400°' },
            distanceMeters: 2240,
            topCandidate: { type: 'CYCLING' },
          },
        },
      ];
    };

    const twoDayJson = {
      semanticSegments: [
        ...buildDaySegments('2025-05-01'),
        ...buildDaySegments('2025-05-02'),
      ],
    };

    const compiled = await compileTimelineToChronoMap(JSON.stringify(twoDayJson), {
      fileName: 'Commute.json',
      persistToIndexedDB: false,
    });

    const archive = ChronoMapBinaryArchive.fromBuffer(compiled.buffer);
    const day1 = archive.decodeDaySlice('2025-05-01');
    const day2 = archive.decodeDaySlice('2025-05-02');

    expect(day1?.corridorNeighborDayKeys).toContain('2025-05-02');
    expect(day2?.corridorNeighborDayKeys).toContain('2025-05-01');
    expect(archive.globalMeta.corridorIndex['2025-05-01']).toContain('2025-05-02');
  });
});
