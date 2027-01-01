import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Clock,
  Download,
  Loader2,
  Play,
  RotateCcw,
  Waypoints,
  X,
} from 'lucide-react';
import type {
  MetroCorridor,
  MetroCustomPlacesInput,
  MetroDensity,
  MetroStation,
  MetroThemeId,
  MetroTimeframe,
  PersonalMetroMapResult,
  PlaceCategoryId,
  UnitSystem,
} from '../types/timeline';
import { clamp } from '../utils/geo';
import { formatDistance } from '../utils/format';
import { exportMetroMapPosterPng } from '../utils/metroPosterExporter';
import { playUiFeedback } from '../utils/soundEngine';
import {
  DAY_OF_WEEK_LABELS,
  formatCompactMinutes,
  METRO_MODE_LABELS,
  METRO_MODE_PALETTES,
} from '../workers/metroMapBuilder';

type MetroTabId = 'schematic' | 'rhythm';

type MetroSelection =
  | { kind: 'station'; id: string }
  | { kind: 'corridor'; id: string }
  | null;

interface MetroMapModalProps {
  isOpen: boolean;
  onClose: () => void;
  units: UnitSystem;
  customPlaces: MetroCustomPlacesInput;
  datasetVersion: number;
  getMetroMap: (
    timeframe: MetroTimeframe,
    density: MetroDensity,
    customPlaces?: MetroCustomPlacesInput
  ) => Promise<PersonalMetroMapResult | null>;
  onSelectDay: (dayId: string) => void;
  onNotify: (
    kind: 'success' | 'info' | 'error',
    title: string,
    description?: string
  ) => void;
}

const MIN_SCALE = 0.85;
const MAX_SCALE = 3.2;

const CATEGORY_LABELS: Record<PlaceCategoryId, string> = {
  home: 'Home',
  work: 'Base',
  cafe: 'Social',
  transit: 'Transit',
  landmark: 'Hub',
};

function formatCompactDateKey(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return dateKey;
  }
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

function getHeatmapCellColor(intensity: number): string {
  if (!Number.isFinite(intensity) || intensity <= 0.01) {
    return '#14171D';
  }
  if (intensity < 0.22) return '#1B2D39';
  if (intensity < 0.45) return '#224C63';
  if (intensity < 0.7) return '#2D7DA3';
  if (intensity < 0.88) return '#38BDF8';
  return '#DCEEFF';
}

export function MetroMapModal({
  isOpen,
  onClose,
  units,
  customPlaces,
  datasetVersion,
  getMetroMap,
  onSelectDay,
  onNotify,
}: MetroMapModalProps) {
  const [activeTab, setActiveTab] = useState<MetroTabId>('schematic');
  const [timeframe, setTimeframe] = useState<MetroTimeframe>('all');
  const [density, setDensity] = useState<MetroDensity>('standard');
  const [theme, setTheme] = useState<MetroThemeId>('obsidian');
  const [metroMap, setMetroMap] = useState<PersonalMetroMapResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [selection, setSelection] = useState<MetroSelection>(null);
  const [isTransformed, setIsTransformed] = useState(false);

  // Zero-re-render GPU pan & pinch-zoom refs
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const transformLayerRef = useRef<HTMLDivElement | null>(null);
  const transformRef = useRef({ tx: 0, ty: 0, scale: 1 });
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef<{
    mode: 'none' | 'pan' | 'pinch';
    startTx: number;
    startTy: number;
    startScale: number;
    startX: number;
    startY: number;
    startPinchDist: number;
    startMidX: number;
    startMidY: number;
    moved: boolean;
  }>({
    mode: 'none',
    startTx: 0,
    startTy: 0,
    startScale: 1,
    startX: 0,
    startY: 0,
    startPinchDist: 0,
    startMidX: 0,
    startMidY: 0,
    moved: false,
  });
  const lastTapRef = useRef<{ time: number; x: number; y: number }>({
    time: 0,
    x: 0,
    y: 0,
  });
  const suppressNextClickRef = useRef(false);
  const fetchSeqRef = useRef(0);

  const applyTransformToDom = useCallback(() => {
    const node = transformLayerRef.current;
    if (!node) return;
    const { tx, ty, scale } = transformRef.current;
    node.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(
      2
    )}px, 0) scale(${scale.toFixed(4)})`;
  }, []);

  const syncTransformedFlag = useCallback(() => {
    const { tx, ty, scale } = transformRef.current;
    const changed =
      Math.abs(scale - 1) > 0.03 || Math.abs(tx) > 8 || Math.abs(ty) > 8;
    setIsTransformed(changed);
  }, []);

  const handleResetView = useCallback(() => {
    transformRef.current = { tx: 0, ty: 0, scale: 1 };
    applyTransformToDom();
    setIsTransformed(false);
  }, [applyTransformToDom]);

  // Escape key dismissal
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selection) {
          setSelection(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, selection, onClose]);

  // Lazily build/fetch memoized Metro Map ONLY when modal is open
  useEffect(() => {
    if (!isOpen) return;
    const seq = ++fetchSeqRef.current;
    setIsLoading(true);
    let cancelled = false;

    void getMetroMap(timeframe, density, customPlaces)
      .then((res) => {
        if (cancelled || seq !== fetchSeqRef.current) return;
        setMetroMap(res);
        setSelection(null);
      })
      .catch(() => {
        if (cancelled || seq !== fetchSeqRef.current) return;
        setMetroMap(null);
      })
      .finally(() => {
        if (!cancelled && seq === fetchSeqRef.current) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, timeframe, density, customPlaces, datasetVersion, getMetroMap]);

  // Reset pan/zoom cleanly when timeframe or density changes
  useEffect(() => {
    if (!isOpen) return;
    handleResetView();
  }, [isOpen, timeframe, density, handleResetView]);

  // Re-apply DOM transform if switching back to schematic tab
  useEffect(() => {
    if (isOpen && activeTab === 'schematic') {
      applyTransformToDom();
    }
  }, [isOpen, activeTab, applyTransformToDom]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const el = viewportRef.current;
      if (!el) return;

      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const active = Array.from(pointersRef.current.values());
      const cur = transformRef.current;

      if (active.length === 1) {
        gestureRef.current = {
          mode: 'pan',
          startTx: cur.tx,
          startTy: cur.ty,
          startScale: cur.scale,
          startX: active[0].x,
          startY: active[0].y,
          startPinchDist: 0,
          startMidX: active[0].x,
          startMidY: active[0].y,
          moved: false,
        };
      } else if (active.length >= 2) {
        const p0 = active[0];
        const p1 = active[1];
        const dist = Math.max(12, Math.hypot(p1.x - p0.x, p1.y - p0.y));
        const midX = (p0.x + p1.x) * 0.5;
        const midY = (p0.y + p1.y) * 0.5;
        gestureRef.current = {
          mode: 'pinch',
          startTx: cur.tx,
          startTy: cur.ty,
          startScale: cur.scale,
          startX: midX,
          startY: midY,
          startPinchDist: dist,
          startMidX: midX,
          startMidY: midY,
          moved: true,
        };
      }
    },
    []
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!pointersRef.current.has(e.pointerId)) return;
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const el = viewportRef.current;
      if (!el) return;

      const active = Array.from(pointersRef.current.values());
      const g = gestureRef.current;

      if (active.length >= 2 && g.mode === 'pinch') {
        const p0 = active[0];
        const p1 = active[1];
        const dist = Math.max(12, Math.hypot(p1.x - p0.x, p1.y - p0.y));
        const midX = (p0.x + p1.x) * 0.5;
        const midY = (p0.y + p1.y) * 0.5;

        const nextScale = clamp(
          g.startScale * (dist / g.startPinchDist),
          MIN_SCALE,
          MAX_SCALE
        );
        const rect = el.getBoundingClientRect();
        const centerX = rect.left + rect.width * 0.5;
        const centerY = rect.top + rect.height * 0.5;

        const ratio = nextScale / g.startScale;
        const anchorX = g.startMidX - centerX;
        const anchorY = g.startMidY - centerY;
        const nextTx =
          anchorX - (anchorX - g.startTx) * ratio + (midX - g.startMidX);
        const nextTy =
          anchorY - (anchorY - g.startTy) * ratio + (midY - g.startMidY);

        transformRef.current = { tx: nextTx, ty: nextTy, scale: nextScale };
        applyTransformToDom();
        return;
      }

      if (active.length === 1 && g.mode === 'pan') {
        const dx = active[0].x - g.startX;
        const dy = active[0].y - g.startY;
        if (!g.moved && Math.hypot(dx, dy) > 7) {
          g.moved = true;
          try {
            el.setPointerCapture(e.pointerId);
          } catch {
            // Pointer capture optional
          }
        }
        if (g.moved) {
          transformRef.current = {
            tx: g.startTx + dx,
            ty: g.startTy + dy,
            scale: g.startScale,
          };
          applyTransformToDom();
        }
      }
    },
    [applyTransformToDom]
  );

  const handlePointerUpOrCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const wasMoved = gestureRef.current.moved;
      const wasSingleTouch = pointersRef.current.size === 1;
      pointersRef.current.delete(e.pointerId);

      const el = viewportRef.current;
      if (el && el.hasPointerCapture?.(e.pointerId)) {
        try {
          el.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }

      if (pointersRef.current.size === 1) {
        // Transition seamlessly from pinch back to 1-finger pan
        const remaining = Array.from(pointersRef.current.values())[0];
        const cur = transformRef.current;
        gestureRef.current = {
          mode: 'pan',
          startTx: cur.tx,
          startTy: cur.ty,
          startScale: cur.scale,
          startX: remaining.x,
          startY: remaining.y,
          startPinchDist: 0,
          startMidX: remaining.x,
          startMidY: remaining.y,
          moved: true,
        };
        return;
      }

      if (pointersRef.current.size === 0) {
        if (wasMoved) {
          suppressNextClickRef.current = true;
          window.setTimeout(() => {
            suppressNextClickRef.current = false;
          }, 40);
          syncTransformedFlag();
        } else if (wasSingleTouch && e.type === 'pointerup') {
          // Check double-tap zoom on open canvas
          const now = Date.now();
          const prev = lastTapRef.current;
          const isDoubleTap =
            now - prev.time < 300 &&
            Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 34;

          if (isDoubleTap && el) {
            lastTapRef.current = { time: 0, x: 0, y: 0 };
            const cur = transformRef.current;
            if (cur.scale > 1.25) {
              transformRef.current = { tx: 0, ty: 0, scale: 1 };
            } else {
              const targetScale = 1.85;
              const rect = el.getBoundingClientRect();
              const anchorX = e.clientX - (rect.left + rect.width * 0.5);
              const anchorY = e.clientY - (rect.top + rect.height * 0.5);
              const ratio = targetScale / cur.scale;
              transformRef.current = {
                tx: anchorX - (anchorX - cur.tx) * ratio,
                ty: anchorY - (anchorY - cur.ty) * ratio,
                scale: targetScale,
              };
            }
            applyTransformToDom();
            syncTransformedFlag();
            suppressNextClickRef.current = true;
            window.setTimeout(() => {
              suppressNextClickRef.current = false;
            }, 40);
          } else {
            lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
          }
        }
        gestureRef.current.mode = 'none';
        gestureRef.current.moved = false;
      }
    },
    [applyTransformToDom, syncTransformedFlag]
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = viewportRef.current;
      if (!el) return;
      const cur = transformRef.current;
      const zoomFactor = e.deltaY < 0 ? 1.14 : 0.88;
      const nextScale = clamp(cur.scale * zoomFactor, MIN_SCALE, MAX_SCALE);
      if (Math.abs(nextScale - cur.scale) < 1e-4) return;

      const rect = el.getBoundingClientRect();
      const anchorX = e.clientX - (rect.left + rect.width * 0.5);
      const anchorY = e.clientY - (rect.top + rect.height * 0.5);
      const ratio = nextScale / cur.scale;

      transformRef.current = {
        tx: anchorX - (anchorX - cur.tx) * ratio,
        ty: anchorY - (anchorY - cur.ty) * ratio,
        scale: nextScale,
      };
      applyTransformToDom();
      syncTransformedFlag();
    },
    [applyTransformToDom, syncTransformedFlag]
  );

  const handleExportPng = useCallback(async () => {
    if (!metroMap || isExporting) return;
    setIsExporting(true);
    playUiFeedback('tap');
    try {
      const outcome = await exportMetroMapPosterPng(metroMap, theme);
      if (outcome === 'shared') {
        onNotify(
          'success',
          'Transit diagram shared',
          '2400×1800 PNG saved and handed to system share.'
        );
      } else if (outcome === 'filesystem' || outcome === 'downloaded') {
        onNotify(
          'success',
          'Transit diagram exported',
          '2400×1800 PNG saved to your device.'
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Could not render transit PNG.';
      onNotify('error', 'Export failed', msg);
    } finally {
      setIsExporting(false);
    }
  }, [metroMap, isExporting, theme, onNotify]);

  const selectedStation: MetroStation | null = useMemo(() => {
    if (!metroMap || selection?.kind !== 'station') return null;
    return metroMap.stations.find((s) => s.id === selection.id) ?? null;
  }, [metroMap, selection]);

  const selectedCorridor: MetroCorridor | null = useMemo(() => {
    if (!metroMap || selection?.kind !== 'corridor') return null;
    return metroMap.corridors.find((c) => c.id === selection.id) ?? null;
  }, [metroMap, selection]);

  // Connected station & corridor IDs for gentle 0.20 dimming of unrelated elements
  const highlightSets = useMemo(() => {
    if (!metroMap || !selection) return null;
    const stationIds = new Set<string>();
    const corridorIds = new Set<string>();

    if (selection.kind === 'station') {
      stationIds.add(selection.id);
      for (const cor of metroMap.corridors) {
        if (cor.fromId === selection.id || cor.toId === selection.id) {
          corridorIds.add(cor.id);
          stationIds.add(cor.fromId);
          stationIds.add(cor.toId);
        }
      }
    } else if (selection.kind === 'corridor') {
      corridorIds.add(selection.id);
      const cor = metroMap.corridors.find((c) => c.id === selection.id);
      if (cor) {
        stationIds.add(cor.fromId);
        stationIds.add(cor.toId);
      }
    }
    return { stationIds, corridorIds };
  }, [metroMap, selection]);

  if (!isOpen) return null;

  const isPaper = theme === 'paper';
  const palette = METRO_MODE_PALETTES[theme];
  const availableYears = metroMap?.availableYears ?? [];

  const handleSelectStationTap = (stationId: string) => {
    if (suppressNextClickRef.current) return;
    playUiFeedback('tap');
    setSelection((prev) =>
      prev?.kind === 'station' && prev.id === stationId
        ? null
        : { kind: 'station', id: stationId }
    );
  };

  const handleSelectCorridorTap = (corridorId: string) => {
    if (suppressNextClickRef.current) return;
    playUiFeedback('tap');
    setSelection((prev) =>
      prev?.kind === 'corridor' && prev.id === corridorId
        ? null
        : { kind: 'corridor', id: corridorId }
    );
  };

  const handleBackgroundClick = () => {
    if (suppressNextClickRef.current) return;
    if (selection) setSelection(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#090A0C] text-[#F4F5F7] animate-scrim-in"
      role="dialog"
      aria-modal="true"
      aria-label="Personal Metro Map and Weekly Spatial Rhythm"
    >
      {/* Top Header Bar */}
      <header className="shrink-0 safe-top-hud bg-[#111317] border-b border-white/[0.08] px-3.5 sm:px-5 pb-3 pt-2.5 flex items-center justify-between gap-2.5">
        {/* Left: Segmented Schematic | Rhythm Pill */}
        <div
          className="inline-flex items-center p-0.5 rounded-[10px] bg-[#181B20] border border-white/[0.08] shrink-0"
          role="tablist"
          aria-label="Metro Map Studio Tabs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'schematic'}
            onClick={() => {
              playUiFeedback('tap');
              setActiveTab('schematic');
            }}
            className={`px-3 py-1.5 rounded-[8px] text-[12px] font-medium transition-colors ${
              activeTab === 'schematic'
                ? 'bg-[#F4F5F7] text-[#0B0C0E]'
                : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
            }`}
          >
            Schematic
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'rhythm'}
            onClick={() => {
              playUiFeedback('tap');
              setActiveTab('rhythm');
            }}
            className={`px-3 py-1.5 rounded-[8px] text-[12px] font-medium transition-colors ${
              activeTab === 'rhythm'
                ? 'bg-[#F4F5F7] text-[#0B0C0E]'
                : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
            }`}
          >
            Rhythm
          </button>
        </div>

        {/* Center/Right: Compact Timeframe Pills + Close */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
            <button
              type="button"
              onClick={() => {
                playUiFeedback('tap');
                setTimeframe('all');
              }}
              className={`px-2.5 py-1 rounded-[8px] text-[11px] font-mono tabular-nums whitespace-nowrap transition-colors border ${
                timeframe === 'all'
                  ? 'bg-[#F4F5F7] text-[#0B0C0E] border-transparent font-semibold'
                  : 'bg-[#181B20] text-[#9CA3AF] border-white/[0.08] hover:text-[#F4F5F7]'
              }`}
            >
              All
            </button>
            {availableYears.map((yr) => (
              <button
                key={yr}
                type="button"
                onClick={() => {
                  playUiFeedback('tap');
                  setTimeframe(yr);
                }}
                className={`px-2.5 py-1 rounded-[8px] text-[11px] font-mono tabular-nums whitespace-nowrap transition-colors border ${
                  timeframe === yr
                    ? 'bg-[#F4F5F7] text-[#0B0C0E] border-transparent font-semibold'
                    : 'bg-[#181B20] text-[#9CA3AF] border-white/[0.08] hover:text-[#F4F5F7]'
                }`}
              >
                {yr}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors shrink-0"
            aria-label="Close Life Metro Map"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'schematic' ? (
        <div
          className="relative flex-1 overflow-hidden select-none"
          style={{
            backgroundColor: isPaper ? '#F5F2EB' : '#0B0D11',
          }}
        >
          {/* Top-Left Subtle Mode Key Legend */}
          {metroMap && metroMap.activeModes.length > 0 && (
            <div
              className={`absolute top-3 left-3 z-20 pointer-events-none flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-1.5 rounded-[10px] border text-[11px] font-medium ${
                isPaper
                  ? 'bg-[#F5F2EB]/92 border-[#1C1917]/15 text-[#292524]'
                  : 'bg-[#111317]/90 border-white/[0.08] text-[#D1D5DB]'
              }`}
            >
              {metroMap.activeModes.map((mode) => (
                <span key={mode} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-3.5 h-[3px] rounded-full shrink-0"
                    style={{ backgroundColor: palette[mode] }}
                  />
                  <span>{METRO_MODE_LABELS[mode]}</span>
                </span>
              ))}
            </div>
          )}

          {/* Top-Right Compact Diagram Counter */}
          {metroMap && metroMap.stations.length > 0 && (
            <div
              className={`absolute top-3 right-3 z-20 pointer-events-none hidden sm:flex items-center gap-2 px-2.5 py-1.5 rounded-[10px] border text-[11px] font-mono tabular-nums ${
                isPaper
                  ? 'bg-[#F5F2EB]/92 border-[#1C1917]/15 text-[#57534E]'
                  : 'bg-[#111317]/90 border-white/[0.08] text-[#9CA3AF]'
              }`}
            >
              <span>{metroMap.stations.length} hubs</span>
              <span className="opacity-40">·</span>
              <span>{metroMap.corridors.length} links</span>
              <span className="opacity-40">·</span>
              <span>{metroMap.totalCorridorTrips} trips</span>
            </div>
          )}

          {/* Loading State */}
          {isLoading && !metroMap && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-[#9CA3AF]">
              <Loader2
                className="w-5 h-5 animate-spin text-[#F4F5F7]"
                strokeWidth={1.5}
              />
              <span className="text-[12px] font-mono">
                Drafting octilinear transit schematic...
              </span>
            </div>
          )}

          {/* Empty State */}
          {!isLoading && metroMap && metroMap.stations.length === 0 && (
            <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center gap-3">
              <div className="w-11 h-11 rounded-[12px] bg-[#181B20] border border-white/[0.08] flex items-center justify-center">
                <Waypoints
                  className="w-5 h-5 text-[#9CA3AF]"
                  strokeWidth={1.5}
                />
              </div>
              <div className="max-w-xs space-y-1">
                <p
                  className={`text-[14px] font-medium ${
                    isPaper ? 'text-[#111214]' : 'text-[#F4F5F7]'
                  }`}
                >
                  No recurring stations in this timeframe
                </p>
                <p
                  className={`text-[12px] ${
                    isPaper ? 'text-[#57534E]' : 'text-[#9CA3AF]'
                  }`}
                >
                  Record stationary stops across days to generate your personal
                  transit schematic.
                </p>
              </div>
              {timeframe !== 'all' && (
                <button
                  type="button"
                  onClick={() => setTimeframe('all')}
                  className="mt-1 px-3.5 py-2 rounded-[10px] btn-primary-alabaster text-[12px] font-semibold transition-colors"
                >
                  Show All Time
                </button>
              )}
            </div>
          )}

          {/* Interactive Pan & Pinch-Zoom SVG Surface */}
          {metroMap && metroMap.stations.length > 0 && (
            <div
              ref={viewportRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUpOrCancel}
              onPointerCancel={handlePointerUpOrCancel}
              onWheel={handleWheel}
              onClick={handleBackgroundClick}
              className="w-full h-full flex items-center justify-center cursor-grab active:cursor-grabbing"
              style={{ touchAction: 'none' }}
            >
              <div
                ref={transformLayerRef}
                className="w-full h-full flex items-center justify-center will-change-transform origin-center"
              >
                <svg
                  viewBox={`0 0 ${metroMap.viewBoxWidth} ${metroMap.viewBoxHeight}`}
                  className="w-full h-full max-w-[1160px] max-h-[820px]"
                  role="img"
                  aria-label="Personal octilinear transit map"
                >
                  {/* Concentric Zone 1 / Zone 2 Transit Rings */}
                  <g pointerEvents="none">
                    <circle
                      cx={metroMap.ringCenter[0]}
                      cy={metroMap.ringCenter[1]}
                      r={metroMap.zone1Radius}
                      fill="none"
                      stroke={isPaper ? '#2C2A26' : '#FFFFFF'}
                      strokeOpacity={isPaper ? 0.08 : 0.04}
                      strokeWidth={1.25}
                    />
                    <circle
                      cx={metroMap.ringCenter[0]}
                      cy={metroMap.ringCenter[1]}
                      r={metroMap.zone2Radius}
                      fill="none"
                      stroke={isPaper ? '#2C2A26' : '#FFFFFF'}
                      strokeOpacity={isPaper ? 0.07 : 0.04}
                      strokeWidth={1.25}
                      strokeDasharray="5 7"
                    />
                    <text
                      x={metroMap.ringCenter[0]}
                      y={metroMap.ringCenter[1] - metroMap.zone1Radius - 7}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      letterSpacing="1.6"
                      fill={isPaper ? '#78716C' : '#F4F5F7'}
                      fillOpacity={isPaper ? 0.55 : 0.16}
                    >
                      ZONE 1
                    </text>
                    <text
                      x={metroMap.ringCenter[0]}
                      y={metroMap.ringCenter[1] - metroMap.zone2Radius - 7}
                      textAnchor="middle"
                      fontSize="9.5"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                      letterSpacing="1.6"
                      fill={isPaper ? '#78716C' : '#F4F5F7'}
                      fillOpacity={isPaper ? 0.55 : 0.16}
                    >
                      ZONE 2
                    </text>
                  </g>

                  {/* Octilinear Corridor Tracks */}
                  <g>
                    {metroMap.corridors.map((corridor) => {
                      const isDimmed =
                        highlightSets !== null &&
                        !highlightSets.corridorIds.has(corridor.id);
                      const isSelected =
                        selection?.kind === 'corridor' &&
                        selection.id === corridor.id;
                      const isParallel = corridor.tracks.length > 1;
                      const baseWidth = isParallel ? 4.8 : 6.0;

                      return (
                        <g
                          key={corridor.id}
                          style={{
                            opacity: isDimmed ? 0.2 : 1,
                            transition: 'opacity 150ms ease',
                          }}
                        >
                          {corridor.tracks.map((track) => (
                            <g key={track.id}>
                              {/* Crisp visible track */}
                              <path
                                d={track.svgPath}
                                fill="none"
                                stroke={palette[track.mode]}
                                strokeWidth={
                                  isSelected ? baseWidth + 1.6 : baseWidth
                                }
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                pointerEvents="none"
                              />
                              {/* Generous thumb-friendly 18px invisible hit target */}
                              <path
                                d={track.svgPath}
                                fill="none"
                                stroke="transparent"
                                strokeWidth={18}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                className="cursor-pointer"
                                pointerEvents="stroke"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSelectCorridorTap(corridor.id);
                                }}
                              />
                            </g>
                          ))}
                        </g>
                      );
                    })}
                  </g>

                  {/* Station Roundels & Collision-Resolved Labels */}
                  <g>
                    {metroMap.stations.map((station) => {
                      const isDimmed =
                        highlightSets !== null &&
                        !highlightSets.stationIds.has(station.id);
                      const isSelected =
                        selection?.kind === 'station' &&
                        selection.id === station.id;
                      const alignRight =
                        station.labelAnchor === 'top-left' ||
                        station.labelAnchor === 'bottom-left';

                      const fillBg = isPaper ? '#F5F2EB' : '#0B0D11';
                      const inkColor = isPaper ? '#111214' : '#F4F5F7';

                      return (
                        <g
                          key={station.id}
                          style={{
                            opacity: isDimmed ? 0.2 : 1,
                            transition: 'opacity 150ms ease',
                          }}
                        >
                          {/* Crisp selection ring (no neon glow) */}
                          {isSelected && (
                            <circle
                              cx={station.x}
                              cy={station.y}
                              r={station.isInterchange ? 17.5 : 13.5}
                              fill="none"
                              stroke={inkColor}
                              strokeOpacity={0.45}
                              strokeWidth={1.5}
                              pointerEvents="none"
                            />
                          )}

                          {station.isInterchange ? (
                            <>
                              <circle
                                cx={station.x}
                                cy={station.y}
                                r={11.5}
                                fill={fillBg}
                                stroke={inkColor}
                                strokeWidth={3.4}
                                pointerEvents="none"
                              />
                              <circle
                                cx={station.x}
                                cy={station.y}
                                r={3.5}
                                fill={inkColor}
                                pointerEvents="none"
                              />
                            </>
                          ) : (
                            <circle
                              cx={station.x}
                              cy={station.y}
                              r={7.2}
                              fill={fillBg}
                              stroke={inkColor}
                              strokeWidth={2.8}
                              pointerEvents="none"
                            />
                          )}

                          {/* Station Name with Matte Background Halo */}
                          <text
                            x={station.labelX}
                            y={station.labelY}
                            textAnchor={alignRight ? 'end' : 'start'}
                            fontSize={station.isInterchange ? 13 : 12}
                            fontWeight={station.isInterchange ? 600 : 500}
                            fontFamily='-apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif'
                            fill={inkColor}
                            stroke={fillBg}
                            strokeWidth={4.2}
                            paintOrder="stroke"
                            strokeLinejoin="round"
                            pointerEvents="none"
                          >
                            {station.name}
                          </text>

                          {/* Generous r=22 thumb-friendly invisible tap target */}
                          <circle
                            cx={station.x}
                            cy={station.y}
                            r={22}
                            fill="transparent"
                            className="cursor-pointer"
                            pointerEvents="all"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectStationTap(station.id);
                            }}
                          />
                        </g>
                      );
                    })}
                  </g>
                </svg>
              </div>
            </div>
          )}

          {/* Bottom Floating Micro-Toolbar (hidden while bottom inspector card is open so zero overlap) */}
          {!selection && (
            <div className="absolute bottom-0 inset-x-0 z-20 px-3.5 pb-3.5 safe-bottom-dock pointer-events-none flex flex-wrap items-center justify-between gap-2">
              {/* Left: Theme & Density Micro-Pills */}
              <div className="flex items-center gap-2 pointer-events-auto">
                <div
                  className={`inline-flex items-center p-0.5 rounded-[10px] border ${
                    isPaper
                      ? 'bg-[#EAE5DA] border-[#1C1917]/15'
                      : 'bg-[#111317] border-white/[0.10]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      playUiFeedback('tap');
                      setTheme('obsidian');
                    }}
                    className={`px-2.5 py-1.5 rounded-[8px] text-[11px] font-medium transition-colors ${
                      theme === 'obsidian'
                        ? 'bg-[#F4F5F7] text-[#0B0C0E]'
                        : isPaper
                          ? 'text-[#57534E] hover:text-[#111214]'
                          : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
                    }`}
                  >
                    Obsidian
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playUiFeedback('tap');
                      setTheme('paper');
                    }}
                    className={`px-2.5 py-1.5 rounded-[8px] text-[11px] font-medium transition-colors ${
                      theme === 'paper'
                        ? 'bg-[#111214] text-[#F5F2EB]'
                        : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
                    }`}
                  >
                    Paper
                  </button>
                </div>

                <div
                  className={`inline-flex items-center p-0.5 rounded-[10px] border font-mono tabular-nums ${
                    isPaper
                      ? 'bg-[#EAE5DA] border-[#1C1917]/15'
                      : 'bg-[#111317] border-white/[0.10]'
                  }`}
                  title="Maximum stations displayed"
                >
                  <button
                    type="button"
                    onClick={() => {
                      playUiFeedback('tap');
                      setDensity('compact');
                    }}
                    className={`px-2.5 py-1.5 rounded-[8px] text-[11px] font-medium transition-colors ${
                      density === 'compact'
                        ? isPaper
                          ? 'bg-[#111214] text-[#F5F2EB]'
                          : 'bg-[#F4F5F7] text-[#0B0C0E]'
                        : isPaper
                          ? 'text-[#57534E] hover:text-[#111214]'
                          : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
                    }`}
                  >
                    10
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      playUiFeedback('tap');
                      setDensity('standard');
                    }}
                    className={`px-2.5 py-1.5 rounded-[8px] text-[11px] font-medium transition-colors ${
                      density === 'standard'
                        ? isPaper
                          ? 'bg-[#111214] text-[#F5F2EB]'
                          : 'bg-[#F4F5F7] text-[#0B0C0E]'
                        : isPaper
                          ? 'text-[#57534E] hover:text-[#111214]'
                          : 'text-[#9CA3AF] hover:text-[#F4F5F7]'
                    }`}
                  >
                    15
                  </button>
                </div>
              </div>

              {/* Right: Reset View (conditional) + Export PNG */}
              <div className="flex items-center gap-2 pointer-events-auto">
                {isTransformed && (
                  <button
                    type="button"
                    onClick={() => {
                      playUiFeedback('tap');
                      handleResetView();
                    }}
                    className={`px-3 py-1.5 rounded-[10px] border text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors ${
                      isPaper
                        ? 'bg-[#EAE5DA] border-[#1C1917]/15 text-[#111214] hover:bg-[#DFD9CC]'
                        : 'bg-[#111317] border-white/[0.10] text-[#D1D5DB] hover:bg-[#181B20]'
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Reset View</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={!metroMap || metroMap.stations.length === 0 || isExporting}
                  onClick={() => void handleExportPng()}
                  className={`px-3 py-1.5 rounded-[10px] text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 ${
                    isPaper
                      ? 'bg-[#111214] text-[#F5F2EB] hover:bg-[#292524]'
                      : 'btn-primary-alabaster'
                  }`}
                >
                  {isExporting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <Download className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                  <span>Export PNG</span>
                </button>
              </div>
            </div>
          )}

          {/* Station Inspector Bottom Card */}
          {selectedStation && (
            <div className="absolute bottom-0 inset-x-0 z-30 px-3.5 pb-3.5 safe-bottom-dock flex justify-center pointer-events-none">
              <div
                className="w-full max-w-lg rounded-[16px] obsidian-sheet p-4 space-y-3 pointer-events-auto animate-sheet-up"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-[15px] font-semibold text-[#F4F5F7] truncate">
                        {selectedStation.name}
                      </h3>
                      <span className="px-2 py-0.5 rounded-[6px] bg-[#181B20] border border-white/[0.08] text-[10px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                        {CATEGORY_LABELS[selectedStation.category]}
                      </span>
                      {selectedStation.isInterchange && (
                        <span className="px-2 py-0.5 rounded-[6px] bg-[#181B20] border border-white/[0.08] text-[10px] font-mono uppercase tracking-wider text-[#D1D5DB]">
                          Interchange
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[12px] font-mono tabular-nums text-[#9CA3AF]">
                      {selectedStation.visits}{' '}
                      {selectedStation.visits === 1 ? 'visit' : 'visits'} ·{' '}
                      {selectedStation.totalDwellHours.toFixed(1)} hrs total · Peak{' '}
                      {String(selectedStation.peakHour).padStart(2, '0')}:00
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="w-7 h-7 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors shrink-0"
                    aria-label="Close station details"
                  >
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>

                {selectedStation.recentDays.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[#6B7280]">
                      Recent days visiting this hub
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                      {selectedStation.recentDays.map((day) => (
                        <button
                          key={day.dayId}
                          type="button"
                          onClick={() => {
                            playUiFeedback('tap');
                            onSelectDay(day.dayId);
                          }}
                          className="shrink-0 px-3 py-2 rounded-[10px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] text-left transition-colors flex items-center gap-2"
                        >
                          <span className="text-[12px] font-medium text-[#F4F5F7] tabular-nums whitespace-nowrap">
                            {formatCompactDateKey(day.dateKey)}
                          </span>
                          <span className="text-[#6B7280]">·</span>
                          <span className="text-[11px] font-mono text-[#9CA3AF] tabular-nums whitespace-nowrap">
                            {formatDistance(day.distanceM, units)}
                          </span>
                          <ChevronRight
                            className="w-3.5 h-3.5 text-[#6B7280]"
                            strokeWidth={1.5}
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Corridor Inspector Bottom Card */}
          {selectedCorridor && (
            <div className="absolute bottom-0 inset-x-0 z-30 px-3.5 pb-3.5 safe-bottom-dock flex justify-center pointer-events-none">
              <div
                className="w-full max-w-lg rounded-[16px] obsidian-sheet p-4 space-y-3 pointer-events-auto animate-sheet-up"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-[#F4F5F7] leading-snug">
                      {selectedCorridor.fromName} ↔ {selectedCorridor.toName}
                    </h3>
                    <p className="mt-0.5 text-[12px] font-mono tabular-nums text-[#9CA3AF]">
                      {selectedCorridor.totalTrips}{' '}
                      {selectedCorridor.totalTrips === 1 ? 'trip' : 'trips'} · Best{' '}
                      {formatCompactMinutes(selectedCorridor.fastestDurationSec)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelection(null)}
                    className="w-7 h-7 rounded-[8px] flex items-center justify-center text-[#9CA3AF] hover:text-[#F4F5F7] hover:bg-[#21252C] transition-colors shrink-0"
                    aria-label="Close corridor details"
                  >
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>

                {/* Mode-by-mode breakdown rows */}
                <div className="divide-y divide-white/[0.08] border-y border-white/[0.08]">
                  {selectedCorridor.modeStats.slice(0, 4).map((m) => (
                    <div
                      key={m.mode}
                      className="py-2 flex items-center justify-between gap-2 text-[12px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{
                            backgroundColor:
                              METRO_MODE_PALETTES.obsidian[m.mode],
                          }}
                        />
                        <span className="font-medium text-[#F4F5F7]">
                          {m.label}
                        </span>
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-[#D1D5DB] whitespace-nowrap">
                        <span>{formatCompactMinutes(m.avgDurationSec)} avg</span>
                        <span className="text-[#6B7280] mx-1.5">·</span>
                        <span className="text-[#9CA3AF]">
                          {formatCompactMinutes(m.fastestDurationSec)} best
                        </span>
                        <span className="text-[#6B7280] mx-1.5">·</span>
                        <span className="text-[#9CA3AF]">{m.trips}×</span>
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    playUiFeedback('tap');
                    onSelectDay(selectedCorridor.fastestDayId);
                  }}
                  className="w-full py-2.5 px-4 rounded-[10px] btn-primary-alabaster text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
                  <span>Replay Fastest Trip</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Tab 2: Weekly Spatial Rhythm Editorial View */
        <div className="flex-1 overflow-y-auto obsidian-scroll bg-[#090A0C]">
          <div className="max-w-2xl mx-auto px-4 sm:px-6 py-6 space-y-8 safe-bottom-dock">
            {/* Section 1: Weekly Cadence Heatmap (7x24) */}
            <section className="space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                  <Clock className="w-3.5 h-3.5" strokeWidth={1.5} />
                  <span>Weekly Cadence · Mon–Sun × 00–24h</span>
                </div>
                <p className="text-[13px] text-[#D1D5DB] tabular-nums">
                  {metroMap?.weeklyRhythm.hasActivity ? (
                    <>
                      Peak rhythm:{' '}
                      <span className="text-[#F4F5F7] font-medium">
                        {metroMap.weeklyRhythm.peakHourWindow}
                      </span>{' '}
                      <span className="text-[#6B7280] mx-1">·</span> Quietest:{' '}
                      <span className="text-[#F4F5F7] font-medium">
                        {metroMap.weeklyRhythm.quietestWindow}
                      </span>
                    </>
                  ) : (
                    'No movement cadence recorded for this timeframe.'
                  )}
                </p>
              </div>

              {/* Crisp Minimalist 7x24 Rounded-Cell Matrix */}
              <div className="space-y-1.5">
                {DAY_OF_WEEK_LABELS.map((dayLabel, dowIdx) => {
                  const row =
                    metroMap?.weeklyRhythm.weeklyGrid[dowIdx] ??
                    Array.from({ length: 24 }, () => 0);
                  return (
                    <div
                      key={dayLabel}
                      className="flex items-center gap-2.5"
                    >
                      <span className="w-8 text-[11px] font-mono text-[#9CA3AF] shrink-0">
                        {dayLabel}
                      </span>
                      <div className="flex-1 grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[3px]">
                        {row.map((val, hour) => (
                          <div
                            key={hour}
                            title={`${dayLabel} ${String(hour).padStart(
                              2,
                              '0'
                            )}:00 · ${Math.round(val * 100)}% intensity`}
                            className="h-5 sm:h-6 rounded-[3px] transition-colors"
                            style={{
                              backgroundColor: getHeatmapCellColor(val),
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}

                {/* Axis Ticks: 00, 06, 12, 18, 24 */}
                <div className="flex items-center gap-2.5 pt-1">
                  <span className="w-8 shrink-0" />
                  <div className="flex-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-[#6B7280]">
                    <span>00</span>
                    <span>06</span>
                    <span>12</span>
                    <span>18</span>
                    <span>24</span>
                  </div>
                </div>
              </div>
            </section>

            {/* Section 2: Corridor Mode Efficiency List */}
            <section className="pt-6 border-t border-white/[0.08] space-y-3">
              <div className="space-y-1">
                <h3 className="text-[11px] font-mono uppercase tracking-wider text-[#9CA3AF]">
                  Corridor Mode Efficiency
                </h3>
                <p className="text-[12px] text-[#6B7280]">
                  Recurring hub-to-hub routes compared across transport modes
                </p>
              </div>

              {!metroMap || metroMap.efficiencyComparisons.length === 0 ? (
                <div className="py-6 border-t border-white/[0.06] text-[13px] text-[#9CA3AF]">
                  Multi-mode speed comparisons appear automatically once you
                  travel the same corridor using at least two different modes
                  twice or more.
                </div>
              ) : (
                <div className="divide-y divide-white/[0.08]">
                  {metroMap.efficiencyComparisons.map((comp) => {
                    const maxAvg = Math.max(
                      60,
                      ...comp.modes.map((m) => m.avgDurationSec)
                    );
                    return (
                      <div key={comp.corridorId} className="py-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[14px] font-medium text-[#F4F5F7] leading-snug">
                              {comp.fromName} ↔ {comp.toName}
                            </div>
                            <div className="mt-0.5 text-[12px] text-[#9CA3AF] tabular-nums">
                              {comp.summaryLabel}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              playUiFeedback('tap');
                              onSelectDay(comp.fastestDayId);
                            }}
                            className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[8px] bg-[#181B20] hover:bg-[#21252C] border border-white/[0.08] text-[11px] font-medium text-[#D1D5DB] hover:text-[#F4F5F7] transition-colors"
                          >
                            <span>Replay</span>
                            <ChevronRight
                              className="w-3.5 h-3.5 text-[#9CA3AF]"
                              strokeWidth={1.5}
                            />
                          </button>
                        </div>

                        {/* Proportional Horizontal Duration Bars */}
                        <div className="space-y-2">
                          {comp.modes.map((m) => {
                            const widthPct = Math.max(
                              12,
                              Math.round((m.avgDurationSec / maxAvg) * 100)
                            );
                            const barColor =
                              METRO_MODE_PALETTES.obsidian[m.mode];
                            return (
                              <div key={m.mode} className="space-y-1">
                                <div className="flex items-center justify-between text-[11px] tabular-nums">
                                  <span className="font-medium text-[#D1D5DB]">
                                    {m.label}
                                  </span>
                                  <span className="font-mono text-[#9CA3AF]">
                                    <span className="text-[#F4F5F7]">
                                      {formatCompactMinutes(m.avgDurationSec)}{' '}
                                      avg
                                    </span>{' '}
                                    · {formatCompactMinutes(m.fastestDurationSec)}{' '}
                                    best · {m.trips}×
                                  </span>
                                </div>
                                <div className="h-1.5 w-full rounded-full bg-[#181B20] overflow-hidden">
                                  <div
                                    className="h-full rounded-full"
                                    style={{
                                      width: `${widthPct}%`,
                                      backgroundColor: barColor,
                                    }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
