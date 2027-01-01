import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatCityVeinsEmptyHint } from '../../components/CityVeinsDock';
import {
  FEATURE_ARTWORK_KEYS,
  FeatureArtwork,
} from '../../components/hub/FeatureArtwork';
import { sanitizeLifetimeStats } from '../../components/StatsModal';
import {
  ARCHIVE_ITEMS,
  CREATE_EXPORT_ITEMS,
  EXPLORE_MAP_ITEMS,
  formatHubTimelineStats,
  getToolSparseDataHint,
  shouldShowActiveModeBanner,
  SPATIAL_MODE_DISPLAY_NAMES,
  STUDIO_HUB_CHAPTERS,
  ToolsMenuSheet,
} from '../../components/ToolsMenuSheet';
import { selectHardwareMimeType } from '../renderEngine';
import {
  formatCompactEraDateRange,
  resolveSplitEras,
} from '../splitWipeEngine';
import { resolveSwarmPresetMeta } from '../timeSwarmEngine';
import type { LifetimeStats, Trip } from '../../types/timeline';
import { hasAccess, UNLOCKED_ENTITLEMENT } from '../../utils/entitlements';
import { APP_VERSION } from '../../utils/settings';
import {
  buildCityVeinsFromTrips,
  clearCityVeinsCache,
} from '../../workers/cityVeinsBuilder';

describe('ChronoMap v5.1.0 — 1. Visual Gallery Studio Hub & Data-Aware Guards', () => {
  it('groups all 9 studio features into 3 clear chapters with plain-English microcopy', () => {
    expect(STUDIO_HUB_CHAPTERS.map((c) => c.title)).toEqual([
      'Explore the Map',
      'Your Archive',
      'Create & Export',
    ]);
    expect(EXPLORE_MAP_ITEMS.map((i) => i.id)).toEqual([
      'EARTH_GLOBE',
      'CITY_VEINS',
      'TIME_SWARM',
      'SPLIT_WIPE',
    ]);
    expect(ARCHIVE_ITEMS.map((i) => i.id)).toEqual(['LIFE_METRO_MAP', 'STATS']);
    expect(CREATE_EXPORT_ITEMS.map((i) => i.id)).toEqual([
      'RENDER_STUDIO',
      'YEAR_IN_MOTION',
      'PRINT_STUDIO',
    ]);

    const allCards = [
      ...EXPLORE_MAP_ITEMS,
      ...ARCHIVE_ITEMS,
      ...CREATE_EXPORT_ITEMS,
    ];
    expect(allCards).toHaveLength(9);
    for (const card of allCards) {
      expect(card.title.length).toBeGreaterThan(4);
      expect(card.subtitle.length).toBeGreaterThan(15);
      expect(FEATURE_ARTWORK_KEYS).toContain(card.artwork);
    }
  });

  it('formats real timeline metadata cleanly and enforces sparse-data guards on 1-day timelines', () => {
    expect(formatHubTimelineStats(616, 14_820_000, 'METRIC')).toBe(
      '616 days · 14,820 km'
    );
    expect(formatHubTimelineStats(1, 4_200, 'METRIC')).toBe('1 day · 4.20 km');
    expect(formatHubTimelineStats(1, 0, 'METRIC')).toBe('1 day');
    expect(formatHubTimelineStats(0, 0, 'METRIC')).toBeNull();
    expect(formatHubTimelineStats(Number.NaN, Number.POSITIVE_INFINITY)).toBeNull();

    // Sparse-data guards (< 2 days)
    const swarmHint1 = getToolSparseDataHint('TIME_SWARM', {
      dayCount: 1,
      hasActiveTrip: true,
    });
    expect(swarmHint1?.badge).toBe('Needs 2+ days');
    expect(
      getToolSparseDataHint('TIME_SWARM', { dayCount: 2, hasActiveTrip: true })
    ).toBeNull();

    const yimHint1 = getToolSparseDataHint('YEAR_IN_MOTION', {
      dayCount: 1,
      hasActiveTrip: true,
    });
    expect(yimHint1?.badge).toBe('Needs 2+ days');
    expect(
      getToolSparseDataHint('YEAR_IN_MOTION', { dayCount: 5, hasActiveTrip: true })
    ).toBeNull();

    const reelHintNoTrip = getToolSparseDataHint('RENDER_STUDIO', {
      dayCount: 5,
      hasActiveTrip: false,
    });
    expect(reelHintNoTrip?.badge).toBe('Select a day');
    expect(
      getToolSparseDataHint('RENDER_STUDIO', { dayCount: 5, hasActiveTrip: true })
    ).toBeNull();
  });

  it('renders active-mode Back to Day banner ONLY when not in single-day playback', () => {
    expect(shouldShowActiveModeBanner('day')).toBe(false);
    for (const mode of ['veins', 'globe', 'swarm', 'split'] as const) {
      expect(shouldShowActiveModeBanner(mode)).toBe(true);
      expect(SPATIAL_MODE_DISPLAY_NAMES[mode].length).toBeGreaterThan(4);
    }

    const dayHtml = renderToStaticMarkup(
      createElement(ToolsMenuSheet, {
        isOpen: true,
        onClose: () => {},
        hasActiveTrip: true,
        pendingPhotoCount: 0,
        isExportingPostcard: false,
        onSelectAction: () => {},
        activeSpatialMode: 'day',
        onExitSpatialMode: () => {},
        dayCount: 42,
        totalDistanceM: 840_000,
        units: 'METRIC',
      })
    );
    expect(dayHtml).toContain('Explore the Map');
    expect(dayHtml).toContain('Your Archive');
    expect(dayHtml).toContain('Create &amp; Export');
    expect(dayHtml).toContain('42 days · 840 km');
    expect(dayHtml).toContain(APP_VERSION);
    expect(dayHtml).not.toContain('Back to Day');

    const veinsHtml = renderToStaticMarkup(
      createElement(ToolsMenuSheet, {
        isOpen: true,
        onClose: () => {},
        hasActiveTrip: true,
        pendingPhotoCount: 0,
        isExportingPostcard: false,
        onSelectAction: () => {},
        activeSpatialMode: 'veins',
        onExitSpatialMode: () => {},
        dayCount: 1,
        totalDistanceM: 5_000,
        units: 'METRIC',
      })
    );
    expect(veinsHtml).toContain('Active:');
    expect(veinsHtml).toContain('City Veins');
    expect(veinsHtml).toContain('Back to Day');
    expect(veinsHtml).toContain('Needs 2+ days');
  });
});

describe('ChronoMap v5.1.0 — 2. Bespoke SVG FeatureArtwork Rendering Integrity', () => {
  it('renders all 9 lightweight SVG miniature previews with valid viewBoxes and zero raw emojis', () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/u;
    expect(FEATURE_ARTWORK_KEYS).toHaveLength(9);

    for (const key of FEATURE_ARTWORK_KEYS) {
      const markup = renderToStaticMarkup(
        createElement(FeatureArtwork, { artwork: key })
      );
      expect(markup).toContain('<svg');
      expect(markup).toContain('viewBox="0 0 180 96"');
      expect(markup).toContain('</svg>');
      expect(emojiRe.test(markup), `Emoji found in artwork ${key}`).toBe(false);
    }
  });
});

describe('ChronoMap v5.1.0 — 3. Mini-App Quality Audit Edge Cases & Build Invariants', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('handles empty filter results cleanly in cityVeinsBuilder and formats calm empty-state hints', () => {
    clearCityVeinsCache();
    const walkOnlyTrip: Trip = {
      id: 'walk-1',
      dateKey: '2026-04-10',
      title: 'Prague Walk',
      startTimeMs: new Date(2026, 3, 10, 9, 0, 0).getTime(),
      endTimeMs: new Date(2026, 3, 10, 9, 25, 0).getTime(),
      durationMs: 25 * 60_000,
      distanceM: 1200,
      modes: ['WALKING'],
      waypoints: [
        {
          lat: 50.081,
          lng: 14.42,
          timestampMs: new Date(2026, 3, 10, 9, 0, 0).getTime(),
          mode: 'WALKING',
          speedKmh: 5,
          bearing: 90,
          cumulativeDistanceM: 0,
        },
        {
          lat: 50.081,
          lng: 14.428,
          timestampMs: new Date(2026, 3, 10, 9, 25, 0).getTime(),
          mode: 'WALKING',
          speedKmh: 5,
          bearing: 90,
          cumulativeDistanceM: 1200,
        },
      ],
      segments: [],
      visits: [],
      bounds: [
        [14.42, 50.081],
        [14.428, 50.081],
      ],
    };

    const driveNet = buildCityVeinsFromTrips([walkOnlyTrip], {
      datasetKey: 'v510-empty-filter',
      timeframe: 'all',
      modeFilter: 'drive',
    });
    expect(driveNet.edgeCount).toBe(0);
    expect(driveNet.edgesGeoJson.features).toHaveLength(0);
    expect(driveNet.pulseCount).toBe(0);
    expect(formatCityVeinsEmptyHint('drive', '2026')).toBe(
      'No driving routes in 2026'
    );
    expect(formatCityVeinsEmptyHint('all', 'all')).toBe(
      'No recorded routes in this timeline'
    );
  });

  it('produces readable Jan–Jun / Jul–Dec era range labels for single-year Split Wipe and accurate Swarm fallback meta', () => {
    const singleYear = [
      { id: 'd1', dateKey: '2026-01-12', distanceM: 10_000 },
      { id: 'd2', dateKey: '2026-06-18', distanceM: 12_000 },
      { id: 'd3', dateKey: '2026-07-04', distanceM: 15_000 },
      { id: 'd4', dateKey: '2026-12-20', distanceM: 18_000 },
    ];
    const eraRes = resolveSplitEras(singleYear);
    expect(eraRes.kind).toBe('halves');
    expect(eraRes.leftEra.label).toBe('First Half');
    expect(eraRes.leftEra.rangeLabel).toBe('Jan–Jun');
    expect(eraRes.rightEra.label).toBe('Second Half');
    expect(eraRes.rightEra.rangeLabel).toBe('Jul–Dec');
    expect(formatCompactEraDateRange(['2026-03-04', '2026-03-19'])).toBe(
      'Mar 4–19'
    );

    // Swarm fallback detection when anchor week has only 1 day
    const meta = resolveSwarmPresetMeta(singleYear, 'd1', 'week');
    expect(meta.usedWeekFallback).toBe(true);
    expect(meta.effectivePreset).toBe('recent5');
  });

  it('resolves MediaRecorder MIME fallbacks cleanly across VP9, VP8, WebM, MP4, and unsupported environments', () => {
    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (m: string) => m === 'video/webm;codecs=vp8',
    });
    expect(selectHardwareMimeType()?.mimeType).toBe('video/webm;codecs=vp8');

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (m: string) => m === 'video/webm',
    });
    expect(selectHardwareMimeType()?.mimeType).toBe('video/webm');

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: (m: string) => m === 'video/mp4',
    });
    expect(selectHardwareMimeType()?.mimeType).toBe('video/mp4');

    vi.stubGlobal('MediaRecorder', {
      isTypeSupported: () => false,
    });
    expect(selectHardwareMimeType()).toEqual({
      mimeType: '',
      extension: 'webm',
      codecLabel: 'WebM',
    });

    vi.stubGlobal('MediaRecorder', undefined);
    expect(selectHardwareMimeType()).toBeNull();
  });

  it('sanitizes StatsModal math cleanly for empty, 1-day, NaN, and Infinity edge cases', () => {
    const emptySafe = sanitizeLifetimeStats(null);
    expect(emptySafe.totalDistanceM).toBe(0);
    expect(emptySafe.totalDays).toBe(0);
    expect(emptySafe.totalMovingMs).toBe(0);
    expect(emptySafe.modeBreakdown).toHaveLength(0);

    const corrupted: LifetimeStats = {
      totalDistanceM: Number.NaN,
      totalTrips: Number.POSITIVE_INFINITY,
      totalDays: -3,
      totalDurationMs: 0,
      totalVisits: 0,
      modeBreakdown: [
        {
          mode: 'WALKING',
          subtype: 'WALKING',
          label: 'Walk',
          distanceM: Number.NaN,
          durationMs: Number.POSITIVE_INFINITY,
          segmentCount: -2,
        },
        {
          mode: 'DRIVING',
          subtype: 'DRIVING',
          label: 'Car',
          distanceM: 12_500,
          durationMs: 1_800_000,
          segmentCount: 1,
        },
      ],
      topLocations: [
        {
          coordKey: 'bad',
          name: 'Corrupt',
          lat: Number.NaN,
          lng: 14.4,
          visitCount: 1,
          totalDwellMs: 60_000,
        },
        {
          coordKey: '50.087,14.421',
          name: 'Old Town',
          lat: 50.087,
          lng: 14.421,
          visitCount: 4,
          totalDwellMs: 7_200_000,
        },
      ],
    };

    const safe = sanitizeLifetimeStats(corrupted);
    expect(safe.totalDistanceM).toBe(0);
    expect(safe.totalTrips).toBe(0);
    expect(safe.totalDays).toBe(0);
    expect(safe.totalMovingMs).toBe(1_800_000);
    expect(safe.modeBreakdown[0].barPercent).toBe(0);
    expect(safe.modeBreakdown[0].safeDistanceM).toBe(0);
    expect(safe.modeBreakdown[1].barPercent).toBe(100);
    expect(safe.topLocations).toHaveLength(1);
    expect(safe.topLocations[0].name).toBe('Old Town');
  });

  it('verifies v5.1.0 / versionCode 35 build & signing invariants and zero new npm dependencies', () => {
    expect(APP_VERSION).toBe('v5.1.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(hasAccess('render_studio')).toBe(true);

    const pkg = JSON.parse(
      readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { version: string; dependencies: Record<string, string> };
    expect(pkg.version).toBe('5.1.0');
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@capacitor/android',
      '@capacitor/core',
      '@capacitor/haptics',
      'lucide-react',
      'maplibre-gl',
      'react',
      'react-dom',
    ]);

    const gradle = readFileSync(
      resolve(process.cwd(), 'android/app/build.gradle'),
      'utf8'
    );
    expect(gradle).toContain('versionCode 35');
    expect(gradle).toContain('versionName "5.1.0"');
    expect(gradle).toContain('chronomap-debug.keystore');
    expect(gradle).toContain('com.android.billingclient:billing:8.3.0');
  });
});
