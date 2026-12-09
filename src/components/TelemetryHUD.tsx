import { useEffect, useState } from 'react';
import { Check, Edit3, Ghost, MapPin, X } from 'lucide-react';
import type {
  AccentThemeId,
  CorridorMatchResult,
  GhostMode,
  SeasonOverride,
  SolarState,
  TelemetryFrame,
  UnitSystem,
} from '../types/timeline';
import { formatSplitDelta } from '../workers/corridorMatcher';
import {
  formatClock,
  formatDistance,
  formatDuration,
  formatSpeed,
  getSpeedUnitLabel,
} from '../utils/format';
import { getCoordKey, resolveVisitDisplayName } from '../utils/geocoder';
import { clamp, MODE_COLORS, MODE_LABELS } from '../utils/geo';
import { computeSeasonState } from '../utils/seasons';
import { computeSolarState, getSolarPhaseAccent } from '../utils/solar';
import { ModeIcon } from './ModeIcon';
import { SeasonBadge } from './SeasonBadge';

interface TelemetryHUDProps {
  frame: TelemetryFrame | null;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  solarSync: boolean;
  seasonOverride: SeasonOverride;
  isPro?: boolean;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
  onSaveNickname: (lat: number, lng: number, nickname: string) => void;
  corridorMatch?: CorridorMatchResult | null;
  ghostMode?: GhostMode;
  onSelectGhostMode?: (mode: GhostMode) => void;
}

/**
 * Rolling tabular digit display: animates individual changed numerals vertically
 * without horizontal layout jitter (`tabular-nums`).
 */
function RollingText({
  value,
  className = '',
}: {
  value: string;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-baseline tabular-nums whitespace-nowrap shrink-0 ${className}`}
    >
      {Array.from(value).map((ch, idx) => {
        const isDigit = ch >= '0' && ch <= '9';
        return (
          <span
            key={isDigit ? `${idx}-${ch}` : `${idx}-sep`}
            className={isDigit ? 'digit-roll shrink-0' : 'inline-block shrink-0'}
          >
            {ch === ' ' ? '\u00A0' : ch}
          </span>
        );
      })}
    </span>
  );
}

/**
 * Live Sun / Crescent Moon Horizon Arc Indicator.
 * Uses continuous `arcProgress` (0..1) so the Sun travels left->zenith->right
 * during daytime (elevation >= -2°) and a Crescent Moon travels smoothly across
 * the same arc from sunset->midnight->sunrise during nighttime.
 */
function SolarHorizonArc({ solar }: { solar: SolarState }) {
  const color = solar.isNight ? '#c7d2fe' : getSolarPhaseAccent(solar.phase);
  const progress = clamp(solar.arcProgress, 0, 1);

  const cx = 17;
  const horizonY = 15;
  const rx = 12.5;
  const ry = 10.5;

  const angle = Math.PI * (1 - progress);
  const orbX = Number((cx + rx * Math.cos(angle)).toFixed(2));
  const orbY = Number((horizonY - ry * Math.sin(angle)).toFixed(2));

  return (
    <div
      className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
      title={`${solar.phase} · ${solar.isNight ? 'Night' : 'Day'} ${Math.round(
        progress * 100
      )}% · Elevation ${solar.elevationDeg.toFixed(1)}°`}
    >
      <svg
        width="34"
        height="19"
        viewBox="0 0 34 19"
        className="shrink-0 overflow-visible"
        aria-label={`Solar phase: ${solar.phase}`}
      >
        <path
          d="M 4.5 15 A 12.5 10.5 0 0 1 29.5 15"
          fill="none"
          stroke={solar.isNight ? 'rgba(129, 140, 248, 0.34)' : 'rgba(251, 191, 36, 0.32)'}
          strokeWidth="1.15"
          strokeDasharray="2 1.8"
        />
        <line
          x1="2"
          y1="15"
          x2="32"
          y2="15"
          stroke="rgba(255, 255, 255, 0.16)"
          strokeWidth="1"
        />

        {solar.isNight ? (
          <g transform={`translate(${orbX}, ${orbY})`}>
            <circle r="4.2" fill="#818cf8" opacity="0.22" />
            <path
              d="M 1.4 -2.8 A 3.0 3.0 0 1 0 1.4 2.8 A 2.25 2.25 0 1 1 1.4 -2.8 Z"
              fill={color}
            />
          </g>
        ) : (
          <g transform={`translate(${orbX}, ${orbY})`}>
            <circle r="4.4" fill={color} opacity="0.24" />
            <circle r="2.35" fill={color} />
          </g>
        )}
      </svg>
      <span
        className="hidden md:inline text-[10px] font-medium whitespace-nowrap"
        style={{ color }}
      >
        {solar.phase}
      </span>
    </div>
  );
}

export function TelemetryHUD({
  frame,
  units,
  solarSync,
  seasonOverride,
  isPro = true,
  nicknames,
  geocodeCache,
  onSaveNickname,
  corridorMatch = null,
  ghostMode = 'OFF',
  onSelectGhostMode,
}: TelemetryHUDProps) {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const activeVisit = frame?.activeVisit ?? null;
  const activeVisitKey = activeVisit
    ? getCoordKey(activeVisit.lat, activeVisit.lng)
    : null;

  useEffect(() => {
    if (editingKey && editingKey !== activeVisitKey) {
      setEditingKey(null);
    }
  }, [activeVisitKey, editingKey]);

  if (!frame) return null;

  const modeColor = MODE_COLORS[frame.mode];
  const resolvedVisitName = activeVisit
    ? resolveVisitDisplayName(activeVisit, nicknames, geocodeCache)
    : '';
  const isEditingVisit = Boolean(activeVisitKey && editingKey === activeVisitKey);

  const solar =
    isPro && solarSync
      ? computeSolarState(frame.lat, frame.lng, frame.currentTimeMs)
      : null;
  const seasonState = isPro
    ? computeSeasonState(frame.currentTimeMs, frame.lat, seasonOverride)
    : null;

  return (
    <div className="flex flex-col items-end gap-1.5 pointer-events-none select-none max-w-full">
      {/* Dissolved-Glass Telemetry Instrument Strip with Rolling Tabular Digits */}
      <div className="pointer-events-auto instrument-surface rounded-xl px-2.5 sm:px-3 py-1.5 flex flex-nowrap items-center gap-2 sm:gap-2.5 whitespace-nowrap">
        <div className="flex flex-nowrap items-center gap-1.5 sm:gap-2 whitespace-nowrap shrink-0">
          {solar && <SolarHorizonArc solar={solar} />}
          {seasonState && <SeasonBadge season={seasonState.season} compact />}
          <span className="text-xs sm:text-sm font-mono font-semibold text-white tracking-tight whitespace-nowrap leading-none tabular-nums shrink-0">
            {formatClock(frame.currentTimeMs)}
          </span>
        </div>

        <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />

        <div className="flex flex-nowrap items-baseline gap-1 whitespace-nowrap shrink-0">
          <RollingText
            value={formatSpeed(frame.speedKmh, units)}
            className="text-xs sm:text-sm font-mono font-semibold text-slate-100 whitespace-nowrap shrink-0"
          />
          <span className="text-[10px] text-slate-400 whitespace-nowrap shrink-0">
            {getSpeedUnitLabel(units)}
          </span>
        </div>

        <div className="w-px h-3.5 bg-white/[0.08] shrink-0" />

        <div className="hidden xs:flex sm:flex flex-nowrap items-baseline whitespace-nowrap shrink-0">
          <RollingText
            value={formatDistance(frame.cumulativeDistanceM, units)}
            className="text-xs sm:text-sm font-mono font-medium text-slate-200 whitespace-nowrap shrink-0"
          />
        </div>

        <div className="hidden xs:block sm:block w-px h-3.5 bg-white/[0.08] shrink-0" />

        <div
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0"
          style={{
            color: modeColor,
            borderColor: `${modeColor}38`,
            backgroundColor: `${modeColor}14`,
          }}
        >
          <ModeIcon mode={frame.mode} className="w-3 h-3 shrink-0" />
          <span className="hidden sm:inline whitespace-nowrap">
            {MODE_LABELS[frame.mode]}
          </span>
        </div>
      </div>

      {/* Compact Chrono-Ghost Pace Racing Pill & Live Split Delta (only when >= 1 recurring corridor match exists) */}
      {corridorMatch && corridorMatch.matchCount >= 1 && onSelectGhostMode && (
        <div className="pointer-events-auto instrument-surface rounded-xl px-2 py-1 flex flex-nowrap items-center gap-1.5 whitespace-nowrap">
          <Ghost className="w-3.5 h-3.5 text-violet-300 shrink-0" />
          <div className="flex items-center p-0.5 rounded-lg bg-white/[0.04] border border-white/[0.07]">
            {(
              [
                { id: 'OFF' as GhostMode, label: 'Off', proOnly: false },
                { id: 'AVG' as GhostMode, label: 'Avg', proOnly: false },
                { id: 'BEST' as GhostMode, label: 'Best', proOnly: true },
                ...(corridorMatch.prevGhost &&
                corridorMatch.bestGhost &&
                corridorMatch.prevGhost.sourceTripId !==
                  corridorMatch.bestGhost.sourceTripId
                  ? [{ id: 'PREV' as GhostMode, label: 'Prev', proOnly: true }]
                  : []),
              ] as const
            ).map((opt) => {
              const locked = !isPro && opt.proOnly;
              const active = !locked && ghostMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSelectGhostMode(opt.id)}
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold transition-all whitespace-nowrap flex items-center gap-1 ${
                    active
                      ? opt.id === 'BEST'
                        ? 'bg-amber-500/25 text-amber-200 border border-amber-400/45'
                        : opt.id === 'OFF'
                          ? 'bg-white/15 text-white border border-white/20'
                          : 'bg-violet-500/25 text-violet-200 border border-violet-400/45'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                  title={
                    locked
                      ? `${opt.label} Ghost Pace (Pro)`
                      : `Chrono-Ghost: ${opt.label}`
                  }
                >
                  <span>{opt.label}</span>
                  {locked && (
                    <span className="text-[7px] font-mono text-amber-300 uppercase leading-none">
                      PRO
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {ghostMode !== 'OFF' && frame.ghostActive && (
            <>
              <div className="w-px h-3 bg-white/[0.1] shrink-0" />
              <span
                className={`text-xs font-mono font-semibold whitespace-nowrap tabular-nums shrink-0 ${
                  frame.ghostDeltaSeconds <= 0
                    ? 'text-emerald-300'
                    : 'text-amber-300'
                }`}
                title={
                  frame.ghostDeltaSeconds <= 0
                    ? 'Ahead of Ghost pace'
                    : 'Behind Ghost pace'
                }
              >
                {formatSplitDelta(frame.ghostDeltaSeconds)}
              </span>
            </>
          )}
        </div>
      )}

      {/* Compact Visit Chip */}
      {activeVisit && (
        <div className="pointer-events-auto instrument-surface rounded-xl px-2.5 py-1.5 max-w-[260px] sm:max-w-[320px]">
          {isEditingVisit ? (
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                onSaveNickname(activeVisit.lat, activeVisit.lng, draftName);
                setEditingKey(null);
              }}
            >
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder="Place nickname..."
                autoFocus
                className="w-36 sm:w-44 px-2 py-1 rounded-lg bg-slate-900/90 border border-white/15 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-white/30"
              />
              <button
                type="submit"
                className="p-1.5 rounded-lg bg-emerald-500/20 border border-emerald-400/35 text-emerald-200 hover:bg-emerald-500/30 active:scale-[0.98] transition-all"
                title="Save nickname"
                aria-label="Save nickname"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditingKey(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 active:scale-[0.98] transition-all"
                title="Cancel"
                aria-label="Cancel edit"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => {
                setEditingKey(activeVisitKey);
                setDraftName(resolvedVisitName);
              }}
              className="flex items-center gap-2 text-left group active:scale-[0.98] transition-transform max-w-full"
              title="Tap to rename place"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="text-xs font-medium text-slate-100 truncate">
                {resolvedVisitName}
              </span>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums shrink-0">
                {formatDuration(activeVisit.dwellDurationMs)}
              </span>
              <Edit3 className="w-3 h-3 text-slate-500 group-hover:text-slate-200 shrink-0 transition-colors" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
