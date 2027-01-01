import { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Compass,
  Database,
  Download,
  Footprints,
  HardDrive,
  Loader2,
  Monitor,
  Plane,
  Play,
  RotateCcw,
  Sliders,
  Sparkles,
  TrainFront,
  TramFront,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  ActivitySubtype,
  AppSettings,
  CameraMode,
  FrameRateCap,
  GraphicsQualityId,
  GraphicsSettings,
  SeasonOverride,
  SoundSettings,
  TimelineScaleMode,
  TransportMode,
  UnitSystem,
} from '../types/timeline';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { formatBytes, formatDistance } from '../utils/format';
import { triggerCrownTick } from '../utils/haptics';
import { SEASON_PALETTES } from '../utils/seasons';
import {
  APP_VERSION,
  BUILDING_3D_ZOOM_PRESETS,
  buildGraphicsPreset,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
  detectGraphicsPreset,
  MOBILE_PIXEL_RATIO_CEILINGS,
} from '../utils/settings';
import {
  playArrivalChime,
  playScrubberTick,
  playUiFeedback,
  unlockAudioContext,
} from '../utils/soundEngine';
import { spatialFoleyEngine } from '../utils/spatialFoleyEngine';
import type { StoredTimelineFormat } from '../utils/storage';
import {
  clearRamTileLru,
  getRamCacheTelemetry,
  MAX_RAM_TILE_BYTES,
  TILE_CACHE_NAME,
} from '../utils/tileCache';
import {
  AcousticWaveArt,
  Buildings3DArt,
  CameraRigArt,
  Crafts3DArt,
  EarthGlobeMiniArt,
  QualityTierArt,
  SeasonsArt,
  StopRingsArt,
  TimelineModeArt,
  type BuildingCutoffArtId,
  type CameraRigArtId,
  type QualityTierArtId,
} from './hub/VisualArtwork';
import {
  DisclosureSection,
  ModalHeader,
  SectionHeading,
  SegmentedControl,
  SheetShell,
  SwitchControl,
  TactileSlider,
  VisualToggleCard,
} from './ui/SurfacePrimitives';

export type SettingsTab = 'VISUALS' | 'AUDIO' | 'PLAYBACK' | 'DATA';

export const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'VISUALS', label: 'Visuals' },
  { id: 'AUDIO', label: 'Audio' },
  { id: 'PLAYBACK', label: 'Playback' },
  { id: 'DATA', label: 'Data' },
];

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  deletedDayCount: number;
  onRestoreDeletedDays: () => void;
  savedFileName?: string | null;
  savedFormat?: StoredTimelineFormat | null;
  savedFileSizeBytes?: number | null;
  hasCompiledArchiveReady?: boolean;
  isExportingArchive?: boolean;
  dayCount?: number;
  totalDistanceM?: number;
  cameraMode?: CameraMode;
  onSelectCameraMode?: (mode: CameraMode) => void;
  onOpenOptimizerStudio?: () => void;
  onUpgradeCachedTimeline?: () => void;
  onExportChronoMapArchive?: () => void;
  onClearTileCache?: () => Promise<void> | void;
  onResetCustomPlacesAndFavorites?: () => void;
  onNotify?: (kind: 'success' | 'info' | 'error', title: string, desc?: string) => void;
  initialTab?: SettingsTab;
}

const QUALITY_TIERS: ReadonlyArray<{
  id: QualityTierArtId;
  preset: GraphicsQualityId;
  capLabel: string;
  caption: string;
}> = [
  {
    id: 'Performance',
    preset: 'MEDIUM',
    capLabel: `${MOBILE_PIXEL_RATIO_CEILINGS.PERFORMANCE}×`,
    caption: 'Max FPS',
  },
  {
    id: 'Balanced',
    preset: 'HIGH',
    capLabel: `${MOBILE_PIXEL_RATIO_CEILINGS.BALANCED}×`,
    caption: 'Recommended',
  },
  {
    id: 'Ultra',
    preset: 'VERY_HIGH',
    capLabel: `${MOBILE_PIXEL_RATIO_CEILINGS.ULTRA}×`,
    caption: 'Sharpest',
  },
];

const SEASON_OPTIONS: ReadonlyArray<{ id: SeasonOverride; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'spring', label: 'Spring' },
  { id: 'summer', label: 'Summer' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'winter', label: 'Winter' },
];

const FOLEY_PREVIEW_MODES: ReadonlyArray<{
  id: 'WALK' | 'TRAM' | 'SUBWAY' | 'FLIGHT';
  label: string;
  mode: TransportMode;
  subtype: ActivitySubtype;
  speedKmh: number;
  icon: typeof Footprints;
}> = [
  { id: 'WALK', label: 'Walk', mode: 'WALKING', subtype: 'WALKING', speedKmh: 5.5, icon: Footprints },
  { id: 'TRAM', label: 'Tram', mode: 'TRANSIT', subtype: 'TRAM', speedKmh: 34, icon: TramFront },
  { id: 'SUBWAY', label: 'Subway', mode: 'TRANSIT', subtype: 'SUBWAY', speedKmh: 62, icon: TrainFront },
  { id: 'FLIGHT', label: 'Flight', mode: 'FLYING', subtype: 'FLYING', speedKmh: 760, icon: Plane },
];

const CAMERA_BEHAVIOR_OPTIONS: ReadonlyArray<{
  id: CameraRigArtId;
  label: string;
  caption: string;
}> = [
  { id: 'CHASE', label: 'Chase', caption: 'Follows heading' },
  { id: 'FREE', label: 'Free', caption: 'Manual orbit' },
  { id: 'OVERVIEW', label: 'Overview', caption: 'Full corridor' },
];

function resolveActiveQualityTier(gfx: GraphicsSettings): QualityTierArtId | null {
  if (gfx.preset === 'LOW' || gfx.preset === 'MEDIUM') return 'Performance';
  if (gfx.preset === 'HIGH') return 'Balanced';
  if (gfx.preset === 'VERY_HIGH') return 'Ultra';
  return null;
}

function resolveCutoffId(zoom: number | undefined): BuildingCutoffArtId {
  const z = zoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM;
  if (z >= 13.65) return 'CLOSE';
  if (z <= 13.15) return 'WIDE';
  return 'BALANCED';
}

export function SettingsModal({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  deletedDayCount,
  onRestoreDeletedDays,
  savedFileName,
  savedFormat,
  savedFileSizeBytes,
  hasCompiledArchiveReady = false,
  isExportingArchive = false,
  dayCount = 0,
  totalDistanceM = 0,
  cameraMode,
  onSelectCameraMode,
  onOpenOptimizerStudio,
  onUpgradeCachedTimeline,
  onExportChronoMapArchive,
  onClearTileCache,
  onResetCustomPlacesAndFavorites,
  onNotify,
  initialTab = 'VISUALS',
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [previewingSoundId, setPreviewingSoundId] = useState<string | null>(null);
  const [diskTileCount, setDiskTileCount] = useState<number | null>(null);
  const [clearingTiles, setClearingTiles] = useState(false);
  const [confirmingResetPlaces, setConfirmingResetPlaces] = useState(false);
  const previewTimerRef = useRef<number | null>(null);

  const stopLiveFoleyPreview = () => {
    if (previewTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewingSoundId(null);
    spatialFoleyEngine.stopPreview();
  };

  useEffect(() => {
    if (!isOpen) {
      stopLiveFoleyPreview();
      setConfirmingResetPlaces(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      stopLiveFoleyPreview();
    };
  }, [isOpen, onClose]);

  // Query on-device CacheStorage tile count lazily when Data tab is viewed
  useEffect(() => {
    if (!isOpen || activeTab !== 'DATA') return;
    if (typeof window === 'undefined' || !('caches' in window)) {
      setDiskTileCount(0);
      return;
    }
    let cancelled = false;
    void window.caches
      .open(TILE_CACHE_NAME)
      .then((cache) => cache.keys())
      .then((keys) => {
        if (!cancelled) setDiskTileCount(keys.length);
      })
      .catch(() => {
        if (!cancelled) setDiskTileCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, activeTab]);

  if (!isOpen) return null;

  const gfx = settings.graphics;
  const snd = settings.sounds;
  const activeTier = resolveActiveQualityTier(gfx);
  const buildings3DActive = Boolean(settings.enable3D && gfx.scenery3D);
  const activeCutoffId = resolveCutoffId(settings.building3dMinZoom);
  const defaultCamera: CameraRigArtId =
    settings.defaultCameraMode ??
    (cameraMode === 'FREE' || cameraMode === 'OVERVIEW' ? cameraMode : 'CHASE');
  const ramTelemetry = getRamCacheTelemetry();
  const ramBudgetMb = Math.round(MAX_RAM_TILE_BYTES / (1024 * 1024));

  const updateGraphics = (
    patch: Partial<Omit<GraphicsSettings, 'preset'>>
  ) => {
    const mergedValues: Omit<
      GraphicsSettings,
      'preset' | 'frameRate' | 'performanceOverlay'
    > = {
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
    const nextPerfOverlay =
      patch.performanceOverlay ?? settings.graphics.performanceOverlay;
    const nextGraphics: GraphicsSettings = {
      ...mergedValues,
      frameRate: nextFrameRate,
      performanceOverlay: nextPerfOverlay,
      preset: detectGraphicsPreset(mergedValues),
    };
    onUpdateSettings({
      graphics: nextGraphics,
      routeGlow: nextGraphics.routeGlowIntensity > 0,
    });
  };

  const applyQuality = (qualityId: GraphicsQualityId) => {
    triggerCrownTick(0.5);
    const nextGraphics = buildGraphicsPreset(
      qualityId,
      settings.graphics.frameRate,
      settings.graphics.performanceOverlay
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

  const handlePreviewFoley = (
    item: (typeof FOLEY_PREVIEW_MODES)[number]
  ) => {
    unlockAudioContext();
    triggerCrownTick(0.4);
    if (previewTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewingSoundId === item.id) {
      stopLiveFoleyPreview();
      return;
    }
    setPreviewingSoundId(item.id);
    spatialFoleyEngine.startPreview(item.mode, item.subtype, item.speedKmh);
    if (typeof window !== 'undefined') {
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        setPreviewingSoundId(null);
        spatialFoleyEngine.stopPreview();
      }, 1200);
    }
  };

  const handleClearTileCache = async () => {
    if (clearingTiles) return;
    setClearingTiles(true);
    try {
      if (onClearTileCache) {
        await onClearTileCache();
      } else {
        clearRamTileLru();
        if (typeof window !== 'undefined' && 'caches' in window) {
          await window.caches.delete(TILE_CACHE_NAME);
        }
        onNotify?.(
          'success',
          'Map tile cache cleared',
          'Fresh tiles will stream on your next pan or zoom.'
        );
      }
      setDiskTileCount(0);
    } finally {
      setClearingTiles(false);
    }
  };

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="ChronoMap Settings"
      align="bottom"
      maxWidthClass="sm:max-w-[520px]"
      maxHeightClass="max-h-[88vh]"
    >
      <ModalHeader
        title="Settings"
        subtitle="Hardware-grade visuals, acoustics & offline archive"
        icon={
          <Sliders
            className="w-4 h-4 text-[#8B92A0]"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        }
        onClose={onClose}
        closeLabel="Close settings"
        showDragHandle
      />

      {/* Clean 4-Tab Segmented Header: Visuals | Audio | Playback | Data */}
      <div className="shrink-0 px-5 pt-3 pb-2 border-b border-white/[0.07]">
        <SegmentedControl<SettingsTab>
          fullWidth
          value={activeTab}
          onChange={(next) => {
            if (next !== 'AUDIO') stopLiveFoleyPreview();
            setActiveTab(next);
          }}
          ariaLabel="Settings tabs"
          options={[
            {
              id: 'VISUALS',
              label: 'Visuals',
              icon: <Monitor className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
            },
            {
              id: 'AUDIO',
              label: 'Audio',
              icon: <Volume2 className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
            },
            {
              id: 'PLAYBACK',
              label: 'Playback',
              icon: <Compass className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
            },
            {
              id: 'DATA',
              label: 'Data',
              icon: <Database className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
            },
          ]}
        />
      </div>

      {/* Scrollable Tab Body */}
      <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-5">
        {/* ===============================================================
            TAB 1 — VISUALS (Graphics & World Appearance)
           =============================================================== */}
        {activeTab === 'VISUALS' && (
          <>
            {/* 3-Column Illustrated Render Quality Bento Selector */}
            <section className="space-y-2.5">
              <SectionHeading
                title="Render quality"
                meta={
                  gfx.preset === 'CUSTOM'
                    ? 'Custom'
                    : `${gfx.pixelRatioCap}× DPR cap`
                }
              />
              <div className="grid grid-cols-3 gap-2">
                {QUALITY_TIERS.map((tier) => {
                  const active = activeTier === tier.id;
                  return (
                    <button
                      key={tier.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => applyQuality(tier.preset)}
                      className={`group rounded-[14px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.98] flex flex-col ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] ring-1 ring-[#38BDF8]/30'
                          : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1C2028]'
                      }`}
                    >
                      <div className="relative aspect-[2/1] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                        <QualityTierArt tier={tier.id} />
                        {active && (
                          <span
                            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#38BDF8]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="px-2.5 py-2">
                        <div className="text-[12.5px] font-semibold text-[#F4F5F7] leading-tight truncate">
                          {tier.id}
                        </div>
                        <div className="mt-0.5 text-[10.5px] font-mono tabular-nums text-[#8B92A0] truncate">
                          {tier.capLabel} · {tier.caption}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* World Elements 2x2 VisualToggleCard Grid */}
            <section className="space-y-2.5">
              <SectionHeading title="World elements" />
              <div className="grid grid-cols-2 gap-2.5">
                <VisualToggleCard
                  title="3D Buildings"
                  subtitle="Solid extruded city skylines"
                  checked={buildings3DActive}
                  onToggle={() => {
                    const next = !buildings3DActive;
                    onUpdateSettings({
                      enable3D: next,
                      graphics: {
                        ...settings.graphics,
                        scenery3D: next,
                      },
                    });
                  }}
                  artwork={<Buildings3DArt cutoff={activeCutoffId} />}
                />
                <VisualToggleCard
                  title="3D Crafts & Lights"
                  subtitle="Mode crafts & night headlights"
                  checked={gfx.transportCrafts3D}
                  onToggle={() =>
                    updateGraphics({
                      transportCrafts3D: !gfx.transportCrafts3D,
                    })
                  }
                  artwork={<Crafts3DArt />}
                />
                <VisualToggleCard
                  title="Stop Callouts"
                  subtitle="Ground rings & arrival pills"
                  checked={gfx.stopDioramas3D}
                  onToggle={() =>
                    updateGraphics({
                      stopDioramas3D: !gfx.stopDioramas3D,
                    })
                  }
                  artwork={<StopRingsArt />}
                />
                <VisualToggleCard
                  title="3D Earth Globe"
                  subtitle="Curved planet on orbital zoom"
                  checked={settings.globeProjection ?? true}
                  onToggle={() =>
                    onUpdateSettings({
                      globeProjection: !(settings.globeProjection ?? true),
                    })
                  }
                  artwork={<EarthGlobeMiniArt />}
                />
              </div>

              {/* Inline 3D Building Emergence Cutoff (revealed cleanly when 3D Buildings is ON) */}
              {buildings3DActive && (
                <div className="p-3 rounded-[14px] bg-[#171A20] border border-white/[0.08] space-y-2">
                  <SectionHeading
                    title="3D building emergence"
                    meta={`Starts at z${(settings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM).toFixed(1)}`}
                  />
                  <SegmentedControl<BuildingCutoffArtId>
                    fullWidth
                    size="sm"
                    ariaLabel="3D building emergence cutoff"
                    value={activeCutoffId}
                    onChange={(nextId) => {
                      const preset = BUILDING_3D_ZOOM_PRESETS.find(
                        (p) => p.id === nextId
                      );
                      if (preset) {
                        onUpdateSettings({ building3dMinZoom: preset.zoom });
                      }
                    }}
                    options={BUILDING_3D_ZOOM_PRESETS.map((p) => ({
                      id: p.id,
                      label: `${p.label} · ${p.tag}`,
                    }))}
                  />
                </div>
              )}
            </section>

            {/* Seasonal Atmosphere Horizontal Swatch Strip (Zero Emojis) */}
            <section className="space-y-2.5">
              <SectionHeading
                title="Seasonal atmosphere"
                meta={
                  settings.seasonOverride === 'auto'
                    ? 'Hemisphere auto'
                    : SEASON_PALETTES[settings.seasonOverride].label
                }
              />
              <div className="grid grid-cols-5 gap-1.5">
                {SEASON_OPTIONS.map((opt) => {
                  const active = settings.seasonOverride === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerCrownTick(0.4);
                        onUpdateSettings({ seasonOverride: opt.id });
                      }}
                      className={`min-h-[60px] px-1 py-2 rounded-[12px] border flex flex-col items-center justify-center gap-1.5 transition-all active:scale-[0.97] ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#171A20] border-white/[0.08] text-[#8B92A0] hover:border-white/[0.16] hover:text-[#F4F5F7]'
                      }`}
                    >
                      <SeasonsArt season={opt.id} className="w-5 h-5" />
                      <span className="text-[10.5px] font-medium leading-none truncate">
                        {opt.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Collapsed-by-Default Engine & Diagnostics Disclosure */}
            <DisclosureSection
              title="Engine & Diagnostics"
              subtitle="Performance overlay, frame cap & fine atmosphere"
              defaultOpen={false}
            >
              <div className="divide-y divide-white/[0.07]">
                <div className="py-2.5 first:pt-1 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Performance Overlay
                    </div>
                    <div className="text-[11px] text-[#8B92A0]">
                      Live FPS, zoom level &amp; RAM cache hit rate pill
                    </div>
                  </div>
                  <SwitchControl
                    checked={gfx.performanceOverlay}
                    onChange={() =>
                      updateGraphics({
                        performanceOverlay: !gfx.performanceOverlay,
                      })
                    }
                    ariaLabel="Toggle Performance Overlay"
                  />
                </div>

                <div className="py-3 space-y-2">
                  <SectionHeading
                    title="Frame rate cap"
                    meta={
                      gfx.frameRate === 'UNLIMITED'
                        ? 'Native refresh'
                        : `${gfx.frameRate} fps`
                    }
                  />
                  <SegmentedControl<string>
                    fullWidth
                    size="sm"
                    ariaLabel="Frame rate cap"
                    value={String(gfx.frameRate)}
                    onChange={(val) => {
                      const next: FrameRateCap =
                        val === 'UNLIMITED' ? 'UNLIMITED' : (Number(val) as 30 | 60);
                      updateGraphics({ frameRate: next });
                    }}
                    options={[
                      { id: '30', label: '30 fps', mono: true },
                      { id: '60', label: '60 fps', mono: true },
                      { id: 'UNLIMITED', label: 'Native' },
                    ]}
                  />
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Solar Day/Night Sync
                    </div>
                    <div className="text-[11px] text-[#8B92A0]">
                      Real sun elevation &amp; golden-hour lighting
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.solarSync}
                    onChange={() =>
                      onUpdateSettings({ solarSync: !settings.solarSync })
                    }
                    ariaLabel="Toggle Solar Day/Night Sync"
                  />
                </div>

                <div className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Seasonal Weather &amp; Foliage
                    </div>
                    <div className="text-[11px] text-[#8B92A0]">
                      Snow roofs, seasonal palettes &amp; drifting particles
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.seasonalDecorations}
                    onChange={() =>
                      onUpdateSettings({
                        seasonalDecorations: !settings.seasonalDecorations,
                      })
                    }
                    ariaLabel="Toggle Seasonal Weather and Foliage"
                  />
                </div>

                <div className="pt-3 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#6B7280]">
                  <span>MapLibre v6 · WebGL2</span>
                  <span>{ramBudgetMb} MB RAM Cache</span>
                </div>
              </div>
            </DisclosureSection>
          </>
        )}

        {/* ===============================================================
            TAB 2 — AUDIO (3D Spatial Foley & Tactile Haptics)
           =============================================================== */}
        {activeTab === 'AUDIO' && (
          <>
            {/* Hero Spatial Foley Card */}
            <section className="rounded-[14px] bg-[#171A20] border border-white/[0.08] p-4 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-[10px] bg-[#20242C] border border-white/[0.08] flex items-center justify-center shrink-0">
                    <AudioLines
                      className={`w-4 h-4 ${
                        snd.spatialFoley && snd.masterEnabled
                          ? 'text-[#38BDF8]'
                          : 'text-[#8B92A0]'
                      }`}
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14px] font-semibold text-[#F4F5F7] leading-snug">
                      3D Spatial Foley
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0] leading-snug">
                      Speed-reactive procedural acoustics
                    </div>
                  </div>
                </div>
                <SwitchControl
                  checked={snd.masterEnabled && snd.spatialFoley}
                  onChange={() => {
                    const next = !(snd.masterEnabled && snd.spatialFoley);
                    updateSounds({
                      spatialFoley: next,
                      masterEnabled: next ? true : snd.masterEnabled,
                    });
                    if (next) playUiFeedback('play');
                  }}
                  ariaLabel="Toggle 3D Spatial Foley"
                />
              </div>

              {/* Minimalist Acoustic Spectrum Visualization */}
              <div className="rounded-[10px] bg-[#0D0F14] border border-white/[0.06] px-3 py-2">
                <AcousticWaveArt
                  intensity={snd.foleyIntensity}
                  active={snd.masterEnabled && snd.spatialFoley}
                />
              </div>

              {/* Foley Intensity Precision Slider */}
              <TactileSlider
                label="Foley Intensity"
                value={snd.foleyIntensity}
                min={0}
                max={100}
                step={5}
                displayValue={`${snd.foleyIntensity}%`}
                disabled={!snd.masterEnabled || !snd.spatialFoley}
                onChange={(val) => updateSounds({ foleyIntensity: val })}
              />

              {/* 4 Live Sound Preview Chips (1.2s Web Audio preview) */}
              <div className="space-y-2 pt-1 border-t border-white/[0.07]">
                <SectionHeading
                  title="Live sound preview"
                  meta={previewingSoundId ? 'Playing · 1.2s' : 'Tap to audition'}
                />
                <div className="grid grid-cols-4 gap-2">
                  {FOLEY_PREVIEW_MODES.map((item) => {
                    const Icon = item.icon;
                    const active = previewingSoundId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handlePreviewFoley(item)}
                        className={`min-h-[44px] px-2 py-2 rounded-[10px] border flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-all active:scale-[0.97] ${
                          active
                            ? 'bg-[#20242C] border-[#38BDF8] text-[#F4F5F7]'
                            : 'bg-[#111317] border-white/[0.08] text-[#9CA3AF] hover:border-white/[0.16] hover:text-[#F4F5F7]'
                        }`}
                        aria-label={`Preview ${item.label} acoustic sound`}
                      >
                        <Icon
                          className={`w-3.5 h-3.5 ${
                            active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                          }`}
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Tactile Feedback Hairline Section */}
            <section className="space-y-2">
              <SectionHeading title="Tactile feedback & channels" />
              <div className="rounded-[14px] bg-[#171A20] border border-white/[0.08] px-4 divide-y divide-white/[0.07]">
                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      UI Micro-Clicks
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Subtle playback &amp; cinema confirmation tones
                    </div>
                  </div>
                  <SwitchControl
                    checked={snd.uiFeedback}
                    onChange={() => {
                      const next = !snd.uiFeedback;
                      updateSounds({ uiFeedback: next });
                      if (next) playUiFeedback('tap');
                    }}
                    ariaLabel="Toggle UI Micro-Clicks"
                  />
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Haptic Detents
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Tactile crown ticks on timeline scrubbing &amp; stops
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.hapticsEnabled}
                    onChange={() => {
                      const next = !settings.hapticsEnabled;
                      onUpdateSettings({ hapticsEnabled: next });
                      if (next) triggerCrownTick(0.8);
                    }}
                    ariaLabel="Toggle Haptic Detents"
                  />
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Scrubber Ticks
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Watch-escapement ticks while dragging timeline
                    </div>
                  </div>
                  <SwitchControl
                    checked={snd.scrubberTicks}
                    onChange={() => {
                      const next = !snd.scrubberTicks;
                      updateSounds({ scrubberTicks: next });
                      if (next) playScrubberTick(0.5);
                    }}
                    ariaLabel="Toggle Scrubber Ticks"
                  />
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Stop Arrival Chimes
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Soft harmonic marimba cue on key stops
                    </div>
                  </div>
                  <SwitchControl
                    checked={snd.arrivalChimes}
                    onChange={() => {
                      const next = !snd.arrivalChimes;
                      updateSounds({ arrivalChimes: next });
                      if (next) playArrivalChime('visit');
                    }}
                    ariaLabel="Toggle Stop Arrival Chimes"
                  />
                </div>

                <div className="py-3">
                  <TactileSlider
                    label="Master Output Volume"
                    value={snd.masterVolume}
                    min={0}
                    max={100}
                    step={5}
                    displayValue={`${snd.masterVolume}%`}
                    disabled={!snd.masterEnabled}
                    onChange={(val) => updateSounds({ masterVolume: val })}
                  />
                </div>
              </div>
            </section>
          </>
        )}

        {/* ===============================================================
            TAB 3 — PLAYBACK (Camera & Timeline Behavior)
           =============================================================== */}
        {activeTab === 'PLAYBACK' && (
          <>
            {/* Timeline Pacing 2-Column Visual Cards */}
            <section className="space-y-2.5">
              <SectionHeading title="Timeline pacing" />
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    {
                      id: 'story' as TimelineScaleMode,
                      title: 'Story-Time',
                      subtitle:
                        'Focuses on travel legs, trims overnight home stays',
                    },
                    {
                      id: 'clock' as TimelineScaleMode,
                      title: '24h Real Time',
                      subtitle: 'Linear full-day wall clock from 00:00 to 24:00',
                    },
                  ] as const
                ).map((item) => {
                  const active = (settings.timelineScaleMode ?? 'story') === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerCrownTick(0.45);
                        onUpdateSettings({ timelineScaleMode: item.id });
                      }}
                      className={`rounded-[14px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.98] flex flex-col ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] ring-1 ring-[#38BDF8]/30'
                          : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1C2028]'
                      }`}
                    >
                      <div className="relative aspect-[140/54] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                        <TimelineModeArt mode={item.id} />
                      </div>
                      <div className="px-3 py-2.5 flex-1">
                        <div className="text-[13px] font-semibold text-[#F4F5F7]">
                          {item.title}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[#8B92A0] leading-snug">
                          {item.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Default Camera Behavior 3-Column Visual Cards */}
            <section className="space-y-2.5">
              <SectionHeading title="Default camera behavior" />
              <div className="grid grid-cols-3 gap-2">
                {CAMERA_BEHAVIOR_OPTIONS.map((cam) => {
                  const active = defaultCamera === cam.id;
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerCrownTick(0.45);
                        onUpdateSettings({ defaultCameraMode: cam.id });
                        onSelectCameraMode?.(cam.id);
                      }}
                      className={`rounded-[14px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.98] flex flex-col ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] ring-1 ring-[#38BDF8]/30'
                          : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1C2028]'
                      }`}
                    >
                      <div className="aspect-[96/56] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                        <CameraRigArt mode={cam.id} />
                      </div>
                      <div className="px-2.5 py-2">
                        <div className="text-[12.5px] font-semibold text-[#F4F5F7] leading-tight">
                          {cam.label}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-[#8B92A0] leading-tight truncate">
                          {cam.caption}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Units */}
            <section className="space-y-2">
              <SectionHeading title="Distance & speed units" />
              <SegmentedControl<UnitSystem>
                fullWidth
                value={settings.units}
                onChange={(u) => onUpdateSettings({ units: u })}
                ariaLabel="Measurement units"
                options={[
                  { id: 'METRIC', label: 'Metric (km)' },
                  { id: 'IMPERIAL', label: 'Imperial (mi)' },
                ]}
              />
            </section>

            {/* Motion Polish Hairline Switches */}
            <section className="space-y-2">
              <SectionHeading title="Motion polish" />
              <div className="rounded-[14px] bg-[#171A20] border border-white/[0.08] px-4 divide-y divide-white/[0.07]">
                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      World Awakening Entry
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Smooth architectural rise when loading a day
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.worldAwakening ?? true}
                    onChange={() =>
                      onUpdateSettings({
                        worldAwakening: !(settings.worldAwakening ?? true),
                      })
                    }
                    ariaLabel="Toggle World Awakening Entry"
                  />
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Auto-Dim HUD While Playing
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Softly fades top controls during uninterrupted playback
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.autoDimHud ?? true}
                    onChange={() =>
                      onUpdateSettings({
                        autoDimHud: !(settings.autoDimHud ?? true),
                      })
                    }
                    ariaLabel="Toggle Auto-Dim HUD While Playing"
                  />
                </div>

                <div className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Smart Pacing
                    </div>
                    <div className="text-[11.5px] text-[#8B92A0]">
                      Accelerates long stationary stays cleanly during replay
                    </div>
                  </div>
                  <SwitchControl
                    checked={settings.smartPacing}
                    onChange={() =>
                      onUpdateSettings({ smartPacing: !settings.smartPacing })
                    }
                    ariaLabel="Toggle Smart Pacing"
                  />
                </div>
              </div>
            </section>
          </>
        )}

        {/* ===============================================================
            TAB 4 — DATA (Timeline Archive & Storage)
           =============================================================== */}
        {activeTab === 'DATA' && (
          <>
            {/* Editorial Archive Health Card */}
            <section className="rounded-[14px] bg-[#171A20] border border-white/[0.08] overflow-hidden">
              <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <HardDrive
                    className="w-4 h-4 text-[#38BDF8] shrink-0"
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[#F4F5F7] truncate">
                      {savedFileName || 'Timeline.json'}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-[#8B92A0]">
                      {savedFormat === 'chronomap'
                        ? '.chronomap binary archive'
                        : savedFileName
                          ? 'On-device JSON archive'
                          : 'Sample / offline session'}
                      {savedFileSizeBytes ? ` · ${formatBytes(savedFileSizeBytes)}` : ''}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-[6px] bg-[#20242C] border border-white/[0.08] text-[10px] font-mono text-[#D1D5DB] shrink-0">
                  Offline
                </span>
              </div>

              <div className="grid grid-cols-2 divide-x divide-y divide-white/[0.07]">
                <div className="px-4 py-3">
                  <div className="text-[11px] text-[#8B92A0]">Indexed days</div>
                  <div className="mt-0.5 text-[15px] font-mono font-semibold tabular-nums text-[#F4F5F7]">
                    {dayCount.toLocaleString()}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] text-[#8B92A0]">Lifetime distance</div>
                  <div className="mt-0.5 text-[15px] font-mono font-semibold tabular-nums text-[#F4F5F7]">
                    {formatDistance(totalDistanceM, settings.units)}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] text-[#8B92A0]">Cached map tiles</div>
                  <div className="mt-0.5 text-[14px] font-mono font-semibold tabular-nums text-[#F4F5F7]">
                    {ramTelemetry.size.toLocaleString()} RAM
                    {diskTileCount !== null
                      ? ` · ${diskTileCount.toLocaleString()} disk`
                      : ''}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] text-[#8B92A0]">RAM LRU budget</div>
                  <div className="mt-0.5 text-[14px] font-mono font-semibold tabular-nums text-[#F4F5F7]">
                    {formatBytes(ramTelemetry.totalBytes)} / {ramBudgetMb} MB
                  </div>
                </div>
              </div>
            </section>

            {/* Primary Alabaster Import Action */}
            {onOpenOptimizerStudio && (
              <button
                type="button"
                onClick={() => {
                  triggerCrownTick(0.5);
                  onClose();
                  onOpenOptimizerStudio();
                }}
                className="w-full min-h-[48px] px-4 py-3 rounded-[12px] btn-primary-alabaster text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-transform duration-100 active:scale-[0.98]"
              >
                <Upload className="w-4 h-4" strokeWidth={1.8} />
                <span>Import New Timeline.json</span>
              </button>
            )}

            {/* Grouped Secondary Actions (Clean Hairline Rows) */}
            <section className="rounded-[14px] bg-[#171A20] border border-white/[0.08] divide-y divide-white/[0.07] overflow-hidden">
              {savedFileName &&
                savedFormat !== 'chronomap' &&
                onUpgradeCachedTimeline && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onUpgradeCachedTimeline();
                    }}
                    className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#20242C] transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Sparkles
                        className="w-4 h-4 text-[#38BDF8] shrink-0"
                        strokeWidth={ICON_STROKE_WIDTH}
                      />
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#F4F5F7]">
                          Optimize Cached Archive
                        </div>
                        <div className="text-[11px] text-[#8B92A0]">
                          Pack into instant-open .chronomap binary
                        </div>
                      </div>
                    </div>
                    <Play className="w-3.5 h-3.5 text-[#8B92A0] shrink-0" strokeWidth={1.6} />
                  </button>
                )}

              {(savedFormat === 'chronomap' || hasCompiledArchiveReady) &&
                onExportChronoMapArchive && (
                  <button
                    type="button"
                    disabled={isExportingArchive}
                    onClick={onExportChronoMapArchive}
                    className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#20242C] transition-colors disabled:opacity-50"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {isExportingArchive ? (
                        <Loader2
                          className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0"
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      ) : (
                        <Download
                          className="w-4 h-4 text-[#8B92A0] shrink-0"
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      )}
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#F4F5F7]">
                          Export .chronomap Backup
                        </div>
                        <div className="text-[11px] text-[#8B92A0]">
                          Save portable compiled binary to device
                        </div>
                      </div>
                    </div>
                  </button>
                )}

              {deletedDayCount > 0 && (
                <button
                  type="button"
                  onClick={onRestoreDeletedDays}
                  className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#20242C] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <RotateCcw
                      className="w-4 h-4 text-[#38BDF8] shrink-0"
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium text-[#F4F5F7]">
                        Restore Hidden Days
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-[#8B92A0]">
                        {deletedDayCount} hidden {deletedDayCount === 1 ? 'day' : 'days'} recoverable
                      </div>
                    </div>
                  </div>
                  <span className="text-[12px] font-medium text-[#38BDF8] shrink-0">
                    Restore
                  </span>
                </button>
              )}

              <button
                type="button"
                disabled={clearingTiles}
                onClick={() => void handleClearTileCache()}
                className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#20242C] transition-colors disabled:opacity-50"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {clearingTiles ? (
                    <Loader2
                      className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0"
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                  ) : (
                    <Trash2
                      className="w-4 h-4 text-[#8B92A0] shrink-0"
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      Clear Map Tile Cache
                    </div>
                    <div className="text-[11px] text-[#8B92A0]">
                      Frees RAM LRU &amp; offline basemap tile storage
                    </div>
                  </div>
                </div>
                <span className="text-[12px] font-medium text-[#9CA3AF] shrink-0">
                  Clear
                </span>
              </button>
            </section>

            {/* Safely Separated Destructive Action with Inline Confirmation Guard */}
            <section className="rounded-[14px] bg-[#171A20] border border-white/[0.08] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    Reset Custom Place Names &amp; Favorites
                  </div>
                  <div className="text-[11px] text-[#8B92A0] mt-0.5">
                    Clears custom place nicknames, categories, and starred days
                  </div>
                </div>
                {!confirmingResetPlaces && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerCrownTick(0.4);
                      setConfirmingResetPlaces(true);
                    }}
                    className="min-h-[38px] px-3 py-1.5 rounded-[9px] bg-[#20242C] hover:bg-rose-500/15 border border-white/[0.08] hover:border-rose-400/35 text-[12px] font-medium text-rose-300 transition-colors shrink-0"
                  >
                    Reset
                  </button>
                )}
              </div>

              {confirmingResetPlaces && (
                <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-rose-300">
                    Reset all custom names &amp; favorites?
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmingResetPlaces(false)}
                      className="min-h-[36px] px-3 py-1.5 rounded-[9px] bg-[#20242C] text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmingResetPlaces(false);
                        onResetCustomPlacesAndFavorites?.();
                      }}
                      className="min-h-[36px] px-3 py-1.5 rounded-[9px] bg-rose-500/20 border border-rose-400/40 text-[12px] font-semibold text-rose-200 hover:bg-rose-500/30"
                    >
                      Confirm Reset
                    </button>
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Quiet Colophon Footer */}
      <div
        className="shrink-0 px-5 pt-2.5 border-t border-white/[0.08] bg-[#111317] flex items-center justify-between text-[11px] text-[#6B7280]"
        style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
      >
        <span className="font-mono tabular-nums text-[#8B92A0]">
          ChronoMap {APP_VERSION} · 100% Offline Archive
        </span>
        <span className="text-[#6B7280]">Private</span>
      </div>
    </SheetShell>
  );
}
