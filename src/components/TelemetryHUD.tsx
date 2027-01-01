import { ArrowLeft, Ghost, Layers, LayoutGrid, List, Loader2 } from 'lucide-react';
import type {
  CorridorStagingState,
  GhostMode,
  TelemetryFrame,
  Trip,
  UnitSystem,
} from '../types/timeline';
import { formatSplitDelta } from '../workers/corridorMatcher';
import {
  formatClock,
  formatSpeed,
  getSpeedUnitLabel,
} from '../utils/format';

interface TelemetryHUDProps {
  trip: Trip | null;
  frame: TelemetryFrame | null;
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
 * 1. Top-Left: Journey Pill ([List] Jan 5 · 15:04:28 + subtle live speed when moving)
 * 2. Top-Center: Contextual Status Only (hidden by default; shown ONLY for active Chrono-Ghost split or corridor staging)
 * 3. Top-Right: Two Clear Action Buttons (Layers + Studio/Menu) with 3s playback auto-dim
 */
export function TelemetryHUD({
  trip,
  frame,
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
  const dateShort = trip ? formatCompactMonthDay(trip.dateKey) : 'Journeys';
  const clockStr = frame ? formatClock(frame.currentTimeMs) : null;
  const isMoving = Boolean(frame && frame.mode !== 'STILL' && frame.speedKmh >= 1.5);
  const showGhostPill = Boolean(ghostMode !== 'OFF' && frame?.ghostActive);
  const showStagingPill = Boolean(staging.active);

  const isSpecialMode =
    cityVeinsActive || globeModeActive || swarmModeActive || splitModeActive;

  return (
    <div className="pt-2.5 flex items-center justify-between gap-2 min-w-0 select-none">
      {/* 1. Top-Left — Journey Pill */}
      <button
        type="button"
        onClick={onOpenDaySelector}
        className="pointer-events-auto h-10 px-3 rounded-[12px] flex items-center gap-2 text-left transition-colors hover:bg-[#181B20] active:scale-[0.98] min-w-0 max-w-[66vw] sm:max-w-[360px]"
        style={{
          backgroundColor: 'rgba(17, 19, 23, 0.88)',
          border: '1px solid rgba(255, 255, 255, 0.10)',
        }}
        title={
          isSpecialMode
            ? 'Back to Single-Day Replay'
            : 'Open Day & Journey Selector'
        }
        aria-label={
          isSpecialMode
            ? 'Back to Single-Day Replay'
            : 'Open Day Selector'
        }
      >
        {isSpecialMode ? (
          <ArrowLeft className="w-4 h-4 text-[#38BDF8] shrink-0" strokeWidth={1.5} />
        ) : (
          <List className="w-4 h-4 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
        )}
        <span className="text-[13px] font-medium text-[#F4F5F7] truncate tabular-nums">
          {globeModeActive ? (
            <>
              <span>Earth Globe</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#9CA3AF]">Atlas</span>
            </>
          ) : cityVeinsActive ? (
            <>
              <span>City Veins</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#9CA3AF]">{dateShort}</span>
            </>
          ) : swarmModeActive ? (
            <>
              <span>Time Swarm</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#9CA3AF]">
                {swarmDayCount > 0 ? `${swarmDayCount}d` : 'Multi-Day'}
              </span>
            </>
          ) : splitModeActive ? (
            <>
              <span>Split Wipe</span>
              <span className="text-[#6B7280] mx-1.5">·</span>
              <span className="text-[#9CA3AF]">{splitModeLabel}</span>
            </>
          ) : (
            <>
              <span>{dateShort}</span>
              {clockStr && (
                <>
                  <span className="text-[#6B7280] mx-1.5">·</span>
                  <span className="font-mono">{clockStr}</span>
                </>
              )}
            </>
          )}
        </span>
        {!isSpecialMode && isMoving && frame && (
          <span className="hidden xs:inline-flex sm:inline-flex items-baseline gap-0.5 text-[12px] text-[#9CA3AF] tabular-nums shrink-0 pl-1 border-l border-white/[0.10]">
            <span className="font-mono text-[#D1D5DB]">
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
              className="h-9 px-3 rounded-[10px] flex items-center gap-2 max-w-[210px]"
              style={{
                backgroundColor: 'rgba(17, 19, 23, 0.90)',
                border: '1px solid rgba(255, 255, 255, 0.10)',
              }}
            >
              <Loader2
                className="w-3.5 h-3.5 animate-spin text-[#38BDF8] shrink-0"
                strokeWidth={1.5}
              />
              <span className="text-[12px] text-[#D1D5DB] truncate">
                {staging.label || 'Staging'}
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[#9CA3AF] shrink-0">
                {Math.round(staging.percent)}%
              </span>
            </div>
          ) : showGhostPill && frame ? (
            <div
              className="h-9 px-3 rounded-[10px] flex items-center gap-2 shrink-0"
              style={{
                backgroundColor: 'rgba(17, 19, 23, 0.90)',
                border: '1px solid rgba(255, 255, 255, 0.10)',
              }}
              title={
                frame.ghostDeltaSeconds <= 0
                  ? 'Ahead of Chrono-Ghost pace'
                  : 'Behind Chrono-Ghost pace'
              }
            >
              <Ghost className="w-3.5 h-3.5 text-[#9CA3AF] shrink-0" strokeWidth={1.5} />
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

      {/* 3. Top-Right — Two Clear Action Buttons (Layers & Studio Menu) with Auto-Dim */}
      <div
        className="pointer-events-auto flex items-center gap-2 shrink-0 transition-opacity duration-300"
        style={{ opacity: controlsDimmed ? 0.55 : 1 }}
      >
        <button
          type="button"
          onClick={onOpenVisuals}
          className="w-10 h-10 rounded-[12px] flex items-center justify-center transition-colors hover:bg-[#181B20] active:scale-[0.97]"
          style={{
            backgroundColor: visualsOpen
              ? '#21252C'
              : 'rgba(17, 19, 23, 0.88)',
            border: visualsOpen
              ? '1px solid rgba(56, 189, 248, 0.50)'
              : '1px solid rgba(255, 255, 255, 0.10)',
            color: visualsOpen ? '#38BDF8' : '#F4F5F7',
          }}
          title="Map Layers & Visuals"
          aria-label="Map Layers and Visuals"
          aria-expanded={visualsOpen}
        >
          <Layers className="w-4 h-4" strokeWidth={1.5} />
        </button>

        <button
          type="button"
          onClick={onOpenTools}
          className="w-10 h-10 rounded-[12px] flex items-center justify-center transition-colors hover:bg-[#181B20] active:scale-[0.97]"
          style={{
            backgroundColor: toolsOpen ? '#21252C' : 'rgba(17, 19, 23, 0.88)',
            border: toolsOpen
              ? '1px solid rgba(56, 189, 248, 0.50)'
              : '1px solid rgba(255, 255, 255, 0.10)',
            color: toolsOpen ? '#38BDF8' : '#F4F5F7',
          }}
          title="Studio & Tools"
          aria-label="Open Studio and Tools Menu"
          aria-expanded={toolsOpen}
        >
          <LayoutGrid className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}
