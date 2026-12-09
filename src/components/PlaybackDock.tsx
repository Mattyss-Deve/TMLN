import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ChevronUp,
  Clapperboard,
  Film,
  Loader2,
  MoreHorizontal,
  Orbit,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { SPEED_PRESETS } from '../engine/animationController';
import { FREE_MAX_KEYFRAMES } from '../engine/keyframeSpline';
import type {
  AccentThemeId,
  ActivitySubtype,
  CameraKeyframe,
  SpeedPreset,
  TelemetryFrame,
  TransportMode,
  Trip,
  UnitSystem,
} from '../types/timeline';
import {
  formatClock,
  formatDistance,
  formatDuration,
  formatShortTime,
} from '../utils/format';
import { clamp } from '../utils/geo';
import {
  resetCrownDetent,
  triggerCrownTick,
  triggerOvertakePulse,
  triggerSegmentPulse,
  triggerStopDetent,
} from '../utils/haptics';
import { ACCENT_THEMES } from '../utils/settings';
import { playScrubberTick, unlockAudioContext } from '../utils/soundEngine';

const SPARKLINE_BUCKETS = 80;
const SPARKLINE_W = 400;
const SPARKLINE_H = 30;
const VERNIER_TICKS = 60; // Fine watch-bezel ruler ticks across 0..100%

interface PlaybackDockProps {
  trip: Trip | null;
  frame: TelemetryFrame | null;
  sidebarOpen: boolean;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  isPro?: boolean;
  onTogglePlay: () => void;
  onSeekProgress: (progress: number) => void;
  onStepSegment: (delta: -1 | 1) => void;
  onStepTrip?: (delta: -1 | 1) => void;
  onSelectSpeed: (preset: SpeedPreset) => void;
  smartPacing: boolean;
  onToggleSmartPacing: () => void;
  onToggleLoop: () => void;
  onExportPostcard: () => void;
  isExportingPostcard: boolean;
  onOpenRenderStudio: () => void;
  isRenderStudioActive: boolean;
  directorEnabled?: boolean;
  directorKeyframes?: CameraKeyframe[];
  onToggleDirector?: () => void;
  onAddKeyframe?: () => void;
  onAutoDirector?: () => void;
  onUpdateKeyframeAngle?: (id: string) => void;
  onToggleKeyframeOrbit?: (id: string) => void;
  onDeleteKeyframe?: (id: string) => void;
  onJumpToKeyframe?: (kf: CameraKeyframe) => void;
}

export interface VernierStopDiamond {
  id: string;
  name: string;
  progress: number; // 0..1 normalized arrival timestamp
  dwellDurationMs: number;
  roleBadge: 'HOME' | 'BASE' | 'TRANSFER' | null;
}

/**
 * Resolves the Vernier Chapter Track color for a trip segment:
 * Emerald Walk, Cyan Car/Bus, Amber Tram/Train, Violet Subway, Sky Flight.
 */
export function getVernierSegmentColor(
  mode: TransportMode,
  subtype?: ActivitySubtype,
  isVisit = false
): string {
  if (isVisit || mode === 'STILL') return 'rgba(148, 163, 184, 0.24)';
  if (subtype === 'SUBWAY') return '#8b5cf6'; // Violet Subway
  if (mode === 'FLYING' || subtype === 'FLYING') return '#38bdf8'; // Sky Flight
  if (subtype === 'TRAM' || subtype === 'TRAIN' || (mode === 'TRANSIT' && subtype !== 'BUS')) {
    return '#fbbf24'; // Amber Tram/Train
  }
  if (mode === 'DRIVING' || subtype === 'BUS') return '#22d3ee'; // Cyan Car/Bus
  if (mode === 'CYCLING' || subtype === 'CYCLING') return '#06b6d4'; // Cyan-teal Cycling
  return '#34d399'; // Emerald Walk/Run
}

/**
 * Pre-computes a static multi-stop CSS linear-gradient reflecting the day's
 * transport modes along the Vernier scrubber track (zero per-frame work).
 */
export function buildVernierChapterGradient(trip: Trip): string {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  if (trip.segments.length === 0) {
    return 'linear-gradient(to right, #34d399 0%, #22d3ee 100%)';
  }

  const stops: string[] = [];
  let cursorPct = 0;
  const sorted = [...trip.segments].sort((a, b) => a.startTimeMs - b.startTimeMs);

  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    const startPct = clamp(((seg.startTimeMs - trip.startTimeMs) / totalSpan) * 100, 0, 100);
    const endPct = clamp(((seg.endTimeMs - trip.startTimeMs) / totalSpan) * 100, startPct, 100);
    const col = getVernierSegmentColor(seg.mode, seg.subtype, seg.kind === 'VISIT');

    if (startPct > cursorPct + 0.15) {
      stops.push(`rgba(148, 163, 184, 0.16) ${cursorPct.toFixed(2)}%`);
      stops.push(`rgba(148, 163, 184, 0.16) ${startPct.toFixed(2)}%`);
    }
    const safeStart = Math.max(cursorPct, startPct);
    const safeEnd = Math.max(safeStart, endPct);
    stops.push(`${col} ${safeStart.toFixed(2)}%`);
    stops.push(`${col} ${safeEnd.toFixed(2)}%`);
    cursorPct = safeEnd;
  }

  if (cursorPct < 100) {
    stops.push(`rgba(148, 163, 184, 0.18) ${cursorPct.toFixed(2)}%`);
    stops.push('rgba(148, 163, 184, 0.18) 100%');
  }

  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/**
 * Extracts crisp Stop Diamonds at exact normalized arrival timestamps along
 * the Vernier chapter track.
 */
export function extractVernierStopDiamonds(trip: Trip): VernierStopDiamond[] {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  return trip.visits.map((v) => ({
    id: v.id,
    name: v.name,
    progress: clamp((v.startTimeMs - trip.startTimeMs) / totalSpan, 0, 1),
    dwellDurationMs: v.dwellDurationMs,
    roleBadge: v.intelligence?.roleBadge ?? null,
  }));
}

function buildVelocitySparkline(trip: Trip): {
  areaPath: string;
  linePath: string;
  dwellBlocks: Array<{ x: number; width: number }>;
} {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  const bucketMaxSpeed = new Float32Array(SPARKLINE_BUCKETS);

  for (let i = 0; i < trip.waypoints.length; i++) {
    const wp = trip.waypoints[i];
    const ratio = clamp((wp.timestampMs - trip.startTimeMs) / totalSpan, 0, 0.9999);
    const idx = Math.floor(ratio * SPARKLINE_BUCKETS);
    const spd = wp.mode === 'STILL' ? 0 : Math.max(0, wp.speedKmh);
    if (spd > bucketMaxSpeed[idx]) {
      bucketMaxSpeed[idx] = spd;
    }
  }

  for (const seg of trip.segments) {
    if (seg.kind === 'VISIT' || seg.mode === 'STILL') continue;
    const startB = clamp(
      Math.floor(((seg.startTimeMs - trip.startTimeMs) / totalSpan) * SPARKLINE_BUCKETS),
      0,
      SPARKLINE_BUCKETS - 1
    );
    const endB = clamp(
      Math.floor(((seg.endTimeMs - trip.startTimeMs) / totalSpan) * SPARKLINE_BUCKETS),
      0,
      SPARKLINE_BUCKETS - 1
    );
    for (let b = startB; b <= endB; b++) {
      if (bucketMaxSpeed[b] < seg.avgSpeedKmh * 0.6) {
        bucketMaxSpeed[b] = seg.avgSpeedKmh;
      }
    }
  }

  let peakCompressed = 0.001;
  const compressed = new Float32Array(SPARKLINE_BUCKETS);
  for (let i = 0; i < SPARKLINE_BUCKETS; i++) {
    const v = Math.log1p(bucketMaxSpeed[i]);
    compressed[i] = v;
    if (v > peakCompressed) peakCompressed = v;
  }

  const pts: Array<[number, number]> = [];
  for (let i = 0; i < SPARKLINE_BUCKETS; i++) {
    const prev = compressed[Math.max(0, i - 1)];
    const cur = compressed[i];
    const next = compressed[Math.min(SPARKLINE_BUCKETS - 1, i + 1)];
    const smoothed = (prev + cur * 2 + next) * 0.25;
    const norm = clamp(smoothed / peakCompressed, 0, 1);
    const x = (i / (SPARKLINE_BUCKETS - 1)) * SPARKLINE_W;
    const y = SPARKLINE_H - 4 - norm * (SPARKLINE_H - 8);
    pts.push([Number(x.toFixed(1)), Number(y.toFixed(1))]);
  }

  let linePath = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    linePath += ` L ${pts[i][0]} ${pts[i][1]}`;
  }
  const areaPath = `${linePath} L ${SPARKLINE_W} ${SPARKLINE_H} L 0 ${SPARKLINE_H} Z`;

  const dwellBlocks = trip.segments
    .filter((s) => s.kind === 'VISIT')
    .map((s) => {
      const leftRatio = clamp((s.startTimeMs - trip.startTimeMs) / totalSpan, 0, 1);
      const widthRatio = clamp((s.endTimeMs - s.startTimeMs) / totalSpan, 0.008, 1);
      return {
        x: Number((leftRatio * SPARKLINE_W).toFixed(1)),
        width: Number((widthRatio * SPARKLINE_W).toFixed(1)),
      };
    });

  return { areaPath, linePath, dwellBlocks };
}

export function PlaybackDock({
  trip,
  frame,
  sidebarOpen,
  units,
  accentTheme,
  isPro = true,
  onTogglePlay,
  onSeekProgress,
  onStepSegment,
  onStepTrip,
  onSelectSpeed,
  smartPacing,
  onToggleSmartPacing,
  onToggleLoop,
  onExportPostcard,
  isExportingPostcard,
  onOpenRenderStudio,
  isRenderStudioActive,
  directorEnabled = false,
  directorKeyframes = [],
  onToggleDirector,
  onAddKeyframe,
  onAutoDirector,
  onUpdateKeyframeAngle,
  onToggleKeyframeOrbit,
  onDeleteKeyframe,
  onJumpToKeyframe,
}: PlaybackDockProps) {
  const dialRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dockSwipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);

  const [dragProgress, setDragProgress] = useState<number | null>(null);
  const [snappedStopName, setSnappedStopName] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [manualExpand, setManualExpand] = useState(false);
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(null);
  const isScrubbingRef = useRef(false);
  const lastTickIndexRef = useRef<number>(-1);
  const lastScrubProgressRef = useRef<number>(0);

  // Auto-collapse secondary controls when playback resumes
  useEffect(() => {
    if (frame?.isPlaying) {
      setManualExpand(false);
      setMenuOpen(false);
      setSelectedKeyframeId(null);
    }
  }, [frame?.isPlaying]);

  const selectedKeyframe = useMemo(
    () => directorKeyframes.find((kf) => kf.id === selectedKeyframeId) ?? null,
    [directorKeyframes, selectedKeyframeId]
  );

  useEffect(() => {
    if (selectedKeyframeId && !selectedKeyframe) {
      setSelectedKeyframeId(null);
    }
  }, [selectedKeyframeId, selectedKeyframe]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [menuOpen]);

  const sparkline = useMemo(
    () => (trip ? buildVelocitySparkline(trip) : null),
    [trip]
  );

  const chapterGradient = useMemo(
    () => (trip ? buildVernierChapterGradient(trip) : ''),
    [trip]
  );

  const stopDiamonds = useMemo(
    () => (trip ? extractVernierStopDiamonds(trip) : []),
    [trip]
  );

  const handleSnapToStopDiamond = (diamond: VernierStopDiamond) => {
    unlockAudioContext();
    triggerStopDetent();
    playScrubberTick(diamond.progress);
    onSeekProgress(diamond.progress);
  };

  const handleTapKeyframeDiamond = (kf: CameraKeyframe) => {
    unlockAudioContext();
    triggerOvertakePulse();
    playScrubberTick(kf.progress);
    setSelectedKeyframeId((prev) => (prev === kf.id ? null : kf.id));
    if (onJumpToKeyframe) {
      onJumpToKeyframe(kf);
    } else {
      onSeekProgress(kf.progress);
    }
  };

  // Vernier Watch-Bezel Scrub Ruler: dragging glides the precision ruler smoothly
  // beneath the fixed center hairline needle; tapping jumps relative to center.
  const handleVernierPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!trip || !frame) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('[data-vernier-diamond="true"]')) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    const dialEl = dialRef.current;
    const dialWidth = Math.max(200, dialEl?.getBoundingClientRect().width ?? 300);
    const startX = e.clientX;
    const startProgress = frame.progress;
    let moved = false;

    isScrubbingRef.current = true;
    lastTickIndexRef.current = Math.round(startProgress * VERNIER_TICKS);
    lastScrubProgressRef.current = startProgress;

    const applyProgress = (nextP: number) => {
      const clamped = clamp(nextP, 0, 1);
      const prevP = lastScrubProgressRef.current;
      lastScrubProgressRef.current = clamped;

      // Detect crossing any Stop Diamond during Vernier scrub for crisp watch-crown haptic detent
      let crossedDiamond: VernierStopDiamond | null = null;
      const lo = Math.min(prevP, clamped);
      const hi = Math.max(prevP, clamped);
      for (let i = 0; i < stopDiamonds.length; i++) {
        const d = stopDiamonds[i];
        if (d.progress >= lo && d.progress <= hi && Math.abs(hi - lo) > 0.0005) {
          crossedDiamond = d;
          break;
        }
        if (Math.abs(d.progress - clamped) <= 0.007) {
          crossedDiamond = d;
        }
      }

      setDragProgress(clamped);
      if (crossedDiamond) {
        setSnappedStopName(crossedDiamond.name);
        unlockAudioContext();
        triggerStopDetent();
        playScrubberTick(crossedDiamond.progress);
      } else {
        setSnappedStopName(null);
        const tickIdx = Math.round(clamped * VERNIER_TICKS);
        if (tickIdx !== lastTickIndexRef.current) {
          lastTickIndexRef.current = tickIdx;
          unlockAudioContext();
          triggerCrownTick(clamped);
          playScrubberTick(clamped);
        }
      }
      onSeekProgress(clamped);
    };

    const onMove = (ev: PointerEvent) => {
      if (!isScrubbingRef.current) return;
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 3) moved = true;
      // Gliding the ruler left advances forward in time under the fixed center needle
      const nextP = startProgress - dx / dialWidth;
      applyProgress(nextP);
    };

    const onUp = (ev: PointerEvent) => {
      isScrubbingRef.current = false;
      if (!moved && dialEl) {
        // Direct tap on ruler jumps relative to the center needle (magnetic snap to nearby stop diamond)
        const rect = dialEl.getBoundingClientRect();
        const relFromCenter = (ev.clientX - (rect.left + rect.width / 2)) / rect.width;
        const rawTarget = clamp(startProgress + relFromCenter, 0, 1);
        const nearestDiamond = stopDiamonds.find(
          (d) => Math.abs(d.progress - rawTarget) <= 0.018
        );
        if (nearestDiamond) {
          handleSnapToStopDiamond(nearestDiamond);
        } else {
          applyProgress(rawTarget);
        }
      } else {
        // Magnetic release snap if stopped directly atop a stop diamond
        const finalP = lastScrubProgressRef.current;
        const nearDiamond = stopDiamonds.find(
          (d) => Math.abs(d.progress - finalP) <= 0.008
        );
        if (nearDiamond) {
          onSeekProgress(nearDiamond.progress);
        }
      }
      setDragProgress(null);
      setSnappedStopName(null);
      resetCrownDetent();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Horizontal swipe on dock header (outside Vernier dial) steps previous/next day
  const handleDockPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onStepTrip || !e.isPrimary) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('[role="slider"], button, input')) return;
    dockSwipeRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
    };
  };

  const handleDockPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const swipe = dockSwipeRef.current;
    if (!swipe || swipe.pointerId !== e.pointerId || !onStepTrip) return;
    dockSwipeRef.current = null;
    const dx = e.clientX - swipe.startX;
    const dy = e.clientY - swipe.startY;
    if (Math.abs(dx) >= 54 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      triggerSegmentPulse();
      onStepTrip(dx < 0 ? 1 : -1);
    }
  };

  if (!trip || !frame) return null;

  const displayProgress = dragProgress ?? frame.progress;
  const accent = ACCENT_THEMES[accentTheme];

  const isAutoCompact = frame.isPlaying && !manualExpand && dragProgress === null;
  const multiplierPresets = SPEED_PRESETS.filter((p) => p.kind === 'MULTIPLIER');
  const fitPresets = SPEED_PRESETS.filter((p) => p.kind === 'FIT_DURATION');

  const isSamePreset = (a: SpeedPreset, b: SpeedPreset): boolean => {
    if (a.kind !== b.kind) return false;
    return a.kind === 'MULTIPLIER' && b.kind === 'MULTIPLIER'
      ? a.multiplier === b.multiplier
      : a.kind === 'FIT_DURATION' && b.kind === 'FIT_DURATION'
        ? a.seconds === b.seconds
        : false;
  };

  const hasOverflowIndicator = frame.loop || isExportingPostcard;

  return (
    <div
      style={{ bottom: 'max(env(safe-area-inset-bottom, 0px), 12px)' }}
      className={`fixed right-3 z-20 flex justify-center pointer-events-none transition-all duration-300 ${
        sidebarOpen ? 'left-3 md:left-[356px]' : 'left-3'
      }`}
    >
      <div
        onPointerDown={handleDockPointerDown}
        onPointerUp={handleDockPointerUp}
        onPointerCancel={() => {
          dockSwipeRef.current = null;
        }}
        className={`relative pointer-events-auto w-full instrument-surface rounded-xl px-3 py-2 transition-all duration-300 ${
          isAutoCompact ? 'max-w-[560px]' : 'max-w-[680px]'
        }`}
      >
        {/* Tiny Inline Keyframe Popover (Update Angle / Toggle 360° Orbit / Delete) */}
        {selectedKeyframe && (
          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-30 instrument-surface-strong rounded-xl px-2.5 py-1.5 flex items-center gap-1.5 whitespace-nowrap shadow-xl border border-amber-400/35">
            <span className="text-[10px] font-mono font-semibold text-amber-300 tabular-nums px-1">
              ◆ {Math.round(selectedKeyframe.progress * 100)}%
            </span>
            <div className="w-px h-3.5 bg-white/10" />
            {onUpdateKeyframeAngle && (
              <button
                type="button"
                onClick={() => {
                  onUpdateKeyframeAngle(selectedKeyframe.id);
                  setSelectedKeyframeId(null);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-[10px] font-medium text-slate-100 active:scale-[0.97] transition-all"
                title="Capture current map camera angle into this keyframe"
              >
                <RefreshCw className="w-3 h-3 text-cyan-300" />
                <span>Update Angle</span>
              </button>
            )}
            {onToggleKeyframeOrbit && (
              <button
                type="button"
                onClick={() => onToggleKeyframeOrbit(selectedKeyframe.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-medium active:scale-[0.97] transition-all ${
                  selectedKeyframe.orbitDegPerSec !== 0
                    ? 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                    : 'bg-white/[0.05] border-white/10 text-slate-300 hover:text-white'
                }`}
                title="Toggle 360° Orbit spin at this keyframe"
              >
                <Orbit className="w-3 h-3" />
                <span>360° Orbit</span>
              </button>
            )}
            {onDeleteKeyframe && (
              <button
                type="button"
                onClick={() => {
                  onDeleteKeyframe(selectedKeyframe.id);
                  setSelectedKeyframeId(null);
                }}
                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-[10px] font-medium text-rose-200 active:scale-[0.97] transition-all"
                title="Delete keyframe"
                aria-label="Delete keyframe"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedKeyframeId(null)}
              className="p-1 rounded-lg text-slate-400 hover:text-white"
              aria-label="Close keyframe controls"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
        {/* Auto-Breathing Header Row (collapses smoothly during playback) */}
        <div
          className={`overflow-hidden transition-all duration-300 ${
            isAutoCompact ? 'max-h-0 opacity-0 mb-0' : 'max-h-8 opacity-100 mb-1.5'
          }`}
        >
          <div
            className="flex items-center justify-between gap-3 text-xs select-none"
            title="Swipe left or right here to switch days"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-medium text-slate-100 truncate">
                {trip.title}
              </span>
              <span className="hidden sm:inline text-slate-600">·</span>
              <span className="hidden sm:inline text-[11px] text-slate-400 tabular-nums shrink-0">
                {formatDistance(trip.distanceM, units)} · {formatDuration(trip.durationMs)}
              </span>
            </div>

            <div className="font-mono text-[11px] text-slate-300 tabular-nums shrink-0">
              <span>{formatClock(frame.currentTimeMs)}</span>
              <span className="text-slate-600 mx-1">/</span>
              <span className="text-slate-400">{formatShortTime(trip.endTimeMs)}</span>
            </div>
          </div>
        </div>

        {/* Core Row: Play/Pause + Tactile Vernier Watch-Bezel Scrub Ruler */}
        <div className="flex items-center gap-2">
          {/* Compact Transport Button */}
          <button
            type="button"
            onClick={onTogglePlay}
            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 active:scale-[0.96] transition-all hover:brightness-110"
            style={{
              backgroundColor: accent.buttonBg,
              color: accent.buttonText,
            }}
            title={frame.isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={frame.isPlaying ? 'Pause playback' : 'Play playback'}
          >
            {frame.isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current translate-x-[1px]" />
            )}
          </button>

          {/* Horizontal Vernier-Dial Watch-Bezel Scrub Ruler */}
          <div
            ref={dialRef}
            onPointerDown={handleVernierPointerDown}
            role="slider"
            aria-label="Vernier timeline scrub ruler"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(displayProgress * 100)}
            tabIndex={0}
            className="relative flex-1 h-9 rounded-lg bg-white/[0.03] border border-white/[0.08] overflow-hidden cursor-grab active:cursor-grabbing select-none touch-none"
          >
            {/* Gliding Precision Scale (centered on current displayProgress) */}
            <div
              className="absolute top-0 bottom-0 left-1/2 w-full will-change-transform"
              style={{
                transform: `translate3d(${-(displayProgress * 100)}%, 0, 0)`,
              }}
            >
              {/* Velocity Sparkline & Dwell Blocks */}
              {sparkline && (
                <svg
                  viewBox={`0 0 ${SPARKLINE_W} ${SPARKLINE_H}`}
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                  aria-hidden="true"
                >
                  {sparkline.dwellBlocks.map((b, idx) => (
                    <rect
                      key={idx}
                      x={b.x}
                      y={SPARKLINE_H - 9}
                      width={b.width}
                      height={9}
                      fill="rgba(52, 211, 153, 0.22)"
                    />
                  ))}
                  <path
                    d={sparkline.areaPath}
                    fill={accent.primary}
                    fillOpacity="0.18"
                  />
                  <path
                    d={sparkline.linePath}
                    fill="none"
                    stroke={accent.primary}
                    strokeWidth="1.2"
                    strokeOpacity="0.72"
                  />
                </svg>
              )}

              {/* Fine Watch-Bezel Vernier Ticks */}
              <div className="absolute inset-x-0 top-0 h-3.5 flex items-start justify-between pointer-events-none">
                {Array.from({ length: VERNIER_TICKS + 1 }).map((_, idx) => {
                  const isMajor = idx % 10 === 0;
                  const isMid = idx % 5 === 0 && !isMajor;
                  return (
                    <span
                      key={idx}
                      className="block w-px"
                      style={{
                        height: isMajor ? '10px' : isMid ? '7px' : '4px',
                        backgroundColor: isMajor
                          ? 'rgba(255, 255, 255, 0.42)'
                          : 'rgba(148, 163, 184, 0.24)',
                      }}
                    />
                  );
                })}
              </div>

              {/* Color-Coded Multi-Stop Vernier Chapter Track Ribbon */}
              <div
                className="absolute left-0 right-0 bottom-0 h-2 rounded-b-[6px] pointer-events-none"
                style={{
                  backgroundImage: chapterGradient,
                  opacity: 0.92,
                }}
              />

              {/* Golden DJI Camera Keyframe Diamonds along the Vernier Ruler */}
              {directorKeyframes.map((kf, idx) => {
                const isSelected = selectedKeyframeId === kf.id;
                const hasOrbit = kf.orbitDegPerSec !== 0;
                return (
                  <button
                    key={kf.id}
                    type="button"
                    data-vernier-diamond="true"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTapKeyframeDiamond(kf);
                    }}
                    style={{
                      left: `${(kf.progress * 100).toFixed(3)}%`,
                    }}
                    title={`Camera Keyframe #${idx + 1} (${Math.round(kf.progress * 100)}%${
                      hasOrbit ? ' · 360° Orbit' : ''
                    }) — tap to edit`}
                    aria-label={`Camera Keyframe ${idx + 1}`}
                    className="group/kf absolute top-[2px] -translate-x-1/2 w-5 h-5 flex items-center justify-center cursor-pointer z-20 focus:outline-none"
                  >
                    <span
                      className={`block rotate-45 transition-transform duration-150 group-hover/kf:scale-125 ${
                        isSelected ? 'w-3 h-3 scale-110' : 'w-2.5 h-2.5'
                      }`}
                      style={{
                        backgroundColor: hasOrbit ? '#fde047' : '#fbbf24',
                        border: isSelected
                          ? '1.5px solid #ffffff'
                          : '1px solid rgba(4, 7, 15, 0.92)',
                        boxShadow: isSelected
                          ? '0 0 12px rgba(251, 191, 36, 1)'
                          : '0 0 8px rgba(251, 191, 36, 0.85)',
                      }}
                    />
                  </button>
                );
              })}

              {/* Interactive Stop Diamonds at Exact Normalized Arrival Timestamps */}
              {stopDiamonds.map((diamond) => {
                const isActiveStop = frame.activeVisit?.id === diamond.id;
                const diamondColor =
                  diamond.roleBadge === 'HOME'
                    ? '#34d399'
                    : diamond.roleBadge === 'BASE'
                      ? '#22d3ee'
                      : diamond.roleBadge === 'TRANSFER'
                        ? '#fbbf24'
                        : '#f8fafc';
                return (
                  <button
                    key={diamond.id}
                    type="button"
                    data-vernier-diamond="true"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSnapToStopDiamond(diamond);
                    }}
                    style={{
                      left: `${(diamond.progress * 100).toFixed(3)}%`,
                    }}
                    title={`Jump to ${diamond.name} (${formatDuration(diamond.dwellDurationMs)})`}
                    aria-label={`Jump to stop ${diamond.name}`}
                    className="group/diamond absolute bottom-[3px] -translate-x-1/2 w-5 h-5 flex items-center justify-center cursor-pointer z-10 focus:outline-none"
                  >
                    <span
                      className={`block rotate-45 transition-transform duration-150 group-hover/diamond:scale-125 ${
                        isActiveStop ? 'w-2.5 h-2.5 scale-110' : 'w-2 h-2'
                      }`}
                      style={{
                        backgroundColor: isActiveStop ? '#34d399' : diamondColor,
                        border: '1px solid rgba(4, 7, 15, 0.92)',
                        boxShadow: isActiveStop
                          ? '0 0 10px rgba(52, 211, 153, 0.95)'
                          : `0 0 6px ${diamondColor}99`,
                      }}
                    />
                  </button>
                );
              })}
            </div>

            {/* Subtle Left/Right Optical Edge Fade on Vernier Window */}
            <div
              className="absolute inset-y-0 left-0 w-7 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to right, rgba(10,13,20,0.85), rgba(10,13,20,0))',
              }}
            />
            <div
              className="absolute inset-y-0 right-0 w-7 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to left, rgba(10,13,20,0.85), rgba(10,13,20,0))',
              }}
            />

            {/* Fixed Center Vernier Hairline Needle with Active Accent Glow */}
            <div
              className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[2px] pointer-events-none"
              style={{
                backgroundColor: '#ffffff',
                boxShadow: `0 0 10px ${accent.primary}, 0 0 4px #ffffff`,
              }}
            >
              <div
                className="absolute -top-0.5 left-1/2 -translate-x-1/2 w-2 h-2 rotate-45"
                style={{ backgroundColor: accent.primary }}
              />
            </div>

            {/* Live Scrub Readout Pill when dragging */}
            {dragProgress !== null && (
              <div className="absolute top-1 right-1.5 px-1.5 py-0.5 rounded bg-black/80 border border-white/15 text-[10px] font-mono text-white tabular-nums pointer-events-none flex items-center gap-1.5 max-w-[70%]">
                {snappedStopName && (
                  <span className="text-emerald-300 truncate max-w-[110px]">
                    ◆ {snappedStopName}
                  </span>
                )}
                <span>{formatClock(frame.currentTimeMs)}</span>
              </div>
            )}
          </div>

          {/* Prominent High-Craft Render Studio Entry Button */}
          <button
            type="button"
            disabled={isExportingPostcard || isRenderStudioActive}
            onClick={onOpenRenderStudio}
            className="h-9 px-2.5 sm:px-3 rounded-lg border flex items-center justify-center gap-1.5 text-xs font-semibold active:scale-[0.96] hover:brightness-110 transition-all shrink-0 disabled:opacity-50"
            style={{
              backgroundColor: accent.softBg,
              borderColor: accent.border,
              color: accent.text,
              boxShadow: `0 0 16px ${accent.glow}`,
            }}
            title="Open Render Studio (Video Length, Graphics, Scale, FPS)"
            aria-label="Open Render Studio"
          >
            <Film className="w-3.5 h-3.5 shrink-0" style={{ color: accent.primary }} />
            <span>Render</span>
            {!isPro && (
              <span className="px-1 py-0.5 rounded bg-gradient-to-r from-amber-400/25 to-cyan-400/25 border border-amber-400/45 text-[8px] font-mono font-bold text-amber-200 uppercase leading-none">
                PRO
              </span>
            )}
          </button>

          {/* Expand / Collapse Drawer Chevron when auto-breathing compact */}
          {isAutoCompact && (
            <button
              type="button"
              onClick={() => setManualExpand(true)}
              className="w-8 h-9 rounded-lg instrument-inset hover:bg-white/[0.08] flex items-center justify-center text-slate-300 hover:text-white active:scale-[0.96] transition-all shrink-0"
              title="Expand speed & export controls"
              aria-label="Expand playback controls"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Secondary Controls Row (smoothly breathes open on Pause or tap, collapses on Play) */}
        <div
          className={`transition-all duration-300 ${
            isAutoCompact
              ? 'max-h-0 opacity-0 overflow-hidden mt-0 pointer-events-none'
              : 'max-h-36 opacity-100 mt-2 overflow-visible'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onStepSegment(-1)}
                className="p-1.5 rounded-lg instrument-inset hover:bg-white/[0.08] text-slate-300 hover:text-white active:scale-[0.98] transition-all"
                title="Previous segment (Left Arrow)"
                aria-label="Previous segment"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={() => onStepSegment(1)}
                className="p-1.5 rounded-lg instrument-inset hover:bg-white/[0.08] text-slate-300 hover:text-white active:scale-[0.98] transition-all"
                title="Next segment (Right Arrow)"
                aria-label="Next segment"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>

              {/* Compact ••• Overflow Popover (Loop, Share Card, Reel 9:16) */}
              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="relative p-1.5 rounded-lg border active:scale-[0.98] transition-all"
                  style={{
                    backgroundColor: menuOpen
                      ? accent.softBg
                      : 'rgba(255,255,255,0.03)',
                    borderColor: menuOpen
                      ? accent.border
                      : 'rgba(255,255,255,0.075)',
                    color: menuOpen ? accent.text : '#cbd5e1',
                  }}
                  title="More actions (Loop, Share Card)"
                  aria-label="More playback and export actions"
                  aria-expanded={menuOpen}
                >
                  {isExportingPostcard ? (
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin"
                      style={{ color: accent.primary }}
                    />
                  ) : (
                    <MoreHorizontal className="w-3.5 h-3.5" />
                  )}
                  {hasOverflowIndicator && !menuOpen && (
                    <span
                      className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: accent.primary }}
                    />
                  )}
                </button>

                {menuOpen && (
                  <div className="absolute left-0 bottom-full mb-2 w-48 rounded-xl instrument-surface-strong p-1.5 space-y-1 z-30">
                    <button
                      type="button"
                      onClick={() => {
                        onToggleLoop();
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium hover:bg-white/[0.07] active:scale-[0.98] transition-all"
                      style={{ color: frame.loop ? accent.text : '#e2e8f0' }}
                    >
                      <span className="flex items-center gap-2">
                        <Repeat className="w-3.5 h-3.5" />
                        <span>Loop replay</span>
                      </span>
                      <span className="text-[10px] font-mono opacity-80">
                        {frame.loop ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    <div className="h-px bg-white/[0.07] my-0.5" />

                    <button
                      type="button"
                      disabled={isExportingPostcard || isRenderStudioActive}
                      onClick={() => {
                        setMenuOpen(false);
                        onExportPostcard();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-100 hover:bg-white/[0.07] active:scale-[0.98] transition-all disabled:opacity-50"
                    >
                      <span className="flex items-center gap-2">
                        <Camera
                          className="w-3.5 h-3.5"
                          style={{ color: accent.primary }}
                        />
                        <span>Share Card</span>
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        4:5 PNG
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={isRenderStudioActive || isExportingPostcard}
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenRenderStudio();
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-medium text-slate-100 hover:bg-white/[0.07] active:scale-[0.98] transition-all disabled:opacity-50"
                    >
                      <span className="flex items-center gap-2">
                        <Film
                          className="w-3.5 h-3.5"
                          style={{ color: accent.primary }}
                        />
                        <span>Render Studio</span>
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {isPro ? 'MP4 / WebM' : 'PRO'}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {/* DJI-Style Director Camera Spline Controls */}
              {onToggleDirector && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={onToggleDirector}
                    aria-pressed={directorEnabled}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border"
                    style={{
                      backgroundColor: directorEnabled
                        ? 'rgba(245, 158, 11, 0.2)'
                        : 'rgba(255,255,255,0.03)',
                      borderColor: directorEnabled
                        ? 'rgba(251, 191, 36, 0.55)'
                        : 'rgba(255,255,255,0.08)',
                      color: directorEnabled ? '#fde68a' : '#94a3b8',
                    }}
                    title="Director Path: fly camera smoothly along your golden Bezier keyframes"
                  >
                    <Clapperboard className="w-3 h-3 shrink-0" />
                    <span>Director</span>
                    {directorKeyframes.length > 0 && (
                      <span className="text-[9px] font-mono tabular-nums opacity-85">
                        {directorKeyframes.length}
                      </span>
                    )}
                  </button>

                  {onAddKeyframe && (
                    <button
                      type="button"
                      onClick={onAddKeyframe}
                      className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border bg-amber-500/10 hover:bg-amber-500/20 border-amber-400/35 text-amber-200"
                      title={
                        !isPro && directorKeyframes.length >= FREE_MAX_KEYFRAMES
                          ? 'Pro unlocks unlimited Bezier camera keyframes'
                          : 'Add golden Camera Keyframe at current progress & map angle'
                      }
                    >
                      <Plus className="w-3 h-3 shrink-0" />
                      <span>Keyframe</span>
                      {!isPro && (
                        <span className="text-[9px] font-mono tabular-nums opacity-80">
                          {directorKeyframes.length}/{FREE_MAX_KEYFRAMES}
                        </span>
                      )}
                    </button>
                  )}

                  {onAutoDirector && (
                    <button
                      type="button"
                      onClick={onAutoDirector}
                      className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.1] text-slate-200"
                      title={
                        isPro
                          ? '1-Tap Auto-Director: generate 4-keyframe cinema flight path'
                          : '1-Tap Auto-Director (Pro)'
                      }
                    >
                      <Wand2 className="w-3 h-3 shrink-0 text-amber-300" />
                      <span className="hidden sm:inline">Auto-Director</span>
                      {!isPro && (
                        <span className="text-[8px] font-mono font-bold text-amber-300 uppercase leading-none">
                          PRO
                        </span>
                      )}
                    </button>
                  )}
                </div>
              )}

              {/* Logarithmic Smart Pacing toggle pill (compresses >2m dwells & eases turns) */}
              <button
                type="button"
                onClick={onToggleSmartPacing}
                aria-pressed={smartPacing}
                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium active:scale-[0.98] transition-all border"
                style={{
                  backgroundColor: smartPacing
                    ? accent.softBg
                    : 'rgba(255,255,255,0.03)',
                  borderColor: smartPacing
                    ? accent.border
                    : 'rgba(255,255,255,0.08)',
                  color: smartPacing ? accent.text : '#94a3b8',
                }}
                title="Smart Pace: compresses long stops (>2 min) into 1.2s scenic pauses and eases around sharp turns"
              >
                <Sparkles
                  className="w-3 h-3 shrink-0"
                  style={{ color: smartPacing ? accent.primary : '#64748b' }}
                />
                <span>Smart Pace</span>
              </button>

              <div className="flex items-center p-0.5 rounded-lg instrument-inset">
                {multiplierPresets.map((preset) => {
                  const active = isSamePreset(frame.speedPreset, preset);
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onSelectSpeed(preset)}
                      className="px-2 py-1 rounded-md text-[11px] font-mono font-medium tabular-nums active:scale-[0.98] transition-all border"
                      style={{
                        backgroundColor: active ? accent.softBg : 'transparent',
                        borderColor: active ? accent.border : 'transparent',
                        color: active ? accent.text : '#94a3b8',
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center p-0.5 rounded-lg instrument-inset">
                {fitPresets.map((preset) => {
                  const active = isSamePreset(frame.speedPreset, preset);
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => onSelectSpeed(preset)}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium tabular-nums active:scale-[0.98] transition-all border ${
                        active
                          ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/35'
                          : 'text-slate-400 hover:text-slate-100 border-transparent'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              {frame.speedPreset.kind === 'FIT_DURATION' && (
                <span className="hidden md:inline-block text-[10px] font-mono text-slate-400 tabular-nums px-0.5">
                  ~{Math.round(frame.effectiveMultiplier)}x
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
