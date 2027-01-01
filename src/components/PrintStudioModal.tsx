import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Frame,
  Grid,
  Loader2,
  MapPin,
  Sparkles,
} from 'lucide-react';
import type {
  AccentThemeId,
  TimelineSummaryIndex,
  TimelineViewMode,
  Trip,
  UnitSystem,
} from '../types/timeline';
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
import { ICON_STROKE_WIDTH } from '../theme/designTokens';
import { triggerCrownTick } from '../utils/haptics';
import { playUiFeedback } from '../utils/soundEngine';
import { AspectRatioIcon, PrintEditionArt } from './hub/VisualArtwork';
import { ModalHeader, SectionHeading, SegmentedControl } from './ui/SurfacePrimitives';

interface PrintStudioModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTrip: Trip | null;
  index: TimelineSummaryIndex | null;
  units: UnitSystem;
  accentTheme: AccentThemeId;
  getTrip: (tripId: string, viewMode: TimelineViewMode) => Promise<Trip | null>;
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
  getTrip,
  onNotify,
}: PrintStudioModalProps) {
  void accentTheme;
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
    () => computeSafePosterDimensions(aspect, true),
    [aspect]
  );

  // Load trips matching selected scope
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const loadScope = async () => {
      if (scope === 'DAY') {
        setScopeTrips(activeTrip ? [activeTrip] : []);
        setIsLoadingScope(false);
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
        setIsLoadingScope(false);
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
          isPro: true,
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
        isPro: true,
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
    showRouteGlow,
    showStopMarkers,
    showGridCoordinates,
    targetDims.tierLabel,
    onNotify,
  ]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-5 bg-black/75 animate-scrim-in"
      onClick={isExporting ? undefined : onClose}
      role="dialog"
      aria-modal="true"
      aria-label="4K Cartographic Print Studio"
    >
      <div
        className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-[20px] obsidian-sheet overflow-hidden animate-sheet-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <ModalHeader
          title="Print Studio"
          subtitle={`${formatDistance(dataset.totalDistanceM, units)} · ${dataset.journeyCount} ${
            dataset.journeyCount === 1 ? 'day' : 'days'
          }`}
          icon={<Frame className="w-4 h-4 text-[#8B92A0]" strokeWidth={ICON_STROKE_WIDTH} />}
          onClose={() => {
            if (!isExporting) onClose();
          }}
          closeLabel="Close Print Studio"
          rightSlot={
            <span className="px-2 py-0.5 rounded-[7px] bg-[#181B20] border border-white/[0.08] font-mono text-[10px] font-semibold tabular-nums text-[#D1D5DB]">
              {targetDims.width}×{targetDims.height} {targetDims.tierLabel}
            </span>
          }
        />

        {/* Body */}
        <div className="flex-1 overflow-y-auto obsidian-scroll p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4">
          {/* Left: Live Museum Poster Preview */}
          <div className="relative rounded-[16px] border border-white/[0.08] bg-[#090A0C] p-4 flex flex-col items-center justify-center min-h-[340px]">
            <div className="relative max-w-full max-h-[60vh] shadow-[0_24px_64px_rgba(0,0,0,0.75)] rounded-[4px] overflow-hidden">
              <canvas
                ref={previewCanvasRef}
                className="max-w-full max-h-[56vh] w-auto h-auto block"
              />
              {(isLoadingScope || isRenderingPreview) && (
                <div className="absolute inset-0 bg-[#090A0C]/75 flex items-center justify-center gap-2 text-xs text-[#F4F5F7]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" strokeWidth={ICON_STROKE_WIDTH} />
                  <span>
                    {isLoadingScope ? 'Gathering trajectories...' : 'Compositing print...'}
                  </span>
                </div>
              )}
            </div>

            {metrics && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-[11px] font-mono tabular-nums text-[#8B92A0]">
                <span>
                  {Math.abs(metrics.bounds.centerLat).toFixed(3)}°
                  {metrics.bounds.centerLat >= 0 ? 'N' : 'S'},{' '}
                  {Math.abs(metrics.bounds.centerLng).toFixed(3)}°
                  {metrics.bounds.centerLng >= 0 ? 'E' : 'W'}
                </span>
                <span>·</span>
                <span>{metrics.renderedSegments.toLocaleString()} strokes</span>
                <span>·</span>
                <span>Peak corridor {metrics.maxCorridorFrequency}×</span>
              </div>
            )}
          </div>

          {/* Right: Museum Edition, Layout, Typography & Layer Controls */}
          <div className="space-y-4 min-w-0">
            {/* Scope Selector — Unified SegmentedControl */}
            <div className="pb-4 border-b border-white/[0.07] space-y-2">
              <SectionHeading title="Archive scope" />
              <SegmentedControl<PosterScopeId>
                fullWidth
                size="sm"
                value={scope}
                onChange={setScope}
                ariaLabel="Poster archive scope"
                options={[
                  { id: 'DAY', label: 'Day' },
                  { id: 'MONTH', label: 'Month' },
                  { id: 'YEAR', label: 'Year' },
                  { id: 'ALL_TIME', label: 'All' },
                ]}
              />

              {scope === 'YEAR' && availableYears.length > 0 && (
                <select
                  aria-label="Select year"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-[10px] bg-[#171A20] border border-white/[0.08] text-xs font-mono text-[#F4F5F7] focus:outline-none focus:border-[#38BDF8]"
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
                  className="w-full min-h-[44px] px-3 py-2 rounded-[10px] bg-[#171A20] border border-white/[0.08] text-xs font-mono text-[#F4F5F7] focus:outline-none focus:border-[#38BDF8]"
                >
                  {availableMonths.map((ym) => (
                    <option key={ym} value={ym}>
                      {ym}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* 4 Museum Editions — Miniature Framed Poster Cards using PrintEditionArt */}
            <div className="pb-4 border-b border-white/[0.07] space-y-2.5">
              <SectionHeading title="Print edition" />
              <div className="grid grid-cols-2 gap-2.5">
                {POSTER_EDITION_LIST.map((ed) => {
                  const active = edition === ed.id;
                  return (
                    <button
                      key={ed.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerCrownTick(0.45);
                        setEdition(ed.id);
                      }}
                      className={`rounded-[14px] overflow-hidden text-left border transition-all duration-150 active:scale-[0.98] flex flex-col ${
                        active
                          ? 'bg-[#20242C] border-[#F4F5F7] ring-1 ring-[#F4F5F7]/25'
                          : 'bg-[#171A20] border-white/[0.08] hover:border-white/[0.16] hover:bg-[#1C2028]'
                      }`}
                    >
                      <div className="relative aspect-[5/4] w-full bg-[#0D0F14] border-b border-white/[0.06] overflow-hidden">
                        <PrintEditionArt edition={ed.id} />
                        {active && (
                          <span
                            className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#38BDF8]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="px-2.5 py-2">
                        <div className="text-[12px] font-semibold text-[#F4F5F7] truncate">
                          {ed.name}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4 Aspect Ratios — Proportional AspectRatioIcon Silhouettes */}
            <div className="pb-4 border-b border-white/[0.07] space-y-2.5">
              <SectionHeading title="Layout aspect" />
              <div className="grid grid-cols-2 gap-2">
                {ASPECT_LIST.map((id) => {
                  const spec = POSTER_ASPECTS[id];
                  const active = aspect === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        triggerCrownTick(0.4);
                        setAspect(id);
                      }}
                      className={`min-h-[48px] px-3 py-2 rounded-[12px] text-left border transition-all active:scale-[0.98] flex items-center gap-2.5 ${
                        active
                          ? 'bg-[#20242C] border-[#38BDF8] text-[#F4F5F7]'
                          : 'bg-[#171A20] border-white/[0.08] text-[#D1D5DB] hover:border-white/[0.16]'
                      }`}
                    >
                      <AspectRatioIcon
                        aspect={id}
                        className={`w-5 h-5 shrink-0 ${
                          active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-[12px] font-semibold truncate">{spec.label}</div>
                        <div className="text-[10.5px] text-[#8B92A0] truncate">{spec.sub}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Editable Title & Subtitle — Open Hairline Section */}
            <div className="pb-4 border-b border-white/[0.07] space-y-2">
              <SectionHeading title="Poster typography" />
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder={defaults.title}
                className="w-full min-h-[44px] px-3 py-2 rounded-[10px] bg-[#171A20] border border-white/[0.08] text-xs font-mono text-[#F4F5F7] placeholder:text-[#6B7280] focus:outline-none focus:border-[#38BDF8]"
              />
              <input
                type="text"
                value={customSubtitle}
                onChange={(e) => setCustomSubtitle(e.target.value)}
                placeholder={defaults.subtitle}
                className="w-full min-h-[44px] px-3 py-2 rounded-[10px] bg-[#171A20] border border-white/[0.08] text-xs text-[#D1D5DB] placeholder:text-[#6B7280] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            {/* Visual Layer Toggles */}
            <div className="space-y-2">
              <SectionHeading title="Cartographic layers" />
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'glow', label: 'Glow', active: showRouteGlow, onToggle: () => setShowRouteGlow((v) => !v), icon: Sparkles },
                    { id: 'stops', label: 'Stops', active: showStopMarkers, onToggle: () => setShowStopMarkers((v) => !v), icon: MapPin },
                    { id: 'grid', label: 'Grid', active: showGridCoordinates, onToggle: () => setShowGridCoordinates((v) => !v), icon: Grid },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={item.active}
                      onClick={() => {
                        triggerCrownTick(0.4);
                        item.onToggle();
                      }}
                      className={`min-h-[48px] px-2 py-2 rounded-[12px] text-[11.5px] font-medium border flex flex-col items-center justify-center gap-1 transition-all active:scale-[0.97] ${
                        item.active
                          ? 'bg-[#20242C] border-[#38BDF8]/60 text-[#F4F5F7]'
                          : 'bg-[#171A20] border-white/[0.08] text-[#8B92A0] hover:text-[#F4F5F7]'
                      }`}
                    >
                      <Icon
                        className={`w-3.5 h-3.5 ${
                          item.active ? 'text-[#38BDF8]' : 'text-[#8B92A0]'
                        }`}
                        strokeWidth={ICON_STROKE_WIDTH}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Thumb-Reachable Pinned Bottom Export Bar */}
        <div
          className="shrink-0 px-4 sm:px-5 pt-3 border-t border-white/[0.08] bg-[#111317] flex items-center justify-between gap-3"
          style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}
        >
          <div className="hidden sm:block text-[11.5px] font-mono tabular-nums text-[#8B92A0]">
            {targetDims.width}×{targetDims.height} · {targetDims.tierLabel} PNG
          </div>
          <button
            type="button"
            disabled={isExporting || isLoadingScope || dataset.routes.length === 0}
            onClick={() => void handleExportPoster()}
            className="w-full sm:w-auto sm:min-w-[260px] min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-[12px] btn-primary-alabaster text-[13.5px] font-semibold active:scale-[0.98] transition-all disabled:opacity-45"
          >
            {isExporting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={ICON_STROKE_WIDTH} />
                <span>Rendering {targetDims.tierLabel} PNG...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" strokeWidth={ICON_STROKE_WIDTH} />
                <span>
                  Save / Share {targetDims.tierLabel} PNG ({targetDims.width}×{targetDims.height})
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
