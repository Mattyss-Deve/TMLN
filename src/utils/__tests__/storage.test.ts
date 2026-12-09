import { describe, expect, it } from 'vitest';
import { createPragueDemoTimelineJson } from '../../data/pragueDemo';
import { getSpeedGradeColor } from '../../engine/animationController';
import { parseTimelineText } from '../../workers/timelineParser';
import {
  APP_VERSION,
  buildGraphicsPreset,
  DEFAULT_GRAPHICS,
  DEFAULT_SETTINGS,
  detectGraphicsPreset,
  GRAPHICS_PRESETS,
} from '../settings';
import {
  getSavedTimelinePresenceFromIndexedDB,
  loadTimelineFromIndexedDB,
  toggleStarredTripId,
} from '../storage';
import {
  createEmptyUserDaysMetadata,
  deleteDayMetadata,
  getDayMetaKey,
  isDayDeleted,
  isDayFavorite,
  resolveDayTitle,
  restoreAllDeletedDaysMetadata,
  setCustomDayTitleMetadata,
  setPlaceNicknameMetadata,
  toggleFavoriteDayMetadata,
  USER_DAYS_STORAGE_KEY,
} from '../userDataStore';

describe('Versioning, Graphics Presets & Starred Discovery Storage', () => {
  it('exports semantic APP_VERSION matching v3.0.0 with fast defaults (smartPacing ON, cockpitHud OFF, spaceTimeCube OFF, Low/Med mist OFF)', () => {
    expect(APP_VERSION).toBe('v3.0.0');
    expect(DEFAULT_SETTINGS.smartPacing).toBe(true);
    expect(DEFAULT_GRAPHICS.cockpitHud).toBe(false);
    expect(DEFAULT_GRAPHICS.spaceTimeCube).toBe(false);
    expect(DEFAULT_GRAPHICS.transportCrafts3D).toBe(true);
    expect(DEFAULT_GRAPHICS.stopDioramas3D).toBe(true);
    expect(GRAPHICS_PRESETS.LOW.values.cockpitHud).toBe(false);
    expect(GRAPHICS_PRESETS.LOW.values.transportCrafts3D).toBe(false);
    expect(GRAPHICS_PRESETS.LOW.values.stopDioramas3D).toBe(false);
    expect(GRAPHICS_PRESETS.MEDIUM.values.cockpitHud).toBe(false);
    expect(GRAPHICS_PRESETS.HIGH.values.cockpitHud).toBe(false);
    expect(GRAPHICS_PRESETS.VERY_HIGH.values.cockpitHud).toBe(false);
    expect(GRAPHICS_PRESETS.LOW.values.volumetricMist).toBe(false);
    expect(GRAPHICS_PRESETS.MEDIUM.values.volumetricMist).toBe(false);
  });

  it('toggles starred trip IDs idempotently and prepends newly starred items', () => {
    const a = toggleStarredTripId([], 'day-2024-10-17');
    expect(a).toEqual(['day-2024-10-17']);

    const b = toggleStarredTripId(a, 'day-2024-10-18');
    expect(b).toEqual(['day-2024-10-18', 'day-2024-10-17']);

    const c = toggleStarredTripId(b, 'day-2024-10-17');
    expect(c).toEqual(['day-2024-10-18']);
  });

  it('gracefully returns null from IndexedDB loaders when IndexedDB is unavailable', async () => {
    const restored = await loadTimelineFromIndexedDB();
    const presence = await getSavedTimelinePresenceFromIndexedDB();
    expect(restored).toBeNull();
    expect(presence).toBeNull();
  });

  it('builds and detects Low, Medium, High, Very High, and Custom Graphics quality presets', () => {
    expect(DEFAULT_GRAPHICS.preset).toBe('HIGH');
    expect(DEFAULT_GRAPHICS.frameRate).toBe(60);
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.LOW.values)).toBe('LOW');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.MEDIUM.values)).toBe('MEDIUM');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.HIGH.values)).toBe('HIGH');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.VERY_HIGH.values)).toBe('VERY_HIGH');

    const custom = {
      ...buildGraphicsPreset('HIGH', 'UNLIMITED'),
      routeGlowIntensity: 125,
    };
    expect(custom.frameRate).toBe('UNLIMITED');
    expect(detectGraphicsPreset(custom)).toBe('CUSTOM');
  });
});

describe('Update-Safe User Days Metadata Store (chronomap_user_days_v1)', () => {
  it('uses version-stable storage key and canonical YYYY-MM-DD keys for days', () => {
    expect(USER_DAYS_STORAGE_KEY).toBe('chronomap_user_days_v1');
    expect(
      getDayMetaKey({
        id: 'day-2025-10-20',
        dateKey: '2025-10-20',
        viewMode: 'DAY',
      })
    ).toBe('2025-10-20');
    expect(
      getDayMetaKey({
        id: 'trip-42',
        dateKey: '2025-10-20',
        viewMode: 'JOURNEY',
      })
    ).toBe('trip-42');
  });

  it('persists favorites, custom titles, soft-deletes, restore-all, and nicknames immutably', () => {
    const dayItem = {
      id: 'day-2025-10-20',
      dateKey: '2025-10-20',
      title: 'Prague Castle → Main Station',
      viewMode: 'DAY' as const,
    };

    let meta = createEmptyUserDaysMetadata();
    expect(isDayFavorite(meta, dayItem)).toBe(false);
    expect(resolveDayTitle(meta, dayItem)).toBe('Prague Castle → Main Station');

    // Toggle favorite on & off
    meta = toggleFavoriteDayMetadata(meta, getDayMetaKey(dayItem), dayItem.id);
    expect(isDayFavorite(meta, dayItem)).toBe(true);

    // Custom title rename + revert on empty string
    meta = setCustomDayTitleMetadata(
      meta,
      getDayMetaKey(dayItem),
      'Golden Hour in Prague'
    );
    expect(resolveDayTitle(meta, dayItem)).toBe('Golden Hour in Prague');

    meta = setCustomDayTitleMetadata(meta, getDayMetaKey(dayItem), '   ');
    expect(resolveDayTitle(meta, dayItem)).toBe('Prague Castle → Main Station');

    // Delete day and restore all deleted days
    meta = deleteDayMetadata(meta, getDayMetaKey(dayItem));
    expect(isDayDeleted(meta, dayItem)).toBe(true);
    expect(meta.deletedDayIds).toEqual(['2025-10-20']);

    meta = restoreAllDeletedDaysMetadata(meta);
    expect(isDayDeleted(meta, dayItem)).toBe(false);
    expect(meta.deletedDayIds).toEqual([]);

    // Place nickname + category persistence
    meta = setPlaceNicknameMetadata(meta, 50.0909, 14.4005, 'Castle Hill', 'landmark');
    expect(meta.placeNicknames['50.0909,14.4005']).toBe('Castle Hill');
    expect(meta.placeCategories?.['50.0909,14.4005']).toBe('landmark');
  });
});

describe('Prague Demo Preview & 2D Swiss Speed-Graded Coloring', () => {
  it('parses the 3-day Prague multi-modal demo with Tram, Subway, Bus, Train, Walk, Cycling, and Car subtypes', () => {
    const parsed = parseTimelineText(createPragueDemoTimelineJson());
    expect(parsed.dayTrips).toHaveLength(3);
    const subtypes = new Set(
      parsed.dayTrips.flatMap((d) =>
        d.segments.filter((s) => s.kind === 'ACTIVITY').map((s) => s.subtype)
      )
    );
    expect(subtypes.has('WALKING')).toBe(true);
    expect(subtypes.has('TRAM')).toBe(true);
    expect(subtypes.has('SUBWAY')).toBe(true);
    expect(subtypes.has('CYCLING')).toBe(true);
    expect(subtypes.has('TRAIN')).toBe(true);
    expect(subtypes.has('BUS')).toBe(true);
    expect(subtypes.has('DRIVING')).toBe(true);
  });

  it('grades 2D velocity smoothly across Swiss cartographic speed bands', () => {
    expect(getSpeedGradeColor(0, 'STILL')).toBe('#64748b');
    expect(getSpeedGradeColor(4.5, 'WALKING')).toBe('#10b981');
    expect(getSpeedGradeColor(16, 'CYCLING')).toBe('#06b6d4');
    expect(getSpeedGradeColor(36, 'TRANSIT')).toBe('#38bdf8');
    expect(getSpeedGradeColor(72, 'DRIVING')).toBe('#f59e0b');
    expect(getSpeedGradeColor(160, 'FLYING')).toBe('#f43f5e');
  });
});
