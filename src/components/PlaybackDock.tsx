import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clapperboard,
  Gauge,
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
} from '../utils/format';
import { clamp } from '../utils/geo';
import {
  resetCrownDetent,
  triggerCrownTick,
  triggerOvertakePulse,
  triggerSegmentPulse,
  triggerStopDetent,
} from '../utils/haptics';
import { playScrubberTick, unlockAudioContext } from '../utils/soundEngine';

const SPARKLINE_BUCKETS = 80;
const SPARKLINE_W = 400;
const SPARKLINE_H = 30;
const VERNIER_TICKS = 60;

interface PlaybackDockProps {
  trip: Trip | null;
  frame: TelemetryFrame | null;
  sidebarOpen: boolean;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  onTogglePlay: () => void;
  onSeekProgress: (progress: number) => void;
  onStepSegment: (delta: -1 | 1) => void;
  onStepTrip?: (delta: -1 | 1) => void;
  onSelectSpeed: (preset: SpeedPreset) => void;
  smartPacing: boolean;
  onToggleSmartPacing: () => void;
  onToggleLoop: () => void;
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
  progress: number;
  dwellDurationMs: number;
  roleBadge: 'HOME' | 'BASE' | 'TRANSFER' | null;
}

export function getVernierSegmentColor(
  mode: TransportMode,
  subtype?: ActivitySubtype,
  isVisit = false
): string {
  if (isVisit || mode === 'STILL') return 'rgba(156, 163, 175, 0.24)';
  if (subtype === 'SUBWAY') return '#8b5cf6';
  if (mode === 'FLYING' || subtype === 'FLYING') return '#38BDF8';
  if (
    subtype === 'TRAM' ||
    subtype === 'TRAIN' ||
    (mode === 'TRANSIT' && subtype !== 'BUS')
  ) {
    return '#fbbf24';
  }
  if (mode === 'DRIVING' || subtype === 'BUS') return '#38BDF8';
  if (mode === 'CYCLING' || subtype === 'CYCLING') return '#22d3ee';
  return '#34d399';
}

export function buildVernierChapterGradient(trip: Trip): string {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
  if (trip.segments.length === 0) {
    return 'linear-gradient(to right, #34d399 0%, #38BDF8 100%)';
  }

  const stops: string[] = [];
  let cursorPct = 0;
  const sorted = [...trip.segments].sort((a, b) => a.startTimeMs - b.startTimeMs);

  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i];
    const startPct = clamp(
      ((seg.startTimeMs - trip.startTimeMs) / totalSpan) * 100,
      0,
      100
    );
    const endPct = clamp(
      ((seg.endTimeMs - trip.startTimeMs) / totalSpan) * 100,
      startPct,
      100
    );
    const col = getVernierSegmentColor(
      seg.mode,
      seg.subtype,
      seg.kind === 'VISIT'
    );

    if (startPct > cursorPct + 0.15) {
      stops.push(`rgba(156, 163, 175, 0.16) ${cursorPct.toFixed(2)}%`);
      stops.push(`rgba(156, 163, 175, 0.16) ${startPct.toFixed(2)}%`);
    }
    const safeStart = Math.max(cursorPct, startPct);
    const safeEnd = Math.max(safeStart, endPct);
    stops.push(`${col} ${safeStart.toFixed(2)}%`);
    stops.push(`${col} ${safeEnd.toFixed(2)}%`);
    cursorPct = safeEnd;
  }

  if (cursorPct < 100) {
    stops.push(`rgba(156, 163, 175, 0.18) ${cursorPct.toFixed(2)}%`);
    stops.push('rgba(156, 163, 175, 0.18) 100%');
  }

  return `linear-gradient(to right, ${stops.join(', ')})`;
}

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
      Math.floor(
        ((seg.startTimeMs - trip.startTimeMs) / totalSpan) * SPARKLINE_BUCKETS
      ),
      0,
      SPARKLINE_BUCKETS - 1
    );
    const endB = clamp(
      Math.floor(
        ((seg.endTimeMs - trip.startTimeMs) / totalSpan) * SPARKLINE_BUCKETS
      ),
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
      const leftRatio = clamp(
        (s.startTimeMs - trip.startTimeMs) / totalSpan,
        0,
        1
      );
      const widthRatio = clamp(
        (s.endTimeMs - s.startTimeMs) / totalSpan,
        0.008,
        1
      );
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
  onTogglePlay,
  onSeekProgress,
  onStepSegment,
  onStepTrip,
  onSelectSpeed,
  smartPacing,
  onToggleSmartPacing,
  onToggleLoop,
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
  const speedPopoverRef = useRef<HTMLDivElement>(null);
  const dockSwipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);

  const [dragProgress, setDragProgress] = useState<number | null>(null);
  const [snappedStopName, setSnappedStopName] = useState<string | null>(null);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [directorBarOpen, setDirectorBarOpen] = useState(false);
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(null);
  const isScrubbingRef = useRef(false);
  const lastTickIndexRef = useRef<number>(-1);
  const lastScrubProgressRef = useRef<number>(0);

  // Close popovers when playback resumes
  useEffect(() => {
    if (frame?.isPlaying) {
      setSpeedOpen(false);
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
    if (!speedOpen) return;
    const onDown = (e: PointerEvent) => {
      if (
        speedPopoverRef.current &&
        !speedPopoverRef.current.contains(e.target as Node)
      ) {
        setSpeedOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [speedOpen]);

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
    setDirectorBarOpen(true);
    setSelectedKeyframeId((prev) => (prev === kf.id ? null : kf.id));
    if (onJumpToKeyframe) {
      onJumpToKeyframe(kf);
    } else {
      onSeekProgress(kf.progress);
    }
  };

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
      const nextP = startProgress - dx / dialWidth;
      applyProgress(nextP);
    };

    const onUp = (ev: PointerEvent) => {
      isScrubbingRef.current = false;
      if (!moved && dialEl) {
        const rect = dialEl.getBoundingClientRect();
        const relFromCenter =
          (ev.clientX - (rect.left + rect.width / 2)) / rect.width;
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

  return (
    <div
      style={{ bottom: 'max(env(safe-area-inset-bottom, 0px), 12px)' }}
      className={`fixed right-3 z-20 flex justify-center pointer-events-none transition-all duration-200 ${
        sidebarOpen ? 'left-3 sm:left-[456px]' : 'left-3'
      }`}
    >
      <div
        onPointerDown={handleDockPointerDown}
        onPointerUp={handleDockPointerUp}
        onPointerCancel={() => {
          dockSwipeRef.current = null;
        }}
        className="relative pointer-events-auto w-full max-w-[600px] rounded-[16px] instrument-surface px-3 py-2.5 space-y-2"
      >
        {/* Selected Keyframe Inline Editor Popover */}
        {selectedKeyframe && (
          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-30 obsidian-sheet rounded-[12px] px-2.5 py-1.5 flex items-center gap-1.5 whitespace-nowrap">
            <span className="text-[11px] font-mono font-medium text-[#F4F5F7] tabular-nums px-1">
              {Math.round(selectedKeyframe.progress * 100)}%
            </span>
            <div className="w-px h-3.5 bg-white/[0.10]" />
            {onUpdateKeyframeAngle && (
              <button
                type="button"
                onClick={() => {
                  onUpdateKeyframeAngle(selectedKeyframe.id);
                  setSelectedKeyframeId(null);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] text-[11px] font-medium text-[#F4F5F7] transition-colors"
              >
                <RefreshCw className="w-3 h-3 text-[#38BDF8]" strokeWidth={1.5} />
                <span>Update Angle</span>
              </button>
            )}
            {onToggleKeyframeOrbit && (
              <button
                type="button"
                onClick={() => onToggleKeyframeOrbit(selectedKeyframe.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-[8px] border text-[11px] font-medium transition-colors ${
                  selectedKeyframe.orbitDegPerSec !== 0
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                }`}
              >
                <Orbit className="w-3 h-3" strokeWidth={1.5} />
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
                className="p-1.5 rounded-[8px] text-[#9CA3AF] hover:text-rose-300 hover:bg-rose-500/15 transition-colors"
                aria-label="Delete keyframe"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedKeyframeId(null)}
              className="p-1 text-[#6B7280] hover:text-[#F4F5F7]"
              aria-label="Close keyframe editor"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        )}

        {/* Speed & Smart Pace Popover */}
        {speedOpen && (
          <div
            ref={speedPopoverRef}
            className="absolute right-0 bottom-full mb-2 z-30 w-[290px] rounded-[16px] obsidian-sheet p-3.5 space-y-3 animate-sheet-up"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-[#9CA3AF]">
                Playback speed
              </span>
              <button
                type="button"
                onClick={onToggleSmartPacing}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] text-[11px] font-medium border transition-colors ${
                  smartPacing
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF]'
                }`}
              >
                <Sparkles
                  className={`w-3 h-3 ${
                    smartPacing ? 'text-[#38BDF8]' : 'text-[#6B7280]'
                  }`}
                  strokeWidth={1.5}
                />
                <span>Smart Pace</span>
              </button>
            </div>

            <div className="grid grid-cols-4 gap-1 p-1 rounded-[10px] bg-[#181B20] border border-white/[0.08]">
              {multiplierPresets.map((preset) => {
                const active = isSamePreset(frame.speedPreset, preset);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onSelectSpeed(preset)}
                    className={`py-1.5 rounded-[7px] text-[12px] font-mono tabular-nums transition-colors ${
                      active
                        ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 rounded-[10px] bg-[#181B20] border border-white/[0.08]">
              {fitPresets.map((preset) => {
                const active = isSamePreset(frame.speedPreset, preset);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onSelectSpeed(preset)}
                    className={`py-1.5 rounded-[7px] text-[12px] font-medium tabular-nums transition-colors ${
                      active
                        ? 'bg-[#21252C] text-[#F4F5F7] border border-white/[0.12]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7] border border-transparent'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-white/[0.08] flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onStepSegment(-1)}
                  className="w-8 h-8 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center justify-center text-[#D1D5DB]"
                  title="Previous segment"
                  aria-label="Previous segment"
                >
                  <SkipBack className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
                <button
                  type="button"
                  onClick={() => onStepSegment(1)}
                  className="w-8 h-8 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center justify-center text-[#D1D5DB]"
                  title="Next segment"
                  aria-label="Next segment"
                >
                  <SkipForward className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>

              <button
                type="button"
                onClick={onToggleLoop}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] text-[12px] font-medium border transition-colors ${
                  frame.loop
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF]'
                }`}
              >
                <Repeat className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{frame.loop ? 'Loop on' : 'Loop off'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Core Row: Play/Pause + Mode-Colored Vernier Scrubber + Speed Pill + Director Pill */}
        <div className="flex items-center gap-2">
          {/* Primary Alabaster Play/Pause Button */}
          <button
            type="button"
            onClick={onTogglePlay}
            className="w-9 h-9 rounded-[10px] btn-primary-alabaster flex items-center justify-center shrink-0 active:scale-[0.96] transition-transform"
            title={frame.isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={frame.isPlaying ? 'Pause playback' : 'Play playback'}
          >
            {frame.isPlaying ? (
              <Pause className="w-4 h-4 fill-current" strokeWidth={1.5} />
            ) : (
              <Play
                className="w-4 h-4 fill-current translate-x-[0.5px]"
                strokeWidth={1.5}
              />
            )}
          </button>

          {/* Precision Vernier Scrub Ruler */}
          <div
            ref={dialRef}
            onPointerDown={handleVernierPointerDown}
            role="slider"
            aria-label="Timeline scrubber"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(displayProgress * 100)}
            tabIndex={0}
            className="relative flex-1 h-9 rounded-[10px] bg-[#181B20] border border-white/[0.08] overflow-hidden cursor-grab active:cursor-grabbing select-none touch-none"
          >
            <div
              className="absolute top-0 bottom-0 left-1/2 w-full will-change-transform"
              style={{
                transform: `translate3d(${-(displayProgress * 100)}%, 0, 0)`,
              }}
            >
              {/* Velocity Sparkline */}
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
                      fill="rgba(52, 211, 153, 0.16)"
                    />
                  ))}
                  <path
                    d={sparkline.areaPath}
                    fill="#38BDF8"
                    fillOpacity="0.12"
                  />
                  <path
                    d={sparkline.linePath}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="1.2"
                    strokeOpacity="0.65"
                  />
                </svg>
              )}

              {/* Subtle Vernier Ticks */}
              <div className="absolute inset-x-0 top-0 h-3.5 flex items-start justify-between pointer-events-none">
                {Array.from({ length: VERNIER_TICKS + 1 }).map((_, idx) => {
                  const isMajor = idx % 10 === 0;
                  const isMid = idx % 5 === 0 && !isMajor;
                  return (
                    <span
                      key={idx}
                      className="block w-px"
                      style={{
                        height: isMajor ? '9px' : isMid ? '6px' : '3px',
                        backgroundColor: isMajor
                          ? 'rgba(244, 245, 247, 0.34)'
                          : 'rgba(156, 163, 175, 0.20)',
                      }}
                    />
                  );
                })}
              </div>

              {/* Mode-Colored Chapter Track Ribbon */}
              <div
                className="absolute left-0 right-0 bottom-0 h-[5px] pointer-events-none"
                style={{
                  backgroundImage: chapterGradient,
                  opacity: 0.9,
                }}
              />

              {/* Camera Keyframe Diamonds */}
              {directorKeyframes.map((kf, idx) => {
                const isSelected = selectedKeyframeId === kf.id;
                return (
                  <button
                    key={kf.id}
                    type="button"
                    data-vernier-diamond="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleTapKeyframeDiamond(kf);
                    }}
                    style={{ left: `${(kf.progress * 100).toFixed(3)}%` }}
                    title={`Keyframe #${idx + 1} (${Math.round(kf.progress * 100)}%)`}
                    aria-label={`Camera Keyframe ${idx + 1}`}
                    className="absolute top-[2px] -translate-x-1/2 w-5 h-5 flex items-center justify-center cursor-pointer z-20 focus:outline-none"
                  >
                    <span
                      className={`block rotate-45 transition-transform ${
                        isSelected ? 'w-2.5 h-2.5 scale-110' : 'w-2 h-2'
                      }`}
                      style={{
                        backgroundColor: '#fbbf24',
                        border: isSelected
                          ? '1.5px solid #F4F5F7'
                          : '1px solid #090A0C',
                      }}
                    />
                  </button>
                );
              })}

              {/* Stop Diamonds */}
              {stopDiamonds.map((diamond) => {
                const isActiveStop = frame.activeVisit?.id === diamond.id;
                const diamondColor =
                  diamond.roleBadge === 'HOME'
                    ? '#34d399'
                    : diamond.roleBadge === 'BASE'
                      ? '#38BDF8'
                      : diamond.roleBadge === 'TRANSFER'
                        ? '#fbbf24'
                        : '#F4F5F7';
                return (
                  <button
                    key={diamond.id}
                    type="button"
                    data-vernier-diamond="true"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSnapToStopDiamond(diamond);
                    }}
                    style={{ left: `${(diamond.progress * 100).toFixed(3)}%` }}
                    title={`${diamond.name} (${formatDuration(diamond.dwellDurationMs)})`}
                    aria-label={`Jump to stop ${diamond.name}`}
                    className="absolute bottom-[2px] -translate-x-1/2 w-5 h-5 flex items-center justify-center cursor-pointer z-10 focus:outline-none"
                  >
                    <span
                      className={`block rotate-45 transition-transform ${
                        isActiveStop ? 'w-2.5 h-2.5' : 'w-2 h-2'
                      }`}
                      style={{
                        backgroundColor: isActiveStop ? '#34d399' : diamondColor,
                        border: '1px solid #090A0C',
                      }}
                    />
                  </button>
                );
              })}
            </div>

            {/* Subtle Edge Fade */}
            <div
              className="absolute inset-y-0 left-0 w-6 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to right, rgba(24,27,32,0.9), rgba(24,27,32,0))',
              }}
            />
            <div
              className="absolute inset-y-0 right-0 w-6 pointer-events-none"
              style={{
                background:
                  'linear-gradient(to left, rgba(24,27,32,0.9), rgba(24,27,32,0))',
              }}
            />

            {/* Crisp Center Hairline Needle (Zero Neon Glow) */}
            <div className="absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[1.5px] bg-[#F4F5F7] pointer-events-none">
              <div className="absolute -top-0.5 left-1/2 -translate-x-1/2 w-1.5 h-1.5 rotate-45 bg-[#38BDF8]" />
            </div>

            {/* Live Scrub Readout */}
            {dragProgress !== null && (
              <div className="absolute top-1 right-1.5 px-1.5 py-0.5 rounded-[6px] bg-[#090A0C]/90 border border-white/[0.12] text-[10px] font-mono text-[#F4F5F7] tabular-nums pointer-events-none flex items-center gap-1.5 max-w-[70%]">
                {snappedStopName && (
                  <span className="text-emerald-400 truncate max-w-[110px]">
                    {snappedStopName}
                  </span>
                )}
                <span>{formatClock(frame.currentTimeMs)}</span>
              </div>
            )}
          </div>

          {/* Compact Speed / Smart Pace Pill */}
          <button
            type="button"
            onClick={() => setSpeedOpen((v) => !v)}
            className={`h-9 px-2.5 rounded-[10px] border flex items-center gap-1.5 text-[12px] font-mono font-medium tabular-nums shrink-0 transition-colors ${
              speedOpen
                ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                : 'bg-[#181B20] border-white/[0.08] text-[#D1D5DB] hover:text-[#F4F5F7]'
            }`}
            title="Playback speed & Smart Pace"
            aria-label="Playback speed"
            aria-expanded={speedOpen}
          >
            <Gauge className="w-3.5 h-3.5 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
            <span>{frame.speedPreset.label}</span>
          </button>

          {/* Subtle Director Pill (reveals Keyframe bar ONLY when actively editing) */}
          {onToggleDirector && (
            <button
              type="button"
              onClick={() => setDirectorBarOpen((v) => !v)}
              className={`h-9 px-2.5 rounded-[10px] border flex items-center gap-1.5 text-[12px] font-medium shrink-0 transition-colors ${
                directorBarOpen || directorEnabled
                  ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                  : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
              }`}
              title="Director camera keyframes"
              aria-label="Director keyframes"
              aria-expanded={directorBarOpen}
            >
              <Clapperboard className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
              <span className="hidden sm:inline">Director</span>
              {directorKeyframes.length > 0 && (
                <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
                  {directorKeyframes.length}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Progressive-Disclosure Keyframe Bar (ONLY revealed when actively editing keyframes) */}
        {directorBarOpen && onToggleDirector && (
          <div className="pt-2 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {onAddKeyframe && (
                <button
                  type="button"
                  onClick={onAddKeyframe}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[12px] font-medium text-[#F4F5F7] transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.5} />
                  <span>Keyframe</span>
                </button>
              )}
              {onAutoDirector && (
                <button
                  type="button"
                  onClick={onAutoDirector}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
                >
                  <Wand2 className="w-3.5 h-3.5 text-[#9CA3AF]" strokeWidth={1.5} />
                  <span>Auto-Director</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden sm:inline text-[11px] text-[#6B7280] tabular-nums">
                {formatDistance(trip.distanceM, units)} ·{' '}
                {formatDuration(trip.durationMs)}
              </span>
              <button
                type="button"
                onClick={onToggleDirector}
                className={`px-2.5 py-1.5 rounded-[8px] text-[12px] font-medium border transition-colors ${
                  directorEnabled
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF]'
                }`}
              >
                {directorEnabled ? 'Path Active' : 'Path Off'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
