import { ArrowLeft, Ghost, Layers, LayoutGrid, List, Loader2 } from 'lucide-react';
import type {
  CorridorStagingState,
  GhostMode,
  TelemetryFrame,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { usePlaybackFrame } from '../engine/playbackStore';
import { ICON_STROKE_WIDTH, SURFACE_TOKENS } from '../theme/designTokens';
import { formatSplitDelta } from '../workers/corridorMatcher';
import {
  formatClock,
  formatSpeed,
  getSpeedUnitLabel,
} from '../utils/format';

interface TelemetryHUDProps {
  trip: Trip | null;
  /** Optional override frame (defaults to live zero-rerender `playbackStore`). */
  frame?: TelemetryFrame | null;
  units: UnitSystem;
  ghostMode: GhostMode;
  staging: CorridorStagingState;
  controlsDimmed: boolean;
  visualsOpen: boolean;
  toolsOpen: boolean;
  cityVeinsActive?: boolean;
  globeModeActive?: boolean;
  swarmModeActive?: boolean;
  swarmDayCount?: number;
  splitModeActive?: boolean;
  splitModeLabel?: string;
  onOpenDaySelector: () => void;
  onOpenVisuals: () => void;
  onOpenTools: () => void;
}

function formatCompactMonthDay(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const local = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return local.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Ultra-Clean 3-Element Progressive-Disclosure Top Bar:
 * Subscribes directly to `playbackStore` so live 20Hz clock & speed ticks
 * never trigger root `App` or `MapCanvas` re-renders.
 */
export function TelemetryHUD({
  trip,
  frame: frameProp,
  units,
  ghostMode,
  staging,
  controlsDimmed,
  visualsOpen,
  toolsOpen,
  cityVeinsActive = false,
  globeModeActive = false,
  swarmModeActive = false,
  swarmDayCount = 0,
  splitModeActive = false,
  splitModeLabel = 'Styles',
  onOpenDaySelector,
  onOpenVisuals,
  onOpenTools,
}: TelemetryHUDProps) {
  const storeFrame = usePlaybackFrame();
  const frame = frameProp !== undefined ? frameProp : storeFrame;

  const dateShort = trip ? formatCompactMonthDay(trip.dateKey) : 'Journeys';
  const clockStr = frame ? formatClock(frame.currentTimeMs) : null;
  const isMoving = Boolean(frame && frame.mode !== 'STILL' && frame.speedKmh >= 1.5);
  const showGhostPill = Boolean(ghostMode !== 'OFF' && frame?.ghostActive);
  const showStagingPill = Boolean(staging.active);

  const isSpecialMode =
    cityVeinsActive || globeModeActive || swarmModeActive || splitModeActive;

  return (
    <div className="pt-2.5 flex items-center justify-between gap-2 min-w-0 select-none">
      {/* 1. Top-Left — Journey Pill (44px touch target) */}
      <button
        type="button"
        onClick={onOpenDaySelector}
        className="pointer-events-auto h-11 px-3.5 rounded-[13px] flex items-center gap-2 text-left transition-all duration-100 hover:bg-[#181B20] active:scale-[0.97] min-w-0 max-w-[66vw] sm:max-w-[360px]"
        style={{
          backgroundColor: SURFACE_TOKENS.hud,
          border: `1px solid ${SURFACE_TOKENS.borderSubtle}`,
        }}
        title={
          isSpecialMode
            ? 'Back to day replay'
            : 'Open day and journey selector'
        }
        aria-label={
          isSpecialMode
            ? 'Back to day replay'
            : 'Open day selector'
        }
      >
        {isSpecialMode ? (
          <ArrowLeft
            className="w-4 h-4 text-[#38BDF8] shrink-0"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        ) : (
          <List
            className="w-4 h-4 text-[#8B92A0] shrink-0"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        )}
        <span className="text-[13px] font-medium text-[#F4F5F7] truncate tabular-nums">
          {globeModeActive ? (
            <>
              <span>Earth Globe</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#8B92A0]">Atlas</span>
            </>
          ) : cityVeinsActive ? (
            <>
              <span>City Veins</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#8B92A0]">{dateShort}</span>
            </>
          ) : swarmModeActive ? (
            <>
              <span>Time Swarm</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#8B92A0]">
                {swarmDayCount > 0 ? `${swarmDayCount}d` : 'Multi-Day'}
              </span>
            </>
          ) : splitModeActive ? (
            <>
              <span>Split Wipe</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#8B92A0]">{splitModeLabel}</span>
            </>
          ) : (
            <>
              <span>{dateShort}</span>
              {clockStr && (
                <>
                  <span className="text-[#6B7280] mx-1.5">·</span>
                  <span className="font-mono tabular-nums">{clockStr}</span>
                </>
              )}
            </>
          )}
        </span>
        {!isSpecialMode && isMoving && frame && (
          <span className="hidden xs:inline-flex sm:inline-flex items-baseline gap-0.5 text-[12px] text-[#8B92A0] tabular-nums shrink-0 pl-1.5 border-l border-white/[0.08]">
            <span className="font-mono text-[#D1D5DB] tabular-nums">
              {formatSpeed(frame.speedKmh, units)}
            </span>
            <span className="text-[10px] text-[#6B7280]">
              {getSpeedUnitLabel(units)}
            </span>
          </span>
        )}
      </button>

      {/* 2. Top-Center — Contextual Status Only (Chrono-Ghost Split OR Corridor Staging) */}
      {(showGhostPill || showStagingPill) && (
        <div className="pointer-events-none flex-1 flex justify-center min-w-0">
          {showStagingPill ? (
            <div
              className="h-9 px-3 rounded-[11px] flex items-center gap-2 max-w-[210px]"
              style={{
                backgroundColor: SURFACE_TOKENS.dock,
                border: `1px solid ${SURFACE_TOKENS.borderSubtle}`,
              }}
            >
              <Loader2
                className="w-3.5 h-3.5 animate-spin text-[#38BDF8] shrink-0"
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <span className="text-[12px] text-[#D1D5DB] truncate">
                {staging.label || 'Staging'}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[#8B92A0] shrink-0">
                {Math.round(staging.percent)}%
              </span>
            </div>
          ) : showGhostPill && frame ? (
            <div
              className="h-9 px-3 rounded-[11px] flex items-center gap-2 shrink-0"
              style={{
                backgroundColor: SURFACE_TOKENS.dock,
                border: `1px solid ${SURFACE_TOKENS.borderSubtle}`,
              }}
              title={
                frame.ghostDeltaSeconds <= 0
                  ? 'Ahead of Chrono-Ghost pace'
                  : 'Behind Chrono-Ghost pace'
              }
            >
              <Ghost
                className="w-3.5 h-3.5 text-[#8B92A0] shrink-0"
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <span
                className={`text-[13px] font-mono font-semibold tabular-nums ${
                  frame.ghostDeltaSeconds <= 0
                    ? 'text-emerald-400'
                    : 'text-amber-300'
                }`}
              >
                {formatSplitDelta(frame.ghostDeltaSeconds)}
              </span>
            </div>
          ) : null}
        </div>
      )}

      {/* 3. Top-Right — Two Clear 44px Action Buttons (Layers & Studio Menu) with Auto-Dim */}
      <div
        className="pointer-events-auto flex items-center gap-2 shrink-0 transition-opacity duration-200"
        style={{ opacity: controlsDimmed ? 0.55 : 1 }}
      >
        <button
          type="button"
          onClick={onOpenVisuals}
          className="w-11 h-11 rounded-[13px] flex items-center justify-center transition-all duration-100 hover:bg-[#181B20] active:scale-[0.97]"
          style={{
            backgroundColor: visualsOpen
              ? SURFACE_TOKENS.segmentedActive
              : SURFACE_TOKENS.hud,
            border: visualsOpen
              ? '1px solid rgba(56, 189, 248, 0.45)'
              : `1px solid ${SURFACE_TOKENS.borderSubtle}`,
            color: visualsOpen ? '#38BDF8' : '#F4F5F7',
          }}
          title="Map visuals"
          aria-label="Map layers and visuals"
          aria-expanded={visualsOpen}
        >
          <Layers className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
        </button>

        <button
          type="button"
          onClick={onOpenTools}
          className="w-11 h-11 rounded-[13px] flex items-center justify-center transition-all duration-100 hover:bg-[#181B20] active:scale-[0.97]"
          style={{
            backgroundColor: toolsOpen
              ? SURFACE_TOKENS.segmentedActive
              : SURFACE_TOKENS.hud,
            border: toolsOpen
              ? '1px solid rgba(56, 189, 248, 0.45)'
              : `1px solid ${SURFACE_TOKENS.borderSubtle}`,
            color: toolsOpen ? '#38BDF8' : '#F4F5F7',
          }}
          title="Studio and tools"
          aria-label="Open studio and tools menu"
          aria-expanded={toolsOpen}
        >
          <LayoutGrid className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
        </button>
      </div>
    </div>
  );
}
