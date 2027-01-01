import { useState } from 'react';
import {
  BarChart3,
  Check,
  ChevronRight,
  Edit3,
  Film,
  Flame,
  Frame,
  Loader2,
  MapPin,
  Waypoints,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  LifetimeStats,
  UnitSystem,
} from '../types/timeline';
import { formatDistance, formatDuration, formatHours } from '../utils/format';
import { resolveVisitDisplayName } from '../utils/geocoder';
import { MODE_COLORS } from '../utils/geo';
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { ModeIcon } from './ModeIcon';
import { ModalHeader, SheetShell } from './ui/SurfacePrimitives';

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

interface StatsModalProps {
  isOpen: boolean;
  onClose: () => void;
  stats: LifetimeStats | null;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  showHeatmap: boolean;
  isLoadingHeatmap: boolean;
  onToggleHeatmap: () => void;
  nicknames: Record<string, string>;
  geocodeCache: Record<string, string>;
  onSaveNickname: (lat: number, lng: number, nickname: string) => void;
  onOpenYearInMotion?: () => void;
  onOpenPrintStudio?: () => void;
  onOpenMetroMap?: () => void;
}

export function StatsModal({
  isOpen,
  onClose,
  stats,
  units,
  accentTheme,
  showHeatmap,
  isLoadingHeatmap,
  onToggleHeatmap,
  nicknames,
  geocodeCache,
  onSaveNickname,
  onOpenYearInMotion,
  onOpenPrintStudio,
  onOpenMetroMap,
}: StatsModalProps) {
  const [editingCoordKey, setEditingCoordKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  if (!isOpen || !stats) return null;

  void accentTheme;
  const safe = sanitizeLifetimeStats(stats);

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Lifetime Stats and Heatmap"
      align="center"
      maxWidthClass="max-w-2xl"
    >
      <ModalHeader
        title="Lifetime Stats"
        icon={<BarChart3 className="w-4 h-4 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />}
        onClose={onClose}
        closeLabel="Close stats modal"
      />

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto obsidian-scroll px-5 py-4 space-y-5 safe-bottom-dock">
          {/* All-Time Heatmap Toggle Strip */}
          <div
            className={`p-3 rounded-[14px] border flex flex-wrap items-center justify-between gap-3 transition-colors ${
              showHeatmap
                ? 'bg-[#21252C] border-[#38BDF8]/40'
                : 'bg-[#181B20] border-white/[0.08]'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-[10px] bg-[#111317] border border-white/[0.08] flex items-center justify-center shrink-0">
                <Flame
                  className={`w-4 h-4 ${showHeatmap ? 'text-[#38BDF8]' : 'text-rose-400'}`}
                  strokeWidth={ICON_STROKE_WIDTH}
                />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-[#F4F5F7]">
                  All-time heatmap layer
                </div>
                <div className="text-[11px] text-[#8B92A0]">
                  Density overlay of historical corridors across the map
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {showHeatmap && (
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[36px] px-2.5 py-1.5 rounded-[9px] bg-[#181B20] hover:bg-[#272B33] border border-white/[0.08] text-xs font-medium text-[#F4F5F7] active:scale-[0.98] transition-all"
                >
                  View map
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={showHeatmap}
                disabled={isLoadingHeatmap}
                onClick={onToggleHeatmap}
                className={`min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] text-xs font-semibold active:scale-[0.98] transition-all disabled:opacity-60 ${
                  showHeatmap
                    ? 'btn-primary-alabaster'
                    : 'bg-[#21252C] hover:bg-[#272B33] border border-white/[0.08] text-[#F4F5F7]'
                }`}
              >
                {isLoadingHeatmap ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={ICON_STROKE_WIDTH} />
                    <span>Building...</span>
                  </>
                ) : (
                  <span>{showHeatmap ? 'Heatmap on' : 'Enable heatmap'}</span>
                )}
              </button>
            </div>
          </div>

          {/* Year-in-Motion 60s & 4K Cartographic Print Studio Launchers */}
          {(onOpenYearInMotion || onOpenPrintStudio) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {onOpenYearInMotion && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenYearInMotion();
                  }}
                  className="p-3 rounded-[14px] border border-white/[0.08] bg-[#181B20] hover:bg-[#21252C] active:scale-[0.99] transition-all flex items-center gap-3 text-left"
                >
                  <div className="w-9 h-9 rounded-[10px] bg-[#111317] border border-white/[0.08] flex items-center justify-center shrink-0 text-[#38BDF8]">
                    <Film className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#F4F5F7]">
                      Year in Motion
                    </div>
                    <div className="text-[11px] text-[#8B92A0] truncate">
                      60-second highlight film of your year
                    </div>
                  </div>
                </button>
              )}
              {onOpenPrintStudio && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPrintStudio();
                  }}
                  className="p-3 rounded-[14px] border border-white/[0.08] bg-[#181B20] hover:bg-[#21252C] active:scale-[0.99] transition-all flex items-center gap-3 text-left"
                >
                  <div className="w-9 h-9 rounded-[10px] bg-[#111317] border border-white/[0.08] flex items-center justify-center shrink-0 text-amber-400">
                    <Frame className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#F4F5F7]">
                      Print Studio
                    </div>
                    <div className="text-[11px] text-[#8B92A0] truncate">
                      Export a 4K framed map poster
                    </div>
                  </div>
                </button>
              )}
            </div>
          )}

          {/* Life Metro Map & Weekly Rhythm Single-Row Launcher */}
          {onOpenMetroMap && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenMetroMap();
              }}
              className="w-full px-3.5 py-3 rounded-xl border border-white/[0.08] bg-[#181B20] hover:bg-[#21252C] transition-colors flex items-center justify-between gap-3 text-left group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-[#111317] border border-white/[0.08] flex items-center justify-center shrink-0">
                  <Waypoints
                    className="w-4 h-4 text-[#D1D5DB]"
                    strokeWidth={1.5}
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#F4F5F7]">
                    Life Metro Map &amp; Weekly Rhythm
                  </div>
                  <div className="text-[11px] text-[#9CA3AF] truncate">
                    Personal transit schematic, corridor speeds &amp; 7×24 cadence
                  </div>
                </div>
              </div>
              <ChevronRight
                className="w-4 h-4 text-[#6B7280] group-hover:text-[#F4F5F7] shrink-0 transition-colors"
                strokeWidth={1.5}
              />
            </button>
          )}

          {/* Lifetime KPIs — Unified Open Hairline Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 rounded-[14px] bg-[#181B20] border border-white/[0.07] divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
            <div className="px-3.5 py-3">
              <div className="text-[11px] text-[#8B92A0]">Total distance</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                {formatDistance(safe.totalDistanceM, units)}
              </div>
            </div>
            <div className="px-3.5 py-3">
              <div className="text-[11px] text-[#8B92A0]">Journeys</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                {safe.totalTrips.toLocaleString()}
              </div>
            </div>
            <div className="px-3.5 py-3">
              <div className="text-[11px] text-[#8B92A0]">Active days</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                {safe.totalDays.toLocaleString()}
              </div>
            </div>
            <div className="px-3.5 py-3">
              <div className="text-[11px] text-[#8B92A0]">Moving time</div>
              <div className="mt-1 text-base font-mono font-semibold text-[#F4F5F7] tabular-nums whitespace-nowrap">
                {formatHours(safe.totalMovingMs)}
              </div>
            </div>
          </div>

          {/* Mode Breakdown — Open Hairline-Divided List */}
          <div className="pt-4 border-t border-white/[0.07] space-y-2.5">
            <h3 className="text-[12px] font-medium text-[#8B92A0]">
              Transport modes
            </h3>
            {safe.modeBreakdown.length === 0 ? (
              <p className="text-xs text-[#8B92A0]">No moving segments recorded.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {safe.modeBreakdown.map((item) => {
                  const color = MODE_COLORS[item.mode];
                  return (
                    <div
                      key={item.subtype}
                      className="py-2.5 first:pt-1 last:pb-0 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-6 h-6 rounded-md flex items-center justify-center shrink-0"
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
                          <span className="text-[11px] text-[#6B7280] tabular-nums">
                            {item.safeSegmentCount} {item.safeSegmentCount === 1 ? 'leg' : 'legs'}
                          </span>
                        </div>

                        <div className="font-mono text-[11px] text-[#D1D5DB] tabular-nums whitespace-nowrap shrink-0">
                          <span>{formatDistance(item.safeDistanceM, units)}</span>
                          <span className="text-[#6B7280] mx-1.5">·</span>
                          <span className="text-[#8B92A0]">
                            {formatHours(item.safeDurationMs)}
                          </span>
                        </div>
                      </div>

                      <div className="h-1 w-full rounded-full bg-white/[0.06] overflow-hidden">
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
          </div>

          {/* Top 10 Visited Locations — Open Hairline-Divided List */}
          <div className="pt-4 border-t border-white/[0.07] space-y-2.5">
            <h3 className="text-[12px] font-medium text-[#8B92A0]">
              Most visited places
            </h3>
            {safe.topLocations.length === 0 ? (
              <p className="text-xs text-[#8B92A0]">No place visits detected.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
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
                      className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <span className="w-5 text-center font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                          {idx + 1}
                        </span>
                        <MapPin className="w-3.5 h-3.5 text-emerald-400 shrink-0" />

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
                              className="flex-1 min-w-0 px-2 py-1 rounded-md bg-slate-900 border border-white/20 text-xs text-white focus:outline-none"
                            />
                            <button
                              type="submit"
                              className="p-1 rounded-md bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 active:scale-[0.98]"
                              title="Save nickname"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingCoordKey(null)}
                              className="p-1 rounded-md text-slate-400 hover:text-white active:scale-[0.98]"
                              title="Cancel"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </form>
                        ) : (
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-slate-100 truncate">
                              {displayName}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                              {loc.lat.toFixed(4)}, {loc.lng.toFixed(4)}
                            </div>
                          </div>
                        )}
                      </div>

                      {!isEditing && (
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            <div className="text-[11px] font-mono font-medium text-slate-200 tabular-nums">
                              {loc.visitCount}{' '}
                              {loc.visitCount === 1 ? 'visit' : 'visits'}
                            </div>
                            <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                              {formatDuration(loc.totalDwellMs)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCoordKey(loc.coordKey);
                              setDraftName(displayName);
                            }}
                            className="w-9 h-9 rounded-[9px] flex items-center justify-center text-[#8B92A0] hover:text-[#F4F5F7] hover:bg-[#21252C] active:scale-[0.98] transition-all"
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
          </div>
        </div>
    </SheetShell>
  );
}
