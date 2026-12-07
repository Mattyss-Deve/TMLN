import { describe, expect, it } from 'vitest';
import type { Trip, Waypoint } from '../../types/timeline';
import {
  decodeTerrariumRgb,
  estimateFallbackElevationM,
  lngLatToTerrariumTilePixel,
} from '../../utils/elevationSampler';
import {
  computeValleyMistFactor,
  type SolarAtmosphere,
} from '../../utils/solar';
import {
  AnimationController,
  prebakeTripTimeline,
} from '../animationController';
import {
  computeFlightPeakAltitudeM,
  computeParabolicAltitudeM,
  computeParabolicClimbRateMs,
  FLIGHT_LEAP_THRESHOLD_M,
} from '../flightArcLayer';
import { computeSpeedBreathingTargets } from '../springCamera';

function makeFlightTrip(mode: 'FLYING' | 'TRANSIT'): Trip {
  const t0 = 1_730_000_000_000;
  // Prague (50.1008, 14.2600) -> Zurich (47.4647, 8.5492), ~520 km flight
  const waypoints: Waypoint[] = [
    {
      lat: 50.1008,
      lng: 14.26,
      timestampMs: t0,
      mode,
      speedKmh: 760,
      bearing: 237,
      cumulativeDistanceM: 0,
    },
    {
      lat: 47.4647,
      lng: 8.5492,
      timestampMs: t0 + 3_000_000, // 50 min
      mode,
      speedKmh: 760,
      bearing: 237,
      cumulativeDistanceM: 520_000,
    },
  ];
  return {
    id: `flight-${mode}`,
    dateKey: '2025-10-20',
    title: 'Prague → Zurich Flight',
    startTimeMs: t0,
    endTimeMs: t0 + 3_000_000,
    durationMs: 3_000_000,
    distanceM: 520_000,
    modes: [mode],
    waypoints,
    segments: [
      {
        id: 'seg-flight',
        kind: 'ACTIVITY',
        mode,
        startTimeMs: t0,
        endTimeMs: t0 + 3_000_000,
        durationMs: 3_000_000,
        distanceM: 520_000,
        avgSpeedKmh: 624,
        maxSpeedKmh: 760,
        startWaypointIndex: 0,
        endWaypointIndex: 1,
        label: mode,
      },
    ],
    visits: [],
    bounds: [
      [8.5492, 47.4647],
      [14.26, 50.1008],
    ],
  };
}

describe('Terrarium Elevation Decoding & Pre-Sampled Float32Array Buffer', () => {
  it('decodes Terrarium RGB triplets accurately across sea level, alpine peaks, and basins', () => {
    expect(decodeTerrariumRgb(128, 0, 0)).toBeCloseTo(0, 5); // sea level
    expect(decodeTerrariumRgb(131, 232, 0)).toBeCloseTo(1000, 5); // 1,000m
    expect(decodeTerrariumRgb(162, 144, 128)).toBeCloseTo(8848.5, 4); // Everest
    expect(decodeTerrariumRgb(127, 156, 0)).toBeCloseTo(-100, 5); // below sea level
  });

  it('maps WGS84 coordinates to valid 256x256 slippy tile pixel indices', () => {
    const tp = lngLatToTerrariumTilePixel(14.4207, 50.0875, 11);
    expect(tp.z).toBe(11);
    expect(tp.x).toBeGreaterThanOrEqual(0);
    expect(tp.x).toBeLessThan(2048);
    expect(tp.y).toBeGreaterThanOrEqual(0);
    expect(tp.y).toBeLessThan(2048);
    expect(tp.px).toBeGreaterThanOrEqual(0);
    expect(tp.px).toBeLessThan(256);
    expect(tp.py).toBeGreaterThanOrEqual(0);
    expect(tp.py).toBeLessThan(256);

    const fallback = estimateFallbackElevationM(50.0875, 14.4207);
    expect(Number.isFinite(fallback)).toBe(true);
    expect(fallback).toBeGreaterThan(0);
  });
});

describe('3D Parabolic Flight Arcs & Avionics Telemetry', () => {
  it('clamps parabolic peak altitude cleanly between 1,200m and 12,000m and evaluates exact climb/descent', () => {
    expect(FLIGHT_LEAP_THRESHOLD_M).toBe(20_000);
    expect(computeFlightPeakAltitudeM(5_000)).toBeGreaterThanOrEqual(1200);
    expect(computeFlightPeakAltitudeM(5_000_000)).toBe(12_000);

    const peak = computeFlightPeakAltitudeM(400_000);
    expect(peak).toBeGreaterThan(5000);
    expect(peak).toBeLessThanOrEqual(12_000);

    expect(computeParabolicAltitudeM(0, peak)).toBe(0);
    expect(computeParabolicAltitudeM(0.5, peak)).toBeCloseTo(peak, 4);
    expect(computeParabolicAltitudeM(1, peak)).toBe(0);

    // Climbing on ascent (u=0.2), level at apex (u=0.5), descending on approach (u=0.8)
    expect(computeParabolicClimbRateMs(0.2, peak, 3_600_000)).toBeGreaterThan(0);
    expect(computeParabolicClimbRateMs(0.5, peak, 3_600_000)).toBeCloseTo(0, 6);
    expect(computeParabolicClimbRateMs(0.8, peak, 3_600_000)).toBeLessThan(0);
  });

  it('detects both explicit FLYING segments and >20km aerial leaps, populating Float32Array elevations and avionics frame fields', () => {
    const flyingTrip = makeFlightTrip('FLYING');
    const bakedFlying = prebakeTripTimeline(flyingTrip);
    expect(bakedFlying.elevations).toBeInstanceOf(Float32Array);
    expect(bakedFlying.elevations.length).toBe(bakedFlying.count);
    expect(bakedFlying.flightArcs.length).toBe(1);
    expect(bakedFlying.flightArcs[0].peakAltitudeM).toBeGreaterThan(8000);
    expect(bakedFlying.flightArcs[0].peakAltitudeM).toBeLessThanOrEqual(12_000);

    // Long >20km leap even if tagged TRANSIT still triggers a 3D parabolic flight arc
    const leapTrip = makeFlightTrip('TRANSIT');
    const bakedLeap = prebakeTripTimeline(leapTrip);
    expect(bakedLeap.flightArcs.length).toBe(1);

    const controller = new AnimationController();
    controller.loadTrip(flyingTrip, false);

    // Takeoff (u=0): on ground
    controller.seekToProgress(0);
    const takeoff = controller.getSnapshot()!;
    expect(takeoff.isFlightArc).toBe(true);
    expect(takeoff.flightAltitudeAglM).toBeCloseTo(0, 2);

    // Apex (u=0.5): peak parabolic sky altitude above ground elevation
    controller.seekToProgress(0.5);
    const apex = controller.getSnapshot()!;
    expect(apex.isFlightArc).toBe(true);
    expect(apex.flightAltitudeAglM).toBeCloseTo(bakedFlying.flightArcs[0].peakAltitudeM, 0);
    expect(apex.altitudeM).toBeCloseTo(
      apex.groundElevationM + apex.flightAltitudeAglM,
      1
    );

    // Camera pulls out cleanly to frame the takeoff-to-landing curve
    const apexCam = computeSpeedBreathingTargets(760, 'FLYING', true, true, 1, {
      distanceM: bakedFlying.flightArcs[0].distanceM,
      arcProgress: 0.5,
    });
    const takeoffCam = computeSpeedBreathingTargets(760, 'FLYING', true, true, 1, {
      distanceM: bakedFlying.flightArcs[0].distanceM,
      arcProgress: 0.0,
    });
    expect(apexCam.zoom).toBeLessThan(takeoffCam.zoom);
    expect(apexCam.pitch).toBeGreaterThan(35);

    controller.destroy();
  });
});

describe('Volumetric Valley Mist Solver (Dawn & Autumn Mornings)', () => {
  it('peaks during Dawn (-2°..10°) and Autumn mornings, and zeroes out when disabled or at summer noon', () => {
    const dawnMorning = {
      elevationDeg: 3,
      azimuthDeg: 95,
      phase: 'Dawn' as const,
      isNight: false,
      arcProgress: 0.08,
    };
    const summerNoon = {
      elevationDeg: 58,
      azimuthDeg: 185,
      phase: 'Daylight' as const,
      isNight: false,
      arcProgress: 0.5,
    };
    const autumnLateMorning = {
      elevationDeg: 12,
      azimuthDeg: 125,
      phase: 'Golden Hour' as const,
      isNight: false,
      arcProgress: 0.22,
    };

    const dawnFactor = computeValleyMistFactor(dawnMorning, 'summer', true, 100);
    const autumnFactor = computeValleyMistFactor(
      autumnLateMorning,
      'autumn',
      true,
      100
    );
    const noonFactor = computeValleyMistFactor(summerNoon, 'summer', true, 100);
    const disabledFactor = computeValleyMistFactor(dawnMorning, 'autumn', false, 100);

    expect(dawnFactor).toBeGreaterThan(0.75);
    expect(autumnFactor).toBeGreaterThan(0.3);
    expect(noonFactor).toBe(0);
    expect(disabledFactor).toBe(0);

    // Confirm SolarAtmosphere type import remains valid
    const dummyCheck: keyof SolarAtmosphere = 'fog';
    expect(dummyCheck).toBe('fog');
  });
});
