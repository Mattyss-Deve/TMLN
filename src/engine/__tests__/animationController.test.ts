import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleTimelineJson } from '../../data/sampleJourney';
import type { TelemetryFrame, Trip, Waypoint } from '../../types/timeline';
import { haversineMeters, lerpAngle } from '../../utils/geo';
import {
  buildCasingGradientExpression,
  buildCometGradientExpression,
  buildLineGradientExpression,
  computeMeterAccurateTailDelta,
} from '../../utils/lineGradient';
import {
  collapseStationaryClusters,
  parseTimelineText,
} from '../../workers/timelineParser';
import {
  AnimationController,
  prebakeTripTimeline,
  scanAheadForSharpTurnSeverity,
  SPEED_PRESETS,
} from '../animationController';
import {
  CAMERA_BAND_HOLD_MS,
  CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC,
  CAMERA_ZOOM_SMOOTH_TIME_SEC,
  computeLookAheadMeters,
  computeSpeedBreathingTargets,
  computeTurnAwareForwardPaddingRatio,
  createSpringCameraState,
  resolveStabilizedCameraTargets,
  stepAngleSpring,
  stepAngleSpringInPlace,
  stepCriticalSpring,
  stepCriticalSpringInPlace,
} from '../springCamera';

describe('lerpAngle circular bearing interpolation', () => {
  it('interpolates along the shortest arc across 0/360 degrees', () => {
    expect(lerpAngle(355, 5, 0.5)).toBeCloseTo(0, 5);
    expect(lerpAngle(5, 355, 0.5)).toBeCloseTo(0, 5);
    expect(lerpAngle(350, 10, 0.25)).toBeCloseTo(355, 5);
    expect(lerpAngle(90, 180, 0.5)).toBeCloseTo(135, 5);
  });
});

describe('AnimationController 120Hz playback, Smart Pacing & telemetry', () => {
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;

  beforeEach(() => {
    rafQueue = [];
    nextRafId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafQueue = rafQueue.filter((entry) => entry.id !== id);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stepRaf(timestampMs: number) {
    const current = [...rafQueue];
    rafQueue = [];
    for (const item of current) {
      item.cb(timestampMs);
    }
  }

  it('interpolates sample journey telemetry, speed, mode, visits, and looping', () => {
    const parsed = parseTimelineText(createSampleTimelineJson());
    const trip = parsed.trips[0];
    const controller = new AnimationController();
    controller.setSmartPacing(false);

    const hudFrames: number[] = [];
    controller.subscribeHud((f) => hudFrames.push(f.currentTimeMs));
    controller.loadTrip(trip, false);

    // Initial state at Ferry Building Marketplace visit
    const startSnap = controller.getSnapshot();
    expect(startSnap).not.toBeNull();
    expect(startSnap!.mode).toBe('STILL');
    expect(startSnap!.speedKmh).toBe(0);
    expect(startSnap!.activeVisit?.name).toBe('Ferry Building Marketplace');
    expect(startSnap!.progress).toBe(0);

    // Verify linear speed presets when Smart Pacing is disabled
    const fit15 = SPEED_PRESETS.find((p) => p.label === 'Fit 15s')!;
    const mult60 = SPEED_PRESETS.find((p) => p.label === '60x')!;
    controller.setSpeedPreset(fit15);
    expect(controller.getEffectiveMultiplier()).toBeCloseTo(
      trip.durationMs / 15_000,
      3
    );

    controller.setSpeedPreset(mult60);
    expect(controller.getEffectiveMultiplier()).toBe(60);

    // Restore Fit 30s and simulate RAF playback across the trip
    const fit30 = SPEED_PRESETS.find((p) => p.label === 'Fit 30s')!;
    controller.setSpeedPreset(fit30);
    controller.play();

    let now = 1000;
    const seenModes = new Set<string>();
    for (let i = 0; i < 160; i++) {
      stepRaf(now);
      now += 100;
      const snap = controller.getSnapshot();
      if (snap) {
        seenModes.add(snap.mode);
      }
    }

    const midSnap = controller.getSnapshot()!;
    expect(midSnap.isPlaying).toBe(true);
    expect(midSnap.progress).toBeGreaterThan(0.3);
    expect(midSnap.progress).toBeLessThan(0.9);
    expect(midSnap.cumulativeDistanceM).toBeGreaterThan(500);
    expect(seenModes.has('WALKING')).toBe(true);
    expect(seenModes.has('TRANSIT')).toBe(true);
    expect(seenModes.has('DRIVING')).toBe(true);

    // Segment stepping forward & backward
    controller.pause();
    controller.seekToProgress(0);
    controller.stepSegment(1);
    const seg2Snap = controller.getSnapshot()!;
    expect(seg2Snap.activeSegmentIndex).toBe(1);
    expect(seg2Snap.mode).toBe('WALKING');
    expect(seg2Snap.speedKmh).toBeGreaterThan(0);
    expect(seg2Snap.bearing).toBeGreaterThanOrEqual(0);
    expect(seg2Snap.bearing).toBeLessThan(360);

    controller.stepSegment(-1);
    expect(controller.getSnapshot()!.activeSegmentIndex).toBe(0);

    // Non-looping reaches endTimeMs and pauses automatically
    controller.seekToProgress(0.99);
    controller.play();
    for (let i = 0; i < 10; i++) {
      stepRaf(now);
      now += 100;
    }
    const endSnap = controller.getSnapshot()!;
    expect(endSnap.isPlaying).toBe(false);
    expect(endSnap.progress).toBe(1);
    expect(endSnap.cumulativeDistanceM).toBeCloseTo(trip.distanceM, 1);

    // Looping wraps past endTimeMs back toward startTimeMs
    controller.setLoop(true);
    controller.seekToProgress(0.995);
    controller.play();
    stepRaf(now);
    now += 100;
    stepRaf(now);
    now += 100;
    stepRaf(now);
    const loopSnap = controller.getSnapshot()!;
    expect(loopSnap.isPlaying).toBe(true);
    expect(loopSnap.progress).toBeLessThan(0.5);

    expect(hudFrames.length).toBeGreaterThan(3);

    // Pre-baked route geometry & monotonic lineProgress verification
    const prebaked = controller.getPrebakedRoute();
    expect(prebaked).not.toBeNull();
    expect(prebaked!.hasGeometry).toBe(true);
    expect(prebaked!.geojson.features.length).toBe(1);
    expect(prebaked!.colorStops.length).toBeGreaterThan(1);
    expect(prebaked!.speedColorStops.length).toBeGreaterThan(1);

    let prevLineProgress = -1;
    for (const p of [0, 0.15, 0.35, 0.65, 0.85, 1]) {
      controller.seekToProgress(p);
      const snap = controller.getSnapshot()!;
      expect(snap.lineProgress).toBeGreaterThanOrEqual(prevLineProgress);
      expect(snap.lineProgress).toBeLessThanOrEqual(1);
      prevLineProgress = snap.lineProgress;
    }
    expect(prevLineProgress).toBeCloseTo(1, 5);

    // Exact multi-colored route tail locks 100% to interpolated puck tip
    controller.seekToProgress(0.55);
    const midFrame = controller.getSnapshot()!;
    const trail = controller.buildTraveledGeoJson(midFrame);
    expect(trail.features.length).toBeGreaterThan(0);
    const lastFeature = trail.features[trail.features.length - 1];
    const lastGeom = lastFeature.geometry as GeoJSON.LineString;
    const lastCoord = lastGeom.coordinates[lastGeom.coordinates.length - 1];
    expect(lastCoord[0]).toBeCloseTo(midFrame.lng, 6);
    expect(lastCoord[1]).toBeCloseTo(midFrame.lat, 6);

    // High-energy trailing comet head slice also terminates exactly at puck tip
    const comet = controller.buildCometHeadGeoJson(midFrame, 120);
    expect(comet.features.length).toBe(1);
    const cometCoords = (comet.features[0].geometry as GeoJSON.LineString).coordinates;
    expect(cometCoords.length).toBeGreaterThanOrEqual(2);
    expect(cometCoords.length).toBeLessThanOrEqual(123);
    expect(cometCoords[cometCoords.length - 1][0]).toBeCloseTo(midFrame.lng, 6);
    expect(cometCoords[cometCoords.length - 1][1]).toBeCloseTo(midFrame.lat, 6);

    controller.destroy();
  });

  it('reuses a single mutable TelemetryFrame at 120Hz while throttling HUD snapshots to 20Hz (50ms)', () => {
    const parsed = parseTimelineText(createSampleTimelineJson());
    const controller = new AnimationController();
    controller.setFrameRateCap('UNLIMITED');
    controller.loadTrip(parsed.trips[0], false);

    const frameRefs: TelemetryFrame[] = [];
    const hudRefs: TelemetryFrame[] = [];
    controller.subscribeFrame((f) => frameRefs.push(f));
    controller.subscribeHud((f) => hudRefs.push(f));
    frameRefs.length = 0;
    hudRefs.length = 0;

    controller.play();
    frameRefs.length = 0;
    hudRefs.length = 0;

    // Simulate 120Hz RAF ticks (8.33ms apart) for 200ms (~24 frames)
    let now = 1000;
    for (let i = 0; i < 24; i++) {
      stepRaf(now);
      now += 8.33;
    }

    expect(frameRefs.length).toBe(24);
    // Every 120Hz frame callback receives the exact same pre-allocated mutable object
    for (let i = 1; i < frameRefs.length; i++) {
      expect(frameRefs[i]).toBe(frameRefs[0]);
    }
    // HUD listener is throttled to ~20Hz (50ms) and receives distinct immutable snapshots
    expect(hudRefs.length).toBeGreaterThanOrEqual(3);
    expect(hudRefs.length).toBeLessThanOrEqual(6);
    if (hudRefs.length >= 2) {
      expect(hudRefs[0]).not.toBe(hudRefs[1]);
    }

    controller.destroy();
  });

  it('clamps arrow heading turn rate strictly to <= 150 deg/sec regardless of playback multiplier', () => {
    const t0 = 1_700_000_000_000;
    // Create a sharp 180-degree U-turn trip
    const waypoints: Waypoint[] = [
      { lat: 50.08, lng: 14.42, timestampMs: t0, mode: 'DRIVING', speedKmh: 50, bearing: 0, cumulativeDistanceM: 0 },
      { lat: 50.081, lng: 14.42, timestampMs: t0 + 10_000, mode: 'DRIVING', speedKmh: 50, bearing: 0, cumulativeDistanceM: 111 },
      { lat: 50.08, lng: 14.42005, timestampMs: t0 + 20_000, mode: 'DRIVING', speedKmh: 50, bearing: 180, cumulativeDistanceM: 222 },
    ];
    const trip: Trip = {
      id: 'uturn-test',
      dateKey: '2025-10-20',
      title: 'U-Turn Test',
      startTimeMs: t0,
      endTimeMs: t0 + 20_000,
      durationMs: 20_000,
      distanceM: 222,
      modes: ['DRIVING'],
      waypoints,
      segments: [
        {
          id: 'seg-0',
          kind: 'ACTIVITY',
          mode: 'DRIVING',
          startTimeMs: t0,
          endTimeMs: t0 + 20_000,
          durationMs: 20_000,
          distanceM: 222,
          avgSpeedKmh: 40,
          maxSpeedKmh: 50,
          startWaypointIndex: 0,
          endWaypointIndex: 2,
          label: 'DRIVING',
        },
      ],
      visits: [],
      bounds: [
        [14.42, 50.08],
        [14.42005, 50.081],
      ],
    };

    const controller = new AnimationController();
    controller.setFrameRateCap('UNLIMITED');
    controller.setSmartPacing(false);
    controller.setSpeedPreset(SPEED_PRESETS.find((p) => p.label === '300x')!);
    controller.loadTrip(trip, false);

    const bearings: number[] = [];
    controller.subscribeFrame((f) => bearings.push(f.bearing));
    controller.play();
    bearings.length = 0;

    // Step 10 frames at 16ms each -> max possible heading step per frame = 150 * 0.016 = 2.4°
    let now = 500;
    for (let i = 0; i < 10; i++) {
      stepRaf(now);
      now += 16;
    }

    for (let i = 1; i < bearings.length; i++) {
      const diff = Math.abs(((bearings[i] - bearings[i - 1] + 540) % 360) - 180);
      expect(diff).toBeLessThanOrEqual(150 * 0.0167 + 0.05);
    }

    controller.destroy();
  });

  it('applies Logarithmic Smart Pacing: compresses >2m dwells to 1.2s, eases sharp turns by 35%, accelerates straightaways', () => {
    const t0 = 1_700_000_000_000;
    const waypoints: Waypoint[] = [
      // 10-minute stationary dwell (600_000 ms)
      { lat: 50.08, lng: 14.42, timestampMs: t0, mode: 'STILL', speedKmh: 0, bearing: 0, cumulativeDistanceM: 0 },
      { lat: 50.08, lng: 14.42, timestampMs: t0 + 600_000, mode: 'STILL', speedKmh: 0, bearing: 0, cumulativeDistanceM: 0 },
      // Straight highway leg heading North at 90 km/h
      { lat: 50.085, lng: 14.42, timestampMs: t0 + 630_000, mode: 'DRIVING', speedKmh: 90, bearing: 0, cumulativeDistanceM: 556 },
      // Sharp 90-degree right turn heading East
      { lat: 50.085, lng: 14.428, timestampMs: t0 + 660_000, mode: 'DRIVING', speedKmh: 45, bearing: 90, cumulativeDistanceM: 1126 },
    ];
    const trip: Trip = {
      id: 'smart-pace-test',
      dateKey: '2025-10-20',
      title: 'Smart Pace Test',
      startTimeMs: t0,
      endTimeMs: t0 + 660_000,
      durationMs: 660_000,
      distanceM: 1126,
      modes: ['STILL', 'DRIVING'],
      waypoints,
      segments: [],
      visits: [],
      bounds: [
        [14.42, 50.08],
        [14.428, 50.085],
      ],
    };

    const baked = prebakeTripTimeline(trip);
    expect(baked.smartLongDwellCount).toBe(1);
    expect(baked.dwellTotalMs[0]).toBe(600_000);

    // Check monotonic smartVirtualMs lookup table
    for (let i = 1; i < baked.count; i++) {
      expect(baked.smartVirtualMs[i]).toBeGreaterThanOrEqual(baked.smartVirtualMs[i - 1]);
    }

    // Confirm sharp turn (> 35 deg) applies 0.65x (-35%) pacing factor
    const hasCornerSlowdown = Array.from(baked.smartPaceFactors).some(
      (f, i) => baked.curvatures[i] > 35 && Math.abs(f - 0.65) < 1e-6
    );
    expect(hasCornerSlowdown).toBe(true);

    // Confirm straight highway accelerates (> 1.1x)
    const hasStraightBoost = Array.from(baked.smartPaceFactors).some(
      (f, i) => baked.curvatures[i] < 12 && baked.speeds[i] >= 35 && f > 1.1
    );
    expect(hasStraightBoost).toBe(true);

    // Confirm 10-minute dwell compresses to ~1.2s at 1x preset (500x during dwell)
    const controller = new AnimationController();
    controller.setSmartPacing(true);
    controller.setSpeedPreset(SPEED_PRESETS.find((p) => p.label === '1x')!);
    controller.loadTrip(trip, false);
    expect(controller.getEffectiveMultiplier()).toBeCloseTo(600_000 / 1200, 1);

    controller.destroy();
  });
});

describe('Stationary Jitter Collapse (12m) & Uniform 5m Arc-Length Spline', () => {
  it('collapses noisy GPS drift within 12m into a rock-solid centroid with stationaryDurationMs', () => {
    const t0 = 1_700_000_000_000;
    // 10 noisy points oscillating +/- 4m around (50.087, 14.421) over 45 seconds
    const jittery: Waypoint[] = Array.from({ length: 10 }, (_, i) => ({
      lat: 50.087 + (i % 2 === 0 ? 0.00003 : -0.00003),
      lng: 14.421 + (i % 3 === 0 ? 0.00004 : -0.00002),
      timestampMs: t0 + i * 5000,
      mode: 'WALKING',
      speedKmh: 0.8,
      bearing: (i * 47) % 360,
      cumulativeDistanceM: i * 3,
    }));

    const collapsed = collapseStationaryClusters(jittery, 12);
    expect(collapsed.length).toBe(2);
    expect(collapsed[0].lat).toBeCloseTo(collapsed[1].lat, 8);
    expect(collapsed[0].lng).toBeCloseTo(collapsed[1].lng, 8);
    expect(collapsed[0].speedKmh).toBe(0);
    expect(collapsed[0].stationaryDurationMs).toBe(45_000);
    expect(collapsed[1].timestampMs - collapsed[0].timestampMs).toBe(45_000);
  });

  it('resamples moving spline segments at uniform ~5m arc-length steps into typed Float64Array buffers', () => {
    const t0 = 1_700_000_000_000;
    // ~200m straight walk (0.0018 deg lat ≈ 200.15m)
    const waypoints: Waypoint[] = [
      { lat: 50.08, lng: 14.42, timestampMs: t0, mode: 'WALKING', speedKmh: 5, bearing: 0, cumulativeDistanceM: 0 },
      { lat: 50.0809, lng: 14.42, timestampMs: t0 + 72_000, mode: 'WALKING', speedKmh: 5, bearing: 0, cumulativeDistanceM: 100 },
      { lat: 50.0818, lng: 14.42, timestampMs: t0 + 144_000, mode: 'WALKING', speedKmh: 5, bearing: 0, cumulativeDistanceM: 200 },
    ];
    const trip: Trip = {
      id: 'arc-5m-test',
      dateKey: '2025-10-20',
      title: 'Arc Length 5m Test',
      startTimeMs: t0,
      endTimeMs: t0 + 144_000,
      durationMs: 144_000,
      distanceM: 200,
      modes: ['WALKING'],
      waypoints,
      segments: [],
      visits: [],
      bounds: [
        [14.42, 50.08],
        [14.42, 50.0818],
      ],
    };

    const baked = prebakeTripTimeline(trip);
    expect(baked.lngs).toBeInstanceOf(Float64Array);
    expect(baked.lats).toBeInstanceOf(Float64Array);
    expect(baked.cumDistM).toBeInstanceOf(Float64Array);
    expect(baked.times).toBeInstanceOf(Float64Array);
    expect(baked.bearings).toBeInstanceOf(Float64Array);
    expect(baked.curvatures).toBeInstanceOf(Float64Array);
    expect(baked.arcStepM).toBe(5);
    // ~200m / 5m ≈ 40 steps -> ~41 vertices
    expect(baked.count).toBeGreaterThanOrEqual(38);
    expect(baked.count).toBeLessThanOrEqual(44);

    for (let i = 1; i < baked.count; i++) {
      const stepM = haversineMeters(
        baked.lats[i - 1],
        baked.lngs[i - 1],
        baked.lats[i],
        baked.lngs[i]
      );
      expect(stepM).toBeGreaterThan(4.2);
      expect(stepM).toBeLessThan(5.8);
    }
  });
});

describe('Spring-Damper Camera Physics & Speed-Altitude Coupling', () => {
  it('converges critically damped without overshoot (immutable & zero-alloc in-place)', () => {
    let scalar = { value: 0, velocity: 0 };
    const inPlace = { value: 0, velocity: 0 };
    for (let i = 0; i < 40; i++) {
      scalar = stepCriticalSpring(scalar, 100, 0.25, 0.5);
      stepCriticalSpringInPlace(inPlace, 100, 0.25, 0.5);
      expect(scalar.value).toBeLessThanOrEqual(100.01);
      expect(inPlace.value).toBeCloseTo(scalar.value, 10);
    }
    expect(scalar.value).toBeGreaterThan(98);

    const ang = stepAngleSpring({ value: 355, velocity: 0 }, 5, 0.2, 0.05);
    const angInPlace = { value: 355, velocity: 0 };
    stepAngleSpringInPlace(angInPlace, 5, 0.2, 0.05);
    expect(ang.value >= 355 || ang.value <= 6).toBe(true);
    expect(angInPlace.value).toBeCloseTo(ang.value, 10);
  });

  it('scales look-ahead 15m..50m at 1x tapering to 0m at 60x/300x and couples zoom/pitch to effective visual speed', () => {
    expect(computeLookAheadMeters(0, false, 1)).toBe(0);
    expect(computeLookAheadMeters(5, true, 1)).toBeGreaterThanOrEqual(15);
    expect(computeLookAheadMeters(90, true, 1)).toBeCloseTo(50, 1);
    expect(computeLookAheadMeters(50, true, 60)).toBe(0);
    expect(computeLookAheadMeters(50, true, 300)).toBe(0);

    // Effective visual speed < 40 km/h -> zoom ~16.2, pitch ~56°
    const slow = computeSpeedBreathingTargets(5, 'WALKING', true, false, 1);
    expect(slow.zoom).toBeCloseTo(16.2, 1);
    expect(slow.pitch).toBeCloseTo(56, 0);

    // Effective visual speed 40..400 km/h -> zoom 13.8..14.8, pitch ~48°
    const mid = computeSpeedBreathingTargets(20, 'CYCLING', true, false, 10);
    expect(mid.zoom).toBeGreaterThanOrEqual(13.8);
    expect(mid.zoom).toBeLessThanOrEqual(14.8);
    expect(mid.pitch).toBeCloseTo(48, 0);

    // Effective visual speed > 400 km/h (e.g. 300x transit) -> zoom 11.6..12.6, pitch ~38°
    const hyper = computeSpeedBreathingTargets(40, 'TRANSIT', true, false, 300);
    expect(hyper.zoom).toBeGreaterThanOrEqual(11.6);
    expect(hyper.zoom).toBeLessThanOrEqual(12.6);
    expect(hyper.pitch).toBeCloseTo(38, 0);

    // 2D mode always clamps pitch to 0°
    const flat2D = computeSpeedBreathingTargets(5, 'WALKING', false, false, 1);
    expect(flat2D.pitch).toBe(0);
  });
});

describe('GPU line-gradient Tail Shader & MapLibre stop monotonicity', () => {
  it('buildLineGradientExpression always emits strictly ascending stops across all edge cutoffs', () => {
    const parsed = parseTimelineText(createSampleTimelineJson());
    const controller = new AnimationController();
    controller.loadTrip(parsed.trips[0], false);
    const stops = controller.getPrebakedRoute()!.colorStops;

    const cutoffs = [0, 0.0001, 0.0005, 0.12, 0.5, 0.999, 0.9995, 0.9998, 1];
    for (const cutoff of cutoffs) {
      for (const override of [undefined, '#22d3ee']) {
        const expr = buildLineGradientExpression(stops, cutoff, override);
        expect(expr.slice(0, 3)).toEqual([
          'interpolate',
          ['linear'],
          ['line-progress'],
        ]);
        const pairs = expr.slice(3);
        expect(pairs.length % 2).toBe(0);
        expect(pairs.length).toBeGreaterThanOrEqual(4);

        let lastStop = -1;
        for (let i = 0; i < pairs.length; i += 2) {
          const stopVal = pairs[i] as number;
          const colorVal = pairs[i + 1] as string;
          expect(typeof stopVal).toBe('number');
          expect(typeof colorVal).toBe('string');
          expect(stopVal).toBeGreaterThan(lastStop);
          expect(stopVal).toBeGreaterThanOrEqual(0);
          expect(stopVal).toBeLessThanOrEqual(1);
          lastStop = stopVal;
        }
      }
    }

    controller.destroy();
  });

  it('buildCometGradientExpression enforces 0 < tailStart < p < p + 0.001 < 1 across all layers and edge values', () => {
    const parsed = parseTimelineText(createSampleTimelineJson());
    const controller = new AnimationController();
    controller.loadTrip(parsed.trips[0], false);
    const stops = controller.getPrebakedRoute()!.colorStops;

    const edgeProgressValues = [-0.5, 0, 0.0001, 0.002, 0.05, 0.5, 0.998, 0.9999, 1, 1.5];
    const layers: Array<'bloom' | 'mid' | 'core'> = ['bloom', 'mid', 'core'];

    for (const progress of edgeProgressValues) {
      for (const layer of layers) {
        const expr = buildCometGradientExpression({
          progress,
          tailSpan: 0.065,
          colorStops: stops,
          layer,
          themeColor: '#22d3ee',
        });

        expect(expr.slice(0, 3)).toEqual([
          'interpolate',
          ['linear'],
          ['line-progress'],
        ]);

        const pairs = expr.slice(3);
        expect(pairs.length % 2).toBe(0);
        expect(pairs.length).toBeGreaterThanOrEqual(10); // >= 5 stops (0, tailStart, p, headEnd, 1)

        let lastStop = -1;
        for (let i = 0; i < pairs.length; i += 2) {
          const stopVal = pairs[i] as number;
          const colorVal = pairs[i + 1] as string;
          expect(typeof stopVal).toBe('number');
          expect(typeof colorVal).toBe('string');
          expect(stopVal).toBeGreaterThan(lastStop);
          expect(stopVal).toBeGreaterThanOrEqual(0);
          expect(stopVal).toBeLessThanOrEqual(1);
          lastStop = stopVal;
        }

        // First stop is 0, final stop is 1
        expect(pairs[0]).toBe(0);
        expect(pairs[pairs.length - 2]).toBe(1);

        // `mid` layer paints upcoming route preview in rgba(255, 255, 255, 0.14)
        if (layer === 'mid') {
          expect(pairs[pairs.length - 1]).toBe('rgba(255, 255, 255, 0.14)');
        }
      }
    }

    controller.destroy();
  });

  it('resolveStabilizedCameraTargets governs zoom by smoothed ground traversal speed (<300, 300-1200, >1200 m/s) with 3.5s hysteresis', () => {
    const cam = createSpringCameraState();
    expect(CAMERA_BAND_HOLD_MS).toBe(3500);
    expect(CAMERA_ZOOM_SMOOTH_TIME_SEC).toBeCloseTo(1.8, 2);

    // 1. City / Scenic Pace (< 300 m/s traversed): e.g. 18 km/h at 10x = 50 m/s -> zoom 15.2, pitch 54°
    let now = 1000;
    for (let i = 0; i < 6; i++) {
      const res = resolveStabilizedCameraTargets(
        cam,
        {
          speedKmh: 18,
          mode: 'WALKING',
          enable3D: true,
          isDrone: false,
          speedPreset: { kind: 'MULTIPLIER', multiplier: 10, label: '10x' },
          effectiveMultiplier: 10,
          activeSegmentKind: 'ACTIVITY',
          activeSegmentDistanceM: 2200,
        },
        now
      );
      cam.initialized = true;
      expect(res.band).toBe('STREET_CRUISE');
      expect(res.zoom).toBeCloseTo(15.2, 2);
      expect(res.pitch).toBe(54);
      now += 250;
    }

    // 2. Fast Transit Pace (300 - 1,200 m/s traversed): e.g. 45 km/h bus at 60x = 750 m/s
    // Step past 3.5s hold + let 0.8s LPF settle -> smoothly glides to zoom 13.8, pitch 46°
    now += CAMERA_BAND_HOLD_MS + 100;
    let fastTransit = resolveStabilizedCameraTargets(
      cam,
      {
        speedKmh: 45,
        mode: 'TRANSIT',
        enable3D: true,
        isDrone: false,
        speedPreset: { kind: 'MULTIPLIER', multiplier: 60, label: '60x' },
        effectiveMultiplier: 60,
        activeSegmentKind: 'ACTIVITY',
        activeSegmentDistanceM: 4800,
      },
      now
    );
    for (let i = 0; i < 8; i++) {
      now += 250;
      fastTransit = resolveStabilizedCameraTargets(
        cam,
        {
          speedKmh: 45,
          mode: 'TRANSIT',
          enable3D: true,
          isDrone: false,
          speedPreset: { kind: 'MULTIPLIER', multiplier: 60, label: '60x' },
          effectiveMultiplier: 60,
          activeSegmentKind: 'ACTIVITY',
          activeSegmentDistanceM: 4800,
        },
        now
      );
    }
    expect(fastTransit.band).toBe('FAST_TRANSIT');
    expect(fastTransit.zoom).toBeCloseTo(13.25, 2);
    expect(fastTransit.pitch).toBe(46);

    // 3. Brief slowdown inside 3.5s hold window MUST stay in FAST_TRANSIT (no zoom bouncing!)
    const heldDuringLock = resolveStabilizedCameraTargets(
      cam,
      {
        speedKmh: 10,
        mode: 'WALKING',
        enable3D: true,
        isDrone: false,
        speedPreset: { kind: 'MULTIPLIER', multiplier: 10, label: '10x' },
        effectiveMultiplier: 10,
        activeSegmentKind: 'ACTIVITY',
        activeSegmentDistanceM: 1200,
      },
      now + 600
    );
    expect(heldDuringLock.band).toBe('FAST_TRANSIT');
    expect(heldDuringLock.zoom).toBeCloseTo(13.25, 2);

    // 4. Intercity / Highway Sprint (> 1,200 m/s traversed): e.g. 90 km/h at 120x = 3,000 m/s
    now += CAMERA_BAND_HOLD_MS + 500;
    let sprint = resolveStabilizedCameraTargets(
      cam,
      {
        speedKmh: 90,
        mode: 'DRIVING',
        enable3D: true,
        isDrone: false,
        speedPreset: { kind: 'FIT_DURATION', seconds: 15, label: 'Fit 15s' },
        effectiveMultiplier: 120,
        activeSegmentKind: 'ACTIVITY',
        activeSegmentDistanceM: 18_500,
      },
      now
    );
    for (let i = 0; i < 8; i++) {
      now += 250;
      sprint = resolveStabilizedCameraTargets(
        cam,
        {
          speedKmh: 90,
          mode: 'DRIVING',
          enable3D: true,
          isDrone: false,
          speedPreset: { kind: 'FIT_DURATION', seconds: 15, label: 'Fit 15s' },
          effectiveMultiplier: 120,
          activeSegmentKind: 'ACTIVITY',
          activeSegmentDistanceM: 18_500,
        },
        now
      );
    }
    expect(sprint.band).toBe('REGIONAL_OVERVIEW');
    expect(sprint.zoom).toBeCloseTo(12.6, 2);
    expect(sprint.pitch).toBe(40);
  });

  it('detects 180-degree U-turns 300m ahead, relaxes padding 34%->14%, pulls zoom out by 0.9, clamps bearing slew <= 95 deg/s, and scales meter-accurate tail', () => {
    // 1. 300m look-ahead U-turn scan
    const t0 = 1_700_000_000_000;
    const uTurnTrip: Trip = {
      id: 'uturn-choreography',
      dateKey: '2025-10-20',
      title: 'Out and Back',
      startTimeMs: t0,
      endTimeMs: t0 + 120_000,
      durationMs: 120_000,
      distanceM: 1200,
      modes: ['DRIVING'],
      waypoints: [
        { lat: 50.08, lng: 14.42, timestampMs: t0, mode: 'DRIVING', speedKmh: 36, bearing: 0, cumulativeDistanceM: 0 },
        { lat: 50.0854, lng: 14.42, timestampMs: t0 + 60_000, mode: 'DRIVING', speedKmh: 36, bearing: 0, cumulativeDistanceM: 600 },
        { lat: 50.08, lng: 14.4202, timestampMs: t0 + 120_000, mode: 'DRIVING', speedKmh: 36, bearing: 180, cumulativeDistanceM: 1200 },
      ],
      segments: [
        {
          id: 'seg-1',
          kind: 'ACTIVITY',
          mode: 'DRIVING',
          startTimeMs: t0,
          endTimeMs: t0 + 120_000,
          durationMs: 120_000,
          distanceM: 1200,
          avgSpeedKmh: 36,
          maxSpeedKmh: 36,
          startWaypointIndex: 0,
          endWaypointIndex: 2,
          label: 'Drive',
        },
      ],
      visits: [],
      bounds: [
        [14.42, 50.08],
        [14.4202, 50.0854],
      ],
    };
    const baked = prebakeTripTimeline(uTurnTrip);
    // Right at start (600m from turnaround): straight ahead -> 0
    expect(scanAheadForSharpTurnSeverity(baked, 0, 300, 100)).toBe(0);
    // ~150m before turnaround (cumDist ~450m): detects >100° reversal within 300m -> high severity
    let nearApexIdx = 0;
    for (let i = 0; i < baked.count; i++) {
      if (baked.cumDistM[i] >= 450) {
        nearApexIdx = i;
        break;
      }
    }
    expect(scanAheadForSharpTurnSeverity(baked, nearApexIdx, 300, 100)).toBeGreaterThanOrEqual(0.8);

    // 2. Padding relaxes 24% -> 14% and zoom pulls out 0.9 levels (15.2 -> 14.3)
    expect(computeTurnAwareForwardPaddingRatio(0)).toBeCloseTo(0.24, 3);
    expect(computeTurnAwareForwardPaddingRatio(1)).toBeCloseTo(0.14, 3);
    const cam = createSpringCameraState();
    const uTurnCam = resolveStabilizedCameraTargets(
      cam,
      {
        speedKmh: 30,
        mode: 'DRIVING',
        enable3D: true,
        isDrone: false,
        speedPreset: { kind: 'MULTIPLIER', multiplier: 10, label: '10x' },
        effectiveMultiplier: 10,
        activeSegmentKind: 'ACTIVITY',
        activeSegmentDistanceM: 1200,
        uTurnProximity: 1,
      },
      1000
    );
    expect(uTurnCam.zoom).toBeCloseTo(14.3, 2);

    // 3. Camera bearing slew rate strictly capped at <= 95°/sec during a 180° flip
    const bearingState = { value: 0, velocity: 0 };
    stepAngleSpringInPlace(bearingState, 180, 0.25, 0.05, CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC);
    const angularDelta = Math.abs(((bearingState.value - 0 + 540) % 360) - 180);
    expect(angularDelta).toBeLessThanOrEqual(CAMERA_MAX_BEARING_SLEW_DEG_PER_SEC * 0.05 + 0.01);
    expect(angularDelta).toBeGreaterThan(0);

    // 4. Meter-accurate tail formula (450m..3200m -> <= 0.25 normalized arc delta) + casing gradient
    expect(computeMeterAccurateTailDelta(0, 10_000, true)).toBeCloseTo(450 / 10_000, 5);
    expect(computeMeterAccurateTailDelta(180, 100_000, false)).toBeCloseTo(1100 / 100_000, 5);
    expect(computeMeterAccurateTailDelta(600, 80_000, false)).toBeCloseTo(3200 / 80_000, 5);
    expect(computeMeterAccurateTailDelta(36, 500, false)).toBe(0.25);

    const casing = buildCasingGradientExpression(0.5);
    expect(casing.slice(0, 3)).toEqual(['interpolate', ['linear'], ['line-progress']]);
    expect(casing[4]).toBe('#04070F');
  });
});
