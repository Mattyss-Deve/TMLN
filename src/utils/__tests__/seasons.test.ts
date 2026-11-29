import { describe, expect, it } from 'vitest';
import { createSeasonalParticlePool } from '../../components/SeasonalParticles';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import { parseTimelineText } from '../../workers/timelineParser';
import {
  blendHexColor,
  buildSeasonalMicroPropsGeoJson,
  computeSeasonState,
  SEASON_ORDER,
  SEASON_PALETTES,
} from '../seasons';

describe('Hemisphere-Aware 4-Season Solver & Palettes', () => {
  it('resolves Northern Hemisphere meteorological seasons accurately', () => {
    const pragueLat = 50.0875;
    expect(
      computeSeasonState(Date.parse('2025-04-15T12:00:00Z'), pragueLat).season
    ).toBe('spring');
    expect(
      computeSeasonState(Date.parse('2025-07-15T12:00:00Z'), pragueLat).season
    ).toBe('summer');
    expect(
      computeSeasonState(Date.parse('2025-10-20T12:00:00Z'), pragueLat).season
    ).toBe('autumn');
    expect(
      computeSeasonState(Date.parse('2025-01-15T12:00:00Z'), pragueLat).season
    ).toBe('winter');
  });

  it('inverts seasons by 6 months for Southern Hemisphere coordinates (lat < 0)', () => {
    const sydneyLat = -33.8688;
    const jan = computeSeasonState(Date.parse('2025-01-15T12:00:00Z'), sydneyLat);
    const apr = computeSeasonState(Date.parse('2025-04-15T12:00:00Z'), sydneyLat);
    const jul = computeSeasonState(Date.parse('2025-07-15T12:00:00Z'), sydneyLat);
    const oct = computeSeasonState(Date.parse('2025-10-15T12:00:00Z'), sydneyLat);

    expect(jan.hemisphere).toBe('south');
    expect(jan.season).toBe('summer');
    expect(apr.season).toBe('autumn');
    expect(jul.season).toBe('winter');
    expect(oct.season).toBe('spring');
  });

  it('respects explicit manual season overrides regardless of date or latitude', () => {
    const winterOverride = computeSeasonState(
      Date.parse('2025-07-20T12:00:00Z'),
      50.08,
      'winter'
    );
    expect(winterOverride.season).toBe('winter');
    expect(winterOverride.isOverridden).toBe(true);
    expect(winterOverride.palette.particleType).toBe('snow');
  });

  it('defines complete palettes and valid color blending for all 4 seasons', () => {
    for (const s of SEASON_ORDER) {
      const p = SEASON_PALETTES[s];
      expect(p.foliageColors).toHaveLength(3);
      expect(p.foliageHeightScale).toBeGreaterThan(0);
      expect(p.groundTint).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(p.waterColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(p.buildingWallColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(p.buildingRoofColor).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(p.windowGlowColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
    expect(blendHexColor('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
});

describe('Corridor-Scoped 3D Seasonal Micro-Props & Particle Pool', () => {
  it('generates procedural polygonal 3D micro-props for all 4 seasons around trip stops', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    const trip = parsed.dayTrips[0];

    for (const season of SEASON_ORDER) {
      const geo = buildSeasonalMicroPropsGeoJson(trip, season);
      expect(geo.features.length).toBeGreaterThan(10);
      for (const f of geo.features) {
        expect(f.geometry.type).toBe('Polygon');
        expect(typeof f.properties?.color).toBe('string');
        expect(typeof f.properties?.height).toBe('number');
        expect((f.properties?.height as number) > 0).toBe(true);
      }
    }

    const winterGeo = buildSeasonalMicroPropsGeoJson(trip, 'winter');
    const kinds = new Set(winterGeo.features.map((f) => f.properties?.kind));
    expect(kinds.has('ice-spire')).toBe(true);
    expect(kinds.has('lantern-glow')).toBe(true);
  });

  it('caps the shared deterministic seasonal particle pool within 45..65 particles', () => {
    expect(createSeasonalParticlePool(10).length).toBe(45);
    expect(createSeasonalParticlePool(56).length).toBe(56);
    expect(createSeasonalParticlePool(200).length).toBe(65);
  });
});
