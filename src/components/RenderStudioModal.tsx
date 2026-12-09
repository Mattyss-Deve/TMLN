import { useMemo, useState } from 'react';
import {
  Camera,
  Check,
  Clapperboard,
  Clock,
  Download,
  Film,
  Gauge,
  Layers,
  Loader2,
  Orbit,
  Play,
  Plus,
  RotateCcw,
  Share2,
  Sliders,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  computePreFlightMetrics,
  formatBytesCompact,
  formatEtaCompact,
} from '../engine/renderEngine';
import type {
  AccentThemeId,
  CameraKeyframe,
  RenderAspectRatio,
  RenderBitrateBps,
  RenderCameraPitch,
  RenderCameraRig,
  RenderDiagnostics,
  RenderExportResult,
  RenderFps,
  RenderMapStyleChoice,
  RenderMotionCurve,
  RenderOverlayToggles,
  RenderResolutionTier,
  RenderStudioConfig,
  RenderTrimRange,
  SeasonOverride,
  Trip,
} from '../types/timeline';
import { SEASON_PALETTES } from '../utils/seasons';
import { ACCENT_THEMES, APP_VERSION } from '../utils/settings';
import { SeasonIcon } from './SeasonBadge';

export type RenderStudioStage = 'CONFIG' | 'RENDERING' | 'EXPORT';

type ConfigTab = 'LENGTH' | 'GRAPHICS' | 'SCALE' | 'FPS_HUD';

interface RenderStudioModalProps {
  isOpen: boolean;
  stage: RenderStudioStage;
  trip: Trip | null;
  accentTheme: AccentThemeId;
  config: RenderStudioConfig;
  diagnostics: RenderDiagnostics | null;
  result: RenderExportResult | null;
  onUpdateConfig: (patch: Partial<RenderStudioConfig>) => void;
  onStartRender: () => void;
  onCancelRender: () => void;
  onSaveVideo: () => void;
  onShareVideo: () => void;
  onResetToConfig: () => void;
  onClose: () => void;
  directorKeyframes?: CameraKeyframe[];
  directorEnabled?: boolean;
  onToggleDirector?: () => void;
  onAddKeyframe?: () => void;
  onAutoDirector?: () => void;
  onDeleteKeyframe?: (id: string) => void;
  onJumpToKeyframe?: (kf: CameraKeyframe) => void;
}

const DURATION_PRESETS = [10, 15, 30, 60] as const;

const ASPECT_OPTIONS: { id: RenderAspectRatio; label: string; sub: string }[] = [
  { id: '9:16', label: '9:16', sub: 'Reels / Shorts' },
  { id: '16:9', label: '16:9', sub: 'Widescreen' },
  { id: '1:1', label: '1:1', sub: 'Square' },
];

const RESOLUTION_OPTIONS: { id: RenderResolutionTier; label: string }[] = [
  { id: '720p', label: '720p Fast' },
  { id: '1080p', label: '1080p Master' },
];

const BITRATE_OPTIONS: { value: RenderBitrateBps; label: string }[] = [
  { value: 6_000_000, label: 'Standard 6M' },
  { value: 12_000_000, label: 'High 12M' },
  { value: 20_000_000, label: 'Master 20M' },
];

const STYLE_OPTIONS: { id: RenderMapStyleChoice; label: string }[] = [
  { id: 'CURRENT', label: 'Current' },
  { id: 'DYNAMIC', label: 'Dynamic' },
  { id: 'SATELLITE', label: 'Satellite' },
  { id: 'clay', label: 'Clay' },
  { id: 'lidar', label: 'LiDAR' },
  { id: 'DARK', label: 'Night' },
  { id: 'DAYLIGHT', label: 'Day' },
];

const SEASON_OPTIONS: { id: SeasonOverride; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'spring', label: 'Spring' },
  { id: 'summer', label: 'Summer' },
  { id: 'autumn', label: 'Autumn' },
  { id: 'winter', label: 'Winter' },
];

const CAMERA_RIG_OPTIONS: { id: RenderCameraRig; label: string; sub: string }[] = [
  { id: 'DRONE_CHASE', label: 'Drone Chase', sub: 'Forward lock' },
  { id: 'DIRECTOR_ORBIT', label: 'Director Orbit', sub: '360° revolve' },
  { id: 'TOP_DOWN', label: 'Tactical Top-Down', sub: 'North-up map' },
  { id: 'CINEMATIC_SWEEP', label: 'Cinematic Sweep', sub: 'Crane arc' },
  { id: 'DIRECTOR_SPLINE', label: 'Director Keyframes', sub: 'Bezier spline' },
];

const PITCH_OPTIONS: { value: RenderCameraPitch; label: string }[] = [
  { value: 'AUTO', label: 'Auto' },
  { value: 0, label: '0°' },
  { value: 35, label: '35°' },
  { value: 55, label: '55°' },
  { value: 65, label: '65°' },
];

const MOTION_CURVE_OPTIONS: { id: RenderMotionCurve; label: string }[] = [
  { id: 'SMOOTH_EASE', label: 'Smooth Ease' },
  { id: 'LINEAR', label: 'Linear' },
  { id: 'SPEED_ADAPTIVE', label: 'Speed-Adaptive' },
];

const FPS_OPTIONS: { value: RenderFps; label: string; sub: string }[] = [
  { value: 24, label: '24 fps', sub: 'Cinema' },
  { value: 30, label: '30 fps', sub: 'Standard' },
  { value: 60, label: '60 fps', sub: 'Silky' },
];

const OVERLAY_CHIPS: { key: keyof RenderOverlayToggles; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'clock', label: 'Clock' },
  { key: 'speed', label: 'Speed' },
  { key: 'distance', label: 'Distance' },
  { key: 'modeBadge', label: 'Mode Badge' },
  { key: 'photos', label: 'Photo Memories' },
  { key: 'watermark', label: 'Watermark' },
];

function StudioSwitch({
  checked,
  onToggle,
  primary,
  border,
  ariaLabel,
}: {
  checked: boolean;
  onToggle: () => void;
  primary: string;
  border: string;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={onToggle}
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full active:scale-[0.97] transition-colors border"
      style={{
        backgroundColor: checked ? primary : 'rgba(30, 41, 59, 0.8)',
        borderColor: checked ? border : 'rgba(255,255,255,0.12)',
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

export function RenderStudioModal({
  isOpen,
  stage,
  trip,
  accentTheme,
  config,
  diagnostics,
  result,
  onUpdateConfig,
  onStartRender,
  onCancelRender,
  onSaveVideo,
  onShareVideo,
  onResetToConfig,
  onClose,
  directorKeyframes = [],
  directorEnabled = false,
  onToggleDirector,
  onAddKeyframe,
  onAutoDirector,
  onDeleteKeyframe,
  onJumpToKeyframe,
}: RenderStudioModalProps) {
  const [activeTab, setActiveTab] = useState<ConfigTab>('LENGTH');
  const accent = ACCENT_THEMES[accentTheme];

  const preFlight = useMemo(() => computePreFlightMetrics(config), [config]);

  if (!isOpen || !trip) return null;

  const studioSurfaceStyle = {
    backgroundColor: 'rgba(10, 13, 20, 0.88)',
    backdropFilter: 'blur(40px) saturate(145%)',
    WebkitBackdropFilter: 'blur(40px) saturate(145%)',
    border: '1px solid rgba(255, 255, 255, 0.08)',
    boxShadow: '0 24px 60px rgba(0, 0, 0, 0.62)',
  } as const;

  const toggleOverlay = (key: keyof RenderOverlayToggles) => {
    onUpdateConfig({
      overlays: {
        ...config.overlays,
        [key]: !config.overlays[key],
      },
    });
  };

  // =========================================================================
  // STATE 2 — ACTIVE RENDER MONITOR
  // =========================================================================
  if (stage === 'RENDERING') {
    const pct = diagnostics?.percent ?? 0;
    const curFrame = diagnostics?.currentFrame ?? 0;
    const totFrames = diagnostics?.totalFrames ?? preFlight.totalFrames;
    const ringRadius = 32;
    const ringCirc = 2 * Math.PI * ringRadius;
    const ringOffset = ringCirc * (1 - Math.min(1, Math.max(0, pct / 100)));
    const bitrateMbps = Math.round(
      (diagnostics?.bitrateBps ?? config.bitrateBps) / 1_000_000
    );

    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
        role="dialog"
        aria-modal="true"
        aria-label="Render Studio Active Render Monitor"
      >
        <div
          className="w-full max-w-md rounded-2xl p-4 sm:p-5 space-y-4 text-slate-100"
          style={studioSurfaceStyle}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: accent.softBg,
                  borderColor: accent.border,
                }}
              >
                <Loader2
                  className="w-4 h-4 animate-spin"
                  style={{ color: accent.primary }}
                />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white truncate">
                  Rendering Master Video
                </div>
                <div className="text-[11px] text-slate-400 truncate">
                  {diagnostics?.stage || 'Pre-staging corridor tiles...'}
                </div>
              </div>
            </div>

            <span className="px-2 py-0.5 rounded-md instrument-inset text-[10px] font-mono tabular-nums text-slate-200 shrink-0">
              {diagnostics?.codecLabel || 'HW Encoder'} · {bitrateMbps}M
            </span>
          </div>

          {/* Live Thumbnail Preview + Circular Progress Dial */}
          <div className="grid grid-cols-[1fr_auto] gap-3 items-center p-3 rounded-xl instrument-inset">
            <div className="relative rounded-lg overflow-hidden bg-[#060911] border border-white/[0.08] flex items-center justify-center h-[128px]">
              {diagnostics?.thumbnailDataUrl ? (
                <img
                  src={diagnostics.thumbnailDataUrl}
                  alt="Live rendered frame preview"
                  className="max-h-full max-w-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-1.5 text-slate-500">
                  <Film className="w-5 h-5" />
                  <span className="text-[10px] font-mono">
                    {preFlight.width}×{preFlight.height}
                  </span>
                </div>
              )}
              <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-white/10 text-[9px] font-mono tabular-nums text-slate-200">
                LIVE PREVIEW
              </span>
            </div>

            {/* Circular Progress Gauge */}
            <div className="relative w-20 h-20 flex items-center justify-center shrink-0">
              <svg viewBox="0 0 80 80" className="w-20 h-20 -rotate-90">
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(255,255,255,0.09)"
                  strokeWidth="5"
                />
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke={accent.primary}
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray={ringCirc}
                  strokeDashoffset={ringOffset}
                  className="transition-all duration-150"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-base font-mono font-semibold tabular-nums text-white">
                  {pct}%
                </span>
                <span className="text-[9px] font-mono text-slate-400">
                  {config.fps}fps
                </span>
              </div>
            </div>
          </div>

          {/* Linear Progress Bar */}
          <div className="space-y-1.5">
            <div className="h-1.5 w-full rounded-full bg-white/[0.08] overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-150"
                style={{
                  width: `${Math.max(2, pct)}%`,
                  backgroundColor: accent.primary,
                }}
              />
            </div>

            {/* Live Render Diagnostics Grid */}
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              <div className="px-2.5 py-1.5 rounded-lg instrument-inset">
                <div className="text-[9px] uppercase tracking-wider text-slate-500">
                  Frames
                </div>
                <div className="text-xs font-mono font-semibold tabular-nums text-slate-100 mt-0.5">
                  {curFrame} / {totFrames}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg instrument-inset">
                <div className="text-[9px] uppercase tracking-wider text-slate-500">
                  Elapsed / ETA
                </div>
                <div className="text-xs font-mono font-semibold tabular-nums text-slate-100 mt-0.5 truncate">
                  {formatEtaCompact(diagnostics?.elapsedMs ?? 0)} /{' '}
                  {formatEtaCompact(diagnostics?.etaMs ?? preFlight.estimatedRenderTimeMs)}
                </div>
              </div>
              <div className="px-2.5 py-1.5 rounded-lg instrument-inset">
                <div className="text-[9px] uppercase tracking-wider text-slate-500">
                  Throughput
                </div>
                <div
                  className="text-xs font-mono font-semibold tabular-nums mt-0.5"
                  style={{ color: accent.text }}
                >
                  {(diagnostics?.effectiveFps ?? 0).toFixed(1)} f/s
                </div>
              </div>
            </div>
          </div>

          {/* Cancel Action */}
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] font-mono text-slate-500">
              Deterministic frame-step · Zero drops
            </span>
            <button
              type="button"
              onClick={onCancelRender}
              className="px-3.5 py-2 rounded-xl bg-rose-500/15 border border-rose-400/35 hover:bg-rose-500/25 text-xs font-semibold text-rose-200 active:scale-[0.97] transition-all"
            >
              Cancel Render
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // STATE 3 — EXPORT & SHARE PREVIEW
  // =========================================================================
  if (stage === 'EXPORT' && result) {
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm"
        onClick={onClose}
        role="dialog"
        aria-modal="true"
        aria-label="Render Studio Export and Share"
      >
        <div
          className="w-full max-w-md rounded-2xl overflow-hidden text-slate-100 flex flex-col max-h-[90vh]"
          style={studioSurfaceStyle}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center shrink-0">
                <Check className="w-4 h-4 text-emerald-400" />
              </div>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-white truncate">
                  Render Ready
                </h2>
                <p className="text-[10px] font-mono text-slate-400 truncate">
                  {result.fileName}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07]"
              aria-label="Close Render Studio"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Inline Video Player */}
          <div className="p-4 space-y-3 overflow-y-auto obsidian-scroll">
            <div className="rounded-xl overflow-hidden bg-black border border-white/[0.09] flex items-center justify-center max-h-[46vh]">
              <video
                src={result.objectUrl}
                controls
                loop
                autoPlay
                muted
                playsInline
                className="w-full max-h-[46vh] object-contain"
              />
            </div>

            {/* Output Spec Readout */}
            <div className="grid grid-cols-4 gap-1.5">
              <div className="px-2 py-1.5 rounded-lg instrument-inset text-center">
                <div className="text-[9px] uppercase text-slate-500">Format</div>
                <div className="text-[11px] font-mono font-semibold text-white uppercase mt-0.5">
                  .{result.extension}
                </div>
              </div>
              <div className="px-2 py-1.5 rounded-lg instrument-inset text-center">
                <div className="text-[9px] uppercase text-slate-500">Size</div>
                <div
                  className="text-[11px] font-mono font-semibold tabular-nums mt-0.5"
                  style={{ color: accent.text }}
                >
                  {formatBytesCompact(result.sizeBytes)}
                </div>
              </div>
              <div className="px-2 py-1.5 rounded-lg instrument-inset text-center">
                <div className="text-[9px] uppercase text-slate-500">Video</div>
                <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-100 mt-0.5">
                  {result.width}×{result.height}
                </div>
              </div>
              <div className="px-2 py-1.5 rounded-lg instrument-inset text-center">
                <div className="text-[9px] uppercase text-slate-500">Rate</div>
                <div className="text-[11px] font-mono font-semibold tabular-nums text-slate-100 mt-0.5">
                  {result.fps}fps · {result.durationSeconds}s
                </div>
              </div>
            </div>

            {/* Export Actions */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={onSaveVideo}
                className="flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold active:scale-[0.98] hover:brightness-110 transition-all"
                style={{
                  backgroundColor: accent.buttonBg,
                  color: accent.buttonText,
                  boxShadow: `0 6px 20px ${accent.glow}`,
                }}
              >
                <Download className="w-4 h-4" />
                <span>Save to Device</span>
              </button>

              <button
                type="button"
                onClick={onShareVideo}
                className="flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl instrument-inset hover:bg-white/[0.08] text-xs font-semibold text-slate-100 active:scale-[0.98] transition-all"
              >
                <Share2 className="w-4 h-4" style={{ color: accent.primary }} />
                <span>Share Video</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onResetToConfig}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-xl text-[11px] font-medium text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] transition-all"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Adjust Studio Settings &amp; Re-Render</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // STATE 1 — STUDIO CONFIGURATION BOTTOM SHEET (Live Crop Frame Visible Above)
  // =========================================================================
  const tabs: { id: ConfigTab; label: string; icon: JSX.Element }[] = [
    { id: 'LENGTH', label: 'Length', icon: <Clock className="w-3.5 h-3.5" /> },
    { id: 'GRAPHICS', label: 'Graphics', icon: <Sparkles className="w-3.5 h-3.5" /> },
    { id: 'SCALE', label: 'Scale', icon: <Camera className="w-3.5 h-3.5" /> },
    { id: 'FPS_HUD', label: 'FPS & HUD', icon: <Layers className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-40 flex justify-center px-2 sm:px-4 pointer-events-none"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 10px)' }}
      role="dialog"
      aria-modal="false"
      aria-label="ChronoMap Render Studio Configuration"
    >
      <div
        className="pointer-events-auto w-full max-w-xl rounded-2xl overflow-hidden text-slate-100 flex flex-col max-h-[58vh]"
        style={studioSurfaceStyle}
      >
        {/* Top Studio Bar */}
        <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div
              className="w-7 h-7 rounded-lg border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: accent.softBg,
                borderColor: accent.border,
              }}
            >
              <Film className="w-3.5 h-3.5" style={{ color: accent.primary }} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs sm:text-sm font-semibold text-white truncate">
                  Render Studio
                </h2>
                <span className="px-1.5 py-0.5 rounded bg-white/[0.06] text-[9px] font-mono text-slate-300 shrink-0">
                  {APP_VERSION}
                </span>
              </div>
              <p className="text-[10px] text-slate-400 truncate">{trip.title}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.07] active:scale-[0.96] transition-all shrink-0"
            aria-label="Close Render Studio"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 4-Section Tab Bar */}
        <div className="px-4 pt-3 pb-1 shrink-0">
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-white/[0.03] border border-white/[0.06]">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className="flex items-center justify-center gap-1 py-1.5 px-1.5 rounded-lg text-[11px] font-semibold transition-all border whitespace-nowrap"
                  style={{
                    backgroundColor: active ? accent.softBg : 'transparent',
                    borderColor: active ? accent.border : 'transparent',
                    color: active ? accent.text : '#94a3b8',
                  }}
                >
                  {tab.icon}
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Active Section Controls — Open Hairline-Divided Hierarchy */}
        <div className="flex-1 overflow-y-auto obsidian-scroll p-4 space-y-4">
          {activeTab === 'LENGTH' && (
            <>
              {/* Preset Pills + Custom Duration Slider (5s - 120s) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200">
                    Output Duration
                  </span>
                  <span
                    className="font-mono font-semibold tabular-nums"
                    style={{ color: accent.text }}
                  >
                    {config.durationSeconds}s
                  </span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {DURATION_PRESETS.map((sec) => {
                    const active = config.durationSeconds === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => onUpdateConfig({ durationSeconds: sec })}
                        className="py-1.5 rounded-lg font-mono text-xs font-semibold tabular-nums border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active
                            ? accent.softBg
                            : 'rgba(255,255,255,0.025)',
                          borderColor: active
                            ? accent.border
                            : 'rgba(255,255,255,0.07)',
                          color: active ? accent.text : '#cbd5e1',
                        }}
                      >
                        {sec}s
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-1">
                  <input
                    type="range"
                    min={5}
                    max={120}
                    step={1}
                    value={config.durationSeconds}
                    onChange={(e) =>
                      onUpdateConfig({ durationSeconds: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                    style={{ accentColor: accent.primary }}
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-500 tabular-nums">
                    <span>5s</span>
                    <span>60s</span>
                    <span>120s</span>
                  </div>
                </div>
              </div>

              {/* Trim Range */}
              <div className="pt-4 border-t border-white/[0.06] space-y-2">
                <div className="text-[11px] font-medium text-slate-400">
                  Trim Range
                </div>
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white/[0.03] border border-white/[0.06]">
                  {(
                    [
                      {
                        id: 'FULL_DAY',
                        label: 'Full Day',
                        sub: 'All visits & movement',
                      },
                      {
                        id: 'ACTIVE_JOURNEY',
                        label: 'Active Journey',
                        sub: 'Trim idle start/end stays',
                      },
                    ] as { id: RenderTrimRange; label: string; sub: string }[]
                  ).map((opt) => {
                    const active = config.trimRange === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateConfig({ trimRange: opt.id })}
                        className="px-2.5 py-2 rounded-lg text-left border active:scale-[0.98] transition-all"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        <div className="text-xs font-semibold">{opt.label}</div>
                        <div className="text-[10px] opacity-75">{opt.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Compress Long Stops */}
              <div className="pt-4 border-t border-white/[0.06] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-200">
                    Compress Long Stops
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Condense stationary stays &gt; 3 min into brisk 0.8s pulses
                  </div>
                </div>
                <StudioSwitch
                  checked={config.compressLongStops}
                  onToggle={() =>
                    onUpdateConfig({
                      compressLongStops: !config.compressLongStops,
                    })
                  }
                  primary={accent.primary}
                  border={accent.border}
                  ariaLabel="Toggle Compress Long Stops"
                />
              </div>
            </>
          )}

          {activeTab === 'GRAPHICS' && (
            <>
              {/* Aspect Ratio + Resolution */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-400">
                    Aspect Ratio
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-xl instrument-inset">
                    {ASPECT_OPTIONS.map((opt) => {
                      const active = config.aspectRatio === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onUpdateConfig({ aspectRatio: opt.id })}
                          className="py-1.5 px-1 rounded-lg text-center border active:scale-[0.97] transition-all"
                          style={{
                            backgroundColor: active ? accent.softBg : 'transparent',
                            borderColor: active ? accent.border : 'transparent',
                            color: active ? accent.text : '#94a3b8',
                          }}
                        >
                          <div className="text-xs font-mono font-semibold">
                            {opt.label}
                          </div>
                          <div className="text-[9px] opacity-70 truncate">
                            {opt.sub}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-400">
                    Resolution
                  </div>
                  <div className="grid grid-cols-2 gap-1 p-1 rounded-xl instrument-inset">
                    {RESOLUTION_OPTIONS.map((opt) => {
                      const active = config.resolution === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onUpdateConfig({ resolution: opt.id })}
                          className="py-2.5 px-2 rounded-lg text-center text-xs font-semibold border active:scale-[0.97] transition-all"
                          style={{
                            backgroundColor: active ? accent.softBg : 'transparent',
                            borderColor: active ? accent.border : 'transparent',
                            color: active ? accent.text : '#94a3b8',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Bitrate */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Target Bitrate
                </div>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl instrument-inset">
                  {BITRATE_OPTIONS.map((opt) => {
                    const active = config.bitrateBps === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => onUpdateConfig({ bitrateBps: opt.value })}
                        className="py-1.5 px-1.5 rounded-lg text-[11px] font-mono font-semibold border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Map Style Override */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Map Style
                </div>
                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl instrument-inset">
                  {STYLE_OPTIONS.map((opt) => {
                    const active = config.mapStyle === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateConfig({ mapStyle: opt.id })}
                        className="py-1.5 px-1 rounded-lg text-[11px] font-medium border active:scale-[0.97] transition-all truncate"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Season Override & 3D Seasonal Scenery + Particles */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
                  <span>Season</span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {config.seasonOverride === 'auto'
                      ? 'Date Auto'
                      : SEASON_PALETTES[config.seasonOverride].label}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl instrument-inset">
                  {SEASON_OPTIONS.map((opt) => {
                    const active = config.seasonOverride === opt.id;
                    const seasonColor =
                      opt.id === 'auto'
                        ? accent.primary
                        : SEASON_PALETTES[opt.id].accentColor;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          onUpdateConfig({ seasonOverride: opt.id })
                        }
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
                          <SeasonIcon season={opt.id} className="w-3 h-3" />
                        ) : (
                          <Sparkles className="w-3 h-3" />
                        )}
                        <span className="truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 3D Buildings, Seasonal Scenery & Route Bloom */}
              <div className="pt-4 border-t border-white/[0.06] space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-slate-200">
                      3D Buildings &amp; Scenery
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Extruded skylines, canopies, rim-lights &amp; night windows
                    </div>
                  </div>
                  <StudioSwitch
                    checked={config.enable3D}
                    onToggle={() =>
                      onUpdateConfig({ enable3D: !config.enable3D })
                    }
                    primary={accent.primary}
                    border={accent.border}
                    ariaLabel="Toggle 3D Buildings and Scenery in render"
                  />
                </div>

                <div className="flex items-center justify-between gap-3 pt-3 border-t border-white/[0.06]">
                  <div>
                    <div className="text-xs font-medium text-slate-200">
                      3D Seasonal Scenery &amp; Particles
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Snow roofs, seasonal foliage, micro-props &amp; weather particles
                    </div>
                  </div>
                  <StudioSwitch
                    checked={config.seasonalDecorations}
                    onToggle={() =>
                      onUpdateConfig({
                        seasonalDecorations: !config.seasonalDecorations,
                      })
                    }
                    primary={accent.primary}
                    border={accent.border}
                    ariaLabel="Toggle 3D Seasonal Scenery and Particles in render"
                  />
                </div>

                <div className="pt-3 border-t border-white/[0.06] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">Route Bloom Intensity</span>
                    <span
                      className="font-mono font-semibold tabular-nums"
                      style={{ color: accent.text }}
                    >
                      {config.bloomMultiplier.toFixed(1)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.1}
                    value={config.bloomMultiplier}
                    onChange={(e) =>
                      onUpdateConfig({ bloomMultiplier: Number(e.target.value) })
                    }
                    className="w-full cursor-pointer"
                    style={{ accentColor: accent.primary }}
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-500">
                    <span>0.5x Subtle</span>
                    <span>1.0x Balanced</span>
                    <span>2.0x Neon</span>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeTab === 'SCALE' && (
            <>
              {/* Camera Rig */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Camera Rig
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {CAMERA_RIG_OPTIONS.map((rig) => {
                    const active = config.cameraRig === rig.id;
                    return (
                      <button
                        key={rig.id}
                        type="button"
                        onClick={() => onUpdateConfig({ cameraRig: rig.id })}
                        className="px-3 py-2 rounded-xl border text-left active:scale-[0.98] transition-all"
                        style={{
                          backgroundColor: active
                            ? accent.softBg
                            : 'rgba(255,255,255,0.025)',
                          borderColor: active
                            ? accent.border
                            : 'rgba(255,255,255,0.075)',
                        }}
                      >
                        <div
                          className="text-xs font-semibold"
                          style={{ color: active ? accent.text : '#f1f5f9' }}
                        >
                          {rig.label}
                        </div>
                        <div className="text-[10px] text-slate-400">{rig.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mirrored DJI Bezier Camera Keyframe Track */}
              <div className="pt-4 border-t border-white/[0.06] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Clapperboard className="w-3.5 h-3.5 text-amber-300" />
                    <span className="text-xs font-medium text-slate-200">
                      Director Bezier Keyframes
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/35 text-[9px] font-mono tabular-nums text-amber-200">
                      {directorKeyframes.length} pts
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {onAutoDirector && (
                      <button
                        type="button"
                        onClick={() => {
                          onAutoDirector();
                          onUpdateConfig({ cameraRig: 'DIRECTOR_SPLINE' });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/40 text-[10px] font-semibold text-amber-200 active:scale-[0.97] transition-all"
                      >
                        <Wand2 className="w-3 h-3" />
                        <span>Auto-Director</span>
                      </button>
                    )}
                    {onAddKeyframe && (
                      <button
                        type="button"
                        onClick={() => {
                          onAddKeyframe();
                          onUpdateConfig({ cameraRig: 'DIRECTOR_SPLINE' });
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/15 text-[10px] font-semibold text-slate-200 active:scale-[0.97] transition-all"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Add</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Mini Keyframe Ruler Preview */}
                <div className="relative h-8 rounded-lg bg-white/[0.03] border border-white/[0.08] px-3 flex items-center">
                  <div className="relative w-full h-1 rounded-full bg-white/[0.08]">
                    {directorKeyframes.length >= 2 && (
                      <div
                        className="absolute inset-y-0 rounded-full"
                        style={{
                          left: `${(directorKeyframes[0].progress * 100).toFixed(1)}%`,
                          right: `${(
                            (1 - directorKeyframes[directorKeyframes.length - 1].progress) *
                            100
                          ).toFixed(1)}%`,
                          background:
                            'linear-gradient(to right, rgba(251,191,36,0.45), rgba(34,211,238,0.65), rgba(251,191,36,0.45))',
                        }}
                      />
                    )}
                    {directorKeyframes.map((kf, idx) => (
                      <button
                        key={kf.id}
                        type="button"
                        onClick={() => onJumpToKeyframe?.(kf)}
                        style={{ left: `${(kf.progress * 100).toFixed(2)}%` }}
                        title={`KF #${idx + 1} · ${Math.round(kf.progress * 100)}%${
                          kf.orbitDegPerSec ? ' · 360° Orbit' : ''
                        }`}
                        className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center group"
                      >
                        <span
                          className="block w-2.5 h-2.5 rotate-45 group-hover:scale-125 transition-transform"
                          style={{
                            backgroundColor: kf.orbitDegPerSec ? '#fde047' : '#fbbf24',
                            border: '1px solid #04070f',
                            boxShadow: '0 0 8px rgba(251, 191, 36, 0.85)',
                          }}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                {directorKeyframes.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {directorKeyframes.map((kf, idx) => (
                      <div
                        key={kf.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white/[0.04] border border-white/[0.08] text-[10px] font-mono text-slate-300 tabular-nums"
                      >
                        <button
                          type="button"
                          onClick={() => onJumpToKeyframe?.(kf)}
                          className="hover:text-amber-200 transition-colors"
                        >
                          #{idx + 1} · {Math.round(kf.progress * 100)}%
                        </button>
                        {kf.orbitDegPerSec !== 0 && (
                          <Orbit className="w-2.5 h-2.5 text-amber-300" />
                        )}
                        {onDeleteKeyframe && (
                          <button
                            type="button"
                            onClick={() => onDeleteKeyframe(kf.id)}
                            className="text-slate-500 hover:text-rose-300 ml-0.5"
                            aria-label={`Delete keyframe ${idx + 1}`}
                          >
                            <Trash2 className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span>
                      Tap <strong className="text-amber-200">Auto-Director</strong> or add keyframes to record a custom Bezier flight path.
                    </span>
                    {onToggleDirector && directorEnabled && (
                      <button
                        type="button"
                        onClick={onToggleDirector}
                        className="text-amber-300 underline ml-2 shrink-0"
                      >
                        Disable
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Animation Scale / Zoom Slider */}
              <div className="pt-4 border-t border-white/[0.06] space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200">
                    Animation Scale / Zoom
                  </span>
                  <span
                    className="font-mono font-semibold tabular-nums"
                    style={{ color: accent.text }}
                  >
                    {config.animationScale.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.7}
                  max={1.4}
                  step={0.05}
                  value={config.animationScale}
                  onChange={(e) =>
                    onUpdateConfig({ animationScale: Number(e.target.value) })
                  }
                  className="w-full cursor-pointer"
                  style={{ accentColor: accent.primary }}
                />
                <div className="flex justify-between text-[10px] font-mono text-slate-500">
                  <span>0.7x Corridor</span>
                  <span>1.0x Standard</span>
                  <span>1.4x Street</span>
                </div>
              </div>

              {/* Camera Pitch */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Camera Pitch
                </div>
                <div className="grid grid-cols-5 gap-1 p-1 rounded-xl instrument-inset">
                  {PITCH_OPTIONS.map((opt) => {
                    const active = config.cameraPitch === opt.value;
                    return (
                      <button
                        key={String(opt.value)}
                        type="button"
                        onClick={() => onUpdateConfig({ cameraPitch: opt.value })}
                        className="py-1.5 rounded-lg text-xs font-mono font-semibold border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Motion Curve */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Motion Curve
                </div>
                <div className="grid grid-cols-3 gap-1 p-1 rounded-xl instrument-inset">
                  {MOTION_CURVE_OPTIONS.map((opt) => {
                    const active = config.motionCurve === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateConfig({ motionCurve: opt.id })}
                        className="py-1.5 px-1.5 rounded-lg text-[11px] font-semibold border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {activeTab === 'FPS_HUD' && (
            <>
              {/* Frame Rate Selector */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5" style={{ color: accent.primary }} />
                  <span>Deterministic Frame Rate</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl instrument-inset">
                  {FPS_OPTIONS.map((opt) => {
                    const active = config.fps === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => onUpdateConfig({ fps: opt.value })}
                        className="py-2 px-2 rounded-lg text-center border active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: active ? accent.softBg : 'transparent',
                          borderColor: active ? accent.border : 'transparent',
                          color: active ? accent.text : '#94a3b8',
                        }}
                      >
                        <div className="text-xs font-mono font-semibold tabular-nums">
                          {opt.label}
                        </div>
                        <div className="text-[10px] opacity-75">{opt.sub}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Telemetry & HUD Overlay Toggle Chips */}
              <div className="space-y-2">
                <div className="text-[11px] font-medium text-slate-400 flex items-center gap-1.5">
                  <Sliders
                    className="w-3.5 h-3.5"
                    style={{ color: accent.primary }}
                  />
                  <span>Composited HUD Overlays</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {OVERLAY_CHIPS.map((chip) => {
                    const enabled = config.overlays[chip.key];
                    return (
                      <button
                        key={chip.key}
                        type="button"
                        onClick={() => toggleOverlay(chip.key)}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs font-medium active:scale-[0.97] transition-all"
                        style={{
                          backgroundColor: enabled
                            ? accent.softBg
                            : 'rgba(255,255,255,0.025)',
                          borderColor: enabled
                            ? accent.border
                            : 'rgba(255,255,255,0.075)',
                          color: enabled ? accent.text : '#94a3b8',
                        }}
                      >
                        <span>{chip.label}</span>
                        <span
                          className={`w-4 h-4 rounded-md flex items-center justify-center border ${
                            enabled
                              ? 'border-transparent'
                              : 'border-white/15 bg-black/25'
                          }`}
                          style={
                            enabled
                              ? {
                                  backgroundColor: accent.primary,
                                  color: accent.buttonText,
                                }
                              : undefined
                          }
                        >
                          {enabled && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Pinned Live Pre-Flight Telemetry Bar + Primary Start Render CTA */}
        <div className="px-3.5 py-2.5 border-t border-white/[0.08] bg-black/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
          <div className="grid grid-cols-4 sm:flex sm:items-center gap-2 sm:gap-3 text-[10px] font-mono tabular-nums">
            <div>
              <div className="text-[9px] text-slate-500 uppercase">Output</div>
              <div className="text-slate-100 font-semibold">
                {preFlight.width}×{preFlight.height}
              </div>
            </div>
            <div>
              <div className="text-[9px] text-slate-500 uppercase">Frames</div>
              <div className="text-slate-100 font-semibold">
                {preFlight.totalFrames}f
              </div>
            </div>
            <div>
              <div className="text-[9px] text-slate-500 uppercase">Est. Size</div>
              <div className="text-slate-100 font-semibold">
                ~{formatBytesCompact(preFlight.estimatedSizeBytes)}
              </div>
            </div>
            <div>
              <div className="text-[9px] text-slate-500 uppercase">Est. Time</div>
              <div style={{ color: accent.text }} className="font-semibold">
                ~{formatEtaCompact(preFlight.estimatedRenderTimeMs)}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onStartRender}
            className="w-full sm:w-auto flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold active:scale-[0.98] hover:brightness-110 transition-all shrink-0"
            style={{
              backgroundColor: accent.buttonBg,
              color: accent.buttonText,
              boxShadow: `0 6px 22px ${accent.glow}`,
            }}
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Start Render</span>
          </button>
        </div>
      </div>
    </div>
  );
}
