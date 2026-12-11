import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crown,
  Download,
  Frame,
  Grid,
  Loader2,
  MapPin,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AccentThemeId,
  TimelineSummaryIndex,
  TimelineViewMode,
  Trip,
  UnitSystem,
} from '../types/timeline';
import type { ProFeatureId } from '../utils/entitlements';
import { formatDistance } from '../utils/format';
import {
  buildPosterDatasetFromTrips,
  computeSafePosterDimensions,
  POSTER_ASPECTS,
  POSTER_EDITION_LIST,
  renderCartographicPoster,
  saveOrSharePosterPng,
  type PosterAspectId,
  type PosterEditionId,
  type PosterRenderMetrics,
  type PosterScopeId,
} from '../utils/posterRenderer';
import { ACCENT_THEMES } from '../utils/settings';
import { playUiFeedback } from '../utils/soundEngine';

interface PrintStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTrip: Trip | null;
  index: TimelineSummaryIndex | null;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  isPro: boolean;
  getTrip: (tripId: string, viewMode: TimelineViewMode) => Promise<Trip | null>;
  onOpenPaywall: (feature?: ProFeatureId | null) => void;
  onNotify: (kind: 'success' | 'info' | 'error', title: string, desc?: string) => void;
}

const ASPECT_LIST: PosterAspectId[] = ['3:4', '2:3', '1:1', '16:9'];
const MAX_SCOPE_TRIPS = 45;

function inferDefaultTitle(
  scope: PosterScopeId,
  activeTrip: Trip | null,
  selectedYear: string,
  selectedMonth: string
): { title: string; subtitle: string } {
  const landmark =
    activeTrip?.visits.find(
      (v) => v.name && v.name.trim() && v.name !== 'Visited Place'
    )?.name ??
    activeTrip?.title?.split('·')[0]?.trim() ??
    'CHRONOMAP';
  const cityToken = landmark.split(',')[0].trim().slice(0, 18).toUpperCase();

  if (scope === 'DAY' && activeTrip) {
    return {
      title: `${cityToken} • ${activeTrip.dateKey}`,
      subtitle: activeTrip.title || 'SINGLE DAY CARTOGRAPHY',
    };
  }
  if (scope === 'MONTH' && selectedMonth) {
    return {
      title: `${cityToken} • ${selectedMonth}`,
      subtitle: 'MONTHLY CORRIDOR ARCHIVE',
    };
  }
  if (scope === 'YEAR' && selectedYear) {
    return {
      title: `${cityToken} • ${selectedYear}`,
      subtitle: 'ANNUAL SPATIAL ATLAS',
    };
  }
  return {
    title: `${cityToken} • ARCHIVE`,
    subtitle: 'ALL-TIME GENERATIVE CITY MAP',
  };
}

export function PrintStudioModal({
  isOpen,
  onClose,
  activeTrip,
  index,
  units,
  accentTheme,
  isPro,
  getTrip,
  onOpenPaywall,
  onNotify,
}: PrintStudioModalProps) {
  const accent = ACCENT_THEMES[accentTheme];
  const days = useMemo(() => index?.days ?? [], [index]);

  const availableYears = useMemo(() => {
    const s = new Set<string>();
    for (const d of days) {
      if (d.dateKey.length >= 4) s.add(d.dateKey.slice(0, 4));
    }
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [days]);

  const availableMonths = useMemo(() => {
    const s = new Set<string>();
    for (const d of days) {
      if (d.yearMonth) s.add(d.yearMonth);
      else if (d.dateKey.length >= 7) s.add(d.dateKey.slice(0, 7));
    }
    return Array.from(s).sort((a, b) => b.localeCompare(a));
  }, [days]);

  const [scope, setScope] = useState<PosterScopeId>('YEAR');
  const [selectedYear, setSelectedYear] = useState<string>(
    () => activeTrip?.dateKey.slice(0, 4) ?? availableYears[0] ?? '2026'
  );
  const [selectedMonth, setSelectedMonth] = useState<string>(
    () => activeTrip?.dateKey.slice(0, 7) ?? availableMonths[0] ?? '2026-01'
  );
  const [edition, setEdition] = useState<PosterEditionId>('OBSIDIAN_GOLD');
  const [aspect, setAspect] = useState<PosterAspectId>('3:4');
  const [showRouteGlow, setShowRouteGlow] = useState(true);
  const [showStopMarkers, setShowStopMarkers] = useState(true);
  const [showGridCoordinates, setShowGridCoordinates] = useState(true);
  const [customTitle, setCustomTitle] = useState('');
  const [customSubtitle, setCustomSubtitle] = useState('');
  const [scopeTrips, setScopeTrips] = useState<Trip[]>([]);
  const [isLoadingScope, setIsLoadingScope] = useState(false);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [metrics, setMetrics] = useState<PosterRenderMetrics | null>(null);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (availableYears.length > 0 && !availableYears.includes(selectedYear)) {
      setSelectedYear(availableYears[0]);
    }
  }, [availableYears, selectedYear]);

  useEffect(() => {
    if (availableMonths.length > 0 && !availableMonths.includes(selectedMonth)) {
      setSelectedMonth(availableMonths[0]);
    }
  }, [availableMonths, selectedMonth]);

  // Seed default title/subtitle when scope changes if user hasn't typed custom text
  const defaults = useMemo(
    () => inferDefaultTitle(scope, activeTrip, selectedYear, selectedMonth),
    [scope, activeTrip, selectedYear, selectedMonth]
  );

  const resolvedTitle = customTitle.trim() || defaults.title;
  const resolvedSubtitle = customSubtitle.trim() || defaults.subtitle;
  const targetDims = useMemo(
    () => computeSafePosterDimensions(aspect, isPro),
    [aspect, isPro]
  );

  // Load trips matching selected scope
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const loadScope = async () => {
      if (scope === 'DAY') {
        setScopeTrips(activeTrip ? [activeTrip] : []);
        return;
      }

      const matching = days.filter((d) => {
        if (scope === 'ALL_TIME') return true;
        if (scope === 'YEAR') return d.dateKey.startsWith(`${selectedYear}-`);
        const ym = d.yearMonth || d.dateKey.slice(0, 7);
        return ym === selectedMonth;
      });

      if (matching.length === 0) {
        setScopeTrips(activeTrip ? [activeTrip] : []);
        return;
      }

      setIsLoadingScope(true);
      // Sample evenly across large multi-year archives so preview stays brisk & representative
      const stride = Math.max(1, Math.ceil(matching.length / MAX_SCOPE_TRIPS));
      const picked = matching.filter((_, i) => i % stride === 0).slice(0, MAX_SCOPE_TRIPS);

      const loaded: Trip[] = [];
      for (const summary of picked) {
        if (cancelled) return;
        const trip = await getTrip(summary.id, 'DAY');
        if (trip && trip.waypoints.length >= 2) {
          loaded.push(trip);
        }
      }
      if (!cancelled) {
        setScopeTrips(loaded.length > 0 ? loaded : activeTrip ? [activeTrip] : []);
        setIsLoadingScope(false);
      }
    };

    void loadScope();
    return () => {
      cancelled = true;
    };
  }, [isOpen, scope, selectedYear, selectedMonth, days, activeTrip, getTrip]);

  const dataset = useMemo(() => buildPosterDatasetFromTrips(scopeTrips), [scopeTrips]);

  // Re-render live preview canvas whenever configuration or dataset changes
  useEffect(() => {
    if (!isOpen || isLoadingScope) return;
    const canvas = previewCanvasRef.current;
    if (!canvas) return;
    let cancelled = false;

    const drawPreview = async () => {
      setIsRenderingPreview(true);
      try {
        const res = await renderCartographicPoster(canvas, {
          edition,
          aspect,
          title: resolvedTitle,
          subtitle: resolvedSubtitle,
          routes: dataset.routes,
          stops: dataset.stops,
          totalDistanceM: dataset.totalDistanceM,
          journeyCount: dataset.journeyCount,
          units,
          isPro,
          showRouteGlow,
          showStopMarkers,
          showGridCoordinates,
          previewMaxDim: 920,
          loadMapTiles: true,
        });
        if (!cancelled) setMetrics(res);
      } catch {
        // Ignore transient canvas preview errors
      } finally {
        if (!cancelled) setIsRenderingPreview(false);
      }
    };

    void drawPreview();
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    isLoadingScope,
    edition,
    aspect,
    resolvedTitle,
    resolvedSubtitle,
    dataset,
    units,
    isPro,
    showRouteGlow,
    showStopMarkers,
    showGridCoordinates,
  ]);

  const handleExportPoster = useCallback(async () => {
    if (isExporting || dataset.routes.length === 0) return;
    setIsExporting(true);
    try {
      const exportCanvas = document.createElement('canvas');
      const res = await renderCartographicPoster(exportCanvas, {
        edition,
        aspect,
        title: resolvedTitle,
        subtitle: resolvedSubtitle,
        routes: dataset.routes,
        stops: dataset.stops,
        totalDistanceM: dataset.totalDistanceM,
        journeyCount: dataset.journeyCount,
        units,
        isPro,
        showRouteGlow,
        showStopMarkers,
        showGridCoordinates,
        loadMapTiles: true,
      });

      const slug = resolvedTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 42);
      const fileName = `chronomap-print-${slug || 'atlas'}-${res.width}x${res.height}.png`;
      const outcome = await saveOrSharePosterPng(exportCanvas, fileName, resolvedTitle);

      if (outcome !== 'cancelled') {
        playUiFeedback('success');
        onNotify(
          'success',
          outcome === 'shared'
            ? 'Print shared'
            : outcome === 'filesystem'
              ? 'Saved to Pictures/ChronoMap'
              : 'Poster downloaded',
          `${res.width}×${res.height} ${targetDims.tierLabel} PNG · ${fileName}`
        );
      }
    } catch (err) {
      onNotify(
        'error',
        'Print export failed',
        err instanceof Error ? err.message : 'Unable to generate high-resolution PNG.'
      );
    } finally {
      setIsExporting(false);
    }
  }, [
    isExporting,
    dataset,
    edition,
    aspect,
    resolvedTitle,
    resolvedSubtitle,
    units,
    isPro,
    showRouteGlow,
    showStopMarkers,
    showGridCoordinates,
    targetDims.tierLabel,
    onNotify,
  ]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-5 bg-black/75 backdrop-blur-md"
      onClick={isExporting ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-label="4K Cartographic Print Studio"
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-2xl instrument-surface-strong overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Frame className="w-4 h-4 shrink-0" style={{ color: accent.primary }} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-white truncate">
                  Cartographic Print Studio
                </h2>
                <span className="px-1.5 py-0.5 rounded bg-white/[0.08] font-mono text-[10px] font-semibold text-cyan-200">
                  {targetDims.width}×{targetDims.height} {targetDims.tierLabel}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                Museum-grade generative city prints · {formatDistance(dataset.totalDistanceM, units)} ·{' '}
                {dataset.journeyCount} {dataset.journeyCount === 1 ? 'day' : 'days'}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.08] disabled:opacity-40"
            aria-label="Close Print Studio"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto obsidian-scroll p-3.5 sm:p-4 grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-4">
          {/* Left: Live Museum Poster Preview */}
          <div className="relative rounded-xl border border-white/[0.08] bg-[#060910] p-4 flex flex-col items-center justify-center min-h-[340px]">
            <div className="relative max-w-full max-h-[64vh] shadow-[0_24px_64px_rgba(0,0,0,0.75)] rounded overflow-hidden">
              <canvas
                ref={previewCanvasRef}
                className="max-w-full max-h-[60vh] w-auto h-auto block"
              />
              {(isLoadingScope || isRenderingPreview) && (
                <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px] flex items-center justify-center gap-2 text-xs text-white">
                  <Loader2 className="w-4 h-4 animate-spin" style={{ color: accent.primary }} />
                  <span>
                    {isLoadingScope ? 'Gathering trajectories...' : 'Compositing print...'}
                  </span>
                </div>
              )}
            </div>

            {metrics && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-[11px] font-mono text-slate-400">
                <span>
                  {metrics.bounds.centerLat.toFixed(3)}°N, {metrics.bounds.centerLng.toFixed(3)}°E
                </span>
                <span>·</span>
                <span>{metrics.renderedSegments.toLocaleString()} strokes</span>
                <span>·</span>
                <span>Peak corridor {metrics.maxCorridorFrequency}×</span>
              </div>
            )}
          </div>

          {/* Right: Museum Edition, Layout, Typography & Export Controls */}
          <div className="space-y-3.5 min-w-0">
            {/* Scope Selector */}
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Archive Scope
              </div>
              <div className="grid grid-cols-4 gap-1">
                {(
                  [
                    { id: 'DAY', label: 'Day' },
                    { id: 'MONTH', label: 'Month' },
                    { id: 'YEAR', label: 'Year' },
                    { id: 'ALL_TIME', label: 'All' },
                  ] as const
                ).map((item) => {
                  const active = scope === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setScope(item.id)}
                      className="py-1.5 rounded-lg text-xs font-semibold border transition-all"
                      style={
                        active
                          ? {
                              backgroundColor: accent.softBg,
                              borderColor: accent.border,
                              color: accent.text,
                            }
                          : {
                              backgroundColor: 'rgba(255,255,255,0.03)',
                              borderColor: 'rgba(255,255,255,0.08)',
                              color: '#94a3b8',
                            }
                      }
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              {scope === 'YEAR' && availableYears.length > 0 && (
                <select
                  aria-label="Select year"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/[0.1] text-xs font-mono text-slate-200"
                >
                  {availableYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              )}

              {scope === 'MONTH' && availableMonths.length > 0 && (
                <select
                  aria-label="Select month"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/[0.1] text-xs font-mono text-slate-200"
                >
                  {availableMonths.map((ym) => (
                    <option key={ym} value={ym}>
                      {ym}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* 4 Museum Editions */}
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Museum Print Edition
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {POSTER_EDITION_LIST.map((ed) => {
                  const active = edition === ed.id;
                  return (
                    <button
                      key={ed.id}
                      type="button"
                      onClick={() => setEdition(ed.id)}
                      className="p-2 rounded-lg text-left border transition-all space-y-1"
                      style={
                        active
                          ? {
                              backgroundColor: accent.softBg,
                              borderColor: accent.border,
                            }
                          : {
                              backgroundColor: 'rgba(255,255,255,0.025)',
                              borderColor: 'rgba(255,255,255,0.08)',
                            }
                      }
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="w-4 h-4 rounded border border-white/25 shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: ed.paperBg }}
                        >
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: ed.accentColor }}
                          />
                        </span>
                        <span className="text-[11px] font-semibold text-slate-100 truncate">
                          {ed.name}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4 Aspect Ratios */}
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Layout Aspect
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {ASPECT_LIST.map((id) => {
                  const spec = POSTER_ASPECTS[id];
                  const active = aspect === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setAspect(id)}
                      className="px-2.5 py-1.5 rounded-lg text-left border transition-all"
                      style={
                        active
                          ? {
                              backgroundColor: accent.softBg,
                              borderColor: accent.border,
                              color: accent.text,
                            }
                          : {
                              backgroundColor: 'rgba(255,255,255,0.025)',
                              borderColor: 'rgba(255,255,255,0.08)',
                              color: '#cbd5e1',
                            }
                      }
                    >
                      <div className="text-xs font-semibold">{spec.label}</div>
                      <div className="text-[10px] text-slate-400">{spec.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Editable Title & Subtitle */}
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Engraved Typography
              </div>
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder={defaults.title}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/[0.1] text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-white/25"
              />
              <input
                type="text"
                value={customSubtitle}
                onChange={(e) => setCustomSubtitle(e.target.value)}
                placeholder={defaults.subtitle}
                className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/[0.1] text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-white/25"
              />
            </div>

            {/* Visual Layer Toggles */}
            <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.07] grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setShowRouteGlow((v) => !v)}
                className="px-2 py-1.5 rounded-lg text-[11px] font-medium border flex flex-col items-center gap-1 transition-all"
                style={
                  showRouteGlow
                    ? {
                        backgroundColor: accent.softBg,
                        borderColor: accent.border,
                        color: accent.text,
                      }
                    : {
                        backgroundColor: 'rgba(255,255,255,0.025)',
                        borderColor: 'rgba(255,255,255,0.08)',
                        color: '#94a3b8',
                      }
                }
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Glow</span>
              </button>
              <button
                type="button"
                onClick={() => setShowStopMarkers((v) => !v)}
                className="px-2 py-1.5 rounded-lg text-[11px] font-medium border flex flex-col items-center gap-1 transition-all"
                style={
                  showStopMarkers
                    ? {
                        backgroundColor: accent.softBg,
                        borderColor: accent.border,
                        color: accent.text,
                      }
                    : {
                        backgroundColor: 'rgba(255,255,255,0.025)',
                        borderColor: 'rgba(255,255,255,0.08)',
                        color: '#94a3b8',
                      }
                }
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Stops</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGridCoordinates((v) => !v)}
                className="px-2 py-1.5 rounded-lg text-[11px] font-medium border flex flex-col items-center gap-1 transition-all"
                style={
                  showGridCoordinates
                    ? {
                        backgroundColor: accent.softBg,
                        borderColor: accent.border,
                        color: accent.text,
                      }
                    : {
                        backgroundColor: 'rgba(255,255,255,0.025)',
                        borderColor: 'rgba(255,255,255,0.08)',
                        color: '#94a3b8',
                      }
                }
              >
                <Grid className="w-3.5 h-3.5" />
                <span>Grid</span>
              </button>
            </div>

            {/* Export / Pro 4K Action */}
            <div className="space-y-2">
              {!isPro && (
                <button
                  type="button"
                  onClick={() => onOpenPaywall('print_studio_4k')}
                  className="w-full px-3 py-1.5 rounded-lg border border-amber-400/35 bg-amber-500/10 text-amber-200 text-[11px] font-medium flex items-center justify-center gap-1.5 hover:bg-amber-500/20"
                >
                  <Crown className="w-3.5 h-3.5" />
                  <span>Unlock 4K Archival Prints (2880×3840)</span>
                </button>
              )}

              <button
                type="button"
                disabled={isExporting || isLoadingScope || dataset.routes.length === 0}
                onClick={() => void handleExportPoster()}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold active:scale-[0.98] transition-all disabled:opacity-45"
                style={{
                  backgroundColor: accent.buttonBg,
                  color: accent.buttonText,
                }}
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Rendering {targetDims.tierLabel} PNG...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    <span>
                      Save / Share {targetDims.tierLabel} PNG ({targetDims.width}×{targetDims.height})
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
