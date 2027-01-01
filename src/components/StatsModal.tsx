import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Check,
  Edit3,
  Flame,
  Loader2,
  MapPin,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  LifetimeStats,
  TripSummary,
  UnitSystem,
} from '../types/timeline';
import { ICON_STROKE_WIDTH, MODE_COLORS } from '../theme/designTokens';
import { formatDistance, formatDuration, formatHours } from '../utils/format';
import { resolveVisitDisplayName } from '../utils/geocoder';
import { triggerCrownTick } from '../utils/haptics';
import { MetroMapArt, YearInMotionArt } from './hub/FeatureArtwork';
import { ModeIcon } from './ModeIcon';
import { ModalHeader, SectionHeading, SheetShell } from './ui/SurfacePrimitives';

export interface SafeLifetimeStatsSummary {
  totalDistanceM: number;
  totalTrips: number;
  totalDays: number;
  totalMovingMs: number;
  maxModeDist: number;
  modeBreakdown: Array<
    LifetimeStats['modeBreakdown'][number] & {
      safeDistanceM: number;
      safeDurationMs: number;
      safeSegmentCount: number;
      barPercent: number;
    }
  >;
  topLocations: LifetimeStats['topLocations'];
}

function safeNonNeg(val: number): number {
  return Number.isFinite(val) && val > 0 ? val : 0;
}

/**
 * Sanitizes lifetime stats so empty, sparse, or corrupted timelines never
 * render `NaN`, `Infinity`, or broken bar percentages inside `StatsModal`.
 */
export function sanitizeLifetimeStats(
  stats: LifetimeStats | null | undefined
): SafeLifetimeStatsSummary {
  if (!stats) {
    return {
      totalDistanceM: 0,
      totalTrips: 0,
      totalDays: 0,
      totalMovingMs: 0,
      maxModeDist: 1,
      modeBreakdown: [],
      topLocations: [],
    };
  }

  const rawModes = Array.isArray(stats.modeBreakdown) ? stats.modeBreakdown : [];
  const maxModeDist = Math.max(
    1,
    ...rawModes.map((m) => safeNonNeg(m.distanceM))
  );
  const totalMovingMs = rawModes.reduce(
    (sum, item) => sum + safeNonNeg(item.durationMs),
    0
  );

  const modeBreakdown = rawModes.map((item) => {
    const safeDistanceM = safeNonNeg(item.distanceM);
    const safeDurationMs = safeNonNeg(item.durationMs);
    const safeSegmentCount = Math.round(safeNonNeg(item.segmentCount));
    const barPercent =
      safeDistanceM > 0
        ? Math.min(100, Math.max(3, Math.round((safeDistanceM / maxModeDist) * 100)))
        : 0;
    return {
      ...item,
      safeDistanceM,
      safeDurationMs,
      safeSegmentCount,
      barPercent,
    };
  });

  const topLocations = (Array.isArray(stats.topLocations) ? stats.topLocations : []).filter(
    (loc) => Number.isFinite(loc.lat) && Number.isFinite(loc.lng)
  );

  return {
    totalDistanceM: safeNonNeg(stats.totalDistanceM),
    totalTrips: Math.round(safeNonNeg(stats.totalTrips)),
    totalDays: Math.round(safeNonNeg(stats.totalDays)),
    totalMovingMs,
    maxModeDist,
    modeBreakdown,
    topLocations,
  };
}

interface StatsRecordRow {
  id: string;
  label: string;
  value: string;
  detail: string;
  dayId?: string;
}

interface StatsModalProps {
  isOpen: boolean;
  onClose: () => void;
  stats: LifetimeStats | null;
  days?: TripSummary[];
  units: UnitSystem;
  accentTheme: AccentThemeId;
  showHeatmap: boolean;
  isLoadingHeatmap: boolean;
  onToggleHeatmap: () => void;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
  onSaveNickname: (lat: number, lng: number, nickname: string) => void;
  onJumpToDay?: (dayId: string) => void;
  onOpenYearInMotion?: () => void;
  onOpenPrintStudio?: () => void;
  onOpenMetroMap?: () => void;
}

export function StatsModal({
  isOpen,
  onClose,
  stats,
  days = [],
  units,
  accentTheme,
  showHeatmap,
  isLoadingHeatmap,
  onToggleHeatmap,
  nicknames,
  geocodeCache,
  onSaveNickname,
  onJumpToDay,
  onOpenYearInMotion,
  onOpenPrintStudio,
  onOpenMetroMap,
}: StatsModalProps) {
  const [editingCoordKey, setEditingCoordKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const records = useMemo<StatsRecordRow[]>(() => {
    if (!days || days.length === 0) return [];
    let longestDay: TripSummary | null = null;
    let mostStopsDay: TripSummary | null = null;
    let longestActiveDay: TripSummary | null = null;

    for (const d of days) {
      if (!longestDay || d.distanceM > longestDay.distanceM) longestDay = d;
      if (!mostStopsDay || d.visitCount > mostStopsDay.visitCount) mostStopsDay = d;
      if (!longestActiveDay || d.durationMs > longestActiveDay.durationMs) {
        longestActiveDay = d;
      }
    }

    const out: StatsRecordRow[] = [];
    if (longestDay && longestDay.distanceM > 0) {
      out.push({
        id: 'longest-day',
        label: 'Longest day',
        value: formatDistance(longestDay.distanceM, units),
        detail: `${longestDay.dateLabel} · ${longestDay.title}`,
        dayId: longestDay.id,
      });
    }
    if (mostStopsDay && mostStopsDay.visitCount > 0) {
      out.push({
        id: 'most-stops',
        label: 'Most stops in a day',
        value: `${mostStopsDay.visitCount} ${mostStopsDay.visitCount === 1 ? 'stop' : 'stops'}`,
        detail: `${mostStopsDay.dateLabel} · ${mostStopsDay.title}`,
        dayId: mostStopsDay.id,
      });
    }
    if (longestActiveDay && longestActiveDay.durationMs > 0) {
      out.push({
        id: 'longest-active',
        label: 'Longest active span',
        value: formatDuration(longestActiveDay.durationMs),
        detail: `${longestActiveDay.dateLabel} · ${longestActiveDay.title}`,
        dayId: longestActiveDay.id,
      });
    }
    return out;
  }, [days, units]);

  if (!isOpen || !stats) return null;

  void accentTheme;
  void onOpenPrintStudio;
  const safe = sanitizeLifetimeStats(stats);

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Lifetime Stats and Heatmap"
      align="bottom"
      maxWidthClass="sm:max-w-[560px]"
      maxHeightClass="max-h-[88vh]"
    >
      <ModalHeader
        title="Lifetime Stats"
        subtitle="Swiss-editorial summary of your archive"
        icon={
          <BarChart3
            className="w-4 h-4 text-[#8B92A0]"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        }
        onClose={onClose}
        closeLabel="Close stats modal"
        showDragHandle
      />

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-6 safe-bottom-dock">
        {/* Swiss-Editorial Hero Lifetime Numbers */}
        <section className="space-y-3">
          <div className="rounded-[16px] bg-[#171A20] border border-white/[0.08] p-4 space-y-4">
            <div>
              <div className="text-[12px] font-medium text-[#8B92A0]">
                Lifetime distance
              </div>
              <div className="mt-1 text-[34px] leading-none font-mono font-semibold tracking-[-0.02em] text-[#F4F5F7] tabular-nums">
                {formatDistance(safe.totalDistanceM, units)}
              </div>
            </div>

            <div className="pt-3 border-t border-white/[0.07] grid grid-cols-3 divide-x divide-white/[0.07]">
              <div className="pr-3">
                <div className="text-[11px] text-[#8B92A0]">Days</div>
                <div className="mt-0.5 text-[18px] font-mono font-semibold text-[#F4F5F7] tabular-nums">
                  {safe.totalDays.toLocaleString()}
                </div>
              </div>
              <div className="px-3">
                <div className="text-[11px] text-[#8B92A0]">Hours</div>
                <div className="mt-0.5 text-[18px] font-mono font-semibold text-[#F4F5F7] tabular-nums">
                  {formatHours(safe.totalMovingMs)}
                </div>
              </div>
              <div className="pl-3">
                <div className="text-[11px] text-[#8B92A0]">Journeys</div>
                <div className="mt-0.5 text-[18px] font-mono font-semibold text-[#F4F5F7] tabular-nums">
                  {safe.totalTrips.toLocaleString()}
                </div>
              </div>
            </div>
          </div>

          {/* All-Time Heatmap Toggle Strip */}
          <div
            className={`px-3.5 py-3 rounded-[14px] border flex items-center justify-between gap-3 transition-colors ${
              showHeatmap
                ? 'bg-[#20242C] border-[#38BDF8]/45'
                : 'bg-[#171A20] border-white/[0.08]'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Flame
                className={`w-4 h-4 shrink-0 ${
                  showHeatmap ? 'text-[#38BDF8]' : 'text-rose-400'
                }`}
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-[#F4F5F7]">
                  All-time heatmap layer
                </div>
                <div className="text-[11px] text-[#8B92A0] truncate">
                  Historical route density on the 3D map
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {showHeatmap && (
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[38px] px-3 py-1.5 rounded-[9px] bg-[#171A20] hover:bg-[#272B33] border border-white/[0.10] text-[12px] font-medium text-[#F4F5F7]"
                >
                  View
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={showHeatmap}
                disabled={isLoadingHeatmap}
                onClick={onToggleHeatmap}
                className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] text-[12px] font-semibold active:scale-[0.98] transition-all disabled:opacity-60 ${
                  showHeatmap
                    ? 'btn-primary-alabaster'
                    : 'bg-[#20242C] hover:bg-[#272B33] border border-white/[0.08] text-[#F4F5F7]'
                }`}
              >
                {isLoadingHeatmap ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={ICON_STROKE_WIDTH} />
                    <span>Building</span>
                  </>
                ) : (
                  <span>{showHeatmap ? 'On' : 'Enable'}</span>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* Transport Mode Breakdown — Unified designTokens.ts Colors */}
        <section className="space-y-2.5">
          <SectionHeading title="Transport modes" />
          {safe.modeBreakdown.length === 0 ? (
            <p className="text-xs text-[#8B92A0]">No moving segments recorded.</p>
          ) : (
            <div className="rounded-[14px] bg-[#171A20] border border-white/[0.08] px-4 divide-y divide-white/[0.07]">
              {safe.modeBreakdown.map((item) => {
                const color = MODE_COLORS[item.mode];
                return (
                  <div key={item.subtype} className="py-3 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[12.5px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0"
                          style={{
                            color,
                            backgroundColor: `${color}1c`,
                          }}
                        >
                          <ModeIcon mode={item.mode} className="w-3.5 h-3.5" />
                        </span>
                        <span className="font-medium text-[#F4F5F7]">
                          {item.label}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[#6B7280]">
                          {item.safeSegmentCount}{' '}
                          {item.safeSegmentCount === 1 ? 'leg' : 'legs'}
                        </span>
                      </div>

                      <div className="font-mono text-[11.5px] text-[#D1D5DB] tabular-nums whitespace-nowrap shrink-0">
                        <span>{formatDistance(item.safeDistanceM, units)}</span>
                        <span className="text-[#6B7280] mx-1.5">·</span>
                        <span className="text-[#8B92A0]">
                          {formatHours(item.safeDurationMs)}
                        </span>
                      </div>
                    </div>

                    <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${item.barPercent}%`,
                          backgroundColor: color,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Personal Records (Hairline-Separated, 1-Tap Jump to Day on 3D Map) */}
        {records.length > 0 && (
          <section className="space-y-2.5">
            <SectionHeading
              title="Records"
              meta={onJumpToDay ? 'Tap to inspect on map' : undefined}
            />
            <div className="rounded-[14px] bg-[#171A20] border border-white/[0.08] divide-y divide-white/[0.07] overflow-hidden">
              {records.map((rec) => {
                const interactive = Boolean(rec.dayId && onJumpToDay);
                return (
                  <button
                    key={rec.id}
                    type="button"
                    disabled={!interactive}
                    onClick={() => {
                      if (rec.dayId && onJumpToDay) {
                        triggerCrownTick(0.5);
                        onClose();
                        onJumpToDay(rec.dayId);
                      }
                    }}
                    className={`w-full min-h-[56px] px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors ${
                      interactive
                        ? 'hover:bg-[#20242C] active:bg-[#272B33] cursor-pointer'
                        : 'cursor-default'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[11.5px] text-[#8B92A0]">
                        {rec.label}
                      </div>
                      <div className="text-[12.5px] font-medium text-[#D1D5DB] truncate mt-0.5">
                        {rec.detail}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[14px] font-mono font-semibold tabular-nums text-[#F4F5F7]">
                        {rec.value}
                      </span>
                      {interactive && (
                        <ArrowUpRight
                          className="w-4 h-4 text-[#8B92A0]"
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Most Visited Places — Hairline List */}
        <section className="space-y-2.5">
          <SectionHeading title="Most visited places" />
          {safe.topLocations.length === 0 ? (
            <p className="text-xs text-[#8B92A0]">No place visits detected.</p>
          ) : (
            <div className="rounded-[14px] bg-[#171A20] border border-white/[0.08] px-4 divide-y divide-white/[0.07]">
              {safe.topLocations.map((loc, idx) => {
                const displayName = resolveVisitDisplayName(
                  loc,
                  nicknames,
                  geocodeCache
                );
                const isEditing = editingCoordKey === loc.coordKey;

                return (
                  <div
                    key={`${loc.coordKey}-${idx}`}
                    className="py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="w-5 text-center font-mono text-[11px] text-[#6B7280] tabular-nums shrink-0">
                        {idx + 1}
                      </span>
                      <MapPin
                        className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                        strokeWidth={ICON_STROKE_WIDTH}
                      />

                      {isEditing ? (
                        <form
                          className="flex items-center gap-1.5 flex-1 min-w-0"
                          onSubmit={(e) => {
                            e.preventDefault();
                            onSaveNickname(loc.lat, loc.lng, draftName);
                            setEditingCoordKey(null);
                          }}
                        >
                          <input
                            type="text"
                            value={draftName}
                            onChange={(e) => setDraftName(e.target.value)}
                            placeholder="Custom nickname..."
                            autoFocus
                            className="flex-1 min-w-0 h-9 px-2.5 rounded-[8px] bg-[#090A0C] border border-white/[0.16] text-xs text-[#F4F5F7] focus:outline-none focus:border-[#38BDF8]"
                          />
                          <button
                            type="submit"
                            className="w-9 h-9 rounded-[8px] bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 flex items-center justify-center"
                            title="Save nickname"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCoordKey(null)}
                            className="w-9 h-9 rounded-[8px] text-[#8B92A0] hover:text-[#F4F5F7] flex items-center justify-center"
                            title="Cancel"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </form>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-medium text-[#F4F5F7] truncate">
                            {displayName}
                          </div>
                          <div className="text-[10.5px] font-mono text-[#6B7280] tabular-nums">
                            {loc.lat.toFixed(4)}, {loc.lng.toFixed(4)}
                          </div>
                        </div>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right">
                          <div className="text-[11.5px] font-mono font-medium text-[#D1D5DB] tabular-nums">
                            {loc.visitCount}{' '}
                            {loc.visitCount === 1 ? 'visit' : 'visits'}
                          </div>
                          <div className="text-[10.5px] font-mono text-[#8B92A0] tabular-nums">
                            {formatDuration(loc.totalDwellMs)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCoordKey(loc.coordKey);
                            setDraftName(displayName);
                          }}
                          className="w-11 h-11 -mr-1.5 rounded-[10px] flex items-center justify-center text-[#8B92A0] hover:text-[#F4F5F7] hover:bg-[#20242C] active:scale-[0.97] transition-all"
                          title="Assign custom nickname"
                          aria-label={`Rename ${displayName}`}
                        >
                          <Edit3 className="w-3.5 h-3.5" strokeWidth={ICON_STROKE_WIDTH} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Visual Jump Cards at Bottom: Life Metro Map & Year in Motion */}
        {(onOpenMetroMap || onOpenYearInMotion) && (
          <section className="space-y-2.5">
            <SectionHeading title="Explore further" />
            <div className="grid grid-cols-2 gap-2.5">
              {onOpenMetroMap && (
                <button
                  type="button"
                  onClick={() => {
                    triggerCrownTick(0.5);
                    onClose();
                    onOpenMetroMap();
                  }}
                  className="group rounded-[14px] overflow-hidden text-left bg-[#171A20] hover:bg-[#20242C] border border-white/[0.08] hover:border-white/[0.16] transition-all active:scale-[0.98] flex flex-col"
                >
                  <div className="aspect-[15/8] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                    <MetroMapArt />
                  </div>
                  <div className="px-3 py-2.5">
                    <div className="text-[13.5px] font-semibold text-[#F4F5F7]">
                      Life Metro Map
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#8B92A0] truncate">
                      Personal transit schematic
                    </div>
                  </div>
                </button>
              )}
              {onOpenYearInMotion && (
                <button
                  type="button"
                  onClick={() => {
                    triggerCrownTick(0.5);
                    onClose();
                    onOpenYearInMotion();
                  }}
                  className="group rounded-[14px] overflow-hidden text-left bg-[#171A20] hover:bg-[#20242C] border border-white/[0.08] hover:border-white/[0.16] transition-all active:scale-[0.98] flex flex-col"
                >
                  <div className="aspect-[15/8] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                    <YearInMotionArt />
                  </div>
                  <div className="px-3 py-2.5">
                    <div className="text-[13.5px] font-semibold text-[#F4F5F7]">
                      Year in Motion
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#8B92A0] truncate">
                      60-second highlight film
                    </div>
                  </div>
                </button>
              )}
            </div>
          </section>
        )}
      </div>
    </SheetShell>
  );
}
