import { describe, expect, it } from 'vitest';
import {
  buildVernierChapterGradient,
  extractVernierStopDiamonds,
} from '../../components/PlaybackDock';
import {
  buildSubwayPortalsGeoJson,
  computeVolumetricHeadlightOpacity,
  resolveCraftSilhouette,
} from '../../components/PlayerCraft';
import { inferPlaceCategory } from '../../components/StopDioramaOverlay';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import {
  CINEMA_MAX_ACCEL_LAG_M,
  CINEMA_MAX_CURVE_LEAD_DEG,
  computeCinemaAccelLagMeters,
  computeCinemaCurveLeadDeg,
  computeCraftRollFromCurvature,
  computeDecelerationBrakeFlare,
  CRAFT_MAX_ROLL_DEG,
  prebakeTripTimeline,
} from '../animationController';
import { sanitizeSettingsForEntitlement } from '../../utils/entitlements';
import { DEFAULT_SETTINGS } from '../../utils/settings';
import { parseTimelineJson, parseTimelineText } from '../../workers/timelineParser';

describe('v2.9.0 3D Transport Crafts, Subway Portals & Volumetric Night Lighting', () => {
  it('resolves mode-adaptive 3D craft silhouettes and enforces Pro gating for Aircraft & Subway Ghost-Beacon', () => {
    expect(resolveCraftSilhouette('WALKING', 'WALKING', true, true)).toBe('BEACON');
    expect(resolveCraftSilhouette('WALKING', 'RUNNING', true, true)).toBe('BEACON');
    expect(resolveCraftSilhouette('DRIVING', 'DRIVING', true, true)).toBe('TRANSIT_CRAFT');
    expect(resolveCraftSilhouette('TRANSIT', 'BUS', true, true)).toBe('TRANSIT_CRAFT');
    expect(resolveCraftSilhouette('CYCLING', 'CYCLING', true, true)).toBe('TRANSIT_CRAFT');
    expect(resolveCraftSilhouette('TRANSIT', 'TRAM', true, true)).toBe('RAIL_POD');
    expect(resolveCraftSilhouette('TRANSIT', 'TRAIN', true, true)).toBe('RAIL_POD');
    expect(resolveCraftSilhouette('FLYING', 'FLYING', true, true)).toBe('AIRCRAFT');
    expect(resolveCraftSilhouette('TRANSIT', 'SUBWAY', true, true)).toBe('SUBWAY_GHOST');

    // Free tier gracefully downgrades Pro-only Aircraft & Subway Ghost-Beacon
    expect(resolveCraftSilhouette('FLYING', 'FLYING', false, true)).toBe('BEACON');
    expect(resolveCraftSilhouette('TRANSIT', 'SUBWAY', false, true)).toBe('BEACON');

    // Toggling off 3D Crafts reverts to classic chevron
    expect(resolveCraftSilhouette('DRIVING', 'DRIVING', true, false)).toBe('CLASSIC_CHEVRON');
  });

  it('computes physical cornering roll (±18° max), volumetric night headlights, and dv/dt brake flares', () => {
    const rightTurnRoll = computeCraftRollFromCurvature(40, 60, 'DRIVING', 'DRIVING');
    const leftTurnRoll = computeCraftRollFromCurvature(-40, 60, 'DRIVING', 'DRIVING');
    expect(rightTurnRoll).toBeGreaterThan(10);
    expect(rightTurnRoll).toBeLessThanOrEqual(CRAFT_MAX_ROLL_DEG);
    expect(leftTurnRoll).toBeLessThan(-10);
    expect(leftTurnRoll).toBeGreaterThanOrEqual(-CRAFT_MAX_ROLL_DEG);
    expect(computeCraftRollFromCurvature(35, 0, 'STILL', 'STILL')).toBe(0);

    // Volumetric headlights illuminate in Night, Dynamic dusk/night, and LiDAR for driving/rail/cycling (Pro only)
    expect(
      computeVolumetricHeadlightOpacity('DARK', 20, true, true, 'TRANSIT_CRAFT', false)
    ).toBeGreaterThan(0.8);
    expect(
      computeVolumetricHeadlightOpacity('lidar', 20, true, true, 'RAIL_POD', false)
    ).toBeGreaterThan(0.8);
    expect(
      computeVolumetricHeadlightOpacity('DYNAMIC', -6, true, true, 'TRANSIT_CRAFT', false)
    ).toBeGreaterThan(0.8);
    expect(
      computeVolumetricHeadlightOpacity('DYNAMIC', 25, true, true, 'TRANSIT_CRAFT', false)
    ).toBe(0);
    expect(
      computeVolumetricHeadlightOpacity('DARK', -10, false, true, 'TRANSIT_CRAFT', false)
    ).toBe(0);

    // Crimson deceleration brake flares ignite on strong negative dv/dt or sharp turns/approaching stops
    expect(computeDecelerationBrakeFlare(-2.4, 5, 40, false)).toBeGreaterThan(0.75);
    expect(computeDecelerationBrakeFlare(1.2, 4, 45, false)).toBe(0);
    expect(computeDecelerationBrakeFlare(-0.1, 45, 32, false)).toBeGreaterThan(0.2);
    expect(computeDecelerationBrakeFlare(0, 0, 18, true)).toBeGreaterThan(0.7);
  });

  it('extracts Subway Station Portal Rings GeoJSON at IN_SUBWAY entry & exit coordinates', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    // Prague Demo Day 1 includes Metro C (IN_SUBWAY) from Vyšehrad to Hlavní nádraží
    const dayWithSubway = parsed.dayTrips.find((d) =>
      d.segments.some((s) => s.subtype === 'SUBWAY')
    );
    expect(dayWithSubway).toBeDefined();

    const portals = buildSubwayPortalsGeoJson(dayWithSubway!);
    expect(portals.features.length).toBe(2);
    expect(portals.features[0].properties?.portalKind).toBe('entry');
    expect(portals.features[1].properties?.portalKind).toBe('exit');
  });
});

describe('v2.9.0 Offline Smart Place Intelligence & 3D Stop Dioramas', () => {
  it('clusters cross-day visits within ~60m offline to compute visit streaks, Home, Base, and <5m Transfer badges', () => {
    const payload = {
      semanticSegments: [
        // Day 1 (Mon): Overnight stay at Home + Weekday hub Base + brief 3m Transfer
        {
          startTime: '2025-10-13T00:00:00.000+02:00',
          endTime: '2025-10-13T07:30:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              placeName: 'Apartment',
              placeLocation: { latLng: '50.0900, 14.4200' },
            },
          },
        },
        {
          startTime: '2025-10-13T08:00:00.000+02:00',
          endTime: '2025-10-13T08:03:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              placeName: 'Metro Exchange',
              placeLocation: { latLng: '50.0835, 14.4351' },
            },
          },
        },
        {
          startTime: '2025-10-13T08:30:00.000+02:00',
          endTime: '2025-10-13T17:00:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              placeName: 'Studio Office',
              placeLocation: { latLng: '50.0750, 14.4400' },
            },
          },
        },
        // Day 2 (Tue): Same Home (18m jitter within 60m) + same Weekday Office (12m jitter)
        {
          startTime: '2025-10-14T00:00:00.000+02:00',
          endTime: '2025-10-14T07:45:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              placeName: 'Apartment',
              placeLocation: { latLng: '50.09015, 14.42010' },
            },
          },
        },
        {
          startTime: '2025-10-14T08:40:00.000+02:00',
          endTime: '2025-10-14T16:50:00.000+02:00',
          visit: {
            hierarchyLevel: 0,
            topCandidate: {
              placeName: 'Studio Office',
              placeLocation: { latLng: '50.07510, 14.44005' },
            },
          },
        },
      ],
    };

    const parsed = parseTimelineJson(payload);
    const day1 = parsed.dayTrips[0];
    const homeVisit = day1.visits.find((v) => v.name === 'Apartment')!;
    const transferVisit = day1.visits.find((v) => v.name === 'Metro Exchange')!;
    const baseVisit = day1.visits.find((v) => v.name === 'Studio Office')!;

    expect(homeVisit.intelligence?.totalVisits).toBe(2);
    expect(homeVisit.intelligence?.roleBadge).toBe('HOME');
    expect(inferPlaceCategory(homeVisit)).toBe('home');

    expect(baseVisit.intelligence?.totalVisits).toBe(2);
    expect(baseVisit.intelligence?.roleBadge).toBe('BASE');
    expect(inferPlaceCategory(baseVisit)).toBe('work');

    expect(transferVisit.intelligence?.totalVisits).toBe(1);
    expect(transferVisit.intelligence?.roleBadge).toBe('TRANSFER');
    expect(inferPlaceCategory(transferVisit)).toBe('transit');

    // Entitlement gating: Stop Dioramas downgrade to compact Free pins when isPro === false
    const freeSettings = sanitizeSettingsForEntitlement(DEFAULT_SETTINGS, false);
    expect(freeSettings.graphics.stopDioramas3D).toBe(false);
  });
});

describe('v2.9.0 Color-Coded Vernier Chapter Track & Cinema Chase Micro-Dynamics', () => {
  it('pre-computes static multi-stop Vernier CSS linear-gradient and exact Stop Diamonds', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const day1 = parsed.dayTrips[parsed.dayTrips.length - 1];

    const grad = buildVernierChapterGradient(day1);
    expect(grad.startsWith('linear-gradient(to right,')).toBe(true);
    expect(grad).toContain('#34d399'); // Emerald Walk
    expect(grad).toContain('#fbbf24'); // Amber Tram/Train
    expect(grad).toContain('#8b5cf6'); // Violet Subway

    const diamonds = extractVernierStopDiamonds(day1);
    expect(diamonds.length).toBe(day1.visits.length);
    expect(diamonds[0].progress).toBeGreaterThanOrEqual(0);
    expect(diamonds[diamonds.length - 1].progress).toBeLessThanOrEqual(1);
  });

  it('enforces zero positional acceleration lag (v3.3.0 phase lock) and bounds ±6° curve lead strictly within safe corridor limits', () => {
    // v3.3.0 phase-locked camera removes all positional acceleration lag (always 0m)
    const launchLag = computeCinemaAccelLagMeters(2.2, 24, 1, true);
    expect(launchLag).toBe(0);
    expect(launchLag).toBeLessThanOrEqual(CINEMA_MAX_ACCEL_LAG_M);
    expect(computeCinemaAccelLagMeters(2.2, 24, 60, true)).toBe(0);
    expect(computeCinemaAccelLagMeters(-1.5, 24, 1, true)).toBe(0);

    // Curve lead stays strictly within [-6°, +6°] and fades out cleanly during U-turns
    const rightLead = computeCinemaCurveLeadDeg(45, 45, 0);
    const leftLead = computeCinemaCurveLeadDeg(-45, 45, 0);
    expect(rightLead).toBeGreaterThan(2);
    expect(rightLead).toBeLessThanOrEqual(CINEMA_MAX_CURVE_LEAD_DEG);
    expect(leftLead).toBeLessThan(-2);
    expect(leftLead).toBeGreaterThanOrEqual(-CINEMA_MAX_CURVE_LEAD_DEG);
    expect(computeCinemaCurveLeadDeg(45, 45, 1)).toBe(0);

    // Pre-baked timeline populates signedCurvatures typed array alongside curvatures
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const baked = prebakeTripTimeline(parsed.dayTrips[0]);
    expect(baked.signedCurvatures).toBeInstanceOf(Float64Array);
    expect(baked.signedCurvatures.length).toBe(baked.count);
  });
});
