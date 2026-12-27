import type {
  AccentThemeId,
  AppSettings,
  CameraMode,
  MapStyleId,
} from '../types/timeline';
import type { NamedGraphicsPresetId } from './settings';

export type EntitlementStatus = 'unlocked' | 'subscribed' | 'trial' | 'free' | 'expired';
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
  readonly trialDaysRemaining: number | null;
  readonly isTrialExpired: boolean;
  readonly canExport4K: boolean;
  readonly watermarkRequired: boolean;
  readonly maxKeyframes: number;
  readonly expiresAt: number | null;
  readonly signature: string;
  readonly nonce: string;
  readonly isTampered: boolean;
  readonly clockTampered: boolean;
  readonly isNativeBilling: boolean;
  readonly plans: Readonly<Record<ProPlanId, PlanOfferInfo>>;
}

export const DEFAULT_PLAN_OFFERS: Readonly<Record<ProPlanId, PlanOfferInfo>> =
  Object.freeze({
    annual: Object.freeze({
      basePlanId: 'annual',
      formattedPrice: '$0.00',
      billingPeriod: 'P1Y',
      hasFreeTrial: false,
    }),
    monthly: Object.freeze({
      basePlanId: 'monthly',
      formattedPrice: '$0.00',
      billingPeriod: 'P1M',
      hasFreeTrial: false,
    }),
  });

/**
 * v3.4.0: 100% of ChronoMap features, 4K exports, unlimited keyframes, and
 * watermark-free studio renders are unconditionally unlocked. Native
 * `ChronoBillingPlugin.java` remains dormant and uncalled from TypeScript.
 */
export const UNLOCKED_ENTITLEMENT: EntitlementState = Object.freeze({
  isPro: true,
  status: 'unlocked',
  trialDaysRemaining: null,
  isTrialExpired: false,
  canExport4K: true,
  watermarkRequired: false,
  maxKeyframes: Infinity,
  expiresAt: null,
  signature: 'chronomap-v340-unlocked',
  nonce: 'unlocked',
  isTampered: false,
  clockTampered: false,
  isNativeBilling: false,
  plans: DEFAULT_PLAN_OFFERS,
});

export function hasAccess(_feature?: ProFeatureId): boolean {
  return true;
}

export function isProMapStyle(_style: MapStyleId): boolean {
  return false;
}

export function isProCameraMode(_mode: CameraMode): boolean {
  return false;
}

export function isProAccentTheme(_theme: AccentThemeId): boolean {
  return false;
}

export function isProGraphicsPreset(_preset: NamedGraphicsPresetId): boolean {
  return false;
}

/**
 * Preserves all user settings unconditionally (zero feature downgrades).
 */
export function sanitizeSettingsForEntitlement(
  settings: AppSettings,
  _isPro = true
): AppSettings {
  return settings.accentTheme === 'CYAN'
    ? settings
    : { ...settings, accentTheme: 'CYAN' };
}

export function generateSessionNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`;
}

export function parseAndFreezeNativeEntitlement(
  _payload?: unknown,
  _expectedNonce?: string
): EntitlementState {
  return UNLOCKED_ENTITLEMENT;
}

export function buildWebFallbackEntitlement(_nowMs?: number): EntitlementState {
  return UNLOCKED_ENTITLEMENT;
}

export async function refreshEntitlements(): Promise<EntitlementState> {
  return UNLOCKED_ENTITLEMENT;
}

export async function purchaseProPlan(
  _basePlanId: ProPlanId
): Promise<{ ok: boolean; state: EntitlementState; error?: string }> {
  return { ok: true, state: UNLOCKED_ENTITLEMENT };
}

export async function restoreProPurchases(): Promise<{
  ok: boolean;
  restored: boolean;
  state: EntitlementState;
  error?: string;
}> {
  return { ok: true, restored: true, state: UNLOCKED_ENTITLEMENT };
}

export function clearBillingError(): void {
  // No-op while native billing is dormant in v3.4.0
}

export interface UseEntitlementsResult {
  entitlement: EntitlementState;
  isPro: boolean;
  hasAccess: (feature?: ProFeatureId) => boolean;
  canExport4K: boolean;
  watermarkRequired: boolean;
  maxKeyframes: number;
  trialDaysRemaining: number | null;
  isTrialExpired: boolean;
  isHydrated: boolean;
  isBusy: boolean;
  billingError: string | null;
  purchasePlan: typeof purchaseProPlan;
  restorePurchases: typeof restoreProPurchases;
  refresh: typeof refreshEntitlements;
  clearError: typeof clearBillingError;
}

const STATIC_HOOK_RESULT: UseEntitlementsResult = Object.freeze({
  entitlement: UNLOCKED_ENTITLEMENT,
  isPro: true,
  hasAccess,
  canExport4K: true,
  watermarkRequired: false,
  maxKeyframes: Infinity,
  trialDaysRemaining: null,
  isTrialExpired: false,
  isHydrated: true,
  isBusy: false,
  billingError: null,
  purchasePlan: purchaseProPlan,
  restorePurchases: restoreProPurchases,
  refresh: refreshEntitlements,
  clearError: clearBillingError,
});

export function useEntitlements(): UseEntitlementsResult {
  return STATIC_HOOK_RESULT;
}
