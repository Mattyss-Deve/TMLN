import { describe, expect, it } from 'vitest';
import { simplifyPolylineRdp } from '../../workers/timelineParser';
import { computeSolarAtmosphere, computeSolarState } from '../solar';

describe('Solar-Synced Ephemeris, Continuous Sun/Moon Arc & Full-Scene Veil', () => {
  // Prague (50.0755° N, 14.4378° E)
  const PRAGUE_LAT = 50.0755;
  const PRAGUE_LNG = 14.4378;

  it('moves Sun smoothly 0->0.5->1 during daytime and Crescent Moon 0->0.5->1 during nighttime', () => {
    // Equinox day in Prague: solar noon ~11:10 UTC, sunrise ~05:05 UTC, sunset ~17:15 UTC
    const morning = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 20, 6, 30, 0));
    const noon = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 20, 11, 10, 0));
    const afternoon = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 20, 15, 45, 0));

    expect(morning.isNight).toBe(false);
    expect(noon.isNight).toBe(false);
    expect(afternoon.isNight).toBe(false);
    expect(morning.arcProgress).toBeGreaterThan(0.05);
    expect(morning.arcProgress).toBeLessThan(0.3);
    expect(noon.arcProgress).toBeCloseTo(0.5, 1);
    expect(afternoon.arcProgress).toBeGreaterThan(0.75);
    expect(afternoon.arcProgress).toBeLessThan(0.98);

    // Nighttime progression: post-sunset -> midnight -> pre-dawn
    const eveningNight = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 20, 19, 30, 0));
    const midnight = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 20, 23, 10, 0));
    const preDawn = computeSolarState(PRAGUE_LAT, PRAGUE_LNG, Date.UTC(2024, 2, 21, 3, 30, 0));

    expect(eveningNight.isNight).toBe(true);
    expect(midnight.isNight).toBe(true);
    expect(preDawn.isNight).toBe(true);
    expect(eveningNight.arcProgress).toBeGreaterThan(0.1);
    expect(eveningNight.arcProgress).toBeLessThan(0.35);
    expect(midnight.arcProgress).toBeCloseTo(0.5, 1);
    expect(preDawn.arcProgress).toBeGreaterThan(0.75);
    expect(preDawn.arcProgress).toBeLessThan(0.98);
  });

  it('drives Dynamic mode solar veil, lit city streetlamp roads, 3D building facades, and headlamp', () => {
    const noonSolar = computeSolarState(
      PRAGUE_LAT,
      PRAGUE_LNG,
      Date.UTC(2024, 5, 21, 11, 2, 0)
    );
    const nightSolar = computeSolarState(
      PRAGUE_LAT,
      PRAGUE_LNG,
      Date.UTC(2024, 11, 21, 23, 0, 0)
    );
    const goldenSolar = computeSolarState(
      PRAGUE_LAT,
      PRAGUE_LNG,
      Date.UTC(2024, 2, 20, 5, 20, 0)
    );

    const dynNoon = computeSolarAtmosphere(noonSolar, 'DYNAMIC');
    const dynNight = computeSolarAtmosphere(nightSolar, 'DYNAMIC');
    const dynGolden = computeSolarAtmosphere(goldenSolar, 'DYNAMIC');

    // Full-world solar veil opacity bands
    expect(dynNoon.veil.opacity).toBe(0);
    expect(dynGolden.veil.opacity).toBeGreaterThan(0.15);
    expect(dynGolden.veil.opacity).toBeLessThanOrEqual(0.4);
    expect(dynNight.veil.color.toLowerCase()).toBe('#040711');
    expect(dynNight.veil.opacity).toBeCloseTo(0.86, 2);
    expect(dynNight.fog['star-intensity']).toBeCloseTo(0.9, 2);

    // Lit city streets, water specular sheen & warm stone -> dark slate 3D buildings
    expect(dynNoon.city.roadNightMix).toBe(0);
    expect(dynNight.city.roadNightMix).toBe(1);
    expect(dynNight.city.arterialRoadColor.toLowerCase()).toBe('#fbbf24');
    expect(dynNight.city.minorRoadColor.toLowerCase()).toBe('#78350f');
    expect(dynNoon.city.waterColor.toLowerCase()).toBe('#60a5fa');
    expect(dynNight.city.waterColor.toLowerCase()).toBe('#06122b');
    expect(dynNoon.city.buildingBaseColor.toLowerCase()).toBe('#e5dec9');
    expect(dynNight.city.buildingBaseColor.toLowerCase()).toBe('#0f172a');

    // Static modes remain pure (veil opacity = 0)
    const staticDayAtNight = computeSolarAtmosphere(nightSolar, 'DAYLIGHT');
    expect(staticDayAtNight.veil.opacity).toBe(0);

    // Daytime sun shadow vs Night headlamp + ambient ground pool
    expect(dynNoon.puck.shadowOpacity).toBeGreaterThan(0.4);
    expect(dynNoon.puck.headlampOpacity).toBe(0);
    expect(dynNight.puck.shadowOpacity).toBe(0);
    expect(dynNight.puck.headlampOpacity).toBe(1);
    expect(dynNight.puck.groundPoolOpacity).toBeGreaterThan(0.8);
  });
});

describe('Worker RDP Polyline Simplification', () => {
  it('prunes sub-3m redundant GPS jitter while preserving corners and endpoints', () => {
    const straightWithJitter = [
      { lat: 50.08, lng: 14.42 },
      { lat: 50.0805, lng: 14.420005 },
      { lat: 50.081, lng: 14.419996 },
      { lat: 50.0815, lng: 14.420002 },
      { lat: 50.082, lng: 14.42 },
      { lat: 50.082, lng: 14.422 },
    ];

    const simplified = simplifyPolylineRdp(straightWithJitter, 3);
    expect(simplified.length).toBe(3);
    expect(simplified[0]).toEqual(straightWithJitter[0]);
    expect(simplified[1]).toEqual(straightWithJitter[4]);
    expect(simplified[2]).toEqual(straightWithJitter[5]);
  });
});
