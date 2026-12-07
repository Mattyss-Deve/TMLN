import { describe, expect, it } from 'vitest';
import {
  createDefaultRenderConfig,
  runDeterministicRender,
} from '../../engine/renderEngine';
import type { AppSettings, MapCanvasRenderHandle, Trip } from '../../types/timeline';
import {
  buildWebFallbackEntitlement,
  isProAccentTheme,
  isProCameraMode,
  isProGraphicsPreset,
  isProMapStyle,
  parseAndFreezeNativeEntitlement,
  sanitizeSettingsForEntitlement,
} from '../entitlements';
import { buildGraphicsPreset, DEFAULT_SETTINGS } from '../settings';
import {
  computeSolarAtmosphere,
  computeSolarState,
  resolveEffectiveMapStyle,
} from '../solar';

const VALID_HEX_SIG = 'a'.repeat(64);

describe('Signed Native Entitlement Bridge & Anti-Tamper Validation', () => {
  it('accepts and Object.freezes a valid signed 7-day reverse trial payload', () => {
    const nonce = 'nonce-abc123';
    const state = parseAndFreezeNativeEntitlement(
      {
        isPro: true,
        status: 'trial',
        trialDaysRemaining: 6,
        expiresAt: Date.now() + 6 * 86_400_000,
        signature: VALID_HEX_SIG,
        nonce,
        isTampered: false,
        clockTampered: false,
        plans: {
          annual: {
            basePlanId: 'annual',
            formattedPrice: '€22.99',
            billingPeriod: 'P1Y',
            hasFreeTrial: true,
          },
          monthly: {
            basePlanId: 'monthly',
            formattedPrice: '€3.49',
            billingPeriod: 'P1M',
            hasFreeTrial: true,
          },
        },
      },
      nonce
    );

    expect(state.isPro).toBe(true);
    expect(state.status).toBe('trial');
    expect(state.trialDaysRemaining).toBe(6);
    expect(state.isTampered).toBe(false);
    expect(state.plans.annual.formattedPrice).toBe('€22.99');
    expect(Object.isFrozen(state)).toBe(true);
    expect(Object.isFrozen(state.plans)).toBe(true);
  });

  it('rejects tampered APK flags, invalid signatures, and mismatched nonces', () => {
    // 1. APK signature tamper flag
    const tampered = parseAndFreezeNativeEntitlement(
      {
        isPro: true,
        status: 'subscribed',
        trialDaysRemaining: 0,
        expiresAt: Date.now() + 86_400_000,
        signature: VALID_HEX_SIG,
        nonce: 'n1',
        isTampered: true,
      },
      'n1'
    );
    expect(tampered.isPro).toBe(false);
    expect(tampered.status).toBe('free');
    expect(tampered.isTampered).toBe(true);

    // 2. Forged/missing HMAC signature
    const unsigned = parseAndFreezeNativeEntitlement(
      {
        isPro: true,
        status: 'subscribed',
        signature: 'forged',
        nonce: 'n2',
        isTampered: false,
      },
      'n2'
    );
    expect(unsigned.isPro).toBe(false);
    expect(unsigned.isTampered).toBe(true);

    // 3. Replay / nonce mismatch
    const replay = parseAndFreezeNativeEntitlement(
      {
        isPro: true,
        status: 'subscribed',
        signature: VALID_HEX_SIG,
        nonce: 'stale-nonce',
        isTampered: false,
      },
      'fresh-nonce'
    );
    expect(replay.isPro).toBe(false);
    expect(replay.isTampered).toBe(true);
  });

  it('provides a frozen 7-day reverse trial fallback on non-native web', () => {
    const state = buildWebFallbackEntitlement(Date.UTC(2026, 0, 1, 12, 0, 0));
    expect(state.isPro).toBe(true);
    expect(state.status).toBe('trial');
    expect(state.trialDaysRemaining).toBe(7);
    expect(state.isNativeBilling).toBe(false);
    expect(Object.isFrozen(state)).toBe(true);
  });
});

describe('Engine-Level Free vs. Pro Feature Enforcement', () => {
  it('classifies Free vs. Pro styles, camera modes, themes, and presets accurately', () => {
    expect(isProMapStyle('DARK')).toBe(false);
    expect(isProMapStyle('DAYLIGHT')).toBe(false);
    expect(isProMapStyle('SATELLITE')).toBe(true);
    expect(isProMapStyle('DYNAMIC')).toBe(true);
    expect(isProMapStyle('clay')).toBe(true);
    expect(isProMapStyle('lidar')).toBe(true);

    expect(isProCameraMode('CHASE')).toBe(false);
    expect(isProCameraMode('OVERVIEW')).toBe(false);
    expect(isProCameraMode('FREE')).toBe(false);
    expect(isProCameraMode('DRONE')).toBe(true);

    expect(isProAccentTheme('CYAN')).toBe(false);
    expect(isProAccentTheme('CRIMSON')).toBe(true);
    expect(isProAccentTheme('EMERALD')).toBe(true);
    expect(isProAccentTheme('AMBER')).toBe(true);

    expect(isProGraphicsPreset('LOW')).toBe(false);
    expect(isProGraphicsPreset('MEDIUM')).toBe(false);
    expect(isProGraphicsPreset('HIGH')).toBe(false);
    expect(isProGraphicsPreset('VERY_HIGH')).toBe(true);
  });

  it('sanitizes Pro settings down to Free equivalents when isPro === false', () => {
    const proSettings: AppSettings = {
      ...DEFAULT_SETTINGS,
      mapStyle: 'DYNAMIC',
      accentTheme: 'CYAN',
      solarSync: true,
      seasonOverride: 'winter',
      seasonalDecorations: true,
      graphics: buildGraphicsPreset('VERY_HIGH', 'UNLIMITED'),
    };

    const freeEnforced = sanitizeSettingsForEntitlement(proSettings, false);
    expect(freeEnforced.mapStyle).toBe('DAYLIGHT');
    expect(freeEnforced.accentTheme).toBe('CYAN');
    expect(freeEnforced.solarSync).toBe(false);
    expect(freeEnforced.seasonalDecorations).toBe(false);
    expect(freeEnforced.graphics.buildingShadows).toBe(false);
    expect(freeEnforced.graphics.tiltShiftVignette).toBe(false);
    expect(freeEnforced.graphics.cockpitHud).toBe(false);
    expect(freeEnforced.graphics.volumetricMist).toBe(false);
    expect(freeEnforced.graphics.mistIntensity).toBe(0);
    expect(freeEnforced.graphics.routeGlowIntensity).toBe(100);
    expect(freeEnforced.graphics.pixelRatioCap).toBe(1.5);
    expect(freeEnforced.graphics.frameRate).toBe('UNLIMITED');
    expect(freeEnforced.graphics.preset).not.toBe('VERY_HIGH');

    // Pro users retain full settings untouched
    const proRetained = sanitizeSettingsForEntitlement(proSettings, true);
    expect(proRetained).toBe(proSettings);
  });

  it('falls back Dynamic/Satellite solar atmosphere to static Daylight when isPro === false', () => {
    expect(resolveEffectiveMapStyle('SATELLITE', false)).toBe('DAYLIGHT');
    expect(resolveEffectiveMapStyle('DYNAMIC', false)).toBe('DAYLIGHT');
    expect(resolveEffectiveMapStyle('clay', false)).toBe('DAYLIGHT');
    expect(resolveEffectiveMapStyle('lidar', false)).toBe('DAYLIGHT');
    expect(resolveEffectiveMapStyle('clay', true)).toBe('clay');
    expect(resolveEffectiveMapStyle('lidar', true)).toBe('lidar');
    expect(resolveEffectiveMapStyle('DARK', false)).toBe('DARK');
    expect(resolveEffectiveMapStyle('DYNAMIC', true)).toBe('DYNAMIC');

    // Midnight in Prague
    const midnightSolar = computeSolarState(
      50.09,
      14.4,
      Date.UTC(2025, 9, 20, 23, 0, 0)
    );
    const proAtmo = computeSolarAtmosphere(midnightSolar, 'DYNAMIC', true);
    expect(proAtmo.darkness).toBeGreaterThan(0.8);
    expect(proAtmo.veil.opacity).toBeGreaterThan(0.7);

    const freeAtmo = computeSolarAtmosphere(midnightSolar, 'DYNAMIC', false);
    expect(freeAtmo.darkness).toBe(0);
    expect(freeAtmo.veil.opacity).toBe(0);
    expect(freeAtmo.fog['star-intensity']).toBe(0);
  });

  it('blocks Render Studio deterministic export inside the engine when isPro === false', async () => {
    const dummyTrip = {
      id: 'day-1',
      dateKey: '2025-10-20',
      title: 'Test',
      startTimeMs: 0,
      endTimeMs: 60_000,
      durationMs: 60_000,
      distanceM: 500,
      modes: ['WALKING'],
      bounds: [
        [14.4, 50.08],
        [14.41, 50.09],
      ],
      waypoints: [],
      segments: [],
      visits: [],
    } as unknown as Trip;

    await expect(
      runDeterministicRender({
        trip: dummyTrip,
        config: createDefaultRenderConfig(false),
        renderHandle: {} as MapCanvasRenderHandle,
        currentMapStyle: 'DARK',
        initialProgress: 0,
        units: 'METRIC',
        accentTheme: 'CYAN',
        solarSync: false,
        isPro: false,
        signal: new AbortController().signal,
        onDiagnostics: () => {},
      })
    ).rejects.toThrow(/ChronoMap Pro/i);
  });
});
