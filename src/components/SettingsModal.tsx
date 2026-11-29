import { useState } from 'react';
import {
  Check,
  Crown,
  Loader2,
  Monitor,
  RotateCcw,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  AppSettings,
  GraphicsSettings,
  PixelRatioCap,
  SeasonOverride,
  UnitSystem,
} from '../types/timeline';
import {
  isProAccentTheme,
  isProGraphicsPreset,
  sanitizeSettingsForEntitlement,
  type EntitlementState,
  type ProFeatureId,
} from '../utils/entitlements';
import { SEASON_PALETTES } from '../utils/seasons';
import {
  ACCENT_THEMES,
  APP_VERSION,
  buildGraphicsPreset,
  detectGraphicsPreset,
  GRAPHICS_PRESETS,
  type NamedGraphicsPresetId,
} from '../utils/settings';
import { SeasonIcon } from './SeasonBadge';

type SettingsTab = 'GENERAL' | 'GRAPHICS';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  deletedDayCount: number;
  onRestoreDeletedDays: () => void;
  entitlement: EntitlementState;
  isBillingBusy: boolean;
  onOpenPaywall: (feature?: ProFeatureId | null) => void;
  onRestorePurchases: () => void;
}

function ProBadge({ label = 'PRO' }: { label?: string }) {
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-gradient-to-r from-amber-400/20 to-cyan-400/20 border border-amber-400/45 text-[9px] font-mono font-bold text-amber-200 uppercase leading-none shrink-0">
      {label}
    </span>
  );
}

const ACCENT_LIST: AccentThemeId[] = ['CYAN', 'CRIMSON', 'EMERALD', 'AMBER'];
const PRESET_LIST: NamedGraphicsPresetId[] = ['BATTERY', 'BALANCED', 'ULTRA'];
const DPR_OPTIONS: { value: PixelRatioCap; label: string; hint: string }[] = [
  { value: 1, label: '1.0x', hint: 'Power' },
  { value: 1.5, label: '1.5x', hint: 'Balanced' },
  { value: 2, label: '2.0x', hint: 'Retina' },
];

const SEASON_OPTIONS: { id: SeasonOverride; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'spring', label: 'Spring' },
  { id: 'summer', label: 'Summer' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'winter', label: 'Winter' },
];

function InstrumentToggle({
  checked,
  onChange,
  accentPrimary,
  accentBorder,
  ariaLabel,
}: {
  checked: boolean;
  onChange: () => void;
  accentPrimary: string;
  accentBorder: string;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={onChange}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full active:scale-[0.98] transition-colors border"
      style={{
        backgroundColor: checked ? accentPrimary : 'rgba(30, 41, 59, 0.8)',
        borderColor: checked ? accentBorder : 'rgba(255,255,255,0.12)',
      }}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function SettingsModal({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  deletedDayCount,
  onRestoreDeletedDays,
  entitlement,
  isBillingBusy,
  onOpenPaywall,
  onRestorePurchases,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('GENERAL');

  if (!isOpen) return null;

  const isPro = entitlement.isPro;
  const displaySettings = sanitizeSettingsForEntitlement(settings, isPro);
  const activeAccent = ACCENT_THEMES[displaySettings.accentTheme];
  const gfx = displaySettings.graphics;

  const updateGraphics = (patch: Partial<Omit<GraphicsSettings, 'preset'>>) => {
    const merged: Omit<GraphicsSettings, 'preset'> = {
      scenery3D: patch.scenery3D ?? settings.graphics.scenery3D,
      buildingShadows: patch.buildingShadows ?? settings.graphics.buildingShadows,
      cartographic2D: patch.cartographic2D ?? settings.graphics.cartographic2D,
      tiltShiftVignette:
        patch.tiltShiftVignette ?? settings.graphics.tiltShiftVignette,
      routeGlowIntensity:
        patch.routeGlowIntensity ?? settings.graphics.routeGlowIntensity,
      pixelRatioCap: patch.pixelRatioCap ?? settings.graphics.pixelRatioCap,
    };
    const nextGraphics: GraphicsSettings = {
      ...merged,
      preset: detectGraphicsPreset(merged),
    };
    onUpdateSettings({
      graphics: nextGraphics,
      routeGlow: nextGraphics.routeGlowIntensity > 0,
    });
  };

  const applyPreset = (presetId: NamedGraphicsPresetId) => {
    if (!isPro && isProGraphicsPreset(presetId)) {
      onOpenPaywall('ultra_graphics');
      return;
    }
    const nextGraphics = buildGraphicsPreset(presetId);
    onUpdateSettings({
      graphics: nextGraphics,
      routeGlow: nextGraphics.routeGlowIntensity > 0,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="ChronoMap Settings"
    >
      <div
        className="w-full max-w-md rounded-2xl instrument-surface-strong overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sliders
              className="w-4 h-4"
              style={{ color: activeAccent.primary }}
            />
            <h2 className="text-sm font-semibold text-white">Settings</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07] active:scale-[0.98] transition-all"
            aria-label="Close settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Segmented General / Graphics Top Tab Bar */}
        <div className="px-4 pt-3 pb-1">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl instrument-inset">
            <button
              type="button"
              onClick={() => setActiveTab('GENERAL')}
              className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all border"
              style={{
                backgroundColor:
                  activeTab === 'GENERAL' ? activeAccent.softBg : 'transparent',
                borderColor:
                  activeTab === 'GENERAL' ? activeAccent.border : 'transparent',
                color: activeTab === 'GENERAL' ? activeAccent.text : '#94a3b8',
              }}
            >
              <Sliders className="w-3.5 h-3.5" />
              <span>General</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('GRAPHICS')}
              className="flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-semibold transition-all border"
              style={{
                backgroundColor:
                  activeTab === 'GRAPHICS' ? activeAccent.softBg : 'transparent',
                borderColor:
                  activeTab === 'GRAPHICS' ? activeAccent.border : 'transparent',
                color: activeTab === 'GRAPHICS' ? activeAccent.text : '#94a3b8',
              }}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>Graphics</span>
            </button>
          </div>
        </div>

        {/* Tab Panel Body */}
        <div className="p-4 space-y-4 max-h-[68vh] overflow-y-auto obsidian-scroll">
          {activeTab === 'GENERAL' ? (
            <>
              {/* ChronoMap Pro Membership / 7-Day Trial Status Section */}
              <div
                className="p-3 rounded-xl border space-y-2"
                style={{
                  backgroundColor:
                    entitlement.status === 'subscribed'
                      ? 'rgba(16, 185, 129, 0.08)'
                      : entitlement.status === 'trial'
                        ? 'rgba(245, 158, 11, 0.08)'
                        : 'rgba(255, 255, 255, 0.03)',
                  borderColor:
                    entitlement.status === 'subscribed'
                      ? 'rgba(52, 211, 153, 0.32)'
                      : entitlement.status === 'trial'
                        ? 'rgba(251, 191, 36, 0.34)'
                        : 'rgba(255, 255, 255, 0.1)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Crown
                      className={`w-4 h-4 shrink-0 ${
                        entitlement.status === 'subscribed'
                          ? 'text-emerald-300'
                          : 'text-amber-300'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-white">
                          ChronoMap Pro
                        </span>
                        {entitlement.status === 'trial' && (
                          <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-[10px] font-mono font-medium text-amber-200 tabular-nums">
                            Pro Trial: {entitlement.trialDaysRemaining}{' '}
                            {entitlement.trialDaysRemaining === 1 ? 'day' : 'days'} left
                          </span>
                        )}
                        {entitlement.status === 'subscribed' && (
                          <span className="px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-medium text-emerald-200">
                            Active
                          </span>
                        )}
                        {!isPro && (
                          <span className="px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.12] text-[10px] font-mono text-slate-300">
                            Free Tier
                          </span>
                        )}
                      </div>
                      <p className="text-[10.5px] text-slate-400 leading-snug mt-0.5">
                        {entitlement.status === 'subscribed'
                          ? 'Satellite, Dynamic Solar, 4-Season 3D, Render Studio & Stats unlocked.'
                          : entitlement.status === 'trial'
                            ? 'All Pro engines unlocked. Subscribe anytime to keep uninterrupted access.'
                            : 'Unlock Satellite, Dynamic Solar, 4-Season 3D, Cinema, Drone & Render Studio.'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onOpenPaywall(null)}
                    className="flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold active:scale-[0.98] transition-all"
                    style={{
                      backgroundColor: activeAccent.buttonBg,
                      color: activeAccent.buttonText,
                    }}
                  >
                    {entitlement.status === 'subscribed'
                      ? 'Manage Pro'
                      : 'Upgrade to Pro'}
                  </button>
                  <button
                    type="button"
                    disabled={isBillingBusy}
                    onClick={onRestorePurchases}
                    className="inline-flex items-center gap-1.5 py-1.5 px-2.5 rounded-lg instrument-inset hover:bg-white/[0.08] text-xs font-medium text-slate-200 active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    {isBillingBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="w-3.5 h-3.5" />
                    )}
                    <span>Restore</span>
                  </button>
                </div>
              </div>

              {/* Accent Theme */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Accent theme
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ACCENT_LIST.map((themeId) => {
                    const theme = ACCENT_THEMES[themeId];
                    const locked = !isPro && isProAccentTheme(themeId);
                    const isSelected = displaySettings.accentTheme === themeId;
                    return (
                      <button
                        key={themeId}
                        type="button"
                        onClick={() => {
                          if (locked) {
                            onOpenPaywall('premium_theme');
                            return;
                          }
                          onUpdateSettings({ accentTheme: themeId });
                        }}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border text-left active:scale-[0.98] transition-all"
                        style={{
                          backgroundColor: isSelected
                            ? theme.softBg
                            : 'rgba(255,255,255,0.025)',
                          borderColor: isSelected
                            ? theme.border
                            : 'rgba(255,255,255,0.07)',
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3 h-3 rounded-full shrink-0 ring-1 ring-white/25"
                            style={{ backgroundColor: theme.primary }}
                          />
                          <span className="text-xs font-medium text-slate-100 truncate">
                            {theme.name}
                          </span>
                        </div>
                        {locked ? (
                          <ProBadge />
                        ) : (
                          isSelected && (
                            <Check
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: theme.primary }}
                            />
                          )
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Measurement Units */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">Units</div>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg instrument-inset">
                  {(
                    [
                      { id: 'METRIC', label: 'Metric', sub: 'km · km/h' },
                      { id: 'IMPERIAL', label: 'Imperial', sub: 'mi · mph' },
                    ] as { id: UnitSystem; label: string; sub: string }[]
                  ).map((opt) => {
                    const active = settings.units === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ units: opt.id })}
                        className="px-3 py-2 rounded-md text-center active:scale-[0.98] transition-all border"
                        style={{
                          backgroundColor: active
                            ? activeAccent.softBg
                            : 'transparent',
                          borderColor: active
                            ? activeAccent.border
                            : 'transparent',
                          color: active ? activeAccent.text : '#94a3b8',
                        }}
                      >
                        <div className="text-xs font-medium">{opt.label}</div>
                        <div className="text-[10px] opacity-75 font-mono">
                          {opt.sub}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Route Stroke Width */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Route stroke
                </div>
                <div className="p-3 rounded-lg instrument-inset space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Line width</span>
                    <span className="font-mono text-slate-100 tabular-nums">
                      {settings.routeWidth}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={8}
                    step={1}
                    value={settings.routeWidth}
                    onChange={(e) =>
                      onUpdateSettings({ routeWidth: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                    style={{ accentColor: activeAccent.primary }}
                  />
                </div>
              </div>

              {/* Atmosphere & Haptics */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Atmosphere &amp; feel
                </div>
                <div className="p-3 rounded-lg instrument-inset space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-200">
                        Watch-Crown Haptics
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Mechanical wheel &amp; scrubber detents plus stop pulses
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={settings.hapticsEnabled}
                      onChange={() =>
                        onUpdateSettings({
                          hapticsEnabled: !settings.hapticsEnabled,
                        })
                      }
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Watch-Crown Haptics"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-slate-200">
                          Solar Sync
                        </span>
                        {!isPro && <ProBadge />}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Live Sun/Moon horizon arc &amp; solar lighting in Dynamic mode
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={displaySettings.solarSync}
                      onChange={() => {
                        if (!isPro) {
                          onOpenPaywall('dynamic_solar');
                          return;
                        }
                        onUpdateSettings({ solarSync: !settings.solarSync });
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Solar Sync"
                    />
                  </div>
                </div>
              </div>

              {/* Update-Safe Day Management: Restore Deleted Days */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Saved day edits
                </div>
                <div className="p-3 rounded-lg instrument-inset flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-200">
                      Restore Deleted Days
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {deletedDayCount > 0
                        ? `${deletedDayCount} hidden ${
                            deletedDayCount === 1 ? 'entry' : 'entries'
                          } stored safely on-device`
                        : 'No deleted days · Favorites & renames persist across updates'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletedDayCount === 0}
                    onClick={onRestoreDeletedDays}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap active:scale-[0.97] transition-all disabled:opacity-40"
                    style={{
                      backgroundColor:
                        deletedDayCount > 0
                          ? activeAccent.softBg
                          : 'rgba(255,255,255,0.03)',
                      borderColor:
                        deletedDayCount > 0
                          ? activeAccent.border
                          : 'rgba(255,255,255,0.08)',
                      color: deletedDayCount > 0 ? activeAccent.text : '#64748b',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              {/* 1-Tap Quality Presets */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-300">
                    1-Tap Quality Presets
                  </span>
                  {gfx.preset === 'CUSTOM' && (
                    <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-slate-300">
                      Custom
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  {PRESET_LIST.map((presetId) => {
                    const meta = GRAPHICS_PRESETS[presetId];
                    const locked = !isPro && isProGraphicsPreset(presetId);
                    const active = !locked && gfx.preset === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => applyPreset(presetId)}
                        className="p-2.5 rounded-xl border text-left active:scale-[0.97] transition-all flex flex-col justify-between gap-1"
                        style={{
                          backgroundColor: active
                            ? activeAccent.softBg
                            : 'rgba(255,255,255,0.025)',
                          borderColor: active
                            ? activeAccent.border
                            : 'rgba(255,255,255,0.08)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="text-[11px] font-semibold leading-tight"
                            style={{ color: active ? activeAccent.text : '#f1f5f9' }}
                          >
                            {meta.label}
                          </span>
                          {locked ? (
                            <ProBadge />
                          ) : (
                            active && (
                              <Check
                                className="w-3 h-3 shrink-0"
                                style={{ color: activeAccent.primary }}
                              />
                            )
                          )}
                        </div>
                        <span className="text-[10px] text-slate-400 leading-tight">
                          {meta.subtitle}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 4-Season Engine Controls */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-slate-300">
                      Season Atmosphere
                    </span>
                    {!isPro && <ProBadge />}
                  </div>
                  <span className="text-[10px] font-mono text-slate-500">
                    {!isPro
                      ? 'Pro Engine'
                      : settings.seasonOverride === 'auto'
                        ? 'Hemisphere Auto'
                        : `Locked · ${SEASON_PALETTES[settings.seasonOverride].label}`}
                  </span>
                </div>

                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl instrument-inset">
                  {SEASON_OPTIONS.map((opt) => {
                    const active = isPro && settings.seasonOverride === opt.id;
                    const seasonColor =
                      opt.id === 'auto'
                        ? activeAccent.primary
                        : SEASON_PALETTES[opt.id].accentColor;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          if (!isPro) {
                            onOpenPaywall('seasons_engine');
                            return;
                          }
                          onUpdateSettings({ seasonOverride: opt.id });
                        }}
                        className="py-1.5 px-1 rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active
                            ? `${seasonColor}22`
                            : 'transparent',
                          borderColor: active
                            ? `${seasonColor}66`
                            : 'transparent',
                          color: active ? seasonColor : '#94a3b8',
                        }}
                      >
                        {opt.id !== 'auto' ? (
                          <SeasonIcon season={opt.id} className="w-3.5 h-3.5" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="p-3 rounded-xl instrument-inset flex items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-medium text-slate-200">
                        3D Seasonal Scenery &amp; Particles
                      </span>
                      {!isPro && <ProBadge />}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Winter snow roofs, seasonal foliage, 3D props &amp; 60fps weather
                    </div>
                  </div>
                  <InstrumentToggle
                    checked={displaySettings.seasonalDecorations}
                    onChange={() => {
                      if (!isPro) {
                        onOpenPaywall('seasons_engine');
                        return;
                      }
                      onUpdateSettings({
                        seasonalDecorations: !settings.seasonalDecorations,
                      });
                    }}
                    accentPrimary={activeAccent.primary}
                    accentBorder={activeAccent.border}
                    ariaLabel="Toggle 3D Seasonal Scenery and Particles"
                  />
                </div>
              </div>

              {/* Custom Graphics Toggles */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                  <Sparkles
                    className="w-3.5 h-3.5"
                    style={{ color: activeAccent.primary }}
                  />
                  <span>Scenery &amp; Post-Processing</span>
                </div>

                <div className="p-3 rounded-xl instrument-inset space-y-3">
                  {/* 3D Scenery & Night Window Lights */}
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-200">
                        3D Scenery &amp; Night Window Lights
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Park canopy relief, rooftop rim-lights &amp; dusk window shimmer
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={gfx.scenery3D}
                      onChange={() =>
                        updateGraphics({ scenery3D: !gfx.scenery3D })
                      }
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle 3D Scenery and Night Window Lights"
                    />
                  </div>

                  {/* Building Ground Shadows */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-slate-200">
                          Building Ground Shadows
                        </span>
                        {!isPro && <ProBadge />}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Ambient occlusion contact shadows beneath structures
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={gfx.buildingShadows}
                      onChange={() => {
                        if (!isPro) {
                          onOpenPaywall('ultra_graphics');
                          return;
                        }
                        updateGraphics({
                          buildingShadows: !settings.graphics.buildingShadows,
                        });
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Building Ground Shadows"
                    />
                  </div>

                  {/* 2D Cartographic Footprints & Speed Tint */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="text-xs font-medium text-slate-200">
                        2D Cartographic Footprints &amp; Speed Tint
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Swiss architectural footprints, rail casings &amp; speed gradient
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={gfx.cartographic2D}
                      onChange={() =>
                        updateGraphics({
                          cartographic2D: !settings.graphics.cartographic2D,
                        })
                      }
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle 2D Cartographic Footprints and Speed Tint"
                    />
                  </div>

                  {/* Tilt-Shift Diorama Vignette */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-medium text-slate-200">
                          Tilt-Shift Diorama Vignette
                        </span>
                        {!isPro && <ProBadge />}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Soft top &amp; bottom optical lens falloff
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={gfx.tiltShiftVignette}
                      onChange={() => {
                        if (!isPro) {
                          onOpenPaywall('ultra_graphics');
                          return;
                        }
                        updateGraphics({
                          tiltShiftVignette: !settings.graphics.tiltShiftVignette,
                        });
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Tilt-Shift Diorama Vignette"
                    />
                  </div>
                </div>
              </div>

              {/* Route Bloom & Glow Intensity Slider (0% - 150%) */}
              <div className="p-3 rounded-xl instrument-inset space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium text-slate-200">
                      Route Bloom &amp; Glow Intensity
                    </span>
                    {!isPro && <ProBadge label="PRO >100%" />}
                  </div>
                  <span
                    className="font-mono font-semibold tabular-nums"
                    style={{ color: activeAccent.text }}
                  >
                    {gfx.routeGlowIntensity}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={150}
                  step={5}
                  value={gfx.routeGlowIntensity}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    if (!isPro && nextVal > 100) {
                      updateGraphics({ routeGlowIntensity: 100 });
                      onOpenPaywall('ultra_graphics');
                      return;
                    }
                    updateGraphics({
                      routeGlowIntensity: nextVal,
                    });
                  }}
                  className="w-full cursor-pointer"
                  style={{ accentColor: activeAccent.primary }}
                />
                <div className="h-6 rounded-lg bg-[#060911] border border-white/[0.06] flex items-center justify-center px-4 overflow-hidden">
                  <div
                    className="w-full rounded-full transition-all"
                    style={{
                      height: `${Math.max(2, settings.routeWidth * 0.85)}px`,
                      backgroundColor: activeAccent.primary,
                      boxShadow:
                        gfx.routeGlowIntensity > 0
                          ? `0 0 ${Math.round(
                              (gfx.routeGlowIntensity / 100) * 14
                            )}px ${activeAccent.primary}`
                          : 'none',
                    }}
                  />
                </div>
              </div>

              {/* Render Resolution Cap (1.0x / 1.5x / 2.0x DPR) */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-300">
                  Render Resolution Cap (DPR)
                </div>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl instrument-inset">
                  {DPR_OPTIONS.map((opt) => {
                    const locked = !isPro && opt.value === 2;
                    const active = !locked && gfx.pixelRatioCap === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          if (locked) {
                            onOpenPaywall('ultra_graphics');
                            return;
                          }
                          updateGraphics({ pixelRatioCap: opt.value });
                        }}
                        className="py-2 px-2 rounded-lg text-center border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active
                            ? activeAccent.softBg
                            : 'transparent',
                          borderColor: active
                            ? activeAccent.border
                            : 'transparent',
                          color: active ? activeAccent.text : '#94a3b8',
                        }}
                      >
                        <div className="flex items-center justify-center gap-1 text-xs font-mono font-semibold tabular-nums">
                          <span>{opt.label}</span>
                          {locked && <ProBadge />}
                        </div>
                        <div className="text-[10px] opacity-75">{opt.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Subtle Footer with Semantic Version */}
        <div className="px-4 py-2.5 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-slate-500">
          <span>100% client-side · Zero telemetry</span>
          <span className="font-mono tabular-nums text-slate-400">
            ChronoMap {APP_VERSION}
          </span>
        </div>
      </div>
    </div>
  );
}
