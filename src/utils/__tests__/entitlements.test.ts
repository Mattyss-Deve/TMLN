import { describe, expect, it } from 'vitest';
import { createDefaultRenderConfig } from '../../engine/renderEngine';
import type { AppSettings } from '../../types/timeline';
import {
  buildWebFallbackEntitlement,
  hasAccess,
  isProAccentTheme,
  isProCameraMode,
  isProGraphicsPreset,
  isProMapStyle,
  parseAndFreezeNativeEntitlement,
  sanitizeSettingsForEntitlement,
  UNLOCKED_ENTITLEMENT,
  type ProFeatureId,
} from '../entitlements';
import { buildGraphicsPreset, DEFAULT_SETTINGS } from '../settings';
import {
  computeSolarAtmosphere,
  computeSolarState,
  resolveEffectiveMapStyle,
} from '../solar';

describe('v3.4.0 Unconditional Full-Feature Entitlements (Zero Paywall / Zero Watermarks)', () => {
  it('returns frozen unconditionally unlocked entitlement state with zero trial lockouts', () => {
    const state = UNLOCKED_ENTITLEMENT;
    expect(state.isPro).toBe(true);
    expect(state.canExport4K).toBe(true);
    expect(state.watermarkRequired).toBe(false);
    expect(state.maxKeyframes).toBe(Infinity);
    expect(state.trialDaysRemaining).toBeNull();
    expect(state.isTrialExpired).toBe(false);
    expect(Object.isFrozen(state)).toBe(true);

    // Native & web fallback resolvers both return the unlocked frozen snapshot
    expect(parseAndFreezeNativeEntitlement(null, 'any').isPro).toBe(true);
    expect(buildWebFallbackEntitlement(Date.UTC(2026, 0, 1)).isPro).toBe(true);
    expect(buildWebFallbackEntitlement().trialDaysRemaining).toBeNull();
    expect(buildWebFallbackEntitlement().isTrialExpired).toBe(false);
  });

  it('unlocks every feature ID, map style, camera mode, graphics preset, and watermark-free render config', () => {
    const features: ProFeatureId[] = [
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
    for (const f of features) {
      expect(hasAccess(f)).toBe(true);
    }

    expect(isProMapStyle('DARK')).toBe(false);
    expect(isProMapStyle('DAYLIGHT')).toBe(false);
    expect(isProMapStyle('SATELLITE')).toBe(false);
    expect(isProMapStyle('DYNAMIC')).toBe(false);
    expect(isProMapStyle('clay')).toBe(false);
    expect(isProMapStyle('lidar')).toBe(false);
    expect(isProCameraMode('DRONE')).toBe(false);
    expect(isProAccentTheme('CYAN')).toBe(false);
    expect(isProGraphicsPreset('VERY_HIGH')).toBe(false);

    expect(createDefaultRenderConfig(true).overlays.watermark).toBe(false);
  });

  it('preserves all settings and solar map styles without downgrading', () => {
    const richSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      mapStyle: 'DYNAMIC',
      accentTheme: 'CYAN',
      solarSync: true,
      seasonOverride: 'winter',
      seasonalDecorations: true,
      graphics: {
        ...buildGraphicsPreset('VERY_HIGH', 'UNLIMITED'),
        cockpitHud: true,
        spaceTimeCube: true,
      },
    };

    const retained = sanitizeSettingsForEntitlement(richSettings, false);
    expect(retained).toBe(richSettings);
    expect(retained.mapStyle).toBe('DYNAMIC');
    expect(retained.graphics.preset).toBe('VERY_HIGH');
    expect(retained.graphics.spaceTimeCube).toBe(true);
    expect(retained.graphics.cockpitHud).toBe(true);

    expect(resolveEffectiveMapStyle('SATELLITE', false)).toBe('SATELLITE');
    expect(resolveEffectiveMapStyle('DYNAMIC', false)).toBe('DYNAMIC');
    expect(resolveEffectiveMapStyle('clay', false)).toBe('clay');
    expect(resolveEffectiveMapStyle('lidar', false)).toBe('lidar');

    const midnightSolar = computeSolarState(
      50.09,
      14.4,
      Date.UTC(2025, 9, 20, 23, 0, 0)
    );
    const atmo = computeSolarAtmosphere(midnightSolar, 'DYNAMIC', false);
    expect(atmo.darkness).toBeGreaterThan(0.8);
    expect(atmo.veil.opacity).toBeGreaterThan(0.7);
  });
});
