import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clapperboard,
  Gauge,
  LocateFixed,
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
import { usePlaybackFrame } from '../engine/playbackStore';
import {
  buildStoryTimelineMap,
  type TimelineSegmentLayout,
} from '../engine/timelineMapper';
import {
  ICON_STROKE_WIDTH,
  MODE_COLORS,
  SUBTYPE_COLORS,
} from '../theme/designTokens';
import { DockShell, SegmentedControl } from './ui/SurfacePrimitives';
import type {
  AccentThemeId,
  ActivitySubtype,
  CameraKeyframe,
  SpeedPreset,
  TelemetryFrame,
  TimelineScaleMode,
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
import { SUBTYPE_LABELS, SubtypeIcon } from './ModeIcon';

export const SCRUBBER_FINE_THRESHOLD_PX = 40;
export const SCRUBBER_FINE_SCALE = 0.25;
const SCRUBBER_DETENT_STEPS = 80;
const STOP_STEP_TOLERANCE_MS = 1500;

export const INLINE_SPEED_PRESETS: readonly SpeedPreset[] = [
  SPEED_PRESETS[0], // 1x
  SPEED_PRESETS[1], // 10x
  SPEED_PRESETS[2], // 60x
  SPEED_PRESETS[5], // Fit 30s
  SPEED_PRESETS[6], // Fit 60s
] as const;

interface PlaybackDockProps {
  trip: Trip | null;
  /** Optional frame override (defaults to zero-rerender `playbackStore`). */
  frame?: TelemetryFrame | null;
  sidebarOpen: boolean;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  onTogglePlay: () => void;
  onSeekProgress: (progress: number) => void;
  onSeekStoryProgress?: (storyProgress: number) => void;
  onStepSegment: (delta: -1 | 1) => void;
  onStepTrip?: (delta: -1 | 1) => void;
  onSelectSpeed: (preset: SpeedPreset) => void;
  smartPacing: boolean;
  onToggleSmartPacing: () => void;
  timelineScaleMode?: TimelineScaleMode;
  onChangeTimelineScaleMode?: (mode: TimelineScaleMode) => void;
  onToggleLoop: () => void;
  isDetachedCamera?: boolean;
  onRecenterCamera?: () => void;
  directorEnabled?: boolean;
  directorKeyframes?: CameraKeyframe[];
  onToggleDirector?: () => void;
  onAddKeyframe?: () => void;
  onAutoDirector?: () => void;
  onUpdateKeyframeAngle?: (id: string) => void;
  onToggleKeyframeOrbit?: (id: string) => void;
  onDeleteKeyframe?: (id: string) => void;
  onJumpToKeyframe?: (kf: CameraKeyframe) => void;
  onPopoverOpenChange?: (open: boolean) => void;
  closePopoverNonce?: number;
}

export interface VernierStopDiamond {
  id: string;
  name: string;
  progress: number;
  dwellDurationMs: number;
  roleBadge: 'HOME' | 'BASE' | 'TRANSFER' | null;
}

export interface StopJumpTarget {
  progress: number;
  timeMs: number;
  stopIndex: number;
  totalStops: number;
  label: string;
}

/**
 * Maps a pointer X coordinate directly onto `[0, 1]` timeline progress across
 * the horizontal track bounding box.
 */
export function computeScrubberAbsoluteProgress(
  clientX: number,
  trackLeft: number,
  trackWidth: number
): number {
  const safeWidth = Math.max(1, Number.isFinite(trackWidth) ? trackWidth : 1);
  if (!Number.isFinite(clientX) || !Number.isFinite(trackLeft)) return 0;
  return clamp((clientX - trackLeft) / safeWidth, 0, 1);
}

/**
 * Returns true when the user has dragged upward `> 40px` above the scrubber
 * track center, engaging `0.25× Fine Scrub` precision mode.
 */
export function isFineScrubEngaged(
  trackCenterY: number,
  pointerClientY: number,
  thresholdPx = SCRUBBER_FINE_THRESHOLD_PX
): boolean {
  if (!Number.isFinite(trackCenterY) || !Number.isFinite(pointerClientY)) {
    return false;
  }
  return trackCenterY - pointerClientY > thresholdPx;
}

/**
 * Advances scrubber progress:
 * - Normal mode: immediate direct absolute seeking (`0% -> 100%`).
 * - Fine Scrub mode (`> 40px` upward drag): `0.25×` incremental dampening
 *   relative to `prevProgress` for pinpoint minute-level control.
 */
export function computeScrubberNextProgress(
  prevProgress: number,
  deltaX: number,
  trackWidth: number,
  fineScrub: boolean,
  absoluteProgress: number
): number {
  if (!fineScrub) {
    return clamp(Number.isFinite(absoluteProgress) ? absoluteProgress : prevProgress, 0, 1);
  }
  const safeWidth = Math.max(1, Number.isFinite(trackWidth) ? trackWidth : 1);
  const safeDelta = Number.isFinite(deltaX) ? deltaX : 0;
  return clamp(prevProgress + (safeDelta / safeWidth) * SCRUBBER_FINE_SCALE, 0, 1);
}

/**
 * Computes the next or previous Stop / Chapter anchor for 1-tap `Prev Stop` /
 * `Next Stop` transport buttons. Uses sorted `trip.visits` when available,
 * falling back cleanly to `trip.segments`.
 */
export function resolveAdjacentStopTarget(
  trip: Trip,
  currentTimeMs: number,
  delta: -1 | 1
): StopJumpTarget | null {
  const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);

  const anchors: Array<{ timeMs: number; label: string }> =
    trip.visits.length > 0
      ? [...trip.visits]
          .sort((a, b) => a.startTimeMs - b.startTimeMs)
          .map((v) => ({ timeMs: v.startTimeMs, label: v.name }))
      : [...trip.segments]
          .sort((a, b) => a.startTimeMs - b.startTimeMs)
          .map((s) => ({ timeMs: s.startTimeMs, label: s.label }));

  if (anchors.length === 0) return null;

  if (delta === 1) {
    for (let i = 0; i < anchors.length; i++) {
      if (anchors[i].timeMs > currentTimeMs + STOP_STEP_TOLERANCE_MS) {
        return {
          progress: clamp((anchors[i].timeMs - trip.startTimeMs) / totalSpan, 0, 1),
          timeMs: anchors[i].timeMs,
          stopIndex: i,
          totalStops: anchors.length,
          label: anchors[i].label,
        };
      }
    }
    return {
      progress: 1,
      timeMs: trip.endTimeMs,
      stopIndex: anchors.length - 1,
      totalStops: anchors.length,
      label: anchors[anchors.length - 1].label,
    };
  }

  for (let i = anchors.length - 1; i >= 0; i--) {
    if (anchors[i].timeMs < currentTimeMs - STOP_STEP_TOLERANCE_MS) {
      return {
        progress: clamp((anchors[i].timeMs - trip.startTimeMs) / totalSpan, 0, 1),
        timeMs: anchors[i].timeMs,
        stopIndex: i,
        totalStops: anchors.length,
        label: anchors[i].label,
      };
    }
  }
  return {
    progress: 0,
    timeMs: trip.startTimeMs,
    stopIndex: 0,
    totalStops: anchors.length,
    label: anchors[0].label,
  };
}

export function getVernierSegmentColor(
  mode: TransportMode,
  subtype?: ActivitySubtype,
  isVisit = false
): string {
  if (isVisit || mode === 'STILL') return 'rgba(156, 163, 175, 0.34)';
  if (subtype === 'SUBWAY') return SUBTYPE_COLORS.SUBWAY;
  if (mode === 'FLYING' || subtype === 'FLYING') return SUBTYPE_COLORS.FLYING;
  if (
    subtype === 'TRAM' ||
    subtype === 'TRAIN' ||
    (mode === 'TRANSIT' && subtype !== 'BUS')
  ) {
    return MODE_COLORS.TRANSIT;
  }
  if (mode === 'DRIVING' || subtype === 'BUS') return '#38BDF8';
  if (mode === 'CYCLING' || subtype === 'CYCLING') return MODE_COLORS.DRIVING;
  return MODE_COLORS.WALKING;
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
      stops.push(`rgba(156, 163, 175, 0.20) ${cursorPct.toFixed(2)}%`);
      stops.push(`rgba(156, 163, 175, 0.20) ${startPct.toFixed(2)}%`);
    }
    const safeStart = Math.max(cursorPct, startPct);
    const safeEnd = Math.max(safeStart, endPct);
    stops.push(`${col} ${safeStart.toFixed(2)}%`);
    stops.push(`${col} ${safeEnd.toFixed(2)}%`);
    cursorPct = safeEnd;
  }

  if (cursorPct < 100) {
    stops.push(`rgba(156, 163, 175, 0.22) ${cursorPct.toFixed(2)}%`);
    stops.push('rgba(156, 163, 175, 0.22) 100%');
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

function formatCompactLegDuration(durationSec: number): string {
  const mins = Math.max(1, Math.round(durationSec / 60));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatCompactStopDuration(durationSec: number): string {
  const mins = Math.max(1, Math.round(durationSec / 60));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function PlaybackDock({
  trip,
  frame: frameProp,
  sidebarOpen,
  units,
  onTogglePlay,
  onSeekProgress,
  onSeekStoryProgress,
  onStepSegment,
  onStepTrip,
  onSelectSpeed,
  smartPacing,
  onToggleSmartPacing,
  timelineScaleMode = 'story',
  onChangeTimelineScaleMode,
  onToggleLoop,
  isDetachedCamera = false,
  onRecenterCamera,
  directorEnabled = false,
  directorKeyframes = [],
  onToggleDirector,
  onAddKeyframe,
  onAutoDirector,
  onUpdateKeyframeAngle,
  onToggleKeyframeOrbit,
  onDeleteKeyframe,
  onJumpToKeyframe,
  onPopoverOpenChange,
  closePopoverNonce = 0,
}: PlaybackDockProps) {
  const storeFrame = usePlaybackFrame();
  const frame = frameProp !== undefined ? frameProp : storeFrame;

  const trackRef = useRef<HTMLDivElement>(null);
  const speedPopoverRef = useRef<HTMLDivElement>(null);
  const dockSwipeRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);

  const [dragProgress, setDragProgress] = useState<number | null>(null);
  const [fineScrubActive, setFineScrubActive] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [directorBarOpen, setDirectorBarOpen] = useState(false);
  const [selectedKeyframeId, setSelectedKeyframeId] = useState<string | null>(null);

  const scrubSessionRef = useRef<{
    pointerId: number;
    trackLeft: number;
    trackWidth: number;
    trackCenterY: number;
    lastClientX: number;
    lastProgress: number;
    lastTickIdx: number;
  } | null>(null);

  // Close popovers when playback resumes or native back button dismisses them
  useEffect(() => {
    if (frame?.isPlaying) {
      setSpeedOpen(false);
      setSelectedKeyframeId(null);
    }
  }, [frame?.isPlaying]);

  useEffect(() => {
    onPopoverOpenChange?.(speedOpen || selectedKeyframeId !== null);
  }, [speedOpen, selectedKeyframeId, onPopoverOpenChange]);

  const prevCloseNonceRef = useRef(closePopoverNonce);
  useEffect(() => {
    if (prevCloseNonceRef.current !== closePopoverNonce) {
      prevCloseNonceRef.current = closePopoverNonce;
      setSpeedOpen(false);
      setSelectedKeyframeId(null);
    }
  }, [closePopoverNonce]);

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

  const storyMap = useMemo(
    () => (trip ? buildStoryTimelineMap(trip, timelineScaleMode) : null),
    [trip, timelineScaleMode]
  );

  const storySegments: readonly TimelineSegmentLayout[] = useMemo(
    () => (storyMap ? storyMap.getSegmentLayout() : []),
    [storyMap]
  );

  const stopNodePositions = useMemo(
    () =>
      storySegments
        .filter((s) => s.kind === 'STOP')
        .map((s) => (s.startU + s.endU) * 0.5),
    [storySegments]
  );

  const seekByBarProgress = (u: number) => {
    const clampedU = clamp(u, 0, 1);
    if (onSeekStoryProgress) {
      onSeekStoryProgress(clampedU);
      return;
    }
    if (trip && storyMap) {
      const targetTimeMs = storyMap.storyProgressToWallTimeMs(clampedU);
      const totalSpan = Math.max(1, trip.endTimeMs - trip.startTimeMs);
      onSeekProgress(clamp((targetTimeMs - trip.startTimeMs) / totalSpan, 0, 1));
      return;
    }
    onSeekProgress(clampedU);
  };

  const handleStepChapter = (delta: -1 | 1) => {
    if (!trip || !frame) return;
    unlockAudioContext();
    if (storyMap) {
      const currentU = dragProgress ?? frame.storyProgress ?? storyMap.wallTimeMsToStoryProgress(frame.currentTimeMs);
      const target = storyMap.resolveAdjacentChapterTarget(currentU, delta);
      if (target) {
        triggerStopDetent();
        playScrubberTick(target.u);
        seekByBarProgress(target.u);
        return;
      }
    }
    const fallback = resolveAdjacentStopTarget(trip, frame.currentTimeMs, delta);
    if (fallback) {
      triggerStopDetent();
      playScrubberTick(fallback.progress);
      onSeekProgress(fallback.progress);
    } else {
      triggerStopDetent();
      onStepSegment(delta);
    }
  };

  const handleTapKeyframeChip = (kf: CameraKeyframe) => {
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

  const applyScrubProgress = (nextP: number, prevP: number) => {
    const clamped = clamp(nextP, 0, 1);
    const lo = Math.min(prevP, clamped);
    const hi = Math.max(prevP, clamped);

    let crossedStop = false;
    for (let i = 0; i < stopNodePositions.length; i++) {
      const pos = stopNodePositions[i];
      if (pos >= lo && pos <= hi && Math.abs(hi - lo) > 0.0005) {
        crossedStop = true;
        break;
      }
    }

    setDragProgress(clamped);
    if (crossedStop) {
      unlockAudioContext();
      triggerStopDetent();
      playScrubberTick(clamped);
    } else {
      const tickIdx = Math.round(clamped * SCRUBBER_DETENT_STEPS);
      if (
        scrubSessionRef.current &&
        tickIdx !== scrubSessionRef.current.lastTickIdx
      ) {
        scrubSessionRef.current.lastTickIdx = tickIdx;
        unlockAudioContext();
        triggerCrownTick(clamped);
        playScrubberTick(clamped);
      }
    }
    seekByBarProgress(clamped);
  };

  const handleScrubberPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!trip || !frame) return;
    const trackEl = trackRef.current;
    if (!trackEl) return;

    e.preventDefault();
    e.stopPropagation();

    const rect = trackEl.getBoundingClientRect();
    const trackLeft = rect.left;
    const trackWidth = Math.max(1, rect.width);
    const trackCenterY = rect.top + rect.height / 2;
    const initialP = computeScrubberAbsoluteProgress(e.clientX, trackLeft, trackWidth);

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without active capture
    }

    scrubSessionRef.current = {
      pointerId: e.pointerId,
      trackLeft,
      trackWidth,
      trackCenterY,
      lastClientX: e.clientX,
      lastProgress: initialP,
      lastTickIdx: Math.round(initialP * SCRUBBER_DETENT_STEPS),
    };
    setFineScrubActive(false);
    setDragProgress(initialP);
    unlockAudioContext();
    triggerCrownTick(initialP);
    playScrubberTick(initialP);
    seekByBarProgress(initialP);
  };

  const handleScrubberPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = scrubSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.preventDefault();

    const fine = isFineScrubEngaged(session.trackCenterY, e.clientY);
    setFineScrubActive(fine);

    const deltaX = e.clientX - session.lastClientX;
    const absP = computeScrubberAbsoluteProgress(
      e.clientX,
      session.trackLeft,
      session.trackWidth
    );
    const nextP = computeScrubberNextProgress(
      session.lastProgress,
      deltaX,
      session.trackWidth,
      fine,
      absP
    );

    const prevP = session.lastProgress;
    session.lastClientX = e.clientX;
    session.lastProgress = nextP;
    applyScrubProgress(nextP, prevP);
  };

  const finishScrubSession = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = scrubSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    scrubSessionRef.current = null;
    setDragProgress(null);
    setFineScrubActive(false);
    resetCrownDetent();
  };

  const handleScrubberKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!frame) return;
    const baseU = frame.storyProgress ?? frame.progress;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      seekByBarProgress(clamp(baseU + 0.02, 0, 1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      seekByBarProgress(clamp(baseU - 0.02, 0, 1));
    }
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

  const isScrubbing = dragProgress !== null;
  const liveStoryU = storyMap
    ? storyMap.wallTimeMsToStoryProgress(frame.currentTimeMs)
    : frame.progress;
  const displayProgress = dragProgress ?? liveStoryU;
  const displayPct = clamp(displayProgress * 100, 0, 100);
  const bubbleLeftPct = clamp(displayPct, 16, 84);

  const activeChapter = storyMap ? storyMap.getSegmentAtProgress(displayProgress) : null;
  const previewSubtype: ActivitySubtype =
    activeChapter?.kind === 'STOP'
      ? 'STILL'
      : activeChapter?.subtype ?? frame.activitySubtype ?? 'STILL';
  const previewModeLabel = SUBTYPE_LABELS[previewSubtype] ?? 'Stop';

  let previewPlaceLabel =
    frame.activeVisit?.name ||
    activeChapter?.label ||
    frame.activeSegment?.label ||
    trip.title;
  if (
    activeChapter?.kind === 'STOP' &&
    activeChapter.durationSec >= 60
  ) {
    previewPlaceLabel = `${activeChapter.label} · stayed ${formatCompactStopDuration(activeChapter.durationSec)}`;
  }

  // Concise center context label beneath track: e.g. "Subway · 14 min" or "Café · stopped 45m"
  let centerContextLabel = '';
  if (activeChapter) {
    if (activeChapter.kind === 'STOP') {
      centerContextLabel = `${activeChapter.label} · stopped ${formatCompactStopDuration(activeChapter.durationSec)}`;
    } else {
      const modeName = SUBTYPE_LABELS[activeChapter.subtype] ?? 'Journey';
      centerContextLabel = `${modeName} · ${formatCompactLegDuration(activeChapter.durationSec)}`;
    }
  } else {
    centerContextLabel = formatClock(frame.currentTimeMs);
  }

  const leftEdgeLabel = storyMap
    ? formatClock(storyMap.activeStartTimeMs)
    : formatClock(trip.startTimeMs);
  const rightEdgeLabel =
    storyMap && timelineScaleMode === 'story' && storyMap.endSummary
      ? storyMap.endSummary.compactEdgeLabel
      : storyMap
        ? formatClock(storyMap.activeEndTimeMs)
        : formatClock(trip.endTimeMs);

  const isSamePreset = (a: SpeedPreset, b: SpeedPreset): boolean => {
    if (a.kind !== b.kind) return false;
    return a.kind === 'MULTIPLIER' && b.kind === 'MULTIPLIER'
      ? a.multiplier === b.multiplier
      : a.kind === 'FIT_DURATION' && b.kind === 'FIT_DURATION'
        ? a.seconds === b.seconds
        : false;
  };

  const speedButtonLabel = smartPacing
    ? frame.speedPreset.kind === 'FIT_DURATION'
      ? frame.speedPreset.label
      : `Smart · ${frame.speedPreset.label}`
    : frame.speedPreset.label;

  const showRecenterPill =
    isDetachedCamera &&
    Boolean(onRecenterCamera) &&
    !isScrubbing &&
    !speedOpen &&
    !selectedKeyframe;

  return (
    <DockShell
      sidebarOpen={sidebarOpen}
      innerClassName="pt-1.5 pb-2.5"
      onPointerDown={handleDockPointerDown}
      onPointerUp={handleDockPointerUp}
      onPointerCancel={() => {
        dockSwipeRef.current = null;
      }}
      role="region"
      aria-label="Timeline Playback Controls"
    >
        {/* 1-Tap Floating Recenter Pill (Touch-to-Explore, cleanly centered above PlaybackDock) */}
        {showRecenterPill && onRecenterCamera && (
          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2.5 z-30">
            <button
              type="button"
              onClick={() => {
                unlockAudioContext();
                triggerStopDetent();
                onRecenterCamera();
              }}
              className="h-9 px-3.5 rounded-full flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] hover:bg-[#181B20] active:scale-[0.97] transition-all whitespace-nowrap"
              style={{
                backgroundColor: 'rgba(17, 19, 23, 0.94)',
                border: '1px solid rgba(255, 255, 255, 0.14)',
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.42)',
              }}
              aria-label="Recenter camera on route"
            >
              <LocateFixed className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.5} />
              <span>Recenter</span>
            </button>
          </div>
        )}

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

        {/* Inline Speed & Timeline Scale Mode Popover (1x, 10x, 60x, Fit 30s, Fit 60s, Smart + Story | 24h) */}
        {speedOpen && (
          <div
            ref={speedPopoverRef}
            className="absolute left-3 right-3 sm:right-auto bottom-full mb-2 z-30 rounded-[14px] obsidian-sheet p-2 space-y-2 animate-sheet-up"
          >
            <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
              {INLINE_SPEED_PRESETS.map((preset) => {
                const active = isSamePreset(frame.speedPreset, preset);
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      onSelectSpeed(preset);
                      setSpeedOpen(false);
                    }}
                    className={`px-2.5 py-1.5 rounded-[8px] text-[12px] font-mono tabular-nums whitespace-nowrap transition-colors border ${
                      active
                        ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                        : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={onToggleSmartPacing}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] text-[12px] font-medium whitespace-nowrap border transition-colors ${
                  smartPacing
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                }`}
                aria-pressed={smartPacing}
              >
                <Sparkles
                  className={`w-3 h-3 ${
                    smartPacing ? 'text-[#38BDF8]' : 'text-[#6B7280]'
                  }`}
                  strokeWidth={1.5}
                />
                <span>Smart</span>
              </button>

              <div className="w-px h-5 bg-white/[0.08] mx-0.5 shrink-0" />

              <button
                type="button"
                onClick={onToggleLoop}
                className={`p-1.5 rounded-[8px] border transition-colors shrink-0 ${
                  frame.loop
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                }`}
                title={frame.loop ? 'Loop on' : 'Loop off'}
                aria-label={frame.loop ? 'Disable loop' : 'Enable loop'}
                aria-pressed={frame.loop}
              >
                <Repeat className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </div>

            {onChangeTimelineScaleMode && (
              <div className="pt-1.5 border-t border-white/[0.07] flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#8B92A0] font-medium pl-1">
                  Timeline scale
                </span>
                <SegmentedControl<TimelineScaleMode>
                  size="sm"
                  value={timelineScaleMode}
                  onChange={onChangeTimelineScaleMode}
                  ariaLabel="Timeline scale mode"
                  options={[
                    { id: 'story', label: 'Story' },
                    { id: 'clock', label: '24h', mono: true },
                  ]}
                />
              </div>
            )}
          </div>
        )}

        {/* 1. Gesture-Safe Full-Width Touch Scrubber (px-5 clearance from Android edge-back gestures) */}
        <div className="relative px-5">
          {/* Floating Thumb Preview Bubble (clamped within bounds, zero backdrop-filter) */}
          {isScrubbing && (
            <div
              className="absolute bottom-full mb-1.5 -translate-x-1/2 z-30 pointer-events-none max-w-[calc(100%-24px)]"
              style={{ left: `${bubbleLeftPct.toFixed(2)}%` }}
            >
              <div
                className="px-2.5 py-1.5 rounded-[10px] flex items-center gap-1.5 text-[11px] text-[#F4F5F7] whitespace-nowrap"
                style={{
                  backgroundColor: '#111317',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  boxShadow: '0 8px 20px rgba(0, 0, 0, 0.48)',
                }}
              >
                <span className="font-mono font-semibold tabular-nums text-[#F4F5F7]">
                  {formatClock(frame.currentTimeMs)}
                </span>
                <span className="text-[#6B7280]">·</span>
                <SubtypeIcon
                  subtype={previewSubtype}
                  className="w-3.5 h-3.5 text-[#38BDF8] shrink-0"
                />
                <span className="text-[#D1D5DB] font-medium shrink-0">
                  {previewModeLabel}
                </span>
                {previewPlaceLabel && (
                  <>
                    <span className="text-[#6B7280]">·</span>
                    <span className="text-[#9CA3AF] truncate max-w-[145px] sm:max-w-[200px]">
                      {previewPlaceLabel}
                    </span>
                  </>
                )}
                {fineScrubActive && (
                  <span className="ml-1 px-1.5 py-0.5 rounded-[5px] bg-[#181B20] border border-[#38BDF8]/50 text-[10px] font-medium text-[#38BDF8] shrink-0">
                    Fine Scrub
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Generous 44px Tall Touch Hit Area Centered Around the Story-Time Segmented Chapter Track */}
          <div
            ref={trackRef}
            onPointerDown={handleScrubberPointerDown}
            onPointerMove={handleScrubberPointerMove}
            onPointerUp={finishScrubSession}
            onPointerCancel={finishScrubSession}
            onKeyDown={handleScrubberKeyDown}
            role="slider"
            aria-label="Story-time chapter scrubber"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(displayPct)}
            tabIndex={0}
            className="relative h-[44px] flex items-center cursor-pointer select-none touch-none focus:outline-none"
          >
            {/* Segmented Mode-Colored Capsule Track (6px resting -> 10px while scrubbing) */}
            <div
              className={`relative w-full transition-[height] duration-150 ${
                isScrubbing ? 'h-[10px]' : 'h-[6px]'
              }`}
            >
              {storySegments.map((seg) => {
                if (seg.kind === 'STOP') {
                  const midPct = ((seg.startU + seg.endU) * 0.5) * 100;
                  const isActiveStop =
                    (displayProgress >= seg.startU && displayProgress <= seg.endU) ||
                    (Boolean(seg.visitId) && frame.activeVisit?.id === seg.visitId);
                  const isPassedStop = displayProgress > seg.endU;
                  return (
                    <span
                      key={seg.id}
                      aria-hidden="true"
                      style={{ left: `${midPct.toFixed(3)}%` }}
                      className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none transition-all duration-150 ${
                        isActiveStop
                          ? 'w-[8px] h-[8px] bg-[#38BDF8] ring-2 ring-[#F4F5F7]/90 z-10'
                          : isPassedStop
                            ? 'w-[6px] h-[6px] bg-[#F4F5F7]/85 border border-[#090A0C]'
                            : 'w-[6px] h-[6px] bg-[#9CA3AF]/55 border border-[#090A0C]'
                      }`}
                    />
                  );
                }

                const leftPct = seg.startU * 100;
                const widthPct = Math.max(0.4, seg.widthU * 100);
                const playedFrac =
                  displayProgress >= seg.endU
                    ? 1
                    : displayProgress <= seg.startU
                      ? 0
                      : seg.widthU > 1e-6
                        ? clamp((displayProgress - seg.startU) / seg.widthU, 0, 1)
                        : 0;

                return (
                  <div
                    key={seg.id}
                    aria-hidden="true"
                    style={{
                      left: `${leftPct.toFixed(3)}%`,
                      width: `${widthPct.toFixed(3)}%`,
                      paddingLeft: '1.5px',
                      paddingRight: '1.5px',
                    }}
                    className="absolute top-0 bottom-0 pointer-events-none"
                  >
                    <div
                      className="relative w-full h-full rounded-full overflow-hidden"
                      style={{ backgroundColor: '#181B20' }}
                    >
                      {/* Unplayed capsule silhouette */}
                      <div
                        className="absolute inset-0 rounded-full"
                        style={{
                          backgroundColor: seg.color,
                          opacity: 0.28,
                        }}
                      />
                      {/* Played crisp mode-colored fill */}
                      {playedFrac > 0 && (
                        <div
                          className="absolute inset-y-0 left-0 rounded-full"
                          style={{
                            width: `${(playedFrac * 100).toFixed(2)}%`,
                            backgroundColor: seg.color,
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Subtle Keyframe Markers Along Track (mapped onto exact Story-Time position) */}
            {directorKeyframes.map((kf) => {
              const kfTimeMs =
                trip.startTimeMs + (trip.endTimeMs - trip.startTimeMs) * kf.progress;
              const kfU = storyMap
                ? storyMap.wallTimeMsToStoryProgress(kfTimeMs)
                : kf.progress;
              return (
                <span
                  key={kf.id}
                  aria-hidden="true"
                  style={{ left: `${(kfU * 100).toFixed(3)}%` }}
                  className="absolute top-[8px] -translate-x-1/2 w-1.5 h-1.5 rotate-45 bg-amber-400 border border-[#090A0C] pointer-events-none"
                />
              );
            })}

            {/* Crisp White Circular Thumb (expands smoothly on touch, zero neon glow) */}
            <div
              aria-hidden="true"
              style={{ left: `${displayPct.toFixed(3)}%` }}
              className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#F4F5F7] border-2 border-[#090A0C] pointer-events-none transition-transform duration-150 z-20 ${
                isScrubbing ? 'w-5 h-5 scale-105' : 'w-3.5 h-3.5'
              }`}
            />
          </div>

          {/* Concise Context Row Beneath Track Edges (Left Edge | Active Chapter | Right Edge) */}
          <div className="-mt-1.5 mb-2 flex items-center justify-between gap-2 text-[11px] tabular-nums text-[#9CA3AF] select-none">
            <span className="font-mono shrink-0">{leftEdgeLabel}</span>
            <span className="min-w-0 truncate text-center text-[#D1D5DB] font-medium">
              {centerContextLabel}
            </span>
            <span className="font-mono shrink-0">{rightEdgeLabel}</span>
          </div>
        </div>

        {/* 2. Intuitive Primary Transport Bar (Speed Pill | Prev + Play/Pause + Next | Director) */}
        <div className="px-3 flex items-center justify-between gap-2">
          {/* Left: Speed Pill */}
          <div className="flex-1 flex items-center justify-start min-w-0">
            <button
              type="button"
              onClick={() => setSpeedOpen((v) => !v)}
              className={`h-9 px-2.5 rounded-[10px] border inline-flex items-center gap-1.5 text-[12px] font-mono font-medium tabular-nums max-w-full transition-colors ${
                speedOpen
                  ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                  : 'bg-[#181B20] border-white/[0.08] text-[#D1D5DB] hover:text-[#F4F5F7]'
              }`}
              title="Playback speed & Smart Pace"
              aria-label="Playback speed"
              aria-expanded={speedOpen}
            >
              <Gauge
                className={`w-3.5 h-3.5 shrink-0 ${
                  smartPacing ? 'text-[#38BDF8]' : 'text-[#9CA3AF]'
                }`}
                strokeWidth={1.5}
              />
              <span className="truncate">{speedButtonLabel}</span>
            </button>
          </div>

          {/* Center: Prev Leg/Stop, Large 44px Alabaster Play/Pause, Next Leg/Stop */}
          <div className="flex items-center justify-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleStepChapter(-1)}
              className="w-10 h-10 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center justify-center text-[#D1D5DB] hover:text-[#F4F5F7] active:scale-[0.97] transition-all duration-100"
              title="Previous Leg or Stop"
              aria-label="Previous Leg or Stop"
            >
              <SkipBack className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
            </button>

            <button
              type="button"
              onClick={() => {
                triggerSegmentPulse();
                onTogglePlay();
              }}
              className="w-11 h-11 rounded-full btn-primary-alabaster flex items-center justify-center shrink-0 active:scale-[0.97] transition-transform duration-100"
              title={frame.isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={frame.isPlaying ? 'Pause playback' : 'Play playback'}
            >
              {frame.isPlaying ? (
                <Pause className="w-[18px] h-[18px] fill-current" strokeWidth={ICON_STROKE_WIDTH} />
              ) : (
                <Play
                  className="w-[18px] h-[18px] fill-current translate-x-[1px]"
                  strokeWidth={ICON_STROKE_WIDTH}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => handleStepChapter(1)}
              className="w-10 h-10 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center justify-center text-[#D1D5DB] hover:text-[#F4F5F7] active:scale-[0.97] transition-all duration-100"
              title="Next Leg or Stop"
              aria-label="Next Leg or Stop"
            >
              <SkipForward className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
            </button>
          </div>

          {/* Right: Compact Director Toggle Pill */}
          <div className="flex-1 flex items-center justify-end min-w-0">
            {onToggleDirector && (
              <button
                type="button"
                onClick={() => setDirectorBarOpen((v) => !v)}
                className={`h-9 px-2.5 rounded-[10px] border inline-flex items-center gap-1.5 text-[12px] font-medium shrink-0 transition-colors ${
                  directorBarOpen || directorEnabled
                    ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                    : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                }`}
                title="Director camera keyframes"
                aria-label="Director keyframes"
                aria-expanded={directorBarOpen}
              >
                <Clapperboard className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                <span className="hidden xs:inline sm:inline">Director</span>
                {directorKeyframes.length > 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
                    {directorKeyframes.length}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>

        {/* 3. Progressive-Disclosure Keyframe Editor Bar (ONLY visible when Director is toggled ON) */}
        {directorBarOpen && onToggleDirector && (
          <div className="mt-2.5 mx-3 pt-2 border-t border-white/[0.08] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                {onAddKeyframe && (
                  <button
                    type="button"
                    onClick={onAddKeyframe}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[12px] font-medium text-[#F4F5F7] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.5} />
                    <span>Keyframe</span>
                  </button>
                )}
                {onAutoDirector && (
                  <button
                    type="button"
                    onClick={onAutoDirector}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] text-[12px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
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

            {directorKeyframes.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {directorKeyframes.map((kf, idx) => {
                  const isSelected = selectedKeyframeId === kf.id;
                  return (
                    <button
                      key={kf.id}
                      type="button"
                      onClick={() => handleTapKeyframeChip(kf)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-[7px] text-[11px] font-mono tabular-nums border whitespace-nowrap transition-colors ${
                        isSelected
                          ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#181B20] border-white/[0.08] text-[#9CA3AF] hover:text-[#F4F5F7]'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rotate-45 bg-amber-400 inline-block" />
                      <span>K{idx + 1}</span>
                      <span className="text-[#6B7280]">
                        {Math.round(kf.progress * 100)}%
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
    </DockShell>
  );
}
