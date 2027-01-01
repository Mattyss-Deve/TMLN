import { describe, expect, it } from 'vitest';
import {
  buildPerspectiveSettingsPatch,
  CAMERA_MODE_OPTIONS,
  MAP_STYLE_SWATCHES,
  PERSPECTIVE_OPTIONS,
  resolvePerspectiveMode,
} from '../../components/MapVisualsSheet';
import {
  getEnabledToolActions,
  PRIMARY_TOOLS_ITEMS,
} from '../../components/ToolsMenuSheet';
import {
  computeVirtualWindow,
  DAY_ROW_HEIGHT,
  VIRTUAL_OVERSCAN,
} from '../../components/TripSidebar';
import { createDefaultRenderConfig } from '../renderEngine';
import {
  hasAccess,
  sanitizeSettingsForEntitlement,
  UNLOCKED_ENTITLEMENT,
  type ProFeatureId,
} from '../../utils/entitlements';
import { computeSafePosterDimensions } from '../../utils/posterRenderer';
import { APP_VERSION, DEFAULT_SETTINGS } from '../../utils/settings';

describe('ChronoMap v3.4.0 — Unconditional Feature Access & Zero Watermarks', () => {
  it('bumps APP_VERSION to v4.2.0 and unlocks 100% of features without trial lockouts or watermarks', () => {
    expect(APP_VERSION).toBe('v5.2.0');
    expect(UNLOCKED_ENTITLEMENT.isPro).toBe(true);
    expect(UNLOCKED_ENTITLEMENT.canExport4K).toBe(true);
    expect(UNLOCKED_ENTITLEMENT.watermarkRequired).toBe(false);
    expect(UNLOCKED_ENTITLEMENT.maxKeyframes).toBe(Infinity);
    expect(UNLOCKED_ENTITLEMENT.trialDaysRemaining).toBeNull();
    expect(UNLOCKED_ENTITLEMENT.isTrialExpired).toBe(false);

    const allFeatures: ProFeatureId[] = [
      'satellite_map',
      'dynamic_solar',
      'clay_maquette',
      'lidar_scan',
      'cockpit_hud',
      'volumetric_mist',
      'seasons_engine',
      'ultra_graphics',
      'drone_camera',
      'cinema_mode',
      'lifetime_stats',
      'render_studio',
      'watermark_free_postcard',
      'transport_crafts_pro',
      'stop_dioramas',
      'ghost_racing_pro',
      'space_time_cube',
      'director_keyframes_pro',
      'spatial_foley',
      'year_in_motion_export',
      'print_studio_4k',
    ];
    for (const feature of allFeatures) {
      expect(hasAccess(feature)).toBe(true);
    }

    // Watermark-free Render Studio defaults & 4K Print Studio unlocked
    const defaultRender = createDefaultRenderConfig(true);
    expect(defaultRender.overlays.watermark).toBe(false);
    const poster4k = computeSafePosterDimensions('3:4', false, 4096);
    expect(poster4k.width).toBe(2880);
    expect(poster4k.height).toBe(3840);
    expect(poster4k.tierLabel).toBe('4K');
  });
});

describe('ChronoMap v3.4.0 — 120Hz Virtualized Day Feed Window Slicing', () => {
  it('slices 1,500+ days accurately with exact 6-item overscan at top, middle, and bottom', () => {
    const totalDays = 1500;
    const viewportH = DAY_ROW_HEIGHT * 8; // 8 visible rows

    // 1. Top of list (scrollTop = 0)
    const topWin = computeVirtualWindow(
      totalDays,
      0,
      viewportH,
      DAY_ROW_HEIGHT,
      VIRTUAL_OVERSCAN
    );
    expect(topWin.startIndex).toBe(0);
    expect(topWin.endIndex).toBe(8 + VIRTUAL_OVERSCAN);
    expect(topWin.offsetY).toBe(0);
    expect(topWin.totalHeight).toBe(totalDays * DAY_ROW_HEIGHT);

    // 2. Middle of list (scrolled to row 750)
    const midScroll = 750 * DAY_ROW_HEIGHT;
    const midWin = computeVirtualWindow(
      totalDays,
      midScroll,
      viewportH,
      DAY_ROW_HEIGHT,
      VIRTUAL_OVERSCAN
    );
    expect(midWin.startIndex).toBe(750 - VIRTUAL_OVERSCAN);
    expect(midWin.endIndex).toBe(750 + 8 + VIRTUAL_OVERSCAN);
    expect(midWin.offsetY).toBe((750 - VIRTUAL_OVERSCAN) * DAY_ROW_HEIGHT);
    const renderedMidCount = midWin.endIndex - midWin.startIndex + 1;
    expect(renderedMidCount).toBeLessThanOrEqual(8 + VIRTUAL_OVERSCAN * 2 + 1);

    // 3. Bottom of list (clamped cleanly to totalDays - 1)
    const bottomScroll = (totalDays - 5) * DAY_ROW_HEIGHT;
    const botWin = computeVirtualWindow(
      totalDays,
      bottomScroll,
      viewportH,
      DAY_ROW_HEIGHT,
      VIRTUAL_OVERSCAN
    );
    expect(botWin.endIndex).toBe(totalDays - 1);
    expect(botWin.startIndex).toBe(totalDays - 5 - VIRTUAL_OVERSCAN);

    // 4. Edge cases: empty list & negative scroll clamp
    const emptyWin = computeVirtualWindow(0, 120, viewportH);
    expect(emptyWin.startIndex).toBe(0);
    expect(emptyWin.endIndex).toBe(-1);
    expect(emptyWin.totalHeight).toBe(0);

    const negWin = computeVirtualWindow(40, -500, viewportH);
    expect(negWin.startIndex).toBe(0);
    expect(negWin.offsetY).toBe(0);
  });
});

describe('ChronoMap v3.4.0 — MapVisualsSheet & ToolsMenuSheet State Transitions', () => {
  it('maps 3D City, 2D Flat, and Space-Time perspectives cleanly and exposes all 6 map styles', () => {
    expect(MAP_STYLE_SWATCHES.map((s) => s.id)).toEqual([
      'DAYLIGHT',
      'DARK',
      'DYNAMIC',
      'SATELLITE',
      'clay',
      'lidar',
    ]);
    expect(PERSPECTIVE_OPTIONS.map((p) => p.id)).toEqual([
      'CITY_3D',
      'FLAT_2D',
      'SPACE_TIME',
    ]);
    expect(CAMERA_MODE_OPTIONS.map((c) => c.id)).toEqual([
      'CHASE',
      'DRONE',
      'FREE',
      'OVERVIEW',
    ]);

    // Transition FLAT_2D -> CITY_3D -> SPACE_TIME -> FLAT_2D
    let settings = { ...DEFAULT_SETTINGS };
    expect(
      resolvePerspectiveMode(settings.enable3D, settings.graphics.spaceTimeCube)
    ).toBe('FLAT_2D');

    settings = sanitizeSettingsForEntitlement({
      ...settings,
      ...buildPerspectiveSettingsPatch(settings, 'CITY_3D'),
    });
    expect(settings.enable3D).toBe(true);
    expect(settings.graphics.spaceTimeCube).toBe(false);
    expect(
      resolvePerspectiveMode(settings.enable3D, settings.graphics.spaceTimeCube)
    ).toBe('CITY_3D');

    settings = sanitizeSettingsForEntitlement({
      ...settings,
      ...buildPerspectiveSettingsPatch(settings, 'SPACE_TIME'),
    });
    expect(settings.enable3D).toBe(true);
    expect(settings.graphics.spaceTimeCube).toBe(true);
    expect(
      resolvePerspectiveMode(settings.enable3D, settings.graphics.spaceTimeCube)
    ).toBe('SPACE_TIME');

    settings = sanitizeSettingsForEntitlement({
      ...settings,
      ...buildPerspectiveSettingsPatch(settings, 'FLAT_2D'),
    });
    expect(settings.enable3D).toBe(false);
    expect(settings.graphics.spaceTimeCube).toBe(false);
    expect(
      resolvePerspectiveMode(settings.enable3D, settings.graphics.spaceTimeCube)
    ).toBe('FLAT_2D');
  });

  it('exposes clearly labeled ToolsMenuSheet capabilities and gates trip-only actions cleanly', () => {
    expect(PRIMARY_TOOLS_ITEMS.map((i) => i.id)).toEqual([
      'EARTH_GLOBE',
      'CITY_VEINS',
      'TIME_SWARM',
      'SPLIT_WIPE',
      'LIFE_METRO_MAP',
      'RENDER_STUDIO',
      'YEAR_IN_MOTION',
      'PRINT_STUDIO',
      'STATS',
      'SETTINGS',
    ]);
    for (const item of PRIMARY_TOOLS_ITEMS) {
      expect(item.title.length).toBeGreaterThan(3);
      expect(item.subtitle.length).toBeGreaterThan(10);
    }

    const withTrip = getEnabledToolActions(true);
    expect(withTrip).toContain('EARTH_GLOBE');
    expect(withTrip).toContain('CITY_VEINS');
    expect(withTrip).toContain('TIME_SWARM');
    expect(withTrip).toContain('SPLIT_WIPE');
    expect(withTrip).toContain('LIFE_METRO_MAP');
    expect(withTrip).toContain('RENDER_STUDIO');
    expect(withTrip).toHaveLength(10);

    const withoutTrip = getEnabledToolActions(false);
    expect(withoutTrip).not.toContain('RENDER_STUDIO');
    expect(withoutTrip).toEqual([
      'EARTH_GLOBE',
      'CITY_VEINS',
      'TIME_SWARM',
      'SPLIT_WIPE',
      'LIFE_METRO_MAP',
      'YEAR_IN_MOTION',
      'PRINT_STUDIO',
      'STATS',
      'SETTINGS',
    ]);
  });
});
