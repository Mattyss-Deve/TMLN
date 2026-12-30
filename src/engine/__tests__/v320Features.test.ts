import { describe, expect, it } from 'vitest';
import type { TransportMode, TripSummary } from '../../types/timeline';
import {
  computePosterBoundingBox,
  computeSafePosterDimensions,
  POSTER_EDITIONS,
  resolvePosterEdition,
  type PosterAspectId,
  type PosterEditionId,
} from '../../utils/posterRenderer';
import { APP_VERSION, DEFAULT_SOUNDS } from '../../utils/settings';
import {
  clampStereoPan,
  computeCadenceHz,
  computeCorneringScrub,
  computeModeMixWeights,
  computeScreenSpacePan,
  computeSlipstreamParams,
  resolveFoleyModeCategory,
  SLIPSTREAM_MAX_HZ,
  SLIPSTREAM_MIN_HZ,
  SpatialFoleyEngine,
} from '../../utils/spatialFoleyEngine';
import {
  curateMontagePlan,
  listAvailableMontageTimeframes,
  sampleRollingOdometerMeters,
  scoreChapterCandidate,
} from '../../workers/montageCurator';

function makeDaySummary(
  dateKey: string,
  distanceM: number,
  modes: TransportMode[],
  visitCount: number,
  visitNames: string[] = []
): TripSummary {
  const startTimeMs = Date.parse(`${dateKey}T08:00:00Z`);
  return {
    id: `day-${dateKey}`,
    viewMode: 'DAY',
    dateKey,
    dateLabel: dateKey,
    yearMonth: dateKey.slice(0, 7),
    title: `Day ${dateKey}`,
    startTimeMs,
    endTimeMs: startTimeMs + 3_600_000,
    durationMs: 3_600_000,
    distanceM,
    totalDistanceKm: distanceM / 1000,
    modes,
    segmentCount: Math.max(1, modes.length + visitCount),
    visitCount,
    visitNames,
  };
}

describe('ChronoMap v3.2.0 — 3D Spatial Foley & Acoustic Environments', () => {
  it('maps ground speed smoothly into 140Hz–920Hz aerodynamic slipstream frequency & gain', () => {
    const idle = computeSlipstreamParams(0);
    const walk = computeSlipstreamParams(5);
    const tram = computeSlipstreamParams(42);
    const highway = computeSlipstreamParams(120);
    const jet = computeSlipstreamParams(850);

    expect(idle.frequencyHz).toBe(SLIPSTREAM_MIN_HZ);
    expect(idle.gain).toBe(0);
    expect(walk.frequencyHz).toBeGreaterThan(SLIPSTREAM_MIN_HZ);
    expect(tram.frequencyHz).toBeGreaterThan(walk.frequencyHz);
    expect(highway.frequencyHz).toBeGreaterThan(tram.frequencyHz);
    expect(jet.frequencyHz).toBe(SLIPSTREAM_MAX_HZ);
    expect(jet.gain).toBeGreaterThan(walk.gain);

    // Non-finite / negative speed safety
    const bad = computeSlipstreamParams(Number.NaN);
    expect(bad.frequencyHz).toBe(SLIPSTREAM_MIN_HZ);
    expect(bad.gain).toBe(0);
  });

  it('resolves mode categories, crossfade voice weights, cadence, and cornering/braking scrub', () => {
    expect(resolveFoleyModeCategory('WALKING', 'RUNNING', false)).toBe('WALKING');
    expect(resolveFoleyModeCategory('TRANSIT', 'TRAM', false)).toBe('RAIL');
    expect(resolveFoleyModeCategory('TRANSIT', 'TRAIN', false)).toBe('RAIL');
    expect(resolveFoleyModeCategory('TRANSIT', 'SUBWAY', true)).toBe('SUBWAY');
    expect(resolveFoleyModeCategory('DRIVING', 'BUS', false)).toBe('ROAD');
    expect(resolveFoleyModeCategory('CYCLING', 'CYCLING', false)).toBe('ROAD');
    expect(resolveFoleyModeCategory('FLYING', 'FLYING', false)).toBe('FLYING');
    expect(resolveFoleyModeCategory('STILL', 'STILL', false)).toBe('STILL');

    const walkMix = computeModeMixWeights('WALKING', 6);
    expect(walkMix.walking).toBe(1);
    expect(walkMix.rail).toBe(0);
    expect(walkMix.subway).toBe(0);

    const subwayMix = computeModeMixWeights('SUBWAY', 55);
    expect(subwayMix.subway).toBe(1);
    expect(subwayMix.road).toBe(0);

    const slowRailCadence = computeCadenceHz('RAIL', 20, 'TRAM');
    const fastRailCadence = computeCadenceHz('RAIL', 110, 'TRAIN');
    expect(fastRailCadence).toBeGreaterThan(slowRailCadence);

    const straightCoast = computeCorneringScrub(1, 0, 50);
    const sharpBrakingTurn = computeCorneringScrub(32, -2.5, 50);
    expect(straightCoast).toBe(0);
    expect(sharpBrakingTurn).toBeGreaterThan(0.5);
    expect(sharpBrakingTurn).toBeLessThanOrEqual(1);
  });

  it('strictly clamps stereo pan values to [-1, +1] and handles headless engine calls safely', () => {
    expect(clampStereoPan(-3.5)).toBe(-1);
    expect(clampStereoPan(4.2)).toBe(1);
    expect(clampStereoPan(0.35)).toBe(0.35);
    expect(clampStereoPan(Number.NaN)).toBe(0);

    expect(computeScreenSpacePan(0, 1000)).toBe(-1);
    expect(computeScreenSpacePan(500, 1000)).toBe(0);
    expect(computeScreenSpacePan(1000, 1000)).toBe(1);
    expect(computeScreenSpacePan(1800, 1000)).toBe(1);
    expect(computeScreenSpacePan(-250, 1000)).toBe(-1);
    expect(computeScreenSpacePan(250, 0)).toBe(0);

    const engine = new SpatialFoleyEngine();
    engine.setSettings({ ...DEFAULT_SOUNDS, spatialFoley: true, foleyIntensity: 80 }, true);
    expect(engine.isFoleyActive()).toBe(true);
    expect(() =>
      engine.updateTelemetry({
        isPlaying: true,
        speedKmh: 62,
        mode: 'TRANSIT',
        activitySubtype: 'SUBWAY',
        isSubway: true,
        force: true,
      })
    ).not.toThrow();
    expect(() => engine.triggerStereoCue('diorama', -0.75)).not.toThrow();
    expect(() => engine.triggerStereoCue('ghost_overtake', 0.9)).not.toThrow();
    expect(engine.getAudioStream()).toBeNull(); // Node has no Web AudioContext
    expect(() => engine.destroy()).not.toThrow();
  });
});

describe('ChronoMap v3.2.0 — Year-in-Motion 60s Montage Curator', () => {
  it('ranks candidates by distance, mode diversity, stops, and Favorites, and sorts Top 12–16 chronologically', () => {
    const days: TripSummary[] = [];
    for (let i = 1; i <= 25; i++) {
      const dd = String(i).padStart(2, '0');
      const month = i <= 12 ? '03' : '08';
      const dateKey = `2026-${month}-${dd}`;
      const dist = i % 2 === 0 ? 18_000 + i * 750 : 4_000 + i * 200;
      const modes: TransportMode[] =
        i % 3 === 0 ? ['WALKING', 'TRANSIT', 'DRIVING'] : ['WALKING'];
      days.push(makeDaySummary(dateKey, dist, modes, i % 5, [`Stop ${i}`]));
    }

    // Mark a modest-distance early day as Favorite so it is guaranteed selection
    const favoriteDate = '2026-03-01';
    const favScore = scoreChapterCandidate(days[0], true);
    const nonFavScore = scoreChapterCandidate(days[0], false);
    expect(favScore).toBeGreaterThan(nonFavScore + 40);

    const plan = curateMontagePlan(
      days,
      { kind: 'YEAR', year: '2026' },
      new Set([favoriteDate])
    );

    expect(plan.chapters.length).toBeGreaterThanOrEqual(12);
    expect(plan.chapters.length).toBeLessThanOrEqual(16);
    expect(plan.totalRuntimeSec).toBe(60);
    expect(plan.finaleDurationSec).toBe(6);
    expect(plan.finaleStartSec).toBe(54);
    expect(plan.chapters.some((c) => c.dateKey === favoriteDate)).toBe(true);

    // Strictly chronological order
    for (let i = 1; i < plan.chapters.length; i++) {
      expect(plan.chapters[i].dateKey >= plan.chapters[i - 1].dateKey).toBe(true);
      expect(plan.chapters[i].startSec).toBeGreaterThan(plan.chapters[i - 1].startSec);
    }

    const available = listAvailableMontageTimeframes(days);
    expect(available.years).toEqual(['2026']);
    expect(available.months).toEqual(['2026-08', '2026-03']);
  });

  it('computes monotonic cumulative rolling odometer math across all 60 seconds', () => {
    const days: TripSummary[] = [
      makeDaySummary('2026-01-14', 12_000, ['WALKING', 'TRANSIT'], 3, ['Old Town']),
      makeDaySummary('2026-04-02', 35_000, ['DRIVING'], 2, ['Karlstejn']),
      makeDaySummary('2026-07-19', 8_000, ['CYCLING'], 4, ['Vltava River']),
      makeDaySummary('2026-10-26', 45_000, ['TRANSIT', 'WALKING'], 5, ['Brno']),
    ];

    const plan = curateMontagePlan(days, { kind: 'YEAR', year: '2026' });
    expect(plan.totalTimeframeDistanceM).toBe(100_000);
    expect(plan.dateRangeLabel).toBe('JAN 14 → OCT 26');

    const samples = [0, 5, 13.5, 27, 40.5, 53.9, 54, 58, 60].map((t) =>
      sampleRollingOdometerMeters(plan, t)
    );
    expect(samples[0]).toBe(0);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
    }
    expect(samples[samples.length - 1]).toBeCloseTo(100_000, 1);
    expect(sampleRollingOdometerMeters(plan, plan.finaleStartSec)).toBeCloseTo(
      100_000,
      1
    );
  });
});

describe('ChronoMap v3.2.0 — 4K Cartographic Print Studio', () => {
  it('frames bounding boxes accurately and handles degenerate single-point routes', () => {
    const bounds = computePosterBoundingBox(
      [
        {
          id: 'r1',
          points: [
            { lat: 50.075, lng: 14.41, mode: 'WALKING' },
            { lat: 50.095, lng: 14.46, mode: 'TRANSIT' },
          ],
        },
      ],
      3 / 4,
      0.12
    );

    expect(bounds.west).toBeLessThan(14.41);
    expect(bounds.east).toBeGreaterThan(14.46);
    expect(bounds.south).toBeLessThan(50.075);
    expect(bounds.north).toBeGreaterThan(50.095);
    const mercAspect =
      (bounds.mercMaxX - bounds.mercMinX) / (bounds.mercMaxY - bounds.mercMinY);
    expect(mercAspect).toBeCloseTo(3 / 4, 2);

    // Single-point route must expand safely without NaN or zero span
    const single = computePosterBoundingBox(
      [{ id: 'r2', points: [{ lat: 50.08, lng: 14.42, mode: 'WALKING' }] }],
      16 / 9
    );
    expect(single.east).toBeGreaterThan(single.west);
    expect(single.north).toBeGreaterThan(single.south);
  });

  it('targets 4K Pro / HD Free dimensions and clamps proportionally to GPU MAX_VIEWPORT_DIMS', () => {
    const pro34 = computeSafePosterDimensions('3:4', true, 4096);
    expect(pro34.width).toBe(2880);
    expect(pro34.height).toBe(3840);
    expect(pro34.tierLabel).toBe('4K');
    expect(pro34.clampedByGpu).toBe(false);

    const pro169 = computeSafePosterDimensions('16:9', true, 4096);
    expect(pro169.width).toBe(3840);
    expect(pro169.height).toBe(2160);
    expect(pro169.clampedByGpu).toBe(false);

    const unlocked34 = computeSafePosterDimensions('3:4', false, 4096);
    expect(unlocked34.width).toBe(2880);
    expect(unlocked34.height).toBe(3840);
    expect(unlocked34.tierLabel).toBe('4K');

    // Constrained Android GPU with MAX_VIEWPORT_DIMS = 2048 clamps cleanly preserving aspect
    const aspects: PosterAspectId[] = ['3:4', '2:3', '1:1', '16:9'];
    for (const aspect of aspects) {
      const clamped = computeSafePosterDimensions(aspect, true, 2048);
      expect(clamped.width).toBeLessThanOrEqual(2048);
      expect(clamped.height).toBeLessThanOrEqual(2048);
      expect(clamped.clampedByGpu).toBe(true);
    }
    const clamped169 = computeSafePosterDimensions('16:9', true, 2048);
    expect(clamped169.width / clamped169.height).toBeCloseTo(16 / 9, 2);
  });

  it('resolves all 4 curated museum print edition palettes cleanly and bumps APP_VERSION to v4.0.0', () => {
    const ids: PosterEditionId[] = [
      'ALABASTER_CLAY',
      'OBSIDIAN_GOLD',
      'BLUEPRINT_CYANOTYPE',
      'NORDIC_EDITORIAL',
    ];
    for (const id of ids) {
      const ed = resolvePosterEdition(id);
      expect(ed.id).toBe(id);
      expect(ed.paperBg).toMatch(/^#/);
      expect(ed.modePalette.WALKING).toBeTruthy();
      expect(ed.modePalette.TRANSIT).toBeTruthy();
    }
    expect(Object.keys(POSTER_EDITIONS)).toHaveLength(4);
    expect(resolvePosterEdition('UNKNOWN_EDITION').id).toBe('OBSIDIAN_GOLD');
    expect(APP_VERSION).toBe('v4.0.0');
  });
});
