import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Layers2,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  SwarmPresetId,
  SwarmSpeedPresetId,
  TripSummary,
  UnitSystem,
} from '../types/timeline';
import {
  formatSwarmClock,
  formatSwarmDayChip,
  resolveSwarmPresetMeta,
  SWARM_MAX_DAYS,
  SWARM_MIN_DAYS,
  SWARM_SPEED_PRESETS,
  type StagedTimeSwarm,
} from '../engine/timeSwarmEngine';
import { formatDistance } from '../utils/format';
import { clamp } from '../utils/geo';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { triggerCrownTick, triggerSegmentPulse } from '../utils/haptics';
import { DockShell } from './ui/SurfacePrimitives';

interface TimeSwarmDockProps {
  stagedSwarm: StagedTimeSwarm | null;
  isLoading: boolean;
  allDays: readonly TripSummary[];
  preset: SwarmPresetId;
  selectedDayIds: readonly string[];
  onSelectPreset: (preset: SwarmPresetId) => void;
  onApplyCustomDays: (dayIds: string[]) => void;
  clockSec: number;
  movingDayIds: ReadonlySet<string>;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onScrubClockSec: (sec: number) => void;
  speedPreset: SwarmSpeedPresetId;
  onSelectSpeedPreset: (preset: SwarmSpeedPresetId) => void;
  focusedDayId: string | null;
  onToggleFocusDay: (dayId: string) => void;
  units: UnitSystem;
  onExit: () => void;
  sidebarOpen?: boolean;
}

const PRESET_TABS: ReadonlyArray<{ id: Exclude<SwarmPresetId, 'custom'>; label: string }> = [
  { id: 'week', label: 'This Week' },
  { id: 'recent5', label: 'Recent 5' },
  { id: 'busiest5', label: 'Busiest 5' },
];

export function TimeSwarmDock({
  stagedSwarm,
  isLoading,
  allDays,
  preset,
  selectedDayIds,
  onSelectPreset,
  onApplyCustomDays,
  clockSec,
  movingDayIds,
  isPlaying,
  onTogglePlay,
  onScrubClockSec,
  speedPreset,
  onSelectSpeedPreset,
  focusedDayId,
  onToggleFocusDay,
  units,
  onExit,
  sidebarOpen = false,
}: TimeSwarmDockProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const draggingPointerIdRef = useRef<number | null>(null);
  const speedMenuRef = useRef<HTMLDivElement>(null);

  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [draftCustomIds, setDraftCustomIds] = useState<string[]>([]);

  useEffect(() => {
    if (!speedMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (
        speedMenuRef.current &&
        !speedMenuRef.current.contains(e.target as Node)
      ) {
        setSpeedMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [speedMenuOpen]);

  useEffect(() => {
    if (!editorOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setEditorOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editorOpen]);

  const presetMeta = useMemo(
    () => resolveSwarmPresetMeta(allDays, selectedDayIds[0], preset),
    [allDays, selectedDayIds, preset]
  );

  const openEditor = () => {
    setDraftCustomIds(selectedDayIds.slice(0, SWARM_MAX_DAYS));
    setEditorOpen(true);
  };

  const toggleDraftDay = (dayId: string) => {
    setDraftCustomIds((prev) => {
      if (prev.includes(dayId)) {
        return prev.filter((id) => id !== dayId);
      }
      if (prev.length >= SWARM_MAX_DAYS) {
        return prev;
      }
      return [...prev, dayId];
    });
  };

  const activeStartSec = stagedSwarm?.activeStartSec ?? 7 * 3600;
  const activeEndSec = stagedSwarm?.activeEndSec ?? 21 * 3600;
  const windowSpanSec = Math.max(600, activeEndSec - activeStartSec);
  const normalizedProgress = clamp(
    (clockSec - activeStartSec) / windowSpanSec,
    0,
    1
  );

  const scrubFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onScrubClockSec(activeStartSec + ratio * windowSpanSec);
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    scrubFromClientX(e.clientX);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    scrubFromClientX(e.clientX);
  };

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    draggingPointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
  };

  const members = stagedSwarm?.members ?? [];
  const movingCount = useMemo(() => {
    let cnt = 0;
    for (let i = 0; i < members.length; i++) {
      if (movingDayIds.has(members[i].dayId)) cnt += 1;
    }
    return cnt;
  }, [members, movingDayIds]);

  const currentSpeedMeta =
    SWARM_SPEED_PRESETS.find((s) => s.id === speedPreset) ??
    SWARM_SPEED_PRESETS[0];

  const sortedPickerDays = useMemo(
    () => allDays.slice().sort((a, b) => b.dateKey.localeCompare(a.dateKey)),
    [allDays]
  );

  const editorSheet = editorOpen ? (
        <div
          className="pointer-events-auto mx-auto mb-2 w-full max-w-md sm:max-w-[540px] rounded-[18px] overflow-hidden select-none animate-sheet-up"
          style={{
            backgroundColor: 'rgba(17, 19, 23, 0.96)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
            boxShadow: '0 18px 44px rgba(0, 0, 0, 0.58)',
          }}
          role="dialog"
          aria-label="Choose Time Swarm Days"
        >
          <div className="px-4 py-3 border-b border-white/[0.07] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Layers2 className="w-4 h-4 text-[#38BDF8] shrink-0" strokeWidth={ICON_STROKE_WIDTH} />
              <span className="text-[14px] font-semibold tracking-[-0.01em] text-[#F4F5F7] truncate">
                Time Swarm Days
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[#8B92A0]">
                {draftCustomIds.length}/{SWARM_MAX_DAYS}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="w-9 h-9 -mr-1.5 rounded-[9px] flex items-center justify-center text-[#8B92A0] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors"
              aria-label="Close Swarm Day Picker"
            >
              <X className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
            </button>
          </div>

          {/* Smart 1-Tap Presets */}
          <div className="px-4 py-2.5 border-b border-white/[0.07] space-y-1.5">
            <div className="grid grid-cols-3 gap-1.5">
              {PRESET_TABS.map((tab) => {
                const active = presetMeta.effectivePreset === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      triggerCrownTick(0.5);
                      onSelectPreset(tab.id);
                      setEditorOpen(false);
                    }}
                    className={`min-h-[38px] py-2 px-2 rounded-[9px] text-[12px] font-medium transition-all duration-100 active:scale-[0.97] border ${
                      active
                        ? 'bg-[#272B33] border-[#38BDF8]/60 text-[#F4F5F7]'
                        : 'bg-[#181B20] border-white/[0.07] text-[#D1D5DB] hover:bg-[#21252C]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
            {presetMeta.usedWeekFallback && (
              <p className="text-[11px] text-[#8B92A0]">
                Active week has fewer than 2 days — showing recent active days instead.
              </p>
            )}
          </div>

          {/* Manual 2-7 Day Checklist */}
          <div className="max-h-[38vh] min-h-[150px] overflow-y-auto obsidian-scroll divide-y divide-white/[0.06] px-4">
            {sortedPickerDays.slice(0, 60).map((day) => {
              const checked = draftCustomIds.includes(day.id);
              const atLimit = !checked && draftCustomIds.length >= SWARM_MAX_DAYS;
              return (
                <button
                  key={day.id}
                  type="button"
                  disabled={atLimit}
                  onClick={() => toggleDraftDay(day.id)}
                  className="w-full min-h-[44px] py-2.5 flex items-center justify-between gap-2 text-left transition-opacity disabled:opacity-40"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-4 h-4 rounded-[5px] flex items-center justify-center shrink-0 border transition-colors ${
                        checked
                          ? 'bg-[#F4F5F7] border-[#F4F5F7] text-[#090A0C]'
                          : 'bg-[#181B20] border-white/[0.16]'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3" strokeWidth={2.2} />}
                    </span>
                    <span className="text-[12px] font-medium text-[#F4F5F7] tabular-nums shrink-0">
                      {formatSwarmDayChip(day.dateKey)}
                    </span>
                    <span className="text-[11px] text-[#6B7280] font-mono tabular-nums shrink-0">
                      {day.dateKey}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-[#8B92A0] shrink-0">
                    {formatDistance(day.distanceM, units)}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Apply Custom Selection Footer */}
          <div className="px-4 py-2.5 border-t border-white/[0.07] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] text-[#8B92A0] truncate">
                Select {SWARM_MIN_DAYS}–{SWARM_MAX_DAYS} days
              </span>
              {draftCustomIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setDraftCustomIds([])}
                  className="text-[11px] font-medium text-[#9CA3AF] hover:text-[#F4F5F7] underline-offset-2 hover:underline shrink-0"
                >
                  Clear
                </button>
              )}
            </div>
            <button
              type="button"
              disabled={draftCustomIds.length < SWARM_MIN_DAYS}
              onClick={() => {
                triggerSegmentPulse();
                onApplyCustomDays(draftCustomIds);
                setEditorOpen(false);
              }}
              className="min-h-[38px] px-3.5 py-2 rounded-[9px] btn-primary-alabaster text-[12px] font-semibold disabled:opacity-40 transition-all duration-100 active:scale-[0.97]"
            >
              Apply ({draftCustomIds.length})
            </button>
          </div>
        </div>
  ) : null;

  return (
    <DockShell
      sidebarOpen={sidebarOpen}
      topSlot={editorSheet}
      role="region"
      aria-label="Multi-Day Time Swarm Controls"
    >
        {/* 1. Top Day Chips Strip (Horizontal Scroll + Edit Chip) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {members.map((m) => {
            const isMoving = movingDayIds.has(m.dayId);
            const isFocused = focusedDayId === m.dayId;
            return (
              <button
                key={m.dayId}
                type="button"
                onClick={() => onToggleFocusDay(m.dayId)}
                className="h-9 px-2.5 rounded-[9px] flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors tabular-nums"
                style={{
                  backgroundColor: isFocused ? '#21252C' : '#181B20',
                  border: isFocused
                    ? `1px solid ${m.colorHex}`
                    : '1px solid rgba(255, 255, 255, 0.08)',
                  color: isFocused ? '#F4F5F7' : '#D1D5DB',
                }}
                title={
                  isFocused
                    ? `Following ${m.chipLabel} — tap to return to overview`
                    : `Focus camera on ${m.chipLabel}`
                }
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0 transition-opacity duration-150"
                  style={{
                    backgroundColor: m.colorHex,
                    opacity: isMoving ? 1 : 0.32,
                  }}
                  aria-hidden="true"
                />
                <span>{m.chipLabel}</span>
              </button>
            );
          })}

          {isLoading && members.length === 0 && (
            <div className="h-7 px-2.5 rounded-[9px] bg-[#181B20] border border-white/[0.08] flex items-center gap-1.5 text-[11px] text-[#9CA3AF]">
              <Loader2 className="w-3 h-3 animate-spin text-[#38BDF8]" strokeWidth={1.5} />
              <span>Staging days...</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => (editorOpen ? setEditorOpen(false) : openEditor())}
            className={`ml-auto h-9 px-2.5 rounded-[9px] flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap shrink-0 border transition-colors ${
              editorOpen
                ? 'bg-[#21252C] border-[#38BDF8] text-[#F4F5F7]'
                : 'bg-[#181B20] hover:bg-[#21252C] border-white/[0.10] text-[#D1D5DB]'
            }`}
            aria-expanded={editorOpen}
            aria-label="Edit Time Swarm days"
          >
            <SlidersHorizontal className="w-3 h-3 text-[#9CA3AF]" strokeWidth={1.5} />
            <span>{presetMeta.usedWeekFallback ? `${presetMeta.displayLabel}` : 'Edit'}</span>
          </button>
        </div>

        {/* 2. Shared Clock Scrubber (`px-5` gesture-safe `44px` hit area) */}
        <div className="mt-2">
          <div className="px-5 flex items-center justify-between text-[11px] leading-none mb-0.5">
            <div className="flex items-center gap-2">
              <span className="font-mono tabular-nums text-[13px] font-semibold text-[#F4F5F7]">
                {formatSwarmClock(clockSec)}
              </span>
              <span className="font-mono tabular-nums text-[11px] text-[#9CA3AF]">
                {isLoading
                  ? 'Staging...'
                  : `${movingCount}/${members.length} moving`}
              </span>
            </div>
            <span className="text-[10px] font-mono tabular-nums text-[#6B7280]">
              {formatSwarmClock(activeStartSec)} — {formatSwarmClock(activeEndSec)}
            </span>
          </div>

          <div className="px-5">
            <div
              ref={trackRef}
              onPointerDown={handleTrackPointerDown}
              onPointerMove={handleTrackPointerMove}
              onPointerUp={handleTrackPointerUp}
              onPointerCancel={handleTrackPointerUp}
              role="slider"
              aria-label="Synchronized Time Swarm Clock Scrubber"
              aria-valuemin={Math.round(activeStartSec)}
              aria-valuemax={Math.round(activeEndSec)}
              aria-valuenow={Math.round(clockSec)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  onScrubClockSec(Math.min(activeEndSec, clockSec + 600));
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  onScrubClockSec(Math.max(activeStartSec, clockSec - 600));
                }
              }}
              className="relative h-[44px] w-full flex items-center cursor-pointer touch-none"
            >
              {/* Base Track Rail */}
              <div className="relative w-full h-[3px] rounded-full bg-white/[0.12] pointer-events-none">
                <div
                  className="absolute left-0 top-0 bottom-0 rounded-full bg-[#F4F5F7]"
                  style={{ width: `${(normalizedProgress * 100).toFixed(2)}%` }}
                />
              </div>

              {/* Crisp Alabaster Scrubber Thumb */}
              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 pointer-events-none"
                style={{ left: `${(normalizedProgress * 100).toFixed(2)}%` }}
              >
                <div className="w-3.5 h-3.5 rounded-full bg-[#F4F5F7] border-2 border-[#090A0C]" />
              </div>

              {/* Start / Mid / End Hour Labels */}
              <div className="absolute inset-x-0 bottom-0 flex items-center justify-between text-[9px] font-mono tabular-nums text-[#6B7280] pointer-events-none">
                <span>{formatSwarmClock(activeStartSec)}</span>
                <span>{formatSwarmClock((activeStartSec + activeEndSec) * 0.5)}</span>
                <span>{formatSwarmClock(activeEndSec)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Bottom Control Row: Speed Pill · Alabaster Play/Pause · Exit */}
        <div className="mt-1.5 pt-2 border-t border-white/[0.08] flex items-center justify-between gap-3">
          {/* Left: Speed Pill */}
          <div className="relative" ref={speedMenuRef}>
            <button
              type="button"
              onClick={() => setSpeedMenuOpen((v) => !v)}
              className="h-9 px-3 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.10] flex items-center gap-1.5 text-[12px] font-mono tabular-nums font-medium text-[#F4F5F7] transition-colors"
              aria-expanded={speedMenuOpen}
              aria-label="Time Swarm playback speed"
            >
              <span>{currentSpeedMeta.label}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#9CA3AF]" strokeWidth={1.5} />
            </button>

            {speedMenuOpen && (
              <div
                className="absolute left-0 bottom-full mb-1.5 p-1 rounded-[10px] min-w-[116px] z-30"
                style={{
                  backgroundColor: '#111317',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  boxShadow: '0 12px 28px rgba(0, 0, 0, 0.6)',
                }}
              >
                {SWARM_SPEED_PRESETS.map((opt) => {
                  const active = speedPreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        onSelectSpeedPreset(opt.id);
                        setSpeedMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] font-mono tabular-nums font-medium transition-colors ${
                        active
                          ? 'bg-[#21252C] text-[#F4F5F7]'
                          : 'text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#181B20]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Center: Crisp Alabaster 44px Play / Pause Button */}
          <button
            type="button"
            onClick={() => {
              triggerSegmentPulse();
              onTogglePlay();
            }}
            className="w-11 h-11 rounded-full btn-primary-alabaster flex items-center justify-center active:scale-[0.97] transition-transform duration-100 shrink-0"
            aria-label={isPlaying ? 'Pause Time Swarm' : 'Play Time Swarm'}
            title={isPlaying ? 'Pause swarm replay' : 'Play swarm replay'}
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" strokeWidth={ICON_STROKE_WIDTH} />
            ) : (
              <Play className="w-4 h-4 fill-current translate-x-[1px]" strokeWidth={ICON_STROKE_WIDTH} />
            )}
          </button>

          {/* Right: Clean Exit Button */}
          <button
            type="button"
            onClick={onExit}
            className="h-10 px-3.5 rounded-[11px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] flex items-center gap-1.5 text-[12px] font-medium text-[#F4F5F7] transition-all duration-100 active:scale-[0.97] shrink-0"
            aria-label="Exit Time Swarm and return to day replay"
          >
            <X className="w-3.5 h-3.5 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />
            <span>Exit</span>
          </button>
        </div>
    </DockShell>
  );
}
