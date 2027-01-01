import { useEffect } from 'react';
import {
  Activity,
  Box,
  Boxes,
  Compass,
  Eye,
  Gauge,
  Ghost,
  Globe,
  Hand,
  Landmark,
  Layers,
  Map as MapIcon,
  MapPin,
  Moon,
  Navigation2,
  Radar,
  RotateCcw,
  Sun,
  TrainFront,
} from 'lucide-react';
import type {
  AppSettings,
  CameraMode,
  CorridorMatchResult,
  GhostMode,
  MapStyleId,
  SolarPhase,
} from '../types/timeline';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { triggerCrownTick } from '../utils/haptics';
import {
  BUILDING_3D_ZOOM_PRESETS,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
} from '../utils/settings';
import { MapStyleTileArt } from './hub/VisualArtwork';
import {
  ModalHeader,
  SectionHeading,
  SegmentedControl,
  SheetShell,
  SwitchControl,
} from './ui/SurfacePrimitives';

export { BUILDING_3D_ZOOM_PRESETS };

export type SignatureLookId =
  | 'DYNAMIC_CINEMA'
  | 'MIDNIGHT_FLIGHT'
  | 'MUSEUM_CLAY'
  | 'TELEMETRY';

export interface SignatureLookMeta {
  id: SignatureLookId;
  label: string;
  caption: string;
}

export const CURATED_SIGNATURE_LOOKS: readonly SignatureLookMeta[] = [
  { id: 'DYNAMIC_CINEMA', label: 'Dynamic Cinema', caption: 'Live sun · 3D' },
  { id: 'MIDNIGHT_FLIGHT', label: 'Midnight Flight', caption: 'Night · Headlights' },
  { id: 'MUSEUM_CLAY', label: 'Museum Clay', caption: 'Maquette · 3D' },
  { id: 'TELEMETRY', label: 'Telemetry', caption: 'LiDAR · Cockpit' },
] as const;

export function buildSignatureLookPatch(
  current: AppSettings,
  lookId: SignatureLookId
): Partial<AppSettings> {
  switch (lookId) {
    case 'DYNAMIC_CINEMA':
      return {
        mapStyle: 'DYNAMIC',
        enable3D: true,
        solarSync: true,
        graphics: {
          ...current.graphics,
          spaceTimeCube: false,
          scenery3D: true,
          buildingShadows: true,
          waterReflections: true,
          transportCrafts3D: true,
          cockpitHud: false,
        },
      };
    case 'MIDNIGHT_FLIGHT':
      return {
        mapStyle: 'DARK',
        enable3D: true,
        graphics: {
          ...current.graphics,
          spaceTimeCube: false,
          scenery3D: true,
          transportCrafts3D: true,
          routeGlowIntensity: Math.max(105, current.graphics.routeGlowIntensity),
          nightIntensity: Math.max(105, current.graphics.nightIntensity),
          cockpitHud: false,
        },
      };
    case 'MUSEUM_CLAY':
      return {
        mapStyle: 'clay',
        enable3D: true,
        graphics: {
          ...current.graphics,
          spaceTimeCube: false,
          scenery3D: true,
          buildingShadows: true,
          cockpitHud: false,
        },
      };
    case 'TELEMETRY':
    default:
      return {
        mapStyle: 'lidar',
        enable3D: true,
        graphics: {
          ...current.graphics,
          spaceTimeCube: false,
          scenery3D: true,
          transportCrafts3D: true,
          cockpitHud: true,
        },
      };
  }
}

export function isSignatureLookActive(
  settings: AppSettings,
  lookId: SignatureLookId
): boolean {
  if (!settings.enable3D || settings.graphics.spaceTimeCube) return false;
  switch (lookId) {
    case 'DYNAMIC_CINEMA':
      return settings.mapStyle === 'DYNAMIC' && !settings.graphics.cockpitHud;
    case 'MIDNIGHT_FLIGHT':
      return (
        settings.mapStyle === 'DARK' &&
        settings.graphics.transportCrafts3D &&
        !settings.graphics.cockpitHud
      );
    case 'MUSEUM_CLAY':
      return settings.mapStyle === 'clay' && !settings.graphics.cockpitHud;
    case 'TELEMETRY':
      return settings.mapStyle === 'lidar' && settings.graphics.cockpitHud;
    default:
      return false;
  }
}

function formatPreviewHour(hour: number): string {
  const clamped = Math.min(23, Math.max(5, Number.isFinite(hour) ? hour : 12));
  const wholeHours = Math.floor(clamped);
  const mins = Math.round((clamped - wholeHours) * 60);
  const hh = String(mins === 60 ? wholeHours + 1 : wholeHours).padStart(2, '0');
  const mm = String(mins === 60 ? 0 : mins).padStart(2, '0');
  return `${hh}:${mm}`;
}

export type PerspectiveMode = 'CITY_3D' | 'FLAT_2D' | 'SPACE_TIME';

export function resolvePerspectiveMode(
  enable3D: boolean,
  spaceTimeCube: boolean
): PerspectiveMode {
  if (spaceTimeCube) return 'SPACE_TIME';
  return enable3D ? 'CITY_3D' : 'FLAT_2D';
}

export function buildPerspectiveSettingsPatch(
  current: AppSettings,
  mode: PerspectiveMode
): Partial<AppSettings> {
  if (mode === 'SPACE_TIME') {
    return {
      enable3D: true,
      graphics: {
        ...current.graphics,
        spaceTimeCube: true,
      },
    };
  }
  if (mode === 'CITY_3D') {
    return {
      enable3D: true,
      graphics: {
        ...current.graphics,
        spaceTimeCube: false,
      },
    };
  }
  return {
    enable3D: false,
    graphics: {
      ...current.graphics,
      spaceTimeCube: false,
    },
  };
}

export interface MapStyleSwatchMeta {
  id: MapStyleId;
  label: string;
  caption: string;
}

export const MAP_STYLE_SWATCHES: readonly MapStyleSwatchMeta[] = [
  { id: 'DAYLIGHT', label: 'Day', caption: 'Crisp cartography' },
  { id: 'DARK', label: 'Night', caption: 'Obsidian dark' },
  { id: 'DYNAMIC', label: 'Dynamic', caption: 'Live solar cycle' },
  { id: 'SATELLITE', label: 'Satellite', caption: 'Orbital imagery' },
  { id: 'clay', label: 'Clay', caption: 'Plaster maquette' },
  { id: 'lidar', label: 'LiDAR', caption: 'Telemetry scan' },
] as const;

export const PERSPECTIVE_OPTIONS: ReadonlyArray<{
  id: PerspectiveMode;
  label: string;
}> = [
  { id: 'CITY_3D', label: '3D City' },
  { id: 'FLAT_2D', label: '2D Flat' },
  { id: 'SPACE_TIME', label: 'Space-Time' },
];

export const CAMERA_MODE_OPTIONS: ReadonlyArray<{
  id: CameraMode;
  label: string;
}> = [
  { id: 'CHASE', label: 'Chase' },
  { id: 'DRONE', label: 'Drone' },
  { id: 'FREE', label: 'Free' },
  { id: 'OVERVIEW', label: 'Overview' },
];

export interface MapVisualsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  cameraMode: CameraMode;
  onSelectCameraMode: (mode: CameraMode) => void;
  hasActiveTrip: boolean;
  corridorMatch: CorridorMatchResult | null;
  ghostMode: GhostMode;
  onSelectGhostMode: (mode: GhostMode) => void;
  solarPreviewHour?: number | null;
  onChangeSolarPreviewHour?: (hour: number | null) => void;
  liveSolarHour?: number;
  liveSolarPhase?: SolarPhase;
  cityVeinsActive?: boolean;
  onToggleCityVeins?: () => void;
  globeModeActive?: boolean;
  onToggleGlobeMode?: () => void;
  hasTimelineData?: boolean;
}

export function MapVisualsSheet({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  cameraMode,
  onSelectCameraMode,
  hasActiveTrip,
  corridorMatch,
  ghostMode,
  onSelectGhostMode,
  solarPreviewHour = null,
  onChangeSolarPreviewHour,
  liveSolarHour = 12,
  liveSolarPhase = 'Daylight',
  cityVeinsActive = false,
  onToggleCityVeins,
  globeModeActive = false,
  onToggleGlobeMode,
  hasTimelineData = false,
}: MapVisualsSheetProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const perspective = resolvePerspectiveMode(
    settings.enable3D,
    settings.graphics.spaceTimeCube
  );
  const ghostMatchCount = corridorMatch?.matchCount ?? 0;
  const compactCameraValue: 'CHASE' | 'FREE' | 'OVERVIEW' =
    cameraMode === 'FREE'
      ? 'FREE'
      : cameraMode === 'OVERVIEW'
        ? 'OVERVIEW'
        : 'CHASE';

  const updateGraphicToggle = (
    key: 'stopDioramas3D' | 'transportCrafts3D' | 'cockpitHud',
    value: boolean
  ) => {
    onUpdateSettings({
      graphics: {
        ...settings.graphics,
        [key]: value,
      },
    });
  };

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Map Layers and Visuals"
      align="bottom"
      maxWidthClass="sm:max-w-[480px]"
      maxHeightClass="max-h-[86vh]"
    >
      <ModalHeader
        title="Map Visuals"
        subtitle="Style, perspective & live scene layers"
        icon={
          <Layers
            className="w-4 h-4 text-[#8B92A0]"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        }
        onClose={onClose}
        closeLabel="Close Map Visuals"
        showDragHandle
      />

      <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-5 safe-bottom-dock">
        {/* 1. Curated Signature Looks — Horizontal Scrollable Pills */}
        <section className="space-y-2">
          <SectionHeading title="Curated looks" />
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar -mx-5 px-5 pb-0.5">
            {CURATED_SIGNATURE_LOOKS.map((look) => {
              const active = isSignatureLookActive(settings, look.id);
              const Icon =
                look.id === 'DYNAMIC_CINEMA'
                  ? Sun
                  : look.id === 'MIDNIGHT_FLIGHT'
                    ? Moon
                    : look.id === 'MUSEUM_CLAY'
                      ? Landmark
                      : Radar;
              return (
                <button
                  key={look.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    triggerCrownTick(0.5);
                    if (look.id !== 'DYNAMIC_CINEMA') {
                      onChangeSolarPreviewHour?.(null);
                    }
                    onUpdateSettings(buildSignatureLookPatch(settings, look.id));
                  }}
                  className={`min-h-[44px] px-3.5 py-2 rounded-full border inline-flex items-center gap-2 shrink-0 whitespace-nowrap transition-all duration-150 active:scale-[0.97] ${
                    active
                      ? 'bg-[#20242C] border-[#F4F5F7] text-[#F4F5F7]'
                      : 'bg-[#171A20] border-white/[0.08] text-[#D1D5DB] hover:border-white/[0.16] hover:bg-[#20242C]'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                    }`}
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="text-[12.5px] font-medium">{look.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Map Style Visual Gallery (3 x 2 Grid using MapStyleTileArt) */}
        <section className="space-y-2.5">
          <SectionHeading title="Map style" />
          <div className="grid grid-cols-3 gap-2.5">
            {MAP_STYLE_SWATCHES.map((swatch) => {
              const active = settings.mapStyle === swatch.id;
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    triggerCrownTick(0.45);
                    if (swatch.id !== 'DYNAMIC') {
                      onChangeSolarPreviewHour?.(null);
                    }
                    onUpdateSettings({ mapStyle: swatch.id });
                  }}
                  className={`group rounded-[12px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.97] ${
                    active
                      ? 'border-[#F4F5F7] bg-[#20242C] ring-1 ring-[#F4F5F7]/30'
                      : 'border-white/[0.08] bg-[#171A20] hover:border-white/[0.16] hover:bg-[#1C2028]'
                  }`}
                >
                  <div className="relative aspect-[15/8] w-full overflow-hidden border-b border-white/[0.06] bg-[#0D0F14]">
                    <MapStyleTileArt styleId={swatch.id} />
                    {active && (
                      <span
                        className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#38BDF8]"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="px-2.5 py-2">
                    <div
                      className={`text-[12px] font-semibold leading-tight truncate ${
                        active ? 'text-[#F4F5F7]' : 'text-[#D1D5DB]'
                      }`}
                    >
                      {swatch.label}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Dynamic Sun Scrubber — Shown Smoothly ONLY When Dynamic Style Is Active */}
          {settings.mapStyle === 'DYNAMIC' && (
            <div className="p-3.5 rounded-[14px] bg-[#171A20] border border-white/[0.08] space-y-2 animate-scrim-in">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Sun
                    className="w-4 h-4 text-[#38BDF8] shrink-0"
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="text-[12.5px] font-semibold text-[#F4F5F7]">
                    Sun Time
                  </span>
                  <span className="text-[12px] font-mono tabular-nums text-[#9CA3AF]">
                    {formatPreviewHour(solarPreviewHour ?? liveSolarHour)} · {liveSolarPhase}
                  </span>
                </div>
                {solarPreviewHour !== null && onChangeSolarPreviewHour ? (
                  <button
                    type="button"
                    onClick={() => {
                      triggerCrownTick(0.4);
                      onChangeSolarPreviewHour(null);
                    }}
                    className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#20242C] border border-white/[0.14] text-[11px] font-medium text-[#F4F5F7] hover:bg-[#272B33] transition-colors shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" strokeWidth={1.6} />
                    <span>Sync</span>
                  </button>
                ) : (
                  <span className="text-[11px] font-mono text-[#6B7280] shrink-0">
                    Synced
                  </span>
                )}
              </div>
              <div className="min-h-[44px] flex items-center touch-none">
                <input
                  type="range"
                  min={5}
                  max={23}
                  step={0.1}
                  value={Math.min(23, Math.max(5, solarPreviewHour ?? liveSolarHour))}
                  onChange={(e) => {
                    const nextVal = parseFloat(e.target.value);
                    if (Number.isFinite(nextVal)) {
                      onChangeSolarPreviewHour?.(Number(nextVal.toFixed(1)));
                    }
                  }}
                  aria-label="Preview Sun Time"
                  className="tactile-range cursor-pointer"
                  style={{
                    height: '6px',
                    background:
                      'linear-gradient(90deg, #1E293B 0%, #D97742 18%, #6FA9E8 46%, #E08A4F 76%, #0F172A 100%)',
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#6B7280] -mt-1.5">
                <span>Dawn</span>
                <span>Midday</span>
                <span>Dusk</span>
                <span>Night</span>
              </div>
            </div>
          )}
        </section>

        {/* 3. Perspective & Camera Segmented Controls */}
        <section className="space-y-3">
          <div className="space-y-2">
            <SectionHeading title="Perspective" />
            <SegmentedControl<PerspectiveMode>
              fullWidth
              ariaLabel="Map perspective"
              value={perspective}
              onChange={(mode) =>
                onUpdateSettings(buildPerspectiveSettingsPatch(settings, mode))
              }
              options={[
                {
                  id: 'CITY_3D',
                  label: '3D City',
                  icon: <Box className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                },
                {
                  id: 'FLAT_2D',
                  label: '2D Flat',
                  icon: <MapIcon className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                },
                {
                  id: 'SPACE_TIME',
                  label: 'Space-Time',
                  icon: <Boxes className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                },
              ]}
            />
          </div>

          {hasActiveTrip && (
            <div className="space-y-2">
              <SectionHeading title="Camera" />
              <SegmentedControl<'CHASE' | 'FREE' | 'OVERVIEW'>
                fullWidth
                ariaLabel="Camera mode"
                value={compactCameraValue}
                onChange={(mode) => onSelectCameraMode(mode)}
                options={[
                  {
                    id: 'CHASE',
                    label: 'Chase',
                    icon: <Navigation2 className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                  },
                  {
                    id: 'FREE',
                    label: 'Free',
                    icon: <Hand className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                  },
                  {
                    id: 'OVERVIEW',
                    label: 'Overview',
                    icon: <Eye className="w-3.5 h-3.5 shrink-0" strokeWidth={ICON_STROKE_WIDTH} />,
                  },
                ]}
              />
            </div>
          )}
        </section>

        {/* 4. 2-Column Quick Switches Grid */}
        <section className="space-y-2.5">
          <SectionHeading title="Quick toggles" />
          <div className="grid grid-cols-2 gap-2.5">
            {/* Stop Callouts */}
            <button
              type="button"
              role="switch"
              aria-checked={settings.graphics.stopDioramas3D}
              onClick={() => {
                triggerCrownTick(0.45);
                updateGraphicToggle(
                  'stopDioramas3D',
                  !settings.graphics.stopDioramas3D
                );
              }}
              className={`min-h-[60px] p-3 rounded-[14px] border text-left flex items-center justify-between gap-2 transition-all active:scale-[0.98] ${
                settings.graphics.stopDioramas3D
                  ? 'bg-[#20242C] border-[#38BDF8]/50'
                  : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <MapPin
                    className={`w-3.5 h-3.5 shrink-0 ${
                      settings.graphics.stopDioramas3D ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                    }`}
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="text-[12.5px] font-semibold text-[#F4F5F7] truncate">
                    Stop Callouts
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[#8B92A0]">
                  {settings.graphics.stopDioramas3D ? 'Visible' : 'Hidden'}
                </div>
              </div>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  settings.graphics.stopDioramas3D ? 'bg-[#38BDF8]' : 'bg-white/15'
                }`}
                aria-hidden="true"
              />
            </button>

            {/* 3D Crafts */}
            <button
              type="button"
              role="switch"
              aria-checked={settings.graphics.transportCrafts3D}
              onClick={() => {
                triggerCrownTick(0.45);
                updateGraphicToggle(
                  'transportCrafts3D',
                  !settings.graphics.transportCrafts3D
                );
              }}
              className={`min-h-[60px] p-3 rounded-[14px] border text-left flex items-center justify-between gap-2 transition-all active:scale-[0.98] ${
                settings.graphics.transportCrafts3D
                  ? 'bg-[#20242C] border-[#38BDF8]/50'
                  : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <TrainFront
                    className={`w-3.5 h-3.5 shrink-0 ${
                      settings.graphics.transportCrafts3D ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                    }`}
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="text-[12.5px] font-semibold text-[#F4F5F7] truncate">
                    3D Crafts
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[#8B92A0]">
                  {settings.graphics.transportCrafts3D ? 'Vehicles on' : 'Minimal puck'}
                </div>
              </div>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  settings.graphics.transportCrafts3D ? 'bg-[#38BDF8]' : 'bg-white/15'
                }`}
                aria-hidden="true"
              />
            </button>

            {/* Earth Globe */}
            <button
              type="button"
              role="switch"
              aria-checked={globeModeActive || (settings.globeProjection ?? true)}
              onClick={() => {
                triggerCrownTick(0.45);
                if (onToggleGlobeMode) {
                  onToggleGlobeMode();
                  if (!globeModeActive) onClose();
                } else {
                  onUpdateSettings({
                    globeProjection: !(settings.globeProjection ?? true),
                  });
                }
              }}
              className={`min-h-[60px] p-3 rounded-[14px] border text-left flex items-center justify-between gap-2 transition-all active:scale-[0.98] ${
                globeModeActive
                  ? 'bg-[#20242C] border-[#38BDF8]/60'
                  : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16]'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <Globe
                    className={`w-3.5 h-3.5 shrink-0 ${
                      globeModeActive || settings.globeProjection
                        ? 'text-[#38BDF8]'
                        : 'text-[#8B92A0]'
                    }`}
                    strokeWidth={ICON_STROKE_WIDTH}
                  />
                  <span className="text-[12.5px] font-semibold text-[#F4F5F7] truncate">
                    Earth Globe
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[#8B92A0] truncate">
                  {globeModeActive ? 'Active view' : 'Orbital view'}
                </div>
              </div>
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  globeModeActive ? 'bg-[#38BDF8]' : 'bg-white/15'
                }`}
                aria-hidden="true"
              />
            </button>

            {/* Chrono-Ghost (shows matching run count when corridor matches exist) */}
            {corridorMatch && ghostMatchCount >= 1 ? (
              <button
                type="button"
                role="switch"
                aria-checked={ghostMode !== 'OFF'}
                onClick={() => {
                  triggerCrownTick(0.45);
                  onSelectGhostMode(ghostMode === 'OFF' ? 'BEST' : 'OFF');
                }}
                className={`min-h-[60px] p-3 rounded-[14px] border text-left flex items-center justify-between gap-2 transition-all active:scale-[0.98] ${
                  ghostMode !== 'OFF'
                    ? 'bg-[#20242C] border-[#38BDF8]/50'
                    : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Ghost
                      className={`w-3.5 h-3.5 shrink-0 ${
                        ghostMode !== 'OFF' ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                      }`}
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                    <span className="text-[12.5px] font-semibold text-[#F4F5F7] truncate">
                      Chrono-Ghost
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[#8B92A0] truncate">
                    {ghostMatchCount} {ghostMatchCount === 1 ? 'run' : 'runs'}
                  </div>
                </div>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    ghostMode !== 'OFF' ? 'bg-[#38BDF8]' : 'bg-white/15'
                  }`}
                  aria-hidden="true"
                />
              </button>
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={settings.graphics.cockpitHud}
                onClick={() => {
                  triggerCrownTick(0.45);
                  updateGraphicToggle('cockpitHud', !settings.graphics.cockpitHud);
                }}
                className={`min-h-[60px] p-3 rounded-[14px] border text-left flex items-center justify-between gap-2 transition-all active:scale-[0.98] ${
                  settings.graphics.cockpitHud
                    ? 'bg-[#20242C] border-[#38BDF8]/50'
                    : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Gauge
                      className={`w-3.5 h-3.5 shrink-0 ${
                        settings.graphics.cockpitHud ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                      }`}
                      strokeWidth={ICON_STROKE_WIDTH}
                    />
                    <span className="text-[12.5px] font-semibold text-[#F4F5F7] truncate">
                      Cockpit HUD
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#8B92A0]">
                    {settings.graphics.cockpitHud ? 'Telemetry on' : 'Hidden'}
                  </div>
                </div>
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    settings.graphics.cockpitHud ? 'bg-[#38BDF8]' : 'bg-white/15'
                  }`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>

          {/* Chrono-Ghost Profile Picker (when active) */}
          {corridorMatch && ghostMatchCount >= 1 && ghostMode !== 'OFF' && (
            <SegmentedControl<GhostMode>
              fullWidth
              size="sm"
              ariaLabel="Chrono-Ghost pace profile"
              value={ghostMode}
              onChange={onSelectGhostMode}
              options={[
                { id: 'BEST', label: 'Best Run' },
                { id: 'AVG', label: 'Average' },
                ...(corridorMatch.prevGhost &&
                corridorMatch.bestGhost &&
                corridorMatch.prevGhost.sourceTripId !==
                  corridorMatch.bestGhost.sourceTripId
                  ? [{ id: 'PREV' as GhostMode, label: 'Previous' }]
                  : []),
              ]}
            />
          )}
        </section>

        {/* 5. Secondary Scene Controls (Hairline List) */}
        <section className="rounded-[14px] bg-[#171A20] border border-white/[0.08] px-4 divide-y divide-white/[0.07]">
          {onToggleCityVeins && hasTimelineData && (
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Activity
                  className={`w-4 h-4 shrink-0 ${
                    cityVeinsActive ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                  }`}
                  strokeWidth={ICON_STROKE_WIDTH}
                />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    City Veins
                  </div>
                  <div className="text-[11.5px] text-[#8B92A0] truncate">
                    All-time arterial flow &amp; 24h heartbeat
                  </div>
                </div>
              </div>
              <SwitchControl
                checked={cityVeinsActive}
                onChange={() => {
                  onToggleCityVeins();
                  if (!cityVeinsActive) onClose();
                }}
                ariaLabel="Toggle City Veins"
              />
            </div>
          )}

          {settings.enable3D && (
            <div className="py-3 space-y-2">
              <SectionHeading
                title="3D buildings cutoff"
                meta={`z${(settings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM).toFixed(1)}`}
              />
              <SegmentedControl<string>
                fullWidth
                size="sm"
                ariaLabel="3D buildings cutoff"
                value={
                  BUILDING_3D_ZOOM_PRESETS.find(
                    (p) =>
                      Math.abs(
                        (settings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM) -
                          p.zoom
                      ) < 0.05
                  )?.id ?? 'BALANCED'
                }
                onChange={(id) => {
                  const found = BUILDING_3D_ZOOM_PRESETS.find((p) => p.id === id);
                  if (found) onUpdateSettings({ building3dMinZoom: found.zoom });
                }}
                options={BUILDING_3D_ZOOM_PRESETS.map((p) => ({
                  id: p.id,
                  label: `${p.label} · ${p.tag}`,
                }))}
              />
            </div>
          )}

          {corridorMatch && ghostMatchCount >= 1 && (
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Gauge
                  className={`w-4 h-4 shrink-0 ${
                    settings.graphics.cockpitHud ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                  }`}
                  strokeWidth={ICON_STROKE_WIDTH}
                />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    Cockpit Telemetry
                  </div>
                  <div className="text-[11.5px] text-[#8B92A0] truncate">
                    Heading tape &amp; elevation profile
                  </div>
                </div>
              </div>
              <SwitchControl
                checked={settings.graphics.cockpitHud}
                onChange={() =>
                  updateGraphicToggle('cockpitHud', !settings.graphics.cockpitHud)
                }
                ariaLabel="Toggle Cockpit Telemetry"
              />
            </div>
          )}
        </section>

        {/* Recenter CTA when camera is detached in FREE mode */}
        {hasActiveTrip && cameraMode === 'FREE' && (
          <button
            type="button"
            onClick={() => {
              triggerCrownTick(0.5);
              onSelectCameraMode('CHASE');
              onClose();
            }}
            className="w-full min-h-[48px] px-4 py-3 rounded-[12px] btn-primary-alabaster text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-transform duration-100 active:scale-[0.98]"
          >
            <Compass className="w-4 h-4" strokeWidth={1.7} />
            <span>Recenter on Route</span>
          </button>
        )}
      </div>
    </SheetShell>
  );
}
