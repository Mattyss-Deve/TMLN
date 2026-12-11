import { useEffect, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  AccentThemeId,
  AppSettings,
  CameraMode,
  GraphicsSettings,
  MapStyleId,
} from '../types/timeline';
import {
  detectGraphicsPreset,
  type NamedGraphicsPresetId,
} from './settings';

export type EntitlementStatus = 'trial' | 'subscribed' | 'free' | 'expired';
export type ProPlanId = 'monthly' | 'annual';

export type ProFeatureId =
  | 'satellite_map'
  | 'dynamic_solar'
  | 'clay_maquette'
  | 'lidar_scan'
  | 'cockpit_hud'
  | 'volumetric_mist'
  | 'seasons_engine'
  | 'ultra_graphics'
  | 'drone_camera'
  | 'cinema_mode'
  | 'lifetime_stats'
  | 'render_studio'
  | 'premium_theme'
  | 'watermark_free_postcard'
  | 'transport_crafts_pro'
  | 'stop_dioramas'
  | 'ghost_racing_pro'
  | 'space_time_cube'
  | 'director_keyframes_pro'
  | 'spatial_foley'
  | 'year_in_motion_export'
  | 'print_studio_4k';

export interface PlanOfferInfo {
  readonly basePlanId: ProPlanId;
  readonly formattedPrice: string;
  readonly billingPeriod: string;
  readonly hasFreeTrial: boolean;
}

export interface EntitlementState {
  readonly isPro: boolean;
  readonly status: EntitlementStatus;
  readonly trialDaysRemaining: number;
  readonly expiresAt: number | null;
  readonly signature: string;
  readonly nonce: string;
  readonly isTampered: boolean;
  readonly clockTampered: boolean;
  readonly isNativeBilling: boolean;
  readonly plans: Readonly<Record<ProPlanId, PlanOfferInfo>>;
}

interface NativeEntitlementPayload {
  isPro?: unknown;
  status?: unknown;
  trialDaysRemaining?: unknown;
  expiresAt?: unknown;
  signature?: unknown;
  nonce?: unknown;
  isTampered?: unknown;
  clockTampered?: unknown;
  plans?: {
    monthly?: Partial<PlanOfferInfo>;
    annual?: Partial<PlanOfferInfo>;
  };
}

interface ChronoBillingPluginInterface {
  getEntitlementState(options: { nonce: string }): Promise<NativeEntitlementPayload>;
  purchasePlan(options: {
    basePlanId: ProPlanId;
    nonce: string;
  }): Promise<NativeEntitlementPayload>;
  restorePurchases(options: { nonce: string }): Promise<NativeEntitlementPayload>;
  addListener(
    eventName: 'entitlementChanged',
    listenerFunc: (payload: NativeEntitlementPayload) => void
  ): Promise<PluginListenerHandle>;
}

const ChronoBilling = registerPlugin<ChronoBillingPluginInterface>('ChronoBilling');

const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_DURATION_MS = 7 * DAY_MS;
const WEB_TRIAL_ANCHOR_KEY = 'chronomap_web_trial_anchor_v1';

export const DEFAULT_PLAN_OFFERS: Readonly<Record<ProPlanId, PlanOfferInfo>> =
  Object.freeze({
    annual: Object.freeze({
      basePlanId: 'annual',
      formattedPrice: '$24.99',
      billingPeriod: 'P1Y',
      hasFreeTrial: true,
    }),
    monthly: Object.freeze({
      basePlanId: 'monthly',
      formattedPrice: '$3.99',
      billingPeriod: 'P1M',
      hasFreeTrial: true,
    }),
  });

export const PRO_FEATURE_DESCRIPTIONS: Readonly<
  Record<ProFeatureId, { title: string; subtitle: string }>
> = Object.freeze({
  satellite_map: {
    title: 'Satellite Hybrid Imagery',
    subtitle: 'High-resolution Esri orbital imagery with hybrid street & place labels.',
  },
  dynamic_solar: {
    title: 'Dynamic Solar Day/Night Cycle',
    subtitle: 'Real-time sunrise, golden hour, dusk, and lit-up city nights synced to solar elevation.',
  },
  clay_maquette: {
    title: 'Clay Maquette Architectural Mode',
    subtitle: 'Physical museum warm-alabaster plaster model with deep ground AO shadows and sculpted terrain.',
  },
  lidar_scan: {
    title: 'LiDAR Obsidian Telemetry Scan',
    subtitle: 'Obsidian dark-glass 3D cityscape with cyan topographic relief, roof rims, and live ground sonar.',
  },
  cockpit_hud: {
    title: 'Glass-Cockpit Avionics HUD',
    subtitle: 'Live compass heading tape, altitude, climb rate, lateral cornering G, and terrain cross-section.',
  },
  volumetric_mist: {
    title: 'Volumetric Valley Mist & Cloud Shadows',
    subtitle: 'Drifting organic cloud shadows across 3D terrain plus dawn and autumn morning valley mist.',
  },
  seasons_engine: {
    title: 'Hemisphere-Aware 4-Season 3D Engine',
    subtitle: 'Winter snow roofs, seasonal 3D foliage, stop micro-props, and 60fps weather particles.',
  },
  ultra_graphics: {
    title: 'Ultra Showcase & Post-Processing',
    subtitle: '2.0x Retina DPR, Ground AO shadows, Tilt-Shift diorama vignette, and 150% route bloom.',
  },
  drone_camera: {
    title: 'Drone Chase 56° FPV Camera',
    subtitle: 'Cinematic banking spline drone camera with look-ahead turns and speed breathing.',
  },
  cinema_mode: {
    title: "Director's Cinema Mode",
    subtitle: '2.39:1 widescreen letterbox theatre overlay with gesture play/pause and floating title card.',
  },
  lifetime_stats: {
    title: 'All-Time Heatmap & Lifetime Stats',
    subtitle: 'Spatial corridor density heatmap and multi-year transport distance & dwell analytics.',
  },
  render_studio: {
    title: '60fps Deterministic Render Studio',
    subtitle: 'Export stutter-free 1080p H.264 MP4 / WebM journey videos with custom aspect ratios & HUD.',
  },
  premium_theme: {
    title: 'Bespoke Pro Accent Themes',
    subtitle: 'Unlock Prague Crimson, Emerald Pulse, and Solar Amber instrument palettes.',
  },
  watermark_free_postcard: {
    title: 'Watermark-Free Route Postcards',
    subtitle: 'Export clean 1080×1350 editorial postcards with zero corner branding.',
  },
  transport_crafts_pro: {
    title: '3D Transport Crafts, Subway Portals & Volumetric Night Lights',
    subtitle: 'Swept-wing aircraft contrails, subterranean subway conduit portals, dual volumetric headlights, and brake flares.',
  },
  stop_dioramas: {
    title: '3D Floating Stop Dioramas & Arrival Hero Orbit',
    subtitle: 'Roof-tethered translucent glass landmark cards with offline visit streaks, 1-tap inline naming, and arrival hero orbits.',
  },
  ghost_racing_pro: {
    title: 'Chrono-Ghost Personal Best & Previous Run Duels',
    subtitle: 'Race translucent 3D Ghost Crafts from your fastest personal best or previous recurring corridor run with live split deltas.',
  },
  space_time_cube: {
    title: '3D Space-Time Cube Vertical Time-Extrusion',
    subtitle: 'Architectural WebGL Z-extrusion lifting your day into the sky with elevated mode ribbons, glass dwell monoliths, and sky-beacon.',
  },
  director_keyframes_pro: {
    title: 'DJI-Style Bezier Camera Keyframes & Auto-Director',
    subtitle: 'Unlimited C1-continuous camera spline keyframes, 360° stop orbits, and 1-tap Auto-Director cinema sequences for playback & Render Studio.',
  },
  spatial_foley: {
    title: 'Velocity-Reactive 3D Spatial Foley & Acoustics',
    subtitle: 'Multi-layer aerodynamic slipstream, rail-joint click-clack, subterranean subway tunnel resonance, and 3D stereo-panned diorama & ghost cues.',
  },
  year_in_motion_export: {
    title: 'Watermark-Free Year-in-Motion 60s Montage Export',
    subtitle: 'Export clean 9:16 & 16:9 60-second hyperlapse highlight films with synchronized 3D spatial foley audio and Woven Skyline finale.',
  },
  print_studio_4k: {
    title: '4K Museum Cartographic Print Studio',
    subtitle: 'Render 2880×3840 / 3840×2160 museum-grade generative map prints across 4 curated architectural editions.',
  },
});

export function isProMapStyle(style: MapStyleId): boolean {
  return (
    style === 'SATELLITE' ||
    style === 'DYNAMIC' ||
    style === 'clay' ||
    style === 'lidar'
  );
}

export function isProCameraMode(mode: CameraMode): boolean {
  return mode === 'DRONE';
}

export function isProAccentTheme(theme: AccentThemeId): boolean {
  return theme !== 'CYAN';
}

export function isProGraphicsPreset(preset: NamedGraphicsPresetId): boolean {
  return preset === 'VERY_HIGH';
}

/**
 * Pure engine-level enforcer that downgrades Pro-only settings cleanly to Free
 * equivalents when `isPro === false` (without mutating persisted user choices).
 */
export function sanitizeSettingsForEntitlement(
  settings: AppSettings,
  isPro: boolean
): AppSettings {
  if (isPro) {
    return settings.accentTheme === 'CYAN'
      ? settings
      : { ...settings, accentTheme: 'CYAN' };
  }

  const mapStyle: MapStyleId = isProMapStyle(settings.mapStyle)
    ? 'DAYLIGHT'
    : settings.mapStyle;
  const accentTheme: AccentThemeId = 'CYAN';

  const rawGlow = Math.min(100, Math.max(0, settings.graphics.routeGlowIntensity));
  const pixelRatioCap =
    settings.graphics.pixelRatioCap === 2 ? 1.5 : settings.graphics.pixelRatioCap;

  const sanitizedGraphicValues: Omit<GraphicsSettings, 'preset' | 'frameRate'> = {
    scenery3D: settings.graphics.scenery3D,
    buildingShadows: false,
    waterReflections: settings.graphics.waterReflections,
    cartographic2D: settings.graphics.cartographic2D,
    tiltShiftVignette: false,
    routeGlowIntensity: rawGlow,
    particleDensity: settings.graphics.particleDensity,
    nightIntensity: settings.graphics.nightIntensity,
    pixelRatioCap,
    cockpitHud: false,
    volumetricMist: false,
    mistIntensity: 0,
    transportCrafts3D: settings.graphics.transportCrafts3D,
    stopDioramas3D: false,
    spaceTimeCube: false,
  };

  const detectedPreset = detectGraphicsPreset(sanitizedGraphicValues);
  const preset = detectedPreset === 'VERY_HIGH' ? 'HIGH' : detectedPreset;

  return {
    ...settings,
    mapStyle,
    accentTheme,
    solarSync: false,
    seasonOverride: 'summer',
    seasonalDecorations: false,
    routeGlow: rawGlow > 0,
    graphics: {
      ...sanitizedGraphicValues,
      frameRate: settings.graphics.frameRate,
      preset,
    },
    sounds: {
      ...settings.sounds,
      spatialFoley: false,
    },
  };
}

export function generateSessionNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`;
}

function normalizeStatus(val: unknown): EntitlementStatus {
  if (
    val === 'trial' ||
    val === 'subscribed' ||
    val === 'free' ||
    val === 'expired'
  ) {
    return val;
  }
  return 'free';
}

function normalizePlan(
  basePlanId: ProPlanId,
  raw?: Partial<PlanOfferInfo>
): PlanOfferInfo {
  const fallback = DEFAULT_PLAN_OFFERS[basePlanId];
  return Object.freeze({
    basePlanId,
    formattedPrice:
      typeof raw?.formattedPrice === 'string' && raw.formattedPrice.trim()
        ? raw.formattedPrice.trim()
        : fallback.formattedPrice,
    billingPeriod:
      typeof raw?.billingPeriod === 'string' && raw.billingPeriod.trim()
        ? raw.billingPeriod.trim()
        : fallback.billingPeriod,
    hasFreeTrial:
      typeof raw?.hasFreeTrial === 'boolean'
        ? raw.hasFreeTrial
        : fallback.hasFreeTrial,
  });
}

/**
 * Validates and freezes a signed native entitlement payload returned by
 * `ChronoBillingPlugin`. Rejects unsigned, tampered, or nonce-mismatched payloads.
 */
export function parseAndFreezeNativeEntitlement(
  payload: NativeEntitlementPayload | null | undefined,
  expectedNonce?: string
): EntitlementState {
  const plans = Object.freeze({
    annual: normalizePlan('annual', payload?.plans?.annual),
    monthly: normalizePlan('monthly', payload?.plans?.monthly),
  });

  if (!payload || typeof payload !== 'object') {
    return Object.freeze({
      isPro: false,
      status: 'free',
      trialDaysRemaining: 0,
      expiresAt: null,
      signature: '',
      nonce: expectedNonce ?? '',
      isTampered: true,
      clockTampered: false,
      isNativeBilling: true,
      plans,
    });
  }

  const signature = typeof payload.signature === 'string' ? payload.signature : '';
  const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
  const isTamperedFlag = Boolean(payload.isTampered);
  const clockTampered = Boolean(payload.clockTampered);
  const hasValidSignature = /^[0-9a-f]{64}$/i.test(signature);
  const nonceMatches = !expectedNonce || nonce === expectedNonce;

  if (isTamperedFlag || !hasValidSignature || !nonceMatches) {
    return Object.freeze({
      isPro: false,
      status: 'free',
      trialDaysRemaining: 0,
      expiresAt: null,
      signature: '',
      nonce,
      isTampered: true,
      clockTampered,
      isNativeBilling: true,
      plans,
    });
  }

  const status = normalizeStatus(payload.status);
  const isPro = Boolean(payload.isPro) && (status === 'trial' || status === 'subscribed');
  const trialDaysRemaining =
    status === 'trial' &&
    typeof payload.trialDaysRemaining === 'number' &&
    Number.isFinite(payload.trialDaysRemaining)
      ? Math.max(0, Math.min(7, Math.ceil(payload.trialDaysRemaining)))
      : 0;
  const expiresAt =
    typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt)
      ? payload.expiresAt
      : null;

  return Object.freeze({
    isPro,
    status: isPro ? status : status === 'expired' ? 'expired' : 'free',
    trialDaysRemaining,
    expiresAt,
    signature,
    nonce,
    isTampered: false,
    clockTampered,
    isNativeBilling: true,
    plans,
  });
}

interface WebTrialAnchor {
  firstLaunchMs: number;
  highWaterMs: number;
  invalidated: boolean;
}

function readWebTrialAnchor(nowMs: number): WebTrialAnchor {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { firstLaunchMs: nowMs, highWaterMs: nowMs, invalidated: false };
  }
  try {
    const raw = window.localStorage.getItem(WEB_TRIAL_ANCHOR_KEY);
    if (!raw) {
      const fresh: WebTrialAnchor = {
        firstLaunchMs: nowMs,
        highWaterMs: nowMs,
        invalidated: false,
      };
      window.localStorage.setItem(WEB_TRIAL_ANCHOR_KEY, JSON.stringify(fresh));
      return fresh;
    }
    const parsed = JSON.parse(raw) as Partial<WebTrialAnchor>;
    const firstLaunchMs =
      typeof parsed.firstLaunchMs === 'number' && Number.isFinite(parsed.firstLaunchMs)
        ? parsed.firstLaunchMs
        : nowMs;
    const highWaterMs =
      typeof parsed.highWaterMs === 'number' && Number.isFinite(parsed.highWaterMs)
        ? parsed.highWaterMs
        : firstLaunchMs;
    const rollback = nowMs < highWaterMs - 60_000;
    const next: WebTrialAnchor = {
      firstLaunchMs,
      highWaterMs: Math.max(highWaterMs, nowMs),
      invalidated: Boolean(parsed.invalidated) || rollback,
    };
    window.localStorage.setItem(WEB_TRIAL_ANCHOR_KEY, JSON.stringify(next));
    return next;
  } catch {
    return { firstLaunchMs: nowMs, highWaterMs: nowMs, invalidated: false };
  }
}

/**
 * Evaluates the safe web/dev fallback 7-day reverse trial state (monotonic
 * high-water guard, never trusts any `localStorage.isPro` boolean).
 */
export function buildWebFallbackEntitlement(nowMs = Date.now()): EntitlementState {
  const anchor = readWebTrialAnchor(nowMs);
  const trialEndsAt = anchor.firstLaunchMs + TRIAL_DURATION_MS;
  const remainingMs = trialEndsAt - nowMs;
  const trialActive = !anchor.invalidated && remainingMs > 0;
  const trialDaysRemaining = trialActive
    ? Math.max(1, Math.min(7, Math.ceil(remainingMs / DAY_MS)))
    : 0;

  return Object.freeze({
    isPro: trialActive,
    status: trialActive ? 'trial' : 'expired',
    trialDaysRemaining,
    expiresAt: trialEndsAt,
    signature: 'web-session-fallback',
    nonce: generateSessionNonce(),
    isTampered: false,
    clockTampered: anchor.invalidated,
    isNativeBilling: false,
    plans: DEFAULT_PLAN_OFFERS,
  });
}

// -----------------------------------------------------------------------------
// Centralized Reactive Entitlement Store (`useEntitlements()`)
// -----------------------------------------------------------------------------

type StoreListener = () => void;

const isNativeAndroid =
  typeof Capacitor !== 'undefined' &&
  typeof Capacitor.isNativePlatform === 'function' &&
  Capacitor.isNativePlatform() &&
  Capacitor.getPlatform() === 'android';

let currentEntitlement: EntitlementState = isNativeAndroid
  ? Object.freeze({
      isPro: false,
      status: 'free',
      trialDaysRemaining: 0,
      expiresAt: null,
      signature: '',
      nonce: '',
      isTampered: false,
      clockTampered: false,
      isNativeBilling: true,
      plans: DEFAULT_PLAN_OFFERS,
    })
  : buildWebFallbackEntitlement();

let isStoreHydrated = !isNativeAndroid;
let isPurchaseBusy = false;
let lastBillingError: string | null = null;
let nativeInitStarted = false;
const listeners = new Set<StoreListener>();

function emitStoreChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setEntitlementSnapshot(next: EntitlementState): void {
  currentEntitlement = Object.freeze(next);
  isStoreHydrated = true;
  emitStoreChange();
}

export async function refreshEntitlements(): Promise<EntitlementState> {
  if (!isNativeAndroid) {
    const next = buildWebFallbackEntitlement();
    setEntitlementSnapshot(next);
    return next;
  }

  const nonce = generateSessionNonce();
  try {
    const payload = await ChronoBilling.getEntitlementState({ nonce });
    const parsed = parseAndFreezeNativeEntitlement(payload, nonce);
    setEntitlementSnapshot(parsed);
    return parsed;
  } catch {
    const safeFree = parseAndFreezeNativeEntitlement(null, nonce);
    setEntitlementSnapshot(safeFree);
    return safeFree;
  }
}

export async function purchaseProPlan(
  basePlanId: ProPlanId
): Promise<{ ok: boolean; state: EntitlementState; error?: string }> {
  if (!isNativeAndroid) {
    const msg =
      'Google Play subscriptions are available inside the ChronoMap Android app.';
    lastBillingError = msg;
    emitStoreChange();
    return { ok: false, state: currentEntitlement, error: msg };
  }

  isPurchaseBusy = true;
  lastBillingError = null;
  emitStoreChange();

  const nonce = generateSessionNonce();
  try {
    const payload = await ChronoBilling.purchasePlan({ basePlanId, nonce });
    const parsed = parseAndFreezeNativeEntitlement(payload, nonce);
    setEntitlementSnapshot(parsed);
    return { ok: parsed.isPro, state: parsed };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to complete Google Play purchase.';
    const isCancel = /cancel/i.test(message);
    lastBillingError = isCancel ? null : message;
    return {
      ok: false,
      state: currentEntitlement,
      error: isCancel ? undefined : message,
    };
  } finally {
    isPurchaseBusy = false;
    emitStoreChange();
  }
}

export async function restoreProPurchases(): Promise<{
  ok: boolean;
  restored: boolean;
  state: EntitlementState;
  error?: string;
}> {
  if (!isNativeAndroid) {
    const next = buildWebFallbackEntitlement();
    setEntitlementSnapshot(next);
    return {
      ok: true,
      restored: false,
      state: next,
      error: 'Restore Purchases connects to Google Play inside the Android app.',
    };
  }

  isPurchaseBusy = true;
  lastBillingError = null;
  emitStoreChange();

  const nonce = generateSessionNonce();
  try {
    const payload = await ChronoBilling.restorePurchases({ nonce });
    const parsed = parseAndFreezeNativeEntitlement(payload, nonce);
    setEntitlementSnapshot(parsed);
    return {
      ok: true,
      restored: parsed.status === 'subscribed',
      state: parsed,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to restore purchases.';
    lastBillingError = message;
    return { ok: false, restored: false, state: currentEntitlement, error: message };
  } finally {
    isPurchaseBusy = false;
    emitStoreChange();
  }
}

export function clearBillingError(): void {
  if (lastBillingError !== null) {
    lastBillingError = null;
    emitStoreChange();
  }
}

function ensureNativeBridgeInitialized(): void {
  if (!isNativeAndroid || nativeInitStarted) return;
  nativeInitStarted = true;

  void refreshEntitlements();
  void ChronoBilling.addListener('entitlementChanged', (payload) => {
    const parsed = parseAndFreezeNativeEntitlement(payload);
    setEntitlementSnapshot(parsed);
  }).catch(() => {
    // Ignore listener setup errors on non-native environments
  });
}

export interface UseEntitlementsResult {
  entitlement: EntitlementState;
  isPro: boolean;
  isHydrated: boolean;
  isBusy: boolean;
  billingError: string | null;
  purchasePlan: typeof purchaseProPlan;
  restorePurchases: typeof restoreProPurchases;
  refresh: typeof refreshEntitlements;
  clearError: typeof clearBillingError;
}

export function useEntitlements(): UseEntitlementsResult {
  const [, setTick] = useState(0);

  useEffect(() => {
    ensureNativeBridgeInitialized();
    const onChange = () => setTick((t) => t + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  return {
    entitlement: currentEntitlement,
    isPro: currentEntitlement.isPro,
    isHydrated: isStoreHydrated,
    isBusy: isPurchaseBusy,
    billingError: lastBillingError,
    purchasePlan: purchaseProPlan,
    restorePurchases: restoreProPurchases,
    refresh: refreshEntitlements,
    clearError: clearBillingError,
  };
}
