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
  Video,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  CameraMode,
  CorridorMatchResult,
  GhostMode,
  MapStyleId,
  SolarPhase,
} from '../types/timeline';
import {
  BUILDING_3D_ZOOM_PRESETS,
  DEFAULT_BUILDING_3D_MIN_ZOOM,
} from '../utils/settings';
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

function MapStyleSwatchPreview({ styleId }: { styleId: MapStyleId }) {
  switch (styleId) {
    case 'DAYLIGHT':
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <rect width="120" height="46" fill="#E8E4DB" />
          <path d="M0 30 Q36 26 70 36 T120 26 L120 46 L0 46 Z" fill="#C4DCF0" />
          <path d="M10 42 L44 24 L82 28 L112 8" fill="none" stroke="#FFFFFF" strokeWidth="4" strokeLinecap="round" />
          <path d="M16 38 L46 22 L80 26 L106 10" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
          <rect x="26" y="10" width="14" height="9" rx="1.5" fill="#D5CFC3" />
          <rect x="64" y="8" width="18" height="10" rx="1.5" fill="#D5CFC3" />
        </svg>
      );
    case 'DARK':
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <rect width="120" height="46" fill="#0E1117" />
          <path d="M0 32 Q42 26 78 36 T120 28 L120 46 L0 46 Z" fill="#131E30" />
          <path d="M8 40 L48 22 L84 26 L114 8" fill="none" stroke="#252B36" strokeWidth="3.5" strokeLinecap="round" />
          <path d="M16 36 L48 22 L82 25 L106 10" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
          <rect x="24" y="10" width="14" height="9" rx="1.5" fill="#1C212B" />
          <rect x="66" y="8" width="18" height="10" rx="1.5" fill="#1C212B" />
        </svg>
      );
    case 'DYNAMIC':
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <defs>
            <linearGradient id="swatch-dyn" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#1B2540" />
              <stop offset="52%" stopColor="#3B2F4A" />
              <stop offset="100%" stopColor="#C97E4B" />
            </linearGradient>
          </defs>
          <rect width="120" height="46" fill="url(#swatch-dyn)" />
          <circle cx="94" cy="14" r="6" fill="#FDE68A" opacity="0.88" />
          <path d="M12 38 L48 24 L82 28 L108 14" fill="none" stroke="#FBBF24" strokeWidth="2.2" strokeLinecap="round" />
          <rect x="20" y="12" width="14" height="10" rx="1.5" fill="rgba(15,23,42,0.55)" />
        </svg>
      );
    case 'SATELLITE':
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <rect width="120" height="46" fill="#1E2B24" />
          <path d="M0 24 Q34 18 68 30 T120 22 L120 46 L0 46 Z" fill="#182C3C" />
          <rect x="14" y="6" width="22" height="14" rx="2" fill="#2A3A2E" />
          <rect x="52" y="8" width="26" height="12" rx="2" fill="#313B32" />
          <rect x="86" y="6" width="20" height="14" rx="2" fill="#253429" />
          <path d="M14 38 L48 22 L82 26 L108 11" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case 'clay':
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <rect width="120" height="46" fill="#DDD7CC" />
          <rect x="18" y="12" width="16" height="12" rx="1.5" fill="#F2EFE9" stroke="#C8C1B4" strokeWidth="1" />
          <rect x="44" y="8" width="20" height="16" rx="1.5" fill="#F5F2EC" stroke="#C8C1B4" strokeWidth="1" />
          <rect x="76" y="14" width="18" height="11" rx="1.5" fill="#ECE7DE" stroke="#C8C1B4" strokeWidth="1" />
          <path d="M12 38 L46 28 L82 32 L110 18" fill="none" stroke="#181B20" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
    case 'lidar':
    default:
      return (
        <svg viewBox="0 0 120 46" className="w-full h-11 block" aria-hidden="true">
          <rect width="120" height="46" fill="#090D12" />
          <path d="M0 15 H120 M0 31 H120 M30 0 V46 M60 0 V46 M90 0 V46" stroke="rgba(56,189,248,0.14)" strokeWidth="0.8" />
          <rect x="22" y="10" width="15" height="11" rx="1" fill="none" stroke="rgba(56,189,248,0.65)" strokeWidth="1" />
          <rect x="64" y="8" width="20" height="12" rx="1" fill="none" stroke="rgba(56,189,248,0.5)" strokeWidth="1" />
          <path d="M12 38 L48 24 L82 28 L108 12" fill="none" stroke="#38BDF8" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );
  }
}

function SheetToggle({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: () => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={onChange}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors border"
      style={{
        backgroundColor: checked ? '#38BDF8' : '#21252C',
        borderColor: checked ? 'rgba(56, 189, 248, 0.5)' : 'rgba(255, 255, 255, 0.12)',
      }}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

interface MapVisualsSheetProps {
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
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 animate-scrim-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Map Layers and Visuals"
    >
      <div
        className="w-full sm:max-w-[440px] max-h-[84vh] flex flex-col rounded-t-[20px] sm:rounded-[20px] obsidian-sheet overflow-hidden animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag Handle (mobile) */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center">
          <div className="w-9 h-1 rounded-full bg-white/15" />
        </div>

        {/* Sheet Header */}
        <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Layers className="w-4 h-4 text-[#9CA3AF]" strokeWidth={1.5} />
            <h2 className="text-[15px] font-semibold text-[#F4F5F7] tracking-tight">
              Map Visuals
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
            aria-label="Close Map Visuals"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-5 safe-bottom-dock">
          {/* 0. Curated Signature Looks (One-Tap Architectural Presets, v3.6.0) */}
          <section className="space-y-2">
            <div className="text-[12px] font-medium text-[#9CA3AF]">
              Signature looks
            </div>
            <div className="grid grid-cols-2 gap-2">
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
                    onClick={() => {
                      if (look.id !== 'DYNAMIC_CINEMA') {
                        onChangeSolarPreviewHour?.(null);
                      }
                      onUpdateSettings(buildSignatureLookPatch(settings, look.id));
                    }}
                    className={`px-3 py-2.5 rounded-[12px] text-left flex items-center gap-2.5 transition-colors border ${
                      active
                        ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                        : 'bg-[#181B20] border-white/[0.08] text-[#D1D5DB] hover:border-white/[0.16]'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'
                      }`}
                      strokeWidth={1.5}
                    />
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium leading-tight truncate">
                        {look.label}
                      </div>
                      <div className="text-[11px] text-[#6B7280] leading-tight mt-0.5 truncate">
                        {look.caption}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 1. Map Style 2x3 Visual Swatch Grid */}
          <section className="space-y-2.5">
            <div className="text-[12px] font-medium text-[#9CA3AF]">
              Map style
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {MAP_STYLE_SWATCHES.map((swatch) => {
                const active = settings.mapStyle === swatch.id;
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    onClick={() => {
                      if (swatch.id !== 'DYNAMIC') {
                        onChangeSolarPreviewHour?.(null);
                      }
                      onUpdateSettings({ mapStyle: swatch.id });
                    }}
                    className={`group rounded-[12px] overflow-hidden text-left transition-colors border ${
                      active
                        ? 'border-[#38BDF8] bg-[#181B20]'
                        : 'border-white/[0.08] bg-[#181B20] hover:border-white/[0.16]'
                    }`}
                  >
                    <div className="relative overflow-hidden border-b border-white/[0.06]">
                      <MapStyleSwatchPreview styleId={swatch.id} />
                      {active && (
                        <span
                          className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#38BDF8]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="px-2.5 py-2">
                      <div
                        className={`text-[12px] font-medium leading-tight ${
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

            {/* Interactive Solar Time Scrubber (shown when Dynamic mode is active) */}
            {settings.mapStyle === 'DYNAMIC' && onChangeSolarPreviewHour && (
              <div className="mt-2.5 p-3 rounded-[12px] bg-[#181B20] border border-white/[0.08] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Sun className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" strokeWidth={1.5} />
                    <span className="text-[12px] font-medium text-[#F4F5F7]">
                      Preview Sun Time
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF]">
                      {formatPreviewHour(solarPreviewHour ?? liveSolarHour)} · {liveSolarPhase}
                    </span>
                  </div>
                  {solarPreviewHour !== null ? (
                    <button
                      type="button"
                      onClick={() => onChangeSolarPreviewHour(null)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[7px] bg-[#21252C] border border-white/[0.12] text-[11px] font-medium text-[#F4F5F7] hover:bg-[#2A2F38] transition-colors shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" strokeWidth={1.5} />
                      <span>Sync to Trip</span>
                    </button>
                  ) : (
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[#6B7280] shrink-0">
                      Trip synced
                    </span>
                  )}
                </div>
                <input
                  type="range"
                  min={5}
                  max={23}
                  step={0.1}
                  value={Math.min(23, Math.max(5, solarPreviewHour ?? liveSolarHour))}
                  onChange={(e) => {
                    const nextVal = parseFloat(e.target.value);
                    if (Number.isFinite(nextVal)) {
                      onChangeSolarPreviewHour(Number(nextVal.toFixed(1)));
                    }
                  }}
                  aria-label="Preview Sun Time"
                  className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-[#38BDF8]"
                  style={{
                    background:
                      'linear-gradient(90deg, #1E293B 0%, #D97742 18%, #6FA9E8 45%, #E08A4F 76%, #0F172A 100%)',
                  }}
                />
                <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#6B7280]">
                  <span>05:00</span>
                  <span>12:00</span>
                  <span>18:00</span>
                  <span>23:00</span>
                </div>
              </div>
            )}
          </section>

          {/* 2. Perspective & Projection */}
          <section className="space-y-2.5">
            <div className="text-[12px] font-medium text-[#9CA3AF]">
              Perspective &amp; Projection
            </div>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-[12px] bg-[#181B20] border border-white/[0.08]">
              {PERSPECTIVE_OPTIONS.map((opt) => {
                const active = perspective === opt.id;
                const Icon =
                  opt.id === 'CITY_3D'
                    ? Box
                    : opt.id === 'FLAT_2D'
                      ? MapIcon
                      : Boxes;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onUpdateSettings(
                        buildPerspectiveSettingsPatch(settings, opt.id)
                      )
                    }
                    className={`py-2 px-2 rounded-[8px] flex items-center justify-center gap-1.5 text-[12px] font-medium transition-colors ${
                      active
                        ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-3.5 h-3.5 shrink-0 ${
                        active ? 'text-[#38BDF8]' : 'text-[#6B7280]'
                      }`}
                      strokeWidth={1.5}
                    />
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Globe Projection Toggle + 3D Earth Globe Launch */}
            <div className="px-3 py-2.5 rounded-[12px] bg-[#181B20] border border-white/[0.08] space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Globe
                    className={`w-4 h-4 shrink-0 ${
                      settings.globeProjection ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'
                    }`}
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[#F4F5F7]">
                      Globe Projection
                    </div>
                    <div className="text-[11px] text-[#6B7280] truncate">
                      Curved 3D Earth when zoomed out past z5.5
                    </div>
                  </div>
                </div>
                <SheetToggle
                  checked={settings.globeProjection ?? true}
                  onChange={() =>
                    onUpdateSettings({
                      globeProjection: !(settings.globeProjection ?? true),
                    })
                  }
                  ariaLabel="Toggle 3D Globe Projection"
                />
              </div>

              {onToggleGlobeMode && (
                <button
                  type="button"
                  onClick={() => {
                    onToggleGlobeMode();
                    if (!globeModeActive) {
                      onClose();
                    }
                  }}
                  className={`w-full py-2 px-3 rounded-[9px] flex items-center justify-center gap-2 text-[12px] font-medium transition-colors border ${
                    globeModeActive
                      ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                      : 'bg-[#111317] hover:bg-[#21252C] border-white/[0.10] text-[#F4F5F7]'
                  }`}
                >
                  <Globe className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.5} />
                  <span>
                    {globeModeActive ? 'Exit 3D Earth Globe' : 'Launch 3D Earth Globe'}
                  </span>
                </button>
              )}
            </div>
          </section>

          {/* 2b. 3D Buildings Cutoff Segmented Control (v3.5.0) */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[12px] font-medium text-[#9CA3AF]">
                3D Buildings Cutoff
              </div>
              <span className="text-[11px] font-mono tabular-nums text-[#6B7280]">
                {settings.enable3D ? 'solid height growth' : 'Enable 3D to apply'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-[12px] bg-[#181B20] border border-white/[0.08]">
              {BUILDING_3D_ZOOM_PRESETS.map((preset) => {
                const currentCutoff =
                  settings.building3dMinZoom ?? DEFAULT_BUILDING_3D_MIN_ZOOM;
                const active = Math.abs(currentCutoff - preset.zoom) < 0.05;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ building3dMinZoom: preset.zoom })
                    }
                    className={`py-2 px-1.5 rounded-[8px] flex items-center justify-center gap-1 text-[12px] font-medium tabular-nums transition-colors ${
                      active
                        ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                    }`}
                  >
                    <span>{preset.label}</span>
                    <span
                      className={`text-[10px] font-mono ${
                        active ? 'text-[#38BDF8]' : 'text-[#6B7280]'
                      }`}
                    >
                      · {preset.tag}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 3. Camera Mode Segmented Control */}
          {hasActiveTrip && (
            <section className="space-y-2">
              <div className="text-[12px] font-medium text-[#9CA3AF]">
                Camera mode
              </div>
              <div className="grid grid-cols-4 gap-1 p-1 rounded-[12px] bg-[#181B20] border border-white/[0.08]">
                {CAMERA_MODE_OPTIONS.map((opt) => {
                  const active = cameraMode === opt.id;
                  const Icon =
                    opt.id === 'CHASE'
                      ? Navigation2
                      : opt.id === 'DRONE'
                        ? Video
                        : opt.id === 'OVERVIEW'
                          ? Eye
                          : Hand;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onSelectCameraMode(opt.id)}
                      className={`py-2 px-1.5 rounded-[8px] flex items-center justify-center gap-1 text-[12px] font-medium transition-colors ${
                        active
                          ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                          : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                      }`}
                    >
                      <Icon
                        className={`w-3.5 h-3.5 shrink-0 ${
                          active ? 'text-[#38BDF8]' : 'text-[#6B7280]'
                        }`}
                        strokeWidth={1.5}
                      />
                      <span className="truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* 4. Scene Overlays & Layers (Clean Hairline-Divided Rows, Zero Nested Boxes) */}
          <section className="pt-1 border-t border-white/[0.08] divide-y divide-white/[0.08]">
            {/* City Veins — All-Time Arterial Flow & 24h Life Heartbeat (v4.2.0) */}
            {onToggleCityVeins && hasTimelineData && (
              <div className="py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <Activity
                    className={`w-4 h-4 shrink-0 ${
                      cityVeinsActive ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'
                    }`}
                    strokeWidth={1.5}
                  />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-[#F4F5F7]">
                      City Veins
                    </div>
                    <div className="text-[12px] text-[#6B7280] truncate">
                      All-time arterial flow &amp; 24h life heartbeat
                    </div>
                  </div>
                </div>
                <SheetToggle
                  checked={cityVeinsActive}
                  onChange={() => {
                    onToggleCityVeins();
                    if (!cityVeinsActive) {
                      onClose();
                    }
                  }}
                  ariaLabel="Toggle City Veins"
                />
              </div>
            )}

            {/* Stop Dioramas */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <MapPin className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    Stop Dioramas
                  </div>
                  <div className="text-[12px] text-[#6B7280] truncate">
                    Floating landmark labels &amp; arrival hero orbit
                  </div>
                </div>
              </div>
              <SheetToggle
                checked={settings.graphics.stopDioramas3D}
                onChange={() =>
                  updateGraphicToggle(
                    'stopDioramas3D',
                    !settings.graphics.stopDioramas3D
                  )
                }
                ariaLabel="Toggle Stop Dioramas"
              />
            </div>

            {/* 3D Transport Crafts */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <TrainFront className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    3D Transport Crafts
                  </div>
                  <div className="text-[12px] text-[#6B7280] truncate">
                    Mode-matched vehicles, beams &amp; subway portals
                  </div>
                </div>
              </div>
              <SheetToggle
                checked={settings.graphics.transportCrafts3D}
                onChange={() =>
                  updateGraphicToggle(
                    'transportCrafts3D',
                    !settings.graphics.transportCrafts3D
                  )
                }
                ariaLabel="Toggle 3D Transport Crafts"
              />
            </div>

            {/* Chrono-Ghost Pace Racing (shown when recurring corridor runs exist) */}
            {corridorMatch && ghostMatchCount >= 1 && (
              <div className="py-3 space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <Ghost className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium text-[#F4F5F7]">
                          Chrono-Ghost
                        </span>
                        <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                          {ghostMatchCount} matching {ghostMatchCount === 1 ? 'run' : 'runs'}
                        </span>
                      </div>
                      <div className="text-[12px] text-[#6B7280] truncate">
                        Live pace split against past corridor runs
                      </div>
                    </div>
                  </div>
                  <SheetToggle
                    checked={ghostMode !== 'OFF'}
                    onChange={() =>
                      onSelectGhostMode(ghostMode === 'OFF' ? 'BEST' : 'OFF')
                    }
                    ariaLabel="Toggle Chrono-Ghost"
                  />
                </div>

                {ghostMode !== 'OFF' && (
                  <div className="pl-7 grid grid-cols-3 gap-1 p-1 rounded-[10px] bg-[#181B20] border border-white/[0.08]">
                    {(
                      [
                        { id: 'BEST' as GhostMode, label: 'Best' },
                        { id: 'AVG' as GhostMode, label: 'Average' },
                        ...(corridorMatch.prevGhost &&
                        corridorMatch.bestGhost &&
                        corridorMatch.prevGhost.sourceTripId !==
                          corridorMatch.bestGhost.sourceTripId
                          ? [{ id: 'PREV' as GhostMode, label: 'Previous' }]
                          : []),
                      ] as const
                    ).map((opt) => {
                      const active = ghostMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onSelectGhostMode(opt.id)}
                          className={`py-1.5 px-2 rounded-[7px] text-[12px] font-medium transition-colors ${
                            active
                              ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                              : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Cockpit Telemetry */}
            <div className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <Gauge className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[#F4F5F7]">
                    Cockpit Telemetry
                  </div>
                  <div className="text-[12px] text-[#6B7280] truncate">
                    Heading tape, elevation profile &amp; climb rate
                  </div>
                </div>
              </div>
              <SheetToggle
                checked={settings.graphics.cockpitHud}
                onChange={() =>
                  updateGraphicToggle(
                    'cockpitHud',
                    !settings.graphics.cockpitHud
                  )
                }
                ariaLabel="Toggle Cockpit Telemetry"
              />
            </div>

            {/* Recenter hint when in FREE camera */}
            {hasActiveTrip && cameraMode === 'FREE' && (
              <div className="pt-3">
                <button
                  type="button"
                  onClick={() => {
                    onSelectCameraMode('CHASE');
                    onClose();
                  }}
                  className="w-full py-2.5 px-4 rounded-[10px] btn-primary-alabaster text-[13px] font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Compass className="w-4 h-4" strokeWidth={1.5} />
                  <span>Recenter on Route</span>
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
