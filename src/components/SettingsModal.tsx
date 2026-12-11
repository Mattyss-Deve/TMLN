import { useState } from 'react';
import {
  Cpu,
  Crown,
  Download,
  Eye,
  HardDrive,
  Loader2,
  Monitor,
  RotateCcw,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  FrameRateCap,
  GraphicsQualityId,
  GraphicsSettings,
  SeasonOverride,
  SoundSettings,
  UnitSystem,
} from '../types/timeline';
import {
  isProGraphicsPreset,
  sanitizeSettingsForEntitlement,
  type EntitlementState,
  type ProFeatureId,
} from '../utils/entitlements';
import { formatBytes } from '../utils/format';
import type { StoredTimelineFormat } from '../utils/storage';
import { triggerCrownTick } from '../utils/haptics';
import { SEASON_PALETTES } from '../utils/seasons';
import {
  ACCENT_THEMES,
  APP_VERSION,
  buildGraphicsPreset,
  detectGraphicsPreset,
  GRAPHICS_PRESETS,
} from '../utils/settings';
import {
  playArrivalChime,
  playScrubberTick,
  playUiFeedback,
  unlockAudioContext,
} from '../utils/soundEngine';
import { SeasonIcon } from './SeasonBadge';
import {
  SettingPreviewModal,
  type SettingPreviewId,
} from './SettingPreviewModal';

type SettingsTab = 'GENERAL' | 'GRAPHICS' | 'SOUNDS';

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
  savedFileName?: string | null;
  savedFormat?: StoredTimelineFormat | null;
  savedFileSizeBytes?: number | null;
  hasCompiledArchiveReady?: boolean;
  isExportingArchive?: boolean;
  onOpenOptimizerStudio?: () => void;
  onUpgradeCachedTimeline?: () => void;
  onExportChronoMapArchive?: () => void;
}

const QUALITY_LIST: GraphicsQualityId[] = ['LOW', 'MEDIUM', 'HIGH', 'VERY_HIGH'];

const FPS_OPTIONS: { value: FrameRateCap; label: string }[] = [
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
  { value: 'UNLIMITED', label: 'Unlimited' },
];

const SEASON_OPTIONS: { id: SeasonOverride; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'spring', label: 'Spring' },
  { id: 'summer', label: 'Summer' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'winter', label: 'Winter' },
];

function ProBadge({ label = 'PRO' }: { label?: string }) {
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-gradient-to-r from-amber-400/20 to-cyan-400/20 border border-amber-400/45 text-[9px] font-mono font-bold text-amber-200 uppercase leading-none shrink-0">
      {label}
    </span>
  );
}

function PreviewChip({
  onPreview,
  label,
}: {
  onPreview: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onPreview();
      }}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-400/30 text-[10px] font-medium text-cyan-200 active:scale-[0.96] transition-all shrink-0"
      title={`Preview ${label}`}
      aria-label={`Preview ${label}`}
    >
      <Eye className="w-2.5 h-2.5" />
      <span>Preview</span>
    </button>
  );
}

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
  savedFileName,
  savedFormat,
  savedFileSizeBytes,
  hasCompiledArchiveReady = false,
  isExportingArchive = false,
  onOpenOptimizerStudio,
  onUpgradeCachedTimeline,
  onExportChronoMapArchive,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('GENERAL');
  const [activePreviewId, setActivePreviewId] =
    useState<SettingPreviewId | null>(null);

  if (!isOpen) return null;

  const isPro = entitlement.isPro;
  const displaySettings = sanitizeSettingsForEntitlement(settings, isPro);
  const activeAccent = ACCENT_THEMES.CYAN;
  const gfx = displaySettings.graphics;
  const snd = settings.sounds;

  const updateGraphics = (
    patch: Partial<Omit<GraphicsSettings, 'preset'>>
  ) => {
    const mergedValues: Omit<GraphicsSettings, 'preset' | 'frameRate'> = {
      scenery3D: patch.scenery3D ?? settings.graphics.scenery3D,
      buildingShadows: patch.buildingShadows ?? settings.graphics.buildingShadows,
      waterReflections:
        patch.waterReflections ?? settings.graphics.waterReflections,
      cartographic2D: patch.cartographic2D ?? settings.graphics.cartographic2D,
      tiltShiftVignette:
        patch.tiltShiftVignette ?? settings.graphics.tiltShiftVignette,
      routeGlowIntensity:
        patch.routeGlowIntensity ?? settings.graphics.routeGlowIntensity,
      particleDensity: patch.particleDensity ?? settings.graphics.particleDensity,
      nightIntensity: patch.nightIntensity ?? settings.graphics.nightIntensity,
      pixelRatioCap: patch.pixelRatioCap ?? settings.graphics.pixelRatioCap,
      cockpitHud: patch.cockpitHud ?? settings.graphics.cockpitHud,
      volumetricMist: patch.volumetricMist ?? settings.graphics.volumetricMist,
      mistIntensity: patch.mistIntensity ?? settings.graphics.mistIntensity,
      transportCrafts3D:
        patch.transportCrafts3D ?? settings.graphics.transportCrafts3D,
      stopDioramas3D:
        patch.stopDioramas3D ?? settings.graphics.stopDioramas3D,
      spaceTimeCube:
        patch.spaceTimeCube ?? settings.graphics.spaceTimeCube,
    };
    const nextFrameRate = patch.frameRate ?? settings.graphics.frameRate;
    const nextGraphics: GraphicsSettings = {
      ...mergedValues,
      frameRate: nextFrameRate,
      preset: detectGraphicsPreset(mergedValues),
    };
    onUpdateSettings({
      graphics: nextGraphics,
      routeGlow: nextGraphics.routeGlowIntensity > 0,
    });
  };

  const applyQuality = (qualityId: GraphicsQualityId) => {
    if (!isPro && isProGraphicsPreset(qualityId)) {
      onOpenPaywall('ultra_graphics');
      return;
    }
    const nextGraphics = buildGraphicsPreset(
      qualityId,
      settings.graphics.frameRate
    );
    onUpdateSettings({
      graphics: nextGraphics,
      routeGlow: nextGraphics.routeGlowIntensity > 0,
    });
  };

  const updateSounds = (patch: Partial<SoundSettings>) => {
    unlockAudioContext();
    onUpdateSettings({
      sounds: {
        ...settings.sounds,
        ...patch,
      },
    });
  };

  return (
    <>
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

          {/* 3-Tab Segmented Top Bar: General | Graphics | Sounds */}
          <div className="px-4 pt-3 pb-1">
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-white/[0.03] border border-white/[0.06]">
              {(
                [
                  { id: 'GENERAL', label: 'General', icon: Sliders },
                  { id: 'GRAPHICS', label: 'Graphics', icon: Monitor },
                  { id: 'SOUNDS', label: 'Sounds', icon: Volume2 },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-semibold transition-all border"
                    style={{
                      backgroundColor: active
                        ? activeAccent.softBg
                        : 'transparent',
                      borderColor: active ? activeAccent.border : 'transparent',
                      color: active ? activeAccent.text : '#94a3b8',
                    }}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tab Panel Body */}
          <div className="p-4 space-y-4 max-h-[68vh] overflow-y-auto obsidian-scroll">
            {activeTab === 'GENERAL' && (
              <>
                {/* ChronoMap Pro Membership / 7-Day Trial Status */}
                <div
                  className="p-3.5 rounded-xl border space-y-2.5"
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
                  <div className="flex items-start gap-2.5">
                    <Crown
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        entitlement.status === 'subscribed'
                          ? 'text-emerald-300'
                          : 'text-amber-300'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-white">
                          ChronoMap Pro
                        </span>
                        {entitlement.status === 'trial' && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-[10px] font-mono font-medium text-amber-200 tabular-nums">
                            Pro Trial: {entitlement.trialDaysRemaining}{' '}
                            {entitlement.trialDaysRemaining === 1
                              ? 'day'
                              : 'days'}{' '}
                            left
                          </span>
                        )}
                        {entitlement.status === 'subscribed' && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-mono font-medium text-emerald-200">
                            Active
                          </span>
                        )}
                        {!isPro && (
                          <span className="px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.12] text-[10px] font-mono text-slate-300">
                            Free Tier
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed mt-1">
                        {entitlement.status === 'subscribed'
                          ? 'Satellite, Dynamic Solar, 4-Season 3D, Render Studio & Stats unlocked.'
                          : entitlement.status === 'trial'
                            ? 'All Pro engines unlocked during your 7-day reverse trial.'
                            : 'Unlock Satellite, Dynamic Solar, 4-Season 3D, Cinema, Drone & Render Studio.'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenPaywall(null)}
                      className="flex-1 py-2 px-3 rounded-lg text-xs font-semibold active:scale-[0.98] transition-all"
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
                      className="inline-flex items-center gap-1.5 py-2 px-3 rounded-lg instrument-inset hover:bg-white/[0.08] text-xs font-medium text-slate-200 active:scale-[0.98] transition-all disabled:opacity-50"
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

                {/* Measurement Units */}
                <div className="pt-4 border-t border-white/[0.06] space-y-2">
                  <div className="text-xs font-medium text-slate-300">Units</div>
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                    {(
                      [
                        { id: 'METRIC', label: 'Metric', sub: 'km • km/h' },
                        { id: 'IMPERIAL', label: 'Imperial', sub: 'mi • mph' },
                      ] as { id: UnitSystem; label: string; sub: string }[]
                    ).map((opt) => {
                      const active = settings.units === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onUpdateSettings({ units: opt.id })}
                          className="px-3 py-2.5 rounded-lg text-center active:scale-[0.98] transition-all border"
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
                          <div className="text-xs font-semibold">
                            {opt.label}
                          </div>
                          <div className="text-[11px] opacity-80 font-mono mt-0.5">
                            {opt.sub}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Data & Storage — ChronoBake Timeline Optimizer Studio */}
                <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <HardDrive className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                      <span className="text-xs font-medium text-slate-300">
                        Data &amp; Storage
                      </span>
                    </div>
                    {savedFormat === 'chronomap' ? (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-mono font-semibold text-emerald-200">
                        .chronomap Optimized
                      </span>
                    ) : savedFileName ? (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/35 text-[10px] font-mono font-medium text-amber-200">
                        Un-Optimized JSON
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono text-slate-500">
                        On-device cache
                      </span>
                    )}
                  </div>

                  <div className="p-3 rounded-xl instrument-inset space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-slate-300 truncate font-mono">
                        {savedFileName || 'No cached timeline archive'}
                      </span>
                      {savedFileSizeBytes ? (
                        <span className="text-slate-400 font-mono tabular-nums shrink-0">
                          {formatBytes(savedFileSizeBytes)}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {onOpenOptimizerStudio && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenOptimizerStudio();
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-semibold active:scale-[0.98] transition-all border"
                          style={{
                            backgroundColor: activeAccent.softBg,
                            borderColor: activeAccent.border,
                            color: activeAccent.text,
                          }}
                        >
                          <Cpu className="w-3.5 h-3.5 shrink-0" />
                          <span>Timeline Optimizer Studio</span>
                        </button>
                      )}

                      {savedFileName &&
                        savedFormat !== 'chronomap' &&
                        onUpgradeCachedTimeline && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onUpgradeCachedTimeline();
                            }}
                            className="inline-flex items-center gap-1.5 py-2 px-3 rounded-lg bg-amber-500/15 border border-amber-400/35 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 active:scale-[0.98] transition-all"
                          >
                            <Sparkles className="w-3.5 h-3.5 shrink-0" />
                            <span>Upgrade</span>
                          </button>
                        )}

                      {(savedFormat === 'chronomap' || hasCompiledArchiveReady) &&
                        onExportChronoMapArchive && (
                          <button
                            type="button"
                            disabled={isExportingArchive}
                            onClick={onExportChronoMapArchive}
                            className="inline-flex items-center gap-1.5 py-2 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.12] text-xs font-medium text-slate-200 active:scale-[0.98] transition-all disabled:opacity-50"
                          >
                            {isExportingArchive ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            ) : (
                              <Download className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                            )}
                            <span>Export .chronomap</span>
                          </button>
                        )}
                    </div>
                  </div>
                </div>

                {/* Restore Deleted Days */}
                <div className="pt-4 border-t border-white/[0.06] flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100">
                      Restore Deleted Days
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {deletedDayCount > 0
                        ? `${deletedDayCount} hidden ${
                            deletedDayCount === 1 ? 'day' : 'days'
                          } stored safely on-device`
                        : 'No hidden days · Favorites & renames persist across updates'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletedDayCount === 0}
                    onClick={onRestoreDeletedDays}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap active:scale-[0.97] transition-all disabled:opacity-40"
                    style={{
                      backgroundColor:
                        deletedDayCount > 0
                          ? activeAccent.softBg
                          : 'rgba(255,255,255,0.03)',
                      borderColor:
                        deletedDayCount > 0
                          ? activeAccent.border
                          : 'rgba(255,255,255,0.08)',
                      color:
                        deletedDayCount > 0 ? activeAccent.text : '#64748b',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </button>
                </div>
              </>
            )}

            {activeTab === 'GRAPHICS' && (
              <>
                {/* Graphics Quality: Low | Medium | High | Very High */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-300">
                      Graphics Quality
                    </span>
                    {gfx.preset === 'CUSTOM' && (
                      <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[10px] font-mono text-slate-300">
                        Custom
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-4 gap-1 p-1 rounded-xl instrument-inset">
                    {QUALITY_LIST.map((qualityId) => {
                      const meta = GRAPHICS_PRESETS[qualityId];
                      const locked = !isPro && isProGraphicsPreset(qualityId);
                      const active = !locked && gfx.preset === qualityId;
                      return (
                        <button
                          key={qualityId}
                          type="button"
                          onClick={() => applyQuality(qualityId)}
                          className="py-2 px-1 rounded-lg text-center border active:scale-[0.97] transition-all flex flex-col items-center justify-center gap-0.5"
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
                          <span className="text-[11px] font-semibold leading-tight">
                            {meta.label}
                          </span>
                          {locked && <ProBadge />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Frame Rate: 30 fps | 60 fps | Unlimited */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-300">
                      Frame Rate
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {gfx.frameRate === 'UNLIMITED'
                        ? 'Native max (120Hz/144Hz)'
                        : `Capped at ${gfx.frameRate} fps`}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl instrument-inset">
                    {FPS_OPTIONS.map((opt) => {
                      const active = gfx.frameRate === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          onClick={() =>
                            updateGraphics({ frameRate: opt.value })
                          }
                          className="py-2 px-2 rounded-lg text-center border active:scale-[0.97] transition-all text-xs font-semibold tabular-nums"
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
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Season Atmosphere & Solar Day/Night Sync */}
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
                          : SEASON_PALETTES[settings.seasonOverride].label}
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

                  {/* Solar Day/Night Sync */}
                  <div className="pt-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-medium text-slate-100">
                          Solar Day/Night Sync
                        </span>
                        {!isPro && <ProBadge />}
                        <PreviewChip
                          label="Solar Day/Night Sync"
                          onPreview={() => setActivePreviewId('solarSync')}
                        />
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        Live Sun/Moon horizon arc &amp; Dynamic solar lighting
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
                      ariaLabel="Toggle Solar Day/Night Sync"
                    />
                  </div>
                </div>

                {/* World & Architecture Toggles (Open Hairline-Divided Section) */}
                <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    World &amp; Architecture
                  </div>
                  <div className="space-y-3">
                    {/* 1. 3D Buildings & Night Windows */}
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            3D Buildings &amp; Night Windows
                          </span>
                          <PreviewChip
                            label="3D Buildings & Night Windows"
                            onPreview={() => setActivePreviewId('scenery3D')}
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Extruded city blocks &amp; lit evening windows
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.scenery3D}
                        onChange={() =>
                          updateGraphics({
                            scenery3D: !settings.graphics.scenery3D,
                          })
                        }
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle 3D Buildings and Night Windows"
                      />
                    </div>

                    {/* 2. Building Ground Shadows */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Building Ground Shadows
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="Building Ground Shadows"
                            onPreview={() =>
                              setActivePreviewId('buildingShadows')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Soft contact shadows beneath buildings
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

                    {/* 3. Seasonal Weather & Foliage */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Seasonal Weather &amp; Foliage
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="Seasonal Weather & Foliage"
                            onPreview={() =>
                              setActivePreviewId('seasonalDecorations')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Winter snow roofs, seasonal trees &amp; falling
                          particles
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
                        ariaLabel="Toggle Seasonal Weather and Foliage"
                      />
                    </div>

                    {/* 4. Water Reflections & Sun Sheen */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Water Reflections &amp; Sun Sheen
                          </span>
                          <PreviewChip
                            label="Water Reflections & Sun Sheen"
                            onPreview={() =>
                              setActivePreviewId('waterReflections')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Animated river &amp; lake solar highlights
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.waterReflections}
                        onChange={() =>
                          updateGraphics({
                            waterReflections: !settings.graphics.waterReflections,
                          })
                        }
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle Water Reflections and Sun Sheen"
                      />
                    </div>

                    {/* 5. 2D Map Detail & Speed Colors */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            2D Map Detail &amp; Speed Colors
                          </span>
                          <PreviewChip
                            label="2D Map Detail & Speed Colors"
                            onPreview={() =>
                              setActivePreviewId('cartographic2D')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Architectural footprints &amp; velocity route tinting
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
                        ariaLabel="Toggle 2D Map Detail and Speed Colors"
                      />
                    </div>

                    {/* 6. Tilt-Shift Miniature Lens */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Tilt-Shift Miniature Lens
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="Tilt-Shift Miniature Lens"
                            onPreview={() =>
                              setActivePreviewId('tiltShiftVignette')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Soft top &amp; bottom optical diorama blur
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
                            tiltShiftVignette:
                              !settings.graphics.tiltShiftVignette,
                          });
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle Tilt-Shift Miniature Lens"
                      />
                    </div>

                    {/* 7. Glass-Cockpit Avionics HUD */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Glass-Cockpit Avionics HUD
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="Glass-Cockpit Avionics HUD"
                            onPreview={() => setActivePreviewId('cockpitHud')}
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Compass heading tape, altitude, climb rate, Lat G &amp; terrain profile
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.cockpitHud}
                        onChange={() => {
                          if (!isPro) {
                            onOpenPaywall('cockpit_hud');
                            return;
                          }
                          updateGraphics({
                            cockpitHud: !settings.graphics.cockpitHud,
                          });
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle Glass-Cockpit Avionics HUD"
                      />
                    </div>

                    {/* 8. Volumetric Mist & Cloud Shadows */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            Volumetric Mist &amp; Cloud Shadows
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="Volumetric Mist & Cloud Shadows"
                            onPreview={() =>
                              setActivePreviewId('volumetricMist')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Drifting cloud shadows &amp; dawn/autumn valley fog
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.volumetricMist}
                        onChange={() => {
                          if (!isPro) {
                            onOpenPaywall('volumetric_mist');
                            return;
                          }
                          updateGraphics({
                            volumetricMist: !settings.graphics.volumetricMist,
                          });
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle Volumetric Mist and Cloud Shadows"
                      />
                    </div>

                    {/* 9. 3D Transport Crafts & Headlights */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            3D Transport Crafts &amp; Headlights
                          </span>
                          <PreviewChip
                            label="3D Transport Crafts & Headlights"
                            onPreview={() =>
                              setActivePreviewId('transportCrafts3D')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Pitch-reactive mode crafts, banking roll, night beams &amp; brake flares
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.transportCrafts3D}
                        onChange={() =>
                          updateGraphics({
                            transportCrafts3D: !settings.graphics.transportCrafts3D,
                          })
                        }
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle 3D Transport Crafts and Headlights"
                      />
                    </div>

                    {/* 10. 3D Stop Dioramas */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            3D Stop Dioramas
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="3D Stop Dioramas"
                            onPreview={() =>
                              setActivePreviewId('stopDioramas3D')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Roof-tethered floating glass cards, visit streaks &amp; arrival hero orbit
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.stopDioramas3D}
                        onChange={() => {
                          if (!isPro) {
                            onOpenPaywall('stop_dioramas');
                            return;
                          }
                          updateGraphics({
                            stopDioramas3D: !settings.graphics.stopDioramas3D,
                          });
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle 3D Stop Dioramas"
                      />
                    </div>

                    {/* 11. 3D Space-Time Cube Mode */}
                    <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            3D Space-Time Cube
                          </span>
                          {!isPro && <ProBadge />}
                          <PreviewChip
                            label="3D Space-Time Cube"
                            onPreview={() =>
                              setActivePreviewId('spaceTimeCube')
                            }
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Vertical Z-extrusion time-ribbon, glass dwell monoliths &amp; sky-beacon
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={gfx.spaceTimeCube}
                        onChange={() => {
                          if (!isPro) {
                            onOpenPaywall('space_time_cube');
                            return;
                          }
                          const nextVal = !settings.graphics.spaceTimeCube;
                          updateGraphics({ spaceTimeCube: nextVal });
                          if (nextVal && !settings.enable3D) {
                            onUpdateSettings({ enable3D: true });
                          }
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle 3D Space-Time Cube"
                      />
                    </div>
                  </div>
                </div>

                {/* Visual Intensity Sliders (Open Hairline-Divided Section) */}
                <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Visual Intensity
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                  {/* 7. Route Line Width (2px - 8px) */}
                  <div className="py-3 first:pt-1 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-100">
                          Route Line Width
                        </span>
                        <PreviewChip
                          label="Route Line Width"
                          onPreview={() => setActivePreviewId('routeWidth')}
                        />
                      </div>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: activeAccent.text }}
                      >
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

                  {/* 8. Route Glow & Bloom (0% - 150%) */}
                  <div className="py-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-100">
                          Route Glow &amp; Bloom
                        </span>
                        {!isPro && <ProBadge label="PRO >100%" />}
                        <PreviewChip
                          label="Route Glow & Bloom"
                          onPreview={() =>
                            setActivePreviewId('routeGlowIntensity')
                          }
                        />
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
                        updateGraphics({ routeGlowIntensity: nextVal });
                      }}
                      className="w-full cursor-pointer"
                      style={{ accentColor: activeAccent.primary }}
                    />
                  </div>

                  {/* 9. Weather Particle Density (Off - 150%) */}
                  <div className="py-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-100">
                          Weather Particle Density
                        </span>
                        <PreviewChip
                          label="Weather Particle Density"
                          onPreview={() =>
                            setActivePreviewId('particleDensity')
                          }
                        />
                      </div>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: activeAccent.text }}
                      >
                        {gfx.particleDensity === 0
                          ? 'Off'
                          : `${gfx.particleDensity}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={150}
                      step={10}
                      value={gfx.particleDensity}
                      onChange={(e) =>
                        updateGraphics({
                          particleDensity: Number(e.target.value),
                        })
                      }
                      className="w-full cursor-pointer"
                      style={{ accentColor: activeAccent.primary }}
                    />
                  </div>

                  {/* 10. Night Darkness & Street Glow (50% - 130%) */}
                  <div className="py-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-100">
                          Night Darkness &amp; Street Glow
                        </span>
                        <PreviewChip
                          label="Night Darkness & Street Glow"
                          onPreview={() => setActivePreviewId('nightIntensity')}
                        />
                      </div>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: activeAccent.text }}
                      >
                        {gfx.nightIntensity}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={50}
                      max={130}
                      step={5}
                      value={gfx.nightIntensity}
                      onChange={(e) =>
                        updateGraphics({
                          nightIntensity: Number(e.target.value),
                        })
                      }
                      className="w-full cursor-pointer"
                      style={{ accentColor: activeAccent.primary }}
                    />
                  </div>

                  {/* 11. Mist & Cloud Shadow Intensity (0% - 100%) */}
                  <div className="py-3 last:pb-0 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-slate-100">
                          Mist &amp; Cloud Intensity
                        </span>
                        {!isPro && <ProBadge />}
                        <PreviewChip
                          label="Mist & Cloud Intensity"
                          onPreview={() => setActivePreviewId('volumetricMist')}
                        />
                      </div>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: activeAccent.text }}
                      >
                        {gfx.mistIntensity === 0 ? 'Off' : `${gfx.mistIntensity}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={gfx.mistIntensity}
                      onChange={(e) => {
                        if (!isPro) {
                          onOpenPaywall('volumetric_mist');
                          return;
                        }
                        const val = Number(e.target.value);
                        updateGraphics({
                          mistIntensity: val,
                          volumetricMist: val > 0 ? true : settings.graphics.volumetricMist,
                        });
                      }}
                      className="w-full cursor-pointer"
                      style={{ accentColor: activeAccent.primary }}
                    />
                  </div>
                  </div>
                </div>
              </>
            )}

            {activeTab === 'SOUNDS' && (
              <>
                {/* Master Audio & Volume (Open Hairline Section) */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-100">
                        Master Sound Effects
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Procedural offline Web Audio feedback &amp; ambience
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={snd.masterEnabled}
                      onChange={() => {
                        const next = !snd.masterEnabled;
                        updateSounds({ masterEnabled: next });
                        if (next) playUiFeedback('tap');
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Master Sound Effects"
                    />
                  </div>

                  <div className="pt-3 border-t border-white/[0.06] space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-300">Master Volume</span>
                      <span
                        className="font-mono font-semibold tabular-nums"
                        style={{ color: activeAccent.text }}
                      >
                        {snd.masterVolume}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      disabled={!snd.masterEnabled}
                      value={snd.masterVolume}
                      onChange={(e) =>
                        updateSounds({ masterVolume: Number(e.target.value) })
                      }
                      className="w-full cursor-pointer disabled:opacity-40"
                      style={{ accentColor: activeAccent.primary }}
                    />
                  </div>
                </div>

                {/* Tactile Haptics & Procedural Audio Channels (Open Hairline Section) */}
                <div className="pt-4 border-t border-white/[0.06] space-y-3">
                  {/* Watch-Crown Haptics (Moved from General) */}
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-100">
                        Watch-Crown Haptics
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Mechanical wheel &amp; scrubber detents plus stop pulses
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={settings.hapticsEnabled}
                      onChange={() => {
                        const next = !settings.hapticsEnabled;
                        onUpdateSettings({ hapticsEnabled: next });
                        if (next) triggerCrownTick();
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Watch-Crown Haptics"
                    />
                  </div>

                  {/* Mechanical Scrubber Ticks */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="text-xs font-medium text-slate-100">
                        Mechanical Scrubber Ticks
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Crisp watch-escapement clicks on wheel &amp; ruler drag
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={snd.scrubberTicks}
                      onChange={() => {
                        const next = !snd.scrubberTicks;
                        updateSounds({ scrubberTicks: next });
                        if (next) playScrubberTick(0.5);
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Mechanical Scrubber Ticks"
                    />
                  </div>

                  {/* Stop Arrival & Mode Chimes */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="text-xs font-medium text-slate-100">
                        Stop Arrival &amp; Mode Chimes
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Soft harmonic marimba chime on stops &amp; mode changes
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={snd.arrivalChimes}
                      onChange={() => {
                        const next = !snd.arrivalChimes;
                        updateSounds({ arrivalChimes: next });
                        if (next) playArrivalChime('visit');
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Stop Arrival and Mode Chimes"
                    />
                  </div>

                  {/* 3D Spatial Foley & Acoustic Environments (Pro / 7-Day Trial) */}
                  <div className="pt-2.5 border-t border-white/[0.07] space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-medium text-slate-100">
                            3D Spatial Foley
                          </span>
                          {!isPro && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-[9px] font-mono font-semibold text-amber-300">
                              <Crown className="w-2.5 h-2.5" />
                              PRO
                            </span>
                          )}
                          <PreviewChip
                            label="3D Spatial Foley"
                            onPreview={() => {
                              unlockAudioContext();
                              setActivePreviewId('spatialFoley');
                            }}
                          />
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Velocity-reactive slipstream, rail/subway acoustics &amp; stereo diorama/ghost cues
                        </div>
                      </div>
                      <InstrumentToggle
                        checked={isPro && snd.spatialFoley}
                        onChange={() => {
                          if (!isPro) {
                            onOpenPaywall('spatial_foley');
                            return;
                          }
                          const next = !snd.spatialFoley;
                          updateSounds({ spatialFoley: next });
                          if (next) playUiFeedback('play');
                        }}
                        accentPrimary={activeAccent.primary}
                        accentBorder={activeAccent.border}
                        ariaLabel="Toggle 3D Spatial Foley"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-300">Foley Intensity</span>
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: activeAccent.text }}
                        >
                          {snd.foleyIntensity}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        disabled={!snd.masterEnabled || !isPro || !snd.spatialFoley}
                        value={snd.foleyIntensity}
                        onChange={(e) => {
                          if (!isPro) {
                            onOpenPaywall('spatial_foley');
                            return;
                          }
                          updateSounds({ foleyIntensity: Number(e.target.value) });
                        }}
                        className="w-full cursor-pointer disabled:opacity-40"
                        style={{ accentColor: activeAccent.primary }}
                      />
                    </div>
                  </div>

                  {/* Dynamic Ambient Soundscape */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="text-xs font-medium text-slate-100">
                        Dynamic Ambient Soundscape
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Soothing procedural wind &amp; evening tone during
                        playback
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={snd.ambientSoundscape}
                      onChange={() =>
                        updateSounds({
                          ambientSoundscape: !snd.ambientSoundscape,
                        })
                      }
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle Dynamic Ambient Soundscape"
                    />
                  </div>

                  {/* UI & Cinema Feedback */}
                  <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-white/[0.07]">
                    <div>
                      <div className="text-xs font-medium text-slate-100">
                        UI &amp; Cinema Feedback
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Subtle clicks on Play/Pause, Cinema Mode &amp; Render
                        done
                      </div>
                    </div>
                    <InstrumentToggle
                      checked={snd.uiFeedback}
                      onChange={() => {
                        const next = !snd.uiFeedback;
                        updateSounds({ uiFeedback: next });
                        if (next) playUiFeedback('play');
                      }}
                      accentPrimary={activeAccent.primary}
                      accentBorder={activeAccent.border}
                      ariaLabel="Toggle UI and Cinema Feedback"
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Subtle Footer with Semantic Version */}
          <div className="px-4 py-2.5 border-t border-white/[0.08] flex items-center justify-between text-[11px] text-slate-500">
            <span>100% private · Runs offline</span>
            <span className="font-mono tabular-nums text-slate-400">
              ChronoMap {APP_VERSION}
            </span>
          </div>
        </div>
      </div>

      {/* Animated 60fps Looping Preview Popup */}
      <SettingPreviewModal
        previewId={activePreviewId}
        onClose={() => setActivePreviewId(null)}
      />
    </>
  );
}
